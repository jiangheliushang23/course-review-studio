const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const AdmZip = require('adm-zip');
const { evidence, materialBatches, inventoryBatches, questionCoverage, normalizePaperHeading, ensurePaperIdentities, mergeInventory } = require('../src/core/evidence');
const { extractMaterials } = require('../src/core/extractor');
const profiles = require('../src/core/profiles');
const { renderReviewHtml } = require('../src/core/html');

function temp(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'review-regression-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  return dir;
}
test('slides follow presentation relationship order and exclude unused slides',async t=>{
  const file=path.join(temp(t),'课件.pptx');
  const zip=new AdmZip();
  const add=(name,body)=>zip.addFile(name,Buffer.from(body));
  add('ppt/presentation.xml','<p:presentation xmlns:p="urn:p" xmlns:r="urn:r"><p:sldIdLst><p:sldId id="20" r:id="r2"/><p:sldId id="30" r:id="r1"/></p:sldIdLst></p:presentation>');
  add('ppt/_rels/presentation.xml.rels','<Relationships xmlns="urn:rel"><Relationship Id="r1" Target="slides/slide1.xml"/><Relationship Id="r2" Target="/ppt/slides/slide2.xml"/></Relationships>');
  for (const i of [1,2,3]) add('ppt/slides/slide'+i+'.xml','<a:t>测试页'+i+'</a:t>');
  zip.writeZip(file);
  const result=await extractMaterials([file]);
  t.after(()=>fs.rmSync(result.tempRoot,{recursive:true,force:true}));
  const m=result.materials[0];
  assert.equal(m.pageCount,2);
  assert.match(m.pages[0],/测试页2/);
  assert.match(m.pages[1],/测试页1/);
});
test('verification is limited to the cited page and excludes OCR pages',()=>{
  const m={extension:'.pdf',pages:[{text:'带通信号'},{text:'信道容量'}],pageCount:2,ocrPages:[2]};
  assert.equal(evidence(m,'第 1 页','带通信号'),true);
  assert.equal(evidence(m,'第 1 页','信道容量'),false);
  assert.equal(evidence(m,'第 2 页','信道容量'),false);
  assert.equal(evidence(m,'第 20 页','信道容量'),false);
});
test('batching retains the end of a long document and all following files',()=>{
  const inputs=Array.from({length:9},(_,i)=>({id:'m'+i,relativePath:'讲义',text:'内容'.repeat(16000)+'末尾'+i}));
  const result=materialBatches(inputs);
  const combined=result.map(p=>p.text).join('');
  for (const m of inputs) assert(combined.includes(m.text.slice(-3)));
  assert(result.every(p=>p.text.length<=12500));
});

test('inventory batches keep exam papers together and cap question counts',()=>{
  const exam={id:'m0001',name:'历年试卷.docx',relativePath:'历年试卷.docx',categoryGuess:'exam',text:[
    '2024–2025 学年第 2 学期','一、选择题','1．第一道选择题，求信道容量。','2．第二道选择题，求编码效率。',
    '3．第三道选择题，判断信号带宽。','2023–2024 学年第 1 学期','一、简答题',
    '1．解释香农公式的适用条件。','2．说明信噪比的含义。',
  ].join('\n')};
  const batches=inventoryBatches([exam],500,2);
  assert.equal(batches.length,3);
  assert(batches.every(batch=>batch.text.length<=500));
  assert.match(batches[0].label,/2024–2025 学年第 2 学期.*2 题/);
  assert.match(batches[1].label,/2024–2025 学年第 2 学期.*1 题/);
  assert.match(batches[2].label,/2023–2024 学年第 1 学期.*2 题/);
  const all=batches.map(batch=>batch.text).join('\n');
  for(const question of ['第一道选择题','第二道选择题','第三道选择题','解释香农公式','信噪比的含义'])
    assert.equal(all.split(question).length-1,1,question);
});

test('exam index sections do not become extra paper batches',()=>{
  const exam={id:'m0001',relativePath:'考试题.txt',categoryGuess:'exam',text:[
    '2024–2025学年第 2 学期','一、简答题','1．解释香农公式。',
    '原图索引','2024–2025《通信原理》：IMG_001、IMG_002。',
  ].join('\n')};
  const batches=inventoryBatches([exam]);
  assert.equal(batches.length,1);
  assert.match(batches[0].label,/2024–2025学年第 2 学期/);
  assert.doesNotMatch(batches[0].text,/原图索引|IMG_001/);
});

test('oversized questions stay within the character cap and mark continuation batches',()=>{
  const homework={id:'m0001',relativePath:'长题.txt',categoryGuess:'homework',text:'作业一\n1. '+('题干'.repeat(400))};
  const batches=inventoryBatches([homework],500,15);
  assert(batches.length>1);
  assert(batches.every(batch=>batch.text.length<=500));
  assert.match(batches[0].label,/约 1 题/);
  assert(batches.slice(1).every(batch=>batch.label.endsWith('续段')));
});

test('inventory batches split homework by question count and retain generic batches',()=>{
  const input=[
    {id:'m0001',relativePath:'课件.txt',categoryGuess:'courseware',text:'课件片段'},
    {id:'m0002',relativePath:'作业.txt',categoryGuess:'homework',text:'作业一\n1. 题目甲\n2. 题目乙\n3. 题目丙'},
    {id:'m0003',relativePath:'答案.txt',categoryGuess:'answer',text:'答案片段'},
  ];
  const batches=inventoryBatches(input,1000,2);
  assert.deepEqual(batches.map(batch=>[...batch.ids]),[['m0001'],['m0002'],['m0002'],['m0003']]);
  assert.match(batches[1].label,/2 题/);
  assert.match(batches[2].label,/1 题/);
  assert(batches.every(batch=>batch.text.length<=1000));
});

test('normalizes equivalent paper headings into one identity',()=>{
  assert.equal(normalizePaperHeading('2024–2025 学年第 2 学期'),normalizePaperHeading('2024-2025学年第2学期'));
  const body=['一、选择题','1．求带宽为 3 kHz 的信道容量。','2．说明信噪比的含义。'].join('\n');
  const exam={id:'m0001',name:'试卷合集.txt',relativePath:'试卷合集.txt',categoryGuess:'exam',text:[
    '2024–2025 学年第 2 学期',body,'2024-2025学年第2学期',body,
  ].join('\n')};
  const batches=inventoryBatches([exam],2000,15);
  assert.equal(batches.length,2);
  assert.equal(new Set(batches.map(batch=>batch.paperIdentity)).size,1);
  assert.equal(new Set(batches.map(batch=>batch.paperIndex)).size,2);
});

test('same paper identity survives question batching and split files while different years stay separate',()=>{
  const long='条件'.repeat(600);
  const make=(id,title,body)=>({id,name:id+'.txt',relativePath:id+'.txt',categoryGuess:'exam',text:[title,'一、计算题','1．'+body].join('\n')});
  const first=make('m0001','2024–2025 学年第 2 学期',long);
  const same=make('m0002','2024-2025学年第2学期',long);
  const other=make('m0003','2023–2024 学年第 2 学期',long);
  const batches=inventoryBatches([first],500,15);
  assert(batches.length>1);
  assert.equal(new Set(batches.map(batch=>batch.paperIdentity)).size,1);
  const firstIdentity=inventoryBatches([first])[0].paperIdentity;
  const sameIdentity=inventoryBatches([same])[0].paperIdentity;
  const otherIdentity=inventoryBatches([other])[0].paperIdentity;
  assert.equal(firstIdentity,sameIdentity);
  assert.notEqual(firstIdentity,otherIdentity);
  const coverage=questionCoverage([
    {materialId:first.id,paperIdentity:firstIdentity,countable:true,evidenceType:'text'},
    {materialId:same.id,paperIdentity:sameIdentity,countable:true,evidenceType:'text'},
    {materialId:other.id,paperIdentity:otherIdentity,countable:true,evidenceType:'text'},
  ],[]);
  assert.equal(coverage.papers,2);
  assert.equal(coverage.weightedPapers,2);
});

test('missing paper headings fall back to material identity',()=>{
  const make=id=>({id,name:id+'.txt',relativePath:id+'.txt',categoryGuess:'exam',text:'一、计算题\n1．同一题干'});
  const batches=inventoryBatches([make('m0001'),make('m0002')]);
  assert.equal(batches.length,2);
  assert.notEqual(batches[0].paperIdentity,batches[1].paperIdentity);
  assert(batches.every(batch=>batch.paperIdentitySource==='material-fallback'));
});

test('legacy questions receive identities without re-running model extraction',()=>{
  const first=['2024–2025 学年第 2 学期','一、简答题','1．解释香农公式的适用条件。'].join('\n');
  const second=['2023–2024 学年第 2 学期','一、简答题','1．说明信噪比的含义。'].join('\n');
  const material={id:'m0001',relativePath:'历年题.txt',categoryGuess:'exam',text:first+'\n'+second};
  const state={materials:[material],questions:[
    {materialId:'m0001',category:'exam',questionLabel:'一.1',summary:'解释香农公式的适用条件',quote:'解释香农公式的适用条件。'},
    {materialId:'m0001',category:'exam',questionLabel:'一.1',summary:'说明信噪比的含义',quote:'说明信噪比的含义。'},
  ]};
  ensurePaperIdentities(state);
  assert.notEqual(state.questions[0].paperIdentity,state.questions[1].paperIdentity);
  assert.match(state.questions[0].paperHeading,/2024/);
  assert.match(state.questions[1].paperHeading,/2023/);
});

test('inventory batch identity is persisted on extracted questions',()=>{
  const material={id:'m0001',name:'历年题.txt',relativePath:'历年题.txt',extension:'.txt',categoryGuess:'exam',
    text:['2024–2025 学年第 2 学期','一、简答题','1．解释香农公式的适用条件。'].join('\n')};
  const batch=inventoryBatches([material])[0];
  const state={materials:[material],notes:[]};
  mergeInventory([{data:{questions:[{materialId:'m0001',category:'exam',questionLabel:'一.1',location:'正文',
    summary:'解释香农公式的适用条件。',quote:'解释香农公式的适用条件。',topicNames:['香农公式'],status:'已核实'}],
    topics:[{name:'香农公式'}],notes:[]},ids:batch.ids,paperIdentity:batch.paperIdentity,paperHeading:batch.paperHeading,
    paperIdentitySource:batch.paperIdentitySource,paperIdentityConfidence:batch.paperIdentityConfidence,paperIndex:batch.paperIndex}],state);
  assert.equal(state.questions.length,1);
  assert.equal(state.questions[0].paperIdentity,batch.paperIdentity);
  assert.equal(state.questions[0].paperIdentitySource,'heading');
});

test('moving a saved service to another origin requires a new key',async t=>{
  const root=temp(t);
  const app={getPath:()=>root};
  const mock={isAsyncEncryptionAvailable:async()=>true,encryptStringAsync:async()=>Buffer.from('cipher')};
  const p=await profiles.saveProfile(app,mock,{name:'test',baseUrl:'https://a.test/v1',apiKey:'fixture'});
  await assert.rejects(profiles.saveProfile(app,mock,{...p,baseUrl:'https://b.test/v1'}),/重新输入/);
  assert.equal(profiles.listProfiles(app)[0].baseUrl,p.baseUrl);
});
test('HTML output stays inside the directory and preserves previous files',t=>{
  const root=temp(t);
  const a=renderReviewHtml({topics:[]},root,'../x:demo.html');
  const b=renderReviewHtml({topics:[]},root,'../x:demo.html');
  assert.equal(path.dirname(a),root);
  assert.notEqual(a,b);
  assert(fs.existsSync(a)&&fs.existsSync(b));
});
