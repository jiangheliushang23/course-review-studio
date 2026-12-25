const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const AdmZip = require('adm-zip');
const { saveProfile } = require('../src/core/profiles');
const { loadState, refreshState, runStage, runAll, exportTablet } = require('../src/core/pipeline');
const { captureSources, sourceChanges } = require('../src/core/source-snapshot');

async function fixture(t) {
  const root=fs.mkdtempDisposableSync(path.join(os.tmpdir(),'crs-updates-'));
  t.after(()=>root.remove());
  const source=path.join(root.path,'资料');
  fs.mkdirSync(source);
  const file=path.join(source,'往年题.md');
  fs.writeFileSync(file,'1. 计算甲信道的容量。');
  const app={getPath:()=>path.join(root.path,'settings')};
  const profile=await saveProfile(app,null,{name:'本地测试',baseUrl:'http://127.0.0.1:18765/v1',models:['fixture']});
  const input={sourcePaths:[source],outputDir:path.join(source,'成果'),categories:{},app,
    defaultSelection:{profileId:profile.id,model:'fixture'}};
  const requests=[];
  const control={};
  t.mock.method(globalThis,'fetch',async(_url,options)=>{
    const body=JSON.parse(options.body).messages[1].content;
    requests.push(body);
    const data=body.includes('逐题提取 exam')?{questions:[],topics:[{name:'信道容量'}],notes:[]}:
      body.includes('逐页查找')?{topics:[]}:{routes:{t001:{answer:'先列公式再计算。'}},notes:[]};
    const response=await control.respond?.({body,data,file,source});
    if (response) return response;
    return Response.json({choices:[{message:{content:JSON.stringify(data)}}]});
  });
  const save=state=>fs.writeFileSync(path.join(input.outputDir,'.course-review-studio.json'),JSON.stringify(state));
  return {input,file,source,requests,control,save};
}

test('same-path edits with unchanged size and mtime invalidate completed stages before another request',async t=>{
  const {input,file,requests}=await fixture(t);
  const completed=await runAll(input);
  const oldHtml=fs.readFileSync(completed.outputPath,'utf8');
  const before=fs.statSync(file);
  fs.writeFileSync(file,'1. 计算乙信道的容量。');
  fs.utimesSync(file,before.atime,before.mtime);
  const count=requests.length;
  await assert.rejects(runStage(input,'crosswalk'),/资料.*(变化|更新)|第一阶段/);
  assert.equal(requests.length,count);
  const saved=loadState(input.outputDir);
  assert.deepEqual(saved.stages,{});
  assert.deepEqual(saved.checkpoints,{});
  assert.deepEqual(saved.questions,[]);
  assert.deepEqual(saved.topics,[]);
  assert.equal(saved.outputPath,undefined);
  assert.equal(saved.sourceStatus.needsRebuild,true);
  assert.equal(saved.sourceStatus.changes[0].type,'modified');
  await assert.rejects(exportTablet(completed.outputPath),/第一阶段/);
  assert.equal(fs.readFileSync(completed.outputPath,'utf8'),oldHtml);
});

for (const action of ['added','removed','renamed']) {
  test('opening a saved project detects a directory file being '+action,async t=>{
    const {input,file,source,requests}=await fixture(t);
    await runStage(input,'inventory');
    if (action==='added') fs.writeFileSync(path.join(source,'新作业.md'),'新的练习');
    if (action==='removed') fs.unlinkSync(file);
    if (action==='renamed') fs.renameSync(file,path.join(source,'改名试卷.md'));
    const count=requests.length;
    const saved=await refreshState(input.outputDir);
    const types=saved.sourceStatus.changes.map(change=>change.type);
    for (const type of action==='renamed'?['removed','added']:[action]) assert(types.includes(type));
    assert.deepEqual(saved.stages,{});
    assert.equal(requests.length,count);
  });
}

test('missing source directories invalidate progress without preventing the project from opening',async t=>{
  const {input,file,source}=await fixture(t);
  input.outputDir=path.join(path.dirname(source),'独立输出');
  await runStage(input,'inventory');
  fs.unlinkSync(file);
  fs.rmdirSync(source);
  const saved=await refreshState(input.outputDir);
  assert.equal(saved.sourceStatus.needsRebuild,true);
  assert(saved.sourceStatus.changes.some(change=>change.type==='unreadable'&&change.code==='ENOENT'));
  assert.deepEqual(saved.stages,{});
});

test('custom output folders and generated files are excluded by both extraction and source checks',async t=>{
  const {input,source,requests}=await fixture(t);
  fs.mkdirSync(input.outputDir,{recursive:true});
  fs.writeFileSync(path.join(input.outputDir,'旧副本.md'),'应忽略的输出');
  fs.writeFileSync(path.join(source,'复习指南.html'),'<p>应忽略的输出</p>');
  fs.mkdirSync(path.join(source,'OUTPUT'));
  fs.writeFileSync(path.join(source,'OUTPUT','旧副本.md'),'应忽略的输出');
  const result=await runStage(input,'inventory');
  assert.equal(result.materials.length,1);
  assert.equal(result.sourceSnapshot.files.length,1);
  fs.writeFileSync(path.join(input.outputDir,'新增副本.md'),'仍应忽略');
  const saved=await refreshState(input.outputDir);
  assert(saved.stages.inventory);
  assert.equal(saved.sourceStatus,undefined);
  assert(!requests.some(body=>body.includes('应忽略')));
});

test('unmodified legacy projects migrate using their recorded content hashes and retain stage progress',async t=>{
  const {input,requests,save}=await fixture(t);
  const result=await runStage(input,'inventory');
  const hash=result.sourceSnapshot.files[0].sha256;
  delete result.sourceSnapshot;
  save(result);
  const saved=await refreshState(input.outputDir);
  assert(saved.stages.inventory);
  assert.equal(saved.sourceSnapshot.files[0].sha256,hash);
  assert.equal(saved.sourceStatus,undefined);
  assert.equal(requests.length,1);
});

test('legacy projects with unverifiable hashes require fresh extraction',async t=>{
  const {input,save}=await fixture(t);
  const result=await runStage(input,'inventory');
  delete result.sourceSnapshot;
  delete result.materials[0].sha256;
  save(result);
  const saved=await refreshState(input.outputDir);
  assert.equal(saved.sourceStatus.needsRebuild,true);
  assert(saved.sourceStatus.changes.some(change=>change.type==='unverified'));
  assert.deepEqual(saved.stages,{});
});

test('ZIP snapshots compare the outer archive and detect changed entries across legacy migration',async t=>{
  const {input,source,save}=await fixture(t);
  const zipPath=path.join(source,'试卷.zip');
  const writeZip=text=>{
    const zip=new AdmZip();
    zip.addFile('往年题.md',Buffer.from(text));
    zip.addFile('老师课件.md',Buffer.from('信道容量的公式'));
    zip.writeZip(zipPath);
  };
  writeZip('1. 计算甲信道的容量。');
  input.sourcePaths=[zipPath];
  const result=await runStage(input,'inventory');
  assert.equal(result.materials.length,3);
  assert.equal(result.sourceSnapshot.files.length,1);
  delete result.sourceSnapshot;
  save(result);
  assert((await refreshState(input.outputDir)).stages.inventory);
  writeZip('1. 计算乙信道的容量。');
  const saved=await refreshState(input.outputDir);
  assert.deepEqual(saved.sourceStatus.changes.map(change=>[change.type,change.path]),[['modified',zipPath]]);
});

test('unchanged inputs preserve successful checkpoints and only resend the failed inventory batch',async t=>{
  const {input,source,control,requests}=await fixture(t);
  fs.writeFileSync(path.join(source,'往年题2.md'),'2. 解释理想信道的抽样条件。');
  control.respond=()=>requests.length===2?Response.json({}, {status:524}):undefined;
  await assert.rejects(runStage(input,'inventory'),/HTTP 524/);
  const partial=loadState(input.outputDir);
  assert.equal(Object.keys(partial.checkpoints.inventory.completed).length,1);
  const saved=await refreshState(input.outputDir);
  assert.deepEqual(saved.checkpoints,partial.checkpoints);
  await runStage(input,'inventory');
  assert.equal(requests.length,3);
  assert.equal(requests.filter(body=>body===requests[0]).length,1);
  assert.equal(requests.filter(body=>body===requests[1]).length,2);
});

test('one-click continuation restarts inventory with updated contents and preserves older HTML',async t=>{
  const {input,file,requests}=await fixture(t);
  const first=await runAll(input);
  const count=requests.length;
  fs.writeFileSync(file,'1. 计算乙信道的容量。');
  const second=await runAll(input);
  assert.equal(requests.length,count+3);
  assert.match(requests[count],/计算乙信道/);
  assert(!requests[count].includes('计算甲信道'));
  assert(second.stages.html);
  assert.equal(second.sourceStatus,undefined);
  assert.notEqual(first.outputPath,second.outputPath);
  assert(fs.existsSync(first.outputPath));
});

test('an edit while the model is responding prevents the stage from being marked complete',async t=>{
  const {input,file,control,requests}=await fixture(t);
  control.respond=()=>{fs.writeFileSync(file,'1. 计算乙信道的容量。');};
  await assert.rejects(runStage(input,'inventory'),{code:'SOURCES_CHANGED'});
  const saved=loadState(input.outputDir);
  assert.deepEqual(saved.stages,{});
  assert.deepEqual(saved.checkpoints,{});
  assert.equal(saved.sourceStatus.needsRebuild,true);
  control.respond=null;
  const result=await runStage(input,'inventory');
  assert(result.stages.inventory);
  assert.match(requests.at(-1),/计算乙信道/);
});

test('source edits are also recorded when the current model request fails',async t=>{
  const {input,file,control}=await fixture(t);
  control.respond=()=>{
    fs.writeFileSync(file,'1. 计算乙信道的容量。');
    return Response.json({}, {status:524});
  };
  await assert.rejects(runStage(input,'inventory'),/HTTP 524/);
  const saved=loadState(input.outputDir);
  assert.equal(saved.sourceStatus.needsRebuild,true);
  assert.deepEqual(saved.checkpoints,{});
});

test('tablet exports succeed for current sources and are blocked after local edits',async t=>{
  const {input,file,requests}=await fixture(t);
  const result=await runAll(input);
  const target=await exportTablet(result.outputPath);
  assert.match(fs.readFileSync(target,'utf8'),/data-embedded-source/);
  const files=fs.readdirSync(input.outputDir);
  const count=requests.length;
  fs.writeFileSync(file,'1. 计算乙信道的容量。');
  await assert.rejects(exportTablet(result.outputPath),/第一阶段/);
  assert.deepEqual(fs.readdirSync(input.outputDir),files);
  assert.equal(requests.length,count);
  assert(fs.existsSync(target));
});

test('edits during tablet embedding invalidate progress and remove only the incomplete new export',async t=>{
  const {input,file}=await fixture(t);
  const result=await runAll(input);
  const oldTablet=await exportTablet(result.outputPath);
  const oldHtml=fs.readFileSync(oldTablet,'utf8');
  const files=fs.readdirSync(input.outputDir);
  const original=fs.promises.readFile;
  t.mock.method(fs.promises,'readFile',async function(target,...args){
    const data=await original.call(this,target,...args);
    if (target===file) fs.writeFileSync(file,'1. 计算乙信道的容量。');
    return data;
  });
  await assert.rejects(exportTablet(result.outputPath),{code:'SOURCES_CHANGED'});
  assert.equal(loadState(input.outputDir).sourceStatus.needsRebuild,true);
  assert.deepEqual(fs.readdirSync(input.outputDir),files);
  assert.equal(fs.readFileSync(oldTablet,'utf8'),oldHtml);
});

test('tablet embedding checks the actual copied bytes even if the file changes back before final validation',async t=>{
  const {input,file}=await fixture(t);
  const result=await runAll(input);
  const files=fs.readdirSync(input.outputDir);
  const original=fs.promises.readFile;
  t.mock.method(fs.promises,'readFile',async function(target,...args){
    return target===file?Buffer.from('1. 计算乙信道的容量。'):original.call(this,target,...args);
  });
  await assert.rejects(exportTablet(result.outputPath),{code:'SOURCES_CHANGED'});
  assert.deepEqual(fs.readdirSync(input.outputDir),files);
});

test('source checks report read failures and can be cancelled without invalidating saved progress',async t=>{
  const {input,file}=await fixture(t);
  await runStage(input,'inventory');
  const controller=new AbortController();
  controller.abort(new Error('取消校验'));
  await assert.rejects(refreshState(input.outputDir,{signal:controller.signal}),/取消校验/);
  assert(loadState(input.outputDir).stages.inventory);
  const original=fs.createReadStream;
  t.mock.method(fs,'createReadStream',function(target,options){
    if (target===file) throw Object.assign(new Error('locked'),{code:'EACCES'});
    return original.call(this,target,options);
  });
  const saved=await refreshState(input.outputDir);
  assert(saved.sourceStatus.changes.some(change=>change.type==='unreadable'&&change.code==='EACCES'));
});

test('web sources retain their captured snapshot without making background network requests',async t=>{
  t.mock.method(globalThis,'fetch',()=>{throw new Error('unexpected network request');});
  const first=await captureSources(['https://example.com/course']);
  const second=await captureSources(['https://example.com/course']);
  assert.deepEqual(first.files,[{path:'https://example.com/course',remote:true}]);
  assert.deepEqual(sourceChanges(first,second),[]);
});
