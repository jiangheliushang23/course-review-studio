const test = require('node:test');
const assert = require('node:assert/strict');
const { normalizeBaseUrl, listModels, chatCompletion, extractJson } = require('../src/core/llm');
const profiles = require('../src/core/profiles');
const fs = require('fs');
const os = require('os');
const path = require('path');

test('normalizes API endpoints and parses model responses', async () => {
  assert.equal(normalizeBaseUrl('https://example.test/v1/chat/completions/'), 'https://example.test/v1');
  const originalFetch = global.fetch;
  global.fetch = async (url, options) => {
    assert.equal(url, 'https://example.test/v1/models');
    assert.equal(options.headers.Authorization, 'Bearer secret');
    return new Response(JSON.stringify({ data: [{ id: 'model-b' }, { id: 'model-a' }] }), { status: 200 });
  };
  try { assert.deepEqual(await listModels({ baseUrl: 'https://example.test/v1', apiKey: 'secret' }), ['model-a', 'model-b']); }
  finally { global.fetch = originalFetch; }
});

test('parses strict JSON and fenced JSON', () => {
  assert.deepEqual(extractJson('{"ok":true}'), { ok: true });
  assert.deepEqual(extractJson('```json\n{"ok":true}\n```'), { ok: true });
  assert.throws(() => extractJson('no json'), /有效 JSON/);
});

test('parses a final usage-only chunk in a DeepSeek SSE response', async () => {
  const originalFetch=global.fetch;
  const usage={total_tokens:12,prompt_tokens:8,prompt_cache_hit_tokens:5,prompt_cache_miss_tokens:3};
  const events=[
    {choices:[{delta:{role:'assistant'}}]},
    {choices:[{delta:{content:'{"ok":'}}]},
    {choices:[{delta:{content:'true}'},finish_reason:'stop'}],usage:null},
    {choices:[],usage},
  ].map(row=>'data: '+JSON.stringify(row)+'\r\n\r\n').join('')+'data: [DONE]\n\n';
  global.fetch=async(_url,options)=>{
    const request=JSON.parse(options.body);
    assert.equal(request.stream,true);
    assert.equal(request.stream_options,undefined);
    assert.equal(options.headers.Accept,'text/event-stream');
    const bytes=new TextEncoder().encode(events);
    let offset=0;
    return new Response(new ReadableStream({
      pull(controller){
        if(offset>=bytes.length){controller.close();return;}
        const end=Math.min(offset+7,bytes.length);
        controller.enqueue(bytes.slice(offset,end));offset=end;
      }
    }),{headers:{'Content-Type':'text/event-stream'}});
  };
  try{
    const response=await chatCompletion({baseUrl:'https://api.deepseek.com/v1',model:'deepseek-flash',messages:[]});
    assert.equal(response.text,'{"ok":true}');
    assert.deepEqual(response.usage,usage);
  }finally{global.fetch=originalFetch;}
});

test('keeps non-streaming mode available and accepts gateways that return JSON', async () => {
  const originalFetch=global.fetch;
  const usage={total_tokens:50,prompt_tokens:40,prompt_tokens_details:{cached_tokens:20}};
  let mode;
  global.fetch=async(_url,options)=>{
    mode=JSON.parse(options.body).stream;
    return Response.json({choices:[{message:{content:'{"ok":true}'}}],usage});
  };
  try{
    const response=await chatCompletion({baseUrl:'https://example.test/v1',model:'plain-model',messages:[],stream:false});
    assert.equal(mode,false);
    assert.equal(response.text,'{"ok":true}');
    assert.deepEqual(response.usage,usage);
  }finally{global.fetch=originalFetch;}
});

test('turns a generic transport TimeoutError into a useful upstream timeout diagnostic', async () => {
  const originalFetch=global.fetch;
  global.fetch=async()=>{throw new DOMException('The operation was aborted due to timeout','TimeoutError');};
  try {
    await assert.rejects(
      chatCompletion({baseUrl:'https://example.test/v1',model:'gpt-6.2-sol',messages:[],effort:'medium',thinking:{levels:['medium'],format:'effort'}}),
      error=>{
        assert.equal(error.code,'UPSTREAM_TIMEOUT');
        assert.equal(error.phase,'headers');
        assert.match(error.message,/服务端或代理/);
        return true;
      },
    );
  } finally { global.fetch=originalFetch; }
});

test('surfaces structured HTTP errors and identifies context-limit failures', async () => {
  const originalFetch=global.fetch;
  global.fetch=async()=>new Response(JSON.stringify({error:{message:'maximum context length exceeded',code:'context_length_exceeded'}}),{
    status:500,headers:{'Content-Type':'application/json','x-request-id':'req-context-1'},
  });
  try {
    await assert.rejects(
      chatCompletion({baseUrl:'https://example.test/v1',model:'context-model',messages:[],stream:false}),
      error=>{
        assert.equal(error.code,'CONTEXT_LIMIT');
        assert.equal(error.status,500);
        assert.equal(error.providerCode,'context_length_exceeded');
        assert.equal(error.requestId,'req-context-1');
        assert.match(error.message,/最大上下文|上下文限制/);
        assert.match(error.message,/maximum context length exceeded/);
        return true;
      },
    );
  } finally { global.fetch=originalFetch; }
});

test('keeps plain-text HTTP error bodies useful without leaking bearer tokens', async () => {
  const originalFetch=global.fetch;
  global.fetch=async()=>new Response('upstream failed for authorization: Bearer super-secret-token',{
    status:500,headers:{'Content-Type':'text/plain'},
  });
  try {
    await assert.rejects(
      chatCompletion({baseUrl:'https://example.test/v1',model:'plain-error',messages:[],stream:false}),
      error=>{
        assert.equal(error.code,'MODEL_HTTP_ERROR');
        assert.match(error.message,/upstream failed/);
        assert.doesNotMatch(error.message,/super-secret-token/);
        return true;
      },
    );
  } finally { global.fetch=originalFetch; }
});

test('surfaces structured errors sent inside a successful SSE stream', async () => {
  const originalFetch=global.fetch;
  const events='data: '+JSON.stringify({error:{message:'prompt is too long',type:'context_length_exceeded'}})+'\n\n';
  global.fetch=async()=>new Response(events,{status:200,headers:{'Content-Type':'text/event-stream'}});
  try {
    await assert.rejects(
      chatCompletion({baseUrl:'https://example.test/v1',model:'stream-error',messages:[]}),
      error=>{
        assert.equal(error.code,'CONTEXT_LIMIT');
        assert.equal(error.name,'ModelStreamError');
        assert.match(error.message,/流式错误/);
        assert.match(error.message,/prompt is too long/);
        return true;
      },
    );
  } finally { global.fetch=originalFetch; }
});

test('encrypts API keys before writing profile metadata', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'crs-profile-test-'));
  const app = { getPath: () => root };
  const safeStorage = {
    isAsyncEncryptionAvailable: async () => true,
    encryptStringAsync: async (text) => Buffer.from([...text].reverse().join(''), 'utf8'),
    decryptStringAsync: async (buffer) => [...buffer.toString('utf8')].reverse().join(''),
  };
  try {
    const saved = await profiles.saveProfile(app, safeStorage, { name: 'Test', baseUrl: 'https://example.test/v1', apiKey: 'secret-token' });
    assert.equal(saved.hasApiKey, true);
    assert.equal(saved.stream,true);
    const disk = fs.readFileSync(path.join(root, 'profiles.json'), 'utf8');
    assert.doesNotMatch(disk, /secret-token/);
    assert.equal(await profiles.getApiKey(app, safeStorage, saved.id), 'secret-token');
    assert.equal(profiles.listProfiles(app)[0].hasApiKey, true);
    const plain=await profiles.saveProfile(app,safeStorage,{id:saved.id,name:'Test',baseUrl:'https://example.test/v1',stream:false});
    assert.equal(plain.stream,false);
    assert.equal(profiles.listProfiles(app)[0].stream,false);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
