const test=require('node:test');
const assert=require('node:assert/strict');
const {createRequestGuard,timeoutPolicy}=require('../src/core/request-timeout');
const {parseStream}=require('../src/core/llm');

test('uses a longer first-response and total window for medium and high reasoning effort',()=>{
  assert.deepEqual(timeoutPolicy('default'),{headersMs:180_000,idleMs:120_000,totalMs:900_000});
  assert.deepEqual(timeoutPolicy('medium'),{headersMs:600_000,idleMs:120_000,totalMs:1_800_000});
  assert.deepEqual(timeoutPolicy('high'),{headersMs:600_000,idleMs:120_000,totalMs:1_800_000});
});

test('expands the timeout budget for larger request batches',()=>{
  assert.deepEqual(timeoutPolicy('default',{requestChars:8_001}),{headersMs:240_000,idleMs:150_000,totalMs:1_020_000});
  assert.deepEqual(timeoutPolicy('medium',{requestChars:8_001}),{headersMs:660_000,idleMs:150_000,totalMs:1_920_000});
  assert.deepEqual(timeoutPolicy('high',{requestChars:16_001}),{headersMs:720_000,idleMs:180_000,totalMs:2_040_000});
});

test('resets the stream idle deadline when new data arrives',async()=>{
  const guard=createRequestGuard({policy:{headersMs:100,idleMs:35,totalMs:500}});
  guard.onResponse();
  try{
    for(let i=0;i<4;i++){
      await guard.wait(new Promise(resolve=>setTimeout(resolve,20)));
      guard.onActivity();
    }
  }finally{guard.dispose();}
  assert.equal(guard.signal.aborted,false);
});

test('SSE parsing keeps the idle timer alive as response chunks arrive',async()=>{
  const encoder=new TextEncoder();
  const pieces=[
    'data: {"choices":[{"delta":{"content":"ok"}}]}\n\n',
    ': keep-alive\n\n',
    ': keep-alive\n\n',
    'data: [DONE]\n\n',
  ];
  const response=new Response(new ReadableStream({
    start(controller){
      pieces.forEach((piece,index)=>setTimeout(()=>{
        controller.enqueue(encoder.encode(piece));
        if(index===pieces.length-1)controller.close();
      },20*(index+1)));
    },
  }),{headers:{'Content-Type':'text/event-stream'}});
  const guard=createRequestGuard({policy:{headersMs:100,idleMs:35,totalMs:500}});
  guard.onResponse();
  try{assert.equal((await parseStream(response,guard)).text,'ok');}
  finally{guard.dispose();}
});

test('reports bytes received while parsing a stream',async()=>{
  const encoder=new TextEncoder();
  const response=new Response(new ReadableStream({
    start(controller){
      controller.enqueue(encoder.encode('data: {"choices":[{"delta":{"content":"ok"}}]}\n\n'));
      controller.enqueue(encoder.encode('data: [DONE]\n\n'));
      controller.close();
    },
  }),{headers:{'Content-Type':'text/event-stream'}});
  const progress=[];
  const guard=createRequestGuard({policy:{headersMs:100,idleMs:100,totalMs:500}});
  guard.onResponse();
  try{
    await parseStream(response,guard,event=>progress.push(event));
  }finally{guard.dispose();}
  assert.ok(progress.length>=1);
  assert.equal(progress.at(-1).receivedBytes>0,true);
  assert.equal(typeof progress.at(-1).elapsedMs,'number');
});

test('aborts a response when its stream has been idle too long',async()=>{
  const guard=createRequestGuard({policy:{headersMs:100,idleMs:25,totalMs:250}});
  guard.onResponse();
  try{
    await assert.rejects(guard.wait(new Promise(()=>{})),error=>
      error.code==='REQUEST_TIMEOUT'&&error.phase==='idle'&&/没有新数据/.test(error.message));
  }finally{guard.dispose();}
});

test('aborts when response headers never arrive',async()=>{
  const guard=createRequestGuard({policy:{headersMs:25,idleMs:100,totalMs:250}});
  try{
    await assert.rejects(guard.wait(new Promise(()=>{})),error=>
      error.code==='REQUEST_TIMEOUT'&&error.phase==='headers'&&/没有返回响应/.test(error.message));
  }finally{guard.dispose();}
});

test('preserves a caller initiated abort reason',async()=>{
  const controller=new AbortController();
  const guard=createRequestGuard({signal:controller.signal,policy:{headersMs:100,idleMs:100,totalMs:250}});
  const reason=new Error('stopped by caller');
  const pending=guard.wait(new Promise(()=>{}));
  controller.abort(reason);
  try{await assert.rejects(pending,error=>error===reason);}
  finally{guard.dispose();}
});

test('keeps an absolute total deadline while response activity continues',async()=>{
  const guard=createRequestGuard({policy:{headersMs:100,idleMs:100,totalMs:55}});
  guard.onResponse();
  try{
    await assert.rejects((async()=>{
      for(let i=0;i<10;i++){
        await guard.wait(new Promise(resolve=>setTimeout(resolve,15)));
        guard.onActivity();
      }
    })(),error=>error.code==='REQUEST_TIMEOUT'&&error.phase==='total');
  }finally{guard.dispose();}
});
