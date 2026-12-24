const {declaredLevels, parameters} = require('./thinking');
const {createRequestGuard} = require('./request-timeout');

function normalizeBaseUrl(value) {
  let base = String(value || '').trim().replace(/\/+$/, '');
  base = base.replace(/\/chat\/completions$/i, '').replace(/\/models$/i, '');
  let url;
  try { url = new URL(base); } catch { throw new Error('请填写完整的模型服务地址，包含协议和接口前缀。'); }
  if (url.username || url.password || url.search || url.hash || !['https:', 'http:'].includes(url.protocol))
    throw new Error('模型地址需要 HTTP(S)，不能含账号、密码、查询参数或片段。');
  if (url.protocol === 'http:' && !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))
    throw new Error('远程模型服务请使用 HTTPS，本机可用 http://127.0.0.1。');
  return url.href.replace(/\/+$/, '');
}

function modelsUrl(baseUrl) {
  return `${normalizeBaseUrl(baseUrl)}/models`;
}

function completionsUrl(baseUrl) {
  return `${normalizeBaseUrl(baseUrl)}/chat/completions`;
}

function authHeaders(apiKey) {
  const headers = {
    'Content-Type': 'application/json',
  };
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
  return headers;
}

function reportResponseProgress(onProgress, receivedBytes, startedAt) {
  if (typeof onProgress !== 'function') return;
  try { onProgress({receivedBytes, elapsedMs:Date.now()-startedAt}); } catch {}
}

async function readResponseText(response, guard, onProgress, startedAt=Date.now()) {
  if (!guard || !response.body?.getReader) return response.text();
  const reader=response.body.getReader();
  const decoder=new TextDecoder();
  let text='',receivedBytes=0;
  try {
    while(true){
      const {value,done}=await guard.wait(reader.read());
      if(done)break;
      if(value?.byteLength){
        guard.onActivity();
        receivedBytes+=value.byteLength;
        reportResponseProgress(onProgress,receivedBytes,startedAt);
      }
      text+=decoder.decode(value,{stream:true});
    }
    return text+decoder.decode();
  }catch(error){
    await reader.cancel(error).catch(()=>{});
    throw error;
  }finally{
    reader.releaseLock();
  }
}

async function parseResponse(response, effort='default', guard=null, onProgress, startedAt=Date.now()) {
  const text = await readResponseText(response,guard,onProgress,startedAt);
  let body;
  try {
    body = text ? JSON.parse(text) : {};
  } catch {
    body = { raw: text };
  }
  if (!response.ok) {
    if (effort!=='default' && [400,422].includes(response.status) &&
      /thinking|reasoning|effort|思考|推理强度/i.test(JSON.stringify(body))) {
      const error=new Error('服务拒绝了思考参数，请改用「服务默认」或检查服务的参数格式。');
      error.code='EFFORT_REJECTED';
      throw error;
    }
    const hint = {401:'密钥无效',403:'没有访问权限',404:'请检查接口前缀或模型 ID',413:'请求内容过大',429:'请求过快或额度不足'}[response.status];
    throw new Error('模型服务返回 HTTP ' + response.status + ' · ' + (hint || '请检查模型、输入格式和上下文限制'));
  }
  return body;
}

async function modelCatalog({ baseUrl, apiKey }) {
  if (!baseUrl) throw new Error('请填写 Base URL。');
  const response = await fetch(modelsUrl(baseUrl), {
    method: 'GET',
    headers: authHeaders(apiKey), redirect: 'error',
    signal: AbortSignal.timeout(30000),
  });
  const body = await parseResponse(response);
  const rows = Array.isArray(body.data) ? body.data : (Array.isArray(body.models) ? body.models : []);
  const models = [...new Set(rows.map(item => typeof item === 'string' ? item : item?.id || item?.name)
    .filter(id => typeof id === 'string' && id.trim()))].sort((a,b) => a.localeCompare(b));
  const declaredEfforts = Object.create(null);
  const router = /(^|\.)openrouter\.ai$/.test(new URL(baseUrl).hostname);
  for (const row of rows) {
    const id=typeof row==='string'?row:row?.id||row?.name;
    const levels=declaredLevels(row);
    if (id && (levels || router)) declaredEfforts[id]=levels || [];
  }
  return {models,declaredEfforts};
}

async function listModels(options) {
  return (await modelCatalog(options)).models;
}

function messageText(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.map(part => typeof part === 'string' ? part : (part?.text || '')).join('\n');
  return JSON.stringify(content || '');
}

function completionResult(body) {
  if (body.choices?.[0]?.finish_reason === 'length') throw new Error('模型输出达到长度限制，请选择支持更长输出的模型。');
  const message = body.choices?.[0]?.message;
  if (!message) throw new Error('模型服务没有返回可用的 message。');
  return {text:messageText(message.content),usage:body.usage||null,raw:body};
}

async function parseStream(response, guard=null, onProgress, startedAt=Date.now()) {
  if (!response.body?.getReader) throw new Error('模型服务未返回可读取的流式响应。');
  const reader=response.body.getReader();
  const decoder=new TextDecoder();
  let buffer='', dataLines=[], text='', usage=null, finishReason=null, done=false, receivedBytes=0;
  function dispatch() {
    if (!dataLines.length) return;
    const raw=dataLines.join('\n');
    dataLines=[];
    if(raw==='[DONE]'){done=true;return;}
    let chunk;
    try{chunk=JSON.parse(raw);}catch{throw new Error('模型服务返回了无法解析的流式数据。');}
    if(chunk.error) throw new Error('模型服务流式错误 · '+String(chunk.error.message||chunk.error));
    if(chunk.usage) usage=chunk.usage;
    for(const choice of chunk.choices||[]){
      if(choice.finish_reason) finishReason=choice.finish_reason;
      if(choice.delta?.content!=null)text+=messageText(choice.delta.content);
    }
  }
  function line(raw) {
    const value=raw.endsWith('\r')?raw.slice(0,-1):raw;
    if(!value){dispatch();return;}
    if(value.startsWith(':'))return;
    if(value.startsWith('data:'))dataLines.push(value.slice(5).replace(/^ /,''));
  }
  try{
    while(!done){
      const {value,done:ended}=guard?await guard.wait(reader.read()):await reader.read();
      if(ended)break;
      if(value?.byteLength){
        guard?.onActivity();
        receivedBytes+=value.byteLength;
        reportResponseProgress(onProgress,receivedBytes,startedAt);
      }
      buffer+=decoder.decode(value,{stream:true});
      let newline;
      while((newline=buffer.indexOf('\n'))>=0){
        const current=buffer.slice(0,newline);buffer=buffer.slice(newline+1);line(current);
        if(done)break;
      }
    }
    if(!done){
      buffer+=decoder.decode();
      if(buffer)line(buffer);
      dispatch();
    }
  }catch(error){
    await reader.cancel(error).catch(()=>{});
    throw error;
  }finally{
    if(done) await reader.cancel().catch(()=>{});
    reader.releaseLock();
  }
  if(finishReason==='length') throw new Error('模型输出达到长度限制，请选择支持更长输出的模型。');
  if(!text) throw new Error('模型服务没有返回可用的流式内容。');
  return {text,usage,raw:null};
}

async function chatCompletion({ baseUrl, apiKey, model, messages, temperature, maxTokens, signal, thinking, effort='default', stream=true, requestChars=0, onProgress }) {
  if (!baseUrl) throw new Error('请填写 Base URL。');
  if (!model) throw new Error('请先选择模型。');
  const startedAt=Date.now();
  const guard=createRequestGuard({effort,signal,requestChars});
  try {
    const response = await guard.wait(fetch(completionsUrl(baseUrl), {
      method: 'POST',
      headers: {...authHeaders(apiKey),Accept:stream?'text/event-stream':'application/json'}, redirect: 'error',
      body: JSON.stringify({
        model,
        messages,
        ...parameters(thinking,effort),
        temperature,
        max_tokens: maxTokens,
        stream: stream === true,
      }),
      signal: guard.signal,
    }));
    guard.onResponse();
    if(stream && response.ok && response.headers.get('content-type')?.toLowerCase().includes('text/event-stream'))
      return await parseStream(response,guard,onProgress,startedAt);
    const body = await parseResponse(response,effort,guard,onProgress,startedAt);
    return completionResult(body);
  }catch(error){
    if(guard.signal.aborted)throw guard.signal.reason||error;
    throw error;
  }finally{
    guard.dispose();
  }
}

function extractJson(text) {
  const raw = String(text || '').trim();
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)\s*```/i);
  const candidate = fenced ? fenced[1].trim() : raw;
  try {
    return JSON.parse(candidate);
  } catch {
    const first = candidate.indexOf('{');
    const last = candidate.lastIndexOf('}');
    if (first >= 0 && last > first) return JSON.parse(candidate.slice(first, last + 1));
    const firstArray = candidate.indexOf('[');
    const lastArray = candidate.lastIndexOf(']');
    if (firstArray >= 0 && lastArray > firstArray) return JSON.parse(candidate.slice(firstArray, lastArray + 1));
    throw new Error('模型输出不是有效 JSON。');
  }
}

module.exports = {
  chatCompletion,
  extractJson,
  listModels,
  modelCatalog,
  normalizeBaseUrl,
  parseStream,
};
