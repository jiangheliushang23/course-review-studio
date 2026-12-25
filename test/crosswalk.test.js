const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { saveProfile } = require('../src/core/profiles');
const { loadState, runStage } = require('../src/core/pipeline');
const { fingerprint } = require('../src/core/checkpoints');

const BASE_URL = 'http://127.0.0.1:18765/v1';
const MODEL = 'deepseek-flash';
const TOPIC_DIVIDER = '\n\n【本批考点（编号、名称）】\n';
const QUOTES = ['第一组材料的文字', '第二组材料的文字'];

async function fixture(t) {
  const root=fs.mkdtempDisposableSync(path.join(os.tmpdir(),'crs-crosswalk-'));
  t.after(()=>root.remove());
  const outputDir=path.join(root.path,'output');
  const sourcePaths=[path.join(root.path,'input')];
  fs.mkdirSync(sourcePaths[0]);
  const app={getPath:()=>path.join(root.path,'settings')};
  const profile=await saveProfile(app,null,{name:'测试服务',baseUrl:BASE_URL,models:[MODEL]});
  const materials=QUOTES.map((quote,i)=>{
    const relativePath=['甲材料.md','老师课件.md'][i];
    const text=quote+('补充文字'+i).repeat(2000);
    fs.writeFileSync(path.join(sourcePaths[0],relativePath),text);
    return {id:'m000'+(i+1),relativePath,path:path.join(sourcePaths[0],relativePath),extension:'.md',
      sha256:crypto.createHash('sha256').update(text).digest('hex'),size:Buffer.byteLength(text),
      categoryGuess:i===0?'other':'courseware',text};
  });
  const inventoryTopics=Array.from({length:103},(_,i)=>({id:'t'+String(i+1).padStart(3,'0'),name:'考点'+(i+1)}));
  const state={version:2,sourcePaths,outputDir,courseName:'复习测试',categories:{},materials,questions:[],topics:[],
    inventoryTopics,inventoryNotes:[],notes:[],usage:[],stages:{inventory:{completedAt:'2026-01-01T00:00:00.000Z'}},checkpoints:{}};
  fs.mkdirSync(outputDir);
  const save=()=>fs.writeFileSync(path.join(outputDir,'.course-review-studio.json'),JSON.stringify(state));
  save();
  const input={sourcePaths,outputDir,app,categories:{},defaultSelection:{profileId:profile.id,model:MODEL}};
  return {input,state,save};
}

function model(t,{failOnce}={}) {
  const requests=[];
  let active=false, previousPrefix;
  t.mock.method(globalThis,'fetch',async(url,options)=>{
    assert.equal(url,BASE_URL+'/chat/completions');
    assert.equal(active,false,'The next completion must wait for the previous request.');
    active=true;
    try {
      await new Promise(resolve=>setImmediate(resolve));
      const request=JSON.parse(options.body);
      assert.equal(request.model,MODEL);
      const text=request.messages[1].content;
      const end=text.lastIndexOf(TOPIC_DIVIDER);
      assert(end>text.indexOf('【课件原文】'));
      const prefix=text.slice(0,end+TOPIC_DIVIDER.length);
      const index=JSON.parse(text.slice(prefix.length));
      const i=prefix.includes('【资料 m0001】')?0:1;
      assert(prefix.includes(QUOTES[i]) && !prefix.includes(QUOTES[1-i]));
      assert(!prefix.includes('考点101'));
      const start=index[0][0]==='t001'?0:100;
      const id=`crosswalk:${start}:${i}`;
      requests.push({id,prefix});
      if (id===failOnce) {
        failOnce=null;
        return Response.json({}, {status:524});
      }
      const cached=previousPrefix===prefix?800:0;
      previousPrefix=prefix;
      const data={topics:[{id:index[0][0],masteryTarget:'第 '+(i+1)+' 批',locations:[{
        materialId:'m000'+(i+1),location:'第 1 页',quote:QUOTES[i],kind:'courseware',
      }]}]};
      return Response.json({choices:[{message:{content:JSON.stringify(data)}}],usage:{total_tokens:1050,prompt_tokens:1000,
        prompt_cache_hit_tokens:cached,prompt_cache_miss_tokens:1000-cached}});
    } finally { active=false; }
  });
  return requests;
}

test('groups completed requests by courseware prefix and resumes without resending successful batches',async t=>{
  const {input}=await fixture(t);
  const requests=model(t,{failOnce:'crosswalk:0:1'});
  const events=[];
  const progress=event=>events.push(event);
  await assert.rejects(runStage(input,'crosswalk',progress),/HTTP 524/);
  const partial=loadState(input.outputDir);
  assert.deepEqual(Object.keys(partial.checkpoints.crosswalk.completed),['crosswalk:0:0','crosswalk:100:0']);
  assert.equal(partial.checkpoints.crosswalk.pending.unitId,'crosswalk:0:1');
  assert.equal(partial.materials[0].categoryGuess,'other');
  assert.deepEqual(partial.usage.map(row=>row.cacheHitTokens),[0,800]);

  const result=await runStage(input,'crosswalk',progress);
  assert.deepEqual(requests.map(row=>row.id),['crosswalk:0:0','crosswalk:100:0','crosswalk:0:1','crosswalk:0:1','crosswalk:100:1']);
  assert.equal(requests[0].prefix,requests[1].prefix);
  assert.equal(requests[2].prefix,requests[3].prefix);
  assert.equal(requests[3].prefix,requests[4].prefix);
  assert.notEqual(requests[0].prefix,requests[4].prefix);
  assert.deepEqual(result.usage.map(row=>row.cacheHitTokens),[0,800,0,800]);
  assert.deepEqual(result.stages.crosswalk.cacheUsage,{reportedRequests:4,unreportedRequests:0,inputTokens:4000,cacheHitTokens:1600});
  assert.match(events.at(-1).message,/阶段汇总 · 输入缓存命中 40\.0%/);
  assert.equal(result.topics[0].masteryTarget,'第 1 批');
  assert.deepEqual(result.topics[0].teacherLocations.map(loc=>loc.materialId),['m0001','m0002']);
  assert.equal(result.materials[0].categoryGuess,'courseware');
  assert.deepEqual(result.checkpoints,{});
});

test('retries the pending v0.4.0 request first and preserves its successful checkpoint and old usage',async t=>{
  const {input,state,save}=await fixture(t);
  const source={materials:state.materials.map(({id,sha256,categoryGuess,text})=>({id,sha256,categoryGuess,text})),
    questions:state.questions,topics:state.inventoryTopics};
  const legacyFingerprint=fingerprint({schema:1,promptRevision:1,stageId:'crosswalk',source,service:{
    ...input.defaultSelection,baseUrl:BASE_URL,effort:'default',stream:true,thinkingFormat:'auto',parameters:{},
  }});
  const completed={data:{topics:[{id:'t001',masteryTarget:'旧版结果保留',locations:[{
    materialId:'m0001',location:'第 1 页',quote:QUOTES[0],kind:'courseware',
  }]}]}};
  state.materials[0].categoryGuess='courseware';
  state.checkpoints.crosswalk={version:1,fingerprint:legacyFingerprint,total:4,completed:{'crosswalk:0:0':completed},
    pending:{unitId:'crosswalk:0:1',label:'旧版未知请求',attempt:1}};
  state.usage=[{stage:'crosswalk',model:MODEL,effort:'default',tokens:1050}];
  save();

  const requests=model(t);
  const events=[];
  const result=await runStage(input,'crosswalk',event=>events.push(event));
  assert.deepEqual(requests.map(row=>row.id),['crosswalk:0:1','crosswalk:100:1','crosswalk:100:0']);
  assert.equal(requests[0].prefix,requests[1].prefix);
  assert.equal(result.topics[0].masteryTarget,'旧版结果保留');
  assert.equal(result.usage.length,4);
  assert.deepEqual(result.stages.crosswalk.cacheUsage,{reportedRequests:3,unreportedRequests:1,inputTokens:3000,cacheHitTokens:800});
  assert.match(events.at(-1).message,/另有 1 个请求未上报/);
});
