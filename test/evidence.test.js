const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const AdmZip = require('adm-zip');
const { evidence, materialBatches } = require('../src/core/evidence');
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
