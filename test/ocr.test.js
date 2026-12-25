const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { normalizeOcrPages, applyOcrPages } = require('../src/core/ocr');
const { citationEvidence, evidence, mergeInventory, questionWeight, questionCoverage, inventoryBatches } = require('../src/core/evidence');
const { saveProfile } = require('../src/core/profiles');
const { loadState, runStage } = require('../src/core/pipeline');
const { fingerprint } = require('../src/core/checkpoints');

const CLEAR = '1. 计算给定带宽为三千赫兹时的信道容量。';
const QUOTE = '给定带宽为三千赫兹时的信道容量';
const DAMAGED = '2. 分析图中调制信号的频谱。【待核实 图示缺失】';
const PIXEL = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/F2kAAAAASUVORK5CYII=','base64');

function material(text=CLEAR,quality='clear',issues=[]) {
  return {id:'m0001',relativePath:'往年题.pdf',extension:'.pdf',pageCount:1,categoryGuess:'exam',ocrPages:[1],text,
    pages:[{pageNumber:1,text,source:'ocr',ocrQuality:quality,ocrIssues:issues}]};
}

function question(overrides={}) {
  return {materialId:'m0001',category:'exam',questionLabel:'一.1',location:'第 1 页',summary:CLEAR,quote:QUOTE,
    status:'OCR 匹配',damageNote:'',topicNames:['信道容量'],...overrides};
}

function inventory(materials,questions) {
  const state={materials,notes:[]};
  mergeInventory([{ids:new Set(materials.map(m=>m.id)),data:{questions}}],state);
  return state;
}

test('OCR responses must cover each requested page exactly once with explicit quality records',()=>{
  const a={pageNumber:5,text:CLEAR,quality:'clear',issues:[]};
  const b={pageNumber:2,text:DAMAGED,quality:'partial',issues:[]};
  assert.deepEqual(normalizeOcrPages({pages:[a,b]},[2,5]).map(p=>[p.pageNumber,p.ocrQuality]),[[2,'partial'],[5,'clear']]);
  for (const pages of [[a],[a,a],[a,b,{...a,pageNumber:6}],[a,{...b,pageNumber:4}],
    [a,{...b,text:null}],[a,{...b,quality:'great'}],[a,{...b,issues:[null]}],[a,{pageNumber:2,text:CLEAR}]]) {
    assert.throws(()=>normalizeOcrPages({pages},[2,5]),/页码、文字或质量记录不完整/);
  }
  const old=normalizeOcrPages({pages:[{pageNumber:1,text:CLEAR}]},[1],true)[0];
  assert.equal(old.ocrQuality,'unassessed');
  assert.throws(()=>normalizeOcrPages({pages:[{pageNumber:1,text:CLEAR}]},[1]),/质量记录不完整/);
});

test('OCR updates preserve native pages and restore original page order without duplicate transcription',()=>{
  const m={extension:'.pdf',pageCount:3,pages:[{pageNumber:1,text:'第一页普通文字'},
    {pageNumber:2,text:'2'},{pageNumber:3,text:'第三页普通文字'}],ocrPages:[2]};
  const pages=normalizeOcrPages({pages:[{pageNumber:2,text:CLEAR,quality:'clear',issues:[]}]},[2]);
  applyOcrPages(m,pages);
  applyOcrPages(m,pages);
  assert.equal(m.pages[1].nativeText,'2');
  assert.equal(m.pages[1].text,CLEAR);
  assert(m.text.indexOf('第一页普通文字')<m.text.indexOf(CLEAR));
  assert(m.text.indexOf(CLEAR)<m.text.indexOf('第三页普通文字'));
  assert.equal(m.text.split(CLEAR).length-1,1);
  assert.equal(citationEvidence(m,'第 2 页',QUOTE).type,'ocr');
  assert.equal(citationEvidence(m,'第 1 页','普通文字').matched,true);
  assert.equal(citationEvidence(m,'第 1 页',QUOTE).matched,false);
});

test('clear OCR questions contribute half weight without acquiring native-text verification',()=>{
  const m=material();
  assert.equal(evidence(m,'第 1 页',QUOTE),false);
  assert.deepEqual(citationEvidence(m,'第 1 页',QUOTE),{matched:true,type:'ocr',reason:'',anchor:0});
  const q=inventory([m],[question({status:'已核实',scoreWeight:100})]).questions[0];
  assert.equal(q.countable,true);
  assert.equal(q.evidenceType,'ocr');
  assert.equal(q.status,'OCR 匹配');
  assert.equal(q.scoreWeight,0.5);
  assert.equal(questionWeight(q),0.5);
  assert.equal(questionWeight({...q,countable:false,scoreWeight:100}),0);
});

test('OCR with unreadable, global-risk, legacy or unlocated partial quality remains uncounted',()=>{
  for (const m of [material(CLEAR,'unreadable'),material(CLEAR,'unassessed'),material(CLEAR,'clear',['整页倾斜，公式不可确认']),
    material(CLEAR,'partial'),{...material(),duplicateOf:'m0002'}]) {
    assert.equal(citationEvidence(m,'第 1 页',QUOTE).matched,false);
  }
  const image={...material(),extension:'.png',pages:[],text:CLEAR};
  assert.equal(citationEvidence(image,'第 1 页',QUOTE).matched,false);
  assert.equal(citationEvidence(material(),'位置未知',QUOTE).matched,false);
  assert.equal(citationEvidence(material(),'第 2 页',QUOTE).matched,false);
  assert.equal(citationEvidence(material(),'第 1-2 页',QUOTE).matched,false);
  assert.equal(citationEvidence(material(),'第 1 页至第 2 页',QUOTE).matched,false);
  assert.match(citationEvidence(material(),'第 1 页',QUOTE,'一.2').reason,/题号不一致/);
  assert.equal(citationEvidence(material(),'第 1 页','信道容量').matched,false);
  const repeated=material(CLEAR+'\n2. '+QUOTE);
  assert.match(citationEvidence(repeated,'第 1 页',QUOTE).reason,/重复/);
});

test('a damaged OCR question cannot count through a clean quote while clear neighbours can count',()=>{
  const text=[CLEAR,DAMAGED,'3. 解释理想低通信号的抽样条件。'].join('\n');
  const m=material(text,'partial');
  const result=inventory([m],[question(),question({questionLabel:'一.2',summary:'分析图中调制信号的频谱。',quote:'分析图中调制信号的频谱'}),
    question({questionLabel:'一.3',summary:'解释理想低通信号的抽样条件。',quote:'解释理想低通信号的抽样条件'})]);
  assert.deepEqual(result.questions.map(q=>q.countable),[true,false,true]);
  assert.match(result.questions[1].exclusionReason,/同题或共享题干/);
  const damagedSummary=inventory([material()],[question({summary:CLEAR+'【待核实 参数缺损】'})]).questions[0];
  assert.equal(damagedSummary.countable,false);
});

test('OCR uncertainty in a shared parent stem excludes its subquestions',()=>{
  const text=['1. 已知信号参数为【待核实】。','(1) 计算带限信号的最高传输速率。','(2) 分析该信号的功率谱密度。'].join('\n');
  const m=material(text,'partial');
  assert.equal(citationEvidence(m,'第 1 页','计算带限信号的最高传输速率').matched,false);
  assert.equal(citationEvidence(m,'第 1 页','分析该信号的功率谱密度').matched,false);
});

test('OCR risk in a major-question stem stays within that section',()=>{
  const text=['一、计算题。已知参数【待核实】。','1. 求数字通信系统的最高传输速率。',
    '二、简答题。','1. 解释抽样定理的适用条件。','2. 填写公式中的 □ 和 ______。'].join('\n');
  const m=material(text,'partial');
  assert.equal(citationEvidence(m,'第 1 页','求数字通信系统的最高传输速率').matched,false);
  assert.equal(citationEvidence(m,'第 1 页','解释抽样定理的适用条件').matched,true);
  assert.equal(citationEvidence(m,'第 1 页','填写公式中的 □ 和 ______').matched,true);
});

test('duplicate question candidates count once and a supported candidate can replace an invalid citation',()=>{
  const result=inventory([material()],[question({quote:'不存在的引文',topicNames:['无效标签']}),question(),question()]);
  assert.equal(result.questions.length,1);
  assert.equal(result.questions[0].countable,true);
  assert.deepEqual(result.questions[0].topicNames,['信道容量']);
});

test('OCR aliases for the same numbered question cannot inflate topic coverage',()=>{
  const result=inventory([material()],[question(),question({questionLabel:'1',quote:'计算给定带宽为三千赫兹时'}),
    question({questionLabel:'第一大题.1',summary:'重复识别的同一道题'})]);
  assert.equal(result.questions.length,1);
  assert.equal(questionCoverage(result.questions,[]).weightedExam,0.5);
});

test('questions with repeated local numbers in different sections remain distinct',()=>{
  const m=material(['一、计算题',CLEAR,'二、简答题','1. 解释抽样定理的适用条件。'].join('\n'));
  const result=inventory([m],[question(),question({summary:'解释抽样定理的适用条件。',quote:'解释抽样定理的适用条件'})]);
  assert.equal(result.questions.length,2);
  assert(result.questions.every(q=>q.countable));
  assert.notEqual(result.questions[0].id,result.questions[1].id);
});

test('coverage discounts OCR papers and question counts and takes the highest weight per paper',()=>{
  const ocr={countable:true,evidenceType:'ocr',materialId:'paper1'};
  const native={countable:true,evidenceType:'text',materialId:'paper1'};
  assert.deepEqual(questionCoverage([ocr,{...ocr}, {...ocr,materialId:'paper2'},{...ocr,countable:false}], [ocr]),{
    papers:2,exam:3,homework:1,weightedPapers:1,weightedExam:1.5,weightedHomework:0.5,ocrExam:3,ocrHomework:1,
  });
  assert.equal(questionCoverage([ocr,native],[]).weightedPapers,1);
  assert.equal(questionWeight({countable:true}),1,'Existing native-text questions retain full weight.');
});

test('OCR question batches retain the actual page marker after splitting by question count',()=>{
  const m={...material(['【OCR 第 2 页】',CLEAR,'2. 解释编码效率的实际含义。','3. 判断信号的有效带宽。'].join('\n')),
    relativePath:'往年题.pdf'};
  const batches=inventoryBatches([m],1000,1);
  assert.equal(batches.length,3);
  assert(batches.every(batch=>batch.text.includes('【OCR 第 2 页】')));
});

test('oversized OCR continuations retain their source page and respect the packet length limit',()=>{
  const m={...material('【OCR 第 3 页】\n1. '+('长题条件'.repeat(1000))),relativePath:'往年题.pdf'};
  const batches=inventoryBatches([m],500,15);
  assert(batches.length>2);
  assert(batches.every(batch=>batch.text.includes('【OCR 第 3 页】') && batch.text.length<=500));
  assert(batches.slice(1).every(batch=>batch.label.includes('续段')));
});

async function projectFixture(t,files={'往年题扫描.png':PIXEL}) {
  const root=fs.mkdtempDisposableSync(path.join(os.tmpdir(),'crs-ocr-'));
  t.after(()=>root.remove());
  const source=path.join(root.path,'input'),outputDir=path.join(root.path,'output');
  fs.mkdirSync(source);
  for (const [name,body] of Object.entries(files)) fs.writeFileSync(path.join(source,name),body);
  const app={getPath:()=>path.join(root.path,'settings')};
  const profile=await saveProfile(app,null,{name:'OCR 测试',baseUrl:'http://127.0.0.1:18765/v1',stream:false,models:['vision-test']});
  return {input:{app,sourcePaths:[source],outputDir,categories:{},defaultSelection:{profileId:profile.id,model:'vision-test'}}};
}

function mockCompletion(t,respond) {
  const requests=[];
  t.mock.method(globalThis,'fetch',async(url,options)=>{
    assert.equal(url,'http://127.0.0.1:18765/v1/chat/completions');
    const request=JSON.parse(options.body),body=request.messages[1].content;
    requests.push(body);
    const data=respond(body,requests.length);
    if (data instanceof Response) return data;
    return Response.json({choices:[{message:{content:JSON.stringify(data)}}]});
  });
  return requests;
}

test('scanned exams and homework affect the completed ranking while damaged questions stay excluded',async t=>{
  const nativeText='1. 解释奈奎斯特抽样定理的适用条件。';
  const hwText='1. 计算理想信道可传输速率。';
  const {input}=await projectFixture(t,{'往年题扫描.png':PIXEL,'作业扫描.png':Buffer.concat([PIXEL,Buffer.from('homework')]),
    '往年题文字.md':nativeText});
  const requests=mockCompletion(t,body=>{
    if (Array.isArray(body)) return {pages:[{pageNumber:1,text:body[0].text.includes('作业扫描.png')?hwText:CLEAR+'\n'+DAMAGED,
      quality:body[0].text.includes('作业扫描.png')?'clear':'partial',issues:[]}]};
    if (body.startsWith('逐题提取')) {
      const questions=[];
      for (const [,materialId,name,category] of body.matchAll(/【资料 (m\d+)】\n([^\n]*)\n类别 (exam|homework)/g)) {
        if (name.includes('往年题扫描')) questions.push(question({materialId}),question({materialId,questionLabel:'一.2',
          summary:'分析图中调制信号的频谱。',quote:'分析图中调制信号的频谱',topicNames:['缺损考点']}));
        else questions.push(question({materialId,category,status:name.includes('扫描')?'OCR 匹配':'已核实',
          summary:category==='homework'?hwText:nativeText,quote:category==='homework'?'计算理想信道可传输速率':'解释奈奎斯特抽样定理的适用条件',
          topicNames:[category==='homework'?'信道容量':'文字考点']}));
      }
      return {questions,topics:[],notes:[]};
    }
    if (body.startsWith('逐页查找')) return {topics:[]};
    assert(body.startsWith('为每个考点'));
    const topics=JSON.parse(body.slice(body.lastIndexOf('\n\n')+2));
    return {routes:Object.fromEntries(topics.map(topic=>[topic.id,{answer:'依据已知条件求解。',prerequisite:false,complex:false}]))};
  });
  for (const stage of ['inventory','crosswalk','practice','html']) await runStage(input,stage);
  const result=loadState(input.outputDir);
  const topics=new Map(result.topics.map(topic=>[topic.name,topic]));
  assert.equal(topics.get('信道容量').score,3.5);
  assert.equal(topics.get('文字考点').score,6);
  assert.equal(topics.get('缺损考点').score,0);
  assert(topics.get('信道容量').priorityRank<topics.get('缺损考点').priorityRank);
  assert.equal(result.questions.filter(q=>q.countable && q.evidenceType==='ocr').length,2);
  assert.equal(requests.filter(Array.isArray).length,2);
  const html=fs.readFileSync(result.outputPath,'utf8');
  assert.match(html,/OCR 计分题/);
  assert.match(html,/OCR 引文匹配 · 半权计分/);
  assert.match(html,/计分权重 0\.5/);
  assert.match(html,/同题或共享题干含无法辨认内容/);
  assert.match(html,/引文　/);
});

test('OCR structure failures are retryable and a saved successful scan is reused after an extraction failure',async t=>{
  const {input}=await projectFixture(t);
  let failScan=true,failExtraction=true;
  const requests=mockCompletion(t,body=>{
    if (Array.isArray(body)) {
      if (failScan) {failScan=false;return {pages:[{pageNumber:2,text:CLEAR,quality:'clear',issues:[]}]};}
      return {pages:[{pageNumber:1,text:CLEAR,quality:'clear',issues:[]}]};
    }
    if (failExtraction) {failExtraction=false;return Response.json({}, {status:524});}
    return {questions:[question()],topics:[]};
  });
  await assert.rejects(runStage(input,'inventory'),/页码、文字或质量记录不完整/);
  assert.equal(Object.keys(loadState(input.outputDir).checkpoints.inventory.completed).length,0);
  await assert.rejects(runStage(input,'inventory'),/HTTP 524/);
  assert.equal(Object.keys(loadState(input.outputDir).checkpoints.inventory.completed).length,1);
  const result=await runStage(input,'inventory');
  assert.equal(result.questions[0].countable,true);
  assert.equal(requests.filter(Array.isArray).length,2);
  assert.equal(result.materials[0].text.split(CLEAR).length-1,1);
});

for (const revision of [1,2]) test('legacy inventory revision '+revision+' keeps OCR progress without silently upgrading its quality',async t=>{
  const {input}=await projectFixture(t);
  mockCompletion(t,body=>Array.isArray(body)?{pages:[{pageNumber:1,text:CLEAR,quality:'clear',issues:[]}]}:Response.json({}, {status:524}));
  await assert.rejects(runStage(input,'inventory'),/HTTP 524/);
  const state=loadState(input.outputDir);
  const source={courseName:state.courseName,categories:state.categories,materials:state.materials.map(m=>({id:m.id,path:m.path,
    sha256:m.sha256,categoryGuess:m.categoryGuess,pageCount:m.pageCount,unit:m.unit,duplicateOf:m.duplicateOf}))};
  state.checkpoints.inventory.fingerprint=fingerprint({schema:1,promptRevision:revision,stageId:'inventory',source,
    service:{...input.defaultSelection,baseUrl:'http://127.0.0.1:18765/v1',effort:'default',stream:false,thinkingFormat:'auto',parameters:{}}});
  state.checkpoints.inventory.completed['ocr:m0001:1'].data={pages:[{pageNumber:1,text:CLEAR}]};
  fs.writeFileSync(path.join(input.outputDir,'.course-review-studio.json'),JSON.stringify(state));
  t.mock.restoreAll();
  const requests=mockCompletion(t,body=>{
    assert.equal(Array.isArray(body),false,'Saved legacy OCR must not be sent again.');
    return {questions:[question()],topics:[]};
  });
  const events=[];
  const result=await runStage(input,'inventory',event=>events.push(event));
  assert.equal(requests.length,1);
  assert.equal(result.questions[0].countable,false);
  assert.match(result.questions[0].exclusionReason,/质量记录/);
  assert.match(result.notes.join(' '),/旧 OCR/);
  assert(events.some(event=>event.message?.includes('逐题识别规则已更新')));
});
