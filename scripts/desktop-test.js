const { _electron,chromium }=require('playwright-core');
const fs=require('node:fs');
const path=require('node:path');
const http=require('node:http');
const assert=require('node:assert/strict');
const {pathToFileURL}=require('node:url');
const {randomUUID}=require('node:crypto');
const {inventoryBatches}=require('../src/core/evidence');

const fixture=fs.mkdtempSync(path.join(require('os').tmpdir(),'crs-ui-'));
const data=path.join(fixture,'sandbox');
const materialDir=path.join(fixture,'通信原理');
const output=path.join(materialDir,'output');
const qa=path.resolve('qa');
fs.mkdirSync(qa,{recursive:true});
fs.mkdirSync(materialDir,{recursive:true});
const secret=randomUUID();
const requests=[];
let inventoryModelRequests=0;
let failSecondInventoryRequest=true;
let failedInventoryText='';
const exam='求带宽为 3 kHz 的信道容量';
const homework='计算理想信道可传输速率';
const updatedHomework='分析理想信道可传输速率';
const mapping='香农公式给出了信道容量上界';
const vision='这是扫描得到的课件';
const scannedExam='计算扫描试卷给定条件下的信道容量';
const server=http.createServer(async(req,res)=>{
  const reply=payload=>{res.setHeader('Content-Type','application/json');res.end(JSON.stringify(payload));};
  if(req.headers.authorization!=='Bearer '+secret){res.statusCode=401;return reply({});}
  if(req.url==='/v1/models')return reply({data:[
    {id:'gpt-5.4'}, {id:'deepseek-v4-pro',effort:{supported_levels:['high','max']}},
    {id:'planner'}, {id:'alias',reasoning:{supported_efforts:['low','high']}}
  ]});
  if(!['/v1/chat/completions','/second/chat/completions'].includes(req.url)){res.statusCode=404;return reply({});}
  let raw='';
  for await(const chunk of req)raw+=chunk;
  const {model,messages,reasoning_effort,thinking,stream}=JSON.parse(raw);
  const body=messages[1].content;
  const text=Array.isArray(body)?body[0].text:body;
  requests.push({model,text,thinking,effort:reasoning_effort,stream,images:Array.isArray(body)?body.length-1:0,url:req.url});
  if(model==='gpt-5.4'&&!Array.isArray(body)){
    inventoryModelRequests++;
    if(failSecondInventoryRequest&&inventoryModelRequests===2){
      failSecondInventoryRequest=false;
      failedInventoryText=text;
      res.statusCode=524;
      return reply({error:{message:'simulated upstream timeout'}});
    }
  }
  const id='t001';
  const name='信道容量';
  const topic={name,masteryTarget:'根据带宽与信噪比计算容量'};
  let result;
  if(Array.isArray(body))result={pages:text.match(/第 ([\d、]+) 页$/)[1].split('、').map(number=>({pageNumber:Number(number),
    text:text.includes('往年题扫描.png')?'1. '+scannedExam:vision,quality:'clear',issues:[]}))};
  else if(model==='gpt-5.4'){
    const questions=[];
    for(const [_,materialId,fileName,category] of text.matchAll(/【资料 (m\d+)】\n([^\n]*)\n类别 (exam|homework)/g)){
      const ocr=fileName.includes('往年题扫描.png');
      const quote=ocr?scannedExam:category==='exam'?exam:text.includes(updatedHomework)?updatedHomework:homework;
      const q={materialId,category,questionLabel:'一.1',summary:quote,location:'第 1 页',topicNames:[name],quote,status:ocr?'OCR 匹配':'已核实'};
      questions.push(q,q);
    }
    result={questions,topics:[topic]};
  }else if(model==='deepseek-v4-pro'){
    const locations=[];
    for(const [_,materialId,body] of text.matchAll(/【资料 (m\d+)】([\s\S]*?)(?=【资料 |$)/g)){
      if(body.includes(mapping))locations.push({materialId,location:'第一章',quote:mapping});
      if(body.includes(vision))locations.push({materialId,location:'第 1 页',quote:vision});
    }
    result={topics:[{id,...topic,locations}]};
  }else{
    result={routes:{t001:{read:'先看带宽定义',basic:'作业一.1',integrated:'真题一.1',selfCheck:'信噪比采用什么单位？',answer:'代入 $C=B\\log_2(1+S/N)$，检查带宽单位。',pitfall:'先把 dB 转为线性值。',reason:'需要综合运用多个条件。'}}};
  }
  const usage=model==='deepseek-v4-pro'?{total_tokens:50,prompt_tokens:40,prompt_cache_hit_tokens:10,prompt_cache_miss_tokens:30}:{total_tokens:50};
  const completion={choices:[{message:{content:JSON.stringify(result)}}],usage};
  if(stream){
    res.setHeader('Content-Type','text/event-stream');
    const content=completion.choices[0].message.content;
    const split=Math.ceil(content.length/2);
    res.write('data: '+JSON.stringify({choices:[{delta:{role:'assistant'}}]})+'\n\n');
    res.write('data: '+JSON.stringify({choices:[{delta:{content:content.slice(0,split)}}]})+'\n\n');
    res.write('data: '+JSON.stringify({choices:[{delta:{content:content.slice(split)},finish_reason:'stop'}]})+'\n\n');
    res.write('data: '+JSON.stringify({choices:[],usage})+'\n\n');
    res.end('data: [DONE]\n\n');
  }else reply(completion);
});
const launch=async()=>{
  const exe=process.argv[2];
  const args=['--user-data-dir='+data,'--disable-gpu'];
  if(!exe)args.push('.');
  const app=await _electron.launch({executablePath:exe?path.resolve(exe):require('electron'),args,timeout:18000});
  const win=await app.firstWindow({timeout:12000});
  win.setDefaultTimeout(8000);
  win.on('pageerror',e=>console.error(e.message));
  win.on('console',message=>{if(message.type()==='error')console.error('renderer:',message.text());});
  await win.waitForSelector('body[data-ready=true]').catch(async(e)=>{
    console.error('renderer document:',await win.evaluate(()=>document.documentElement?.outerHTML||'no document').catch(error=>'unavailable: '+error.message));
    throw e;
  });
  const appInfo=await win.evaluate(()=>window.courseReview.appInfo());
  assert.equal(appInfo.userData,data);
  assert.equal(appInfo.version,require('../package.json').version);
  return {app,win};
};
const closeAndWait=async app=>{
  const processHandle=app.process();
  const exit=processHandle.exitCode!==null?Promise.resolve():new Promise(resolve=>processHandle.once('exit',resolve));
  await app.close();
  await Promise.race([exit,new Promise((_,reject)=>setTimeout(()=>reject(new Error('Electron 进程未在 5 秒内退出，避免复用仍占用的测试用户目录。')),5000))]);
};

async function main(){
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const url='http://127.0.0.1:'+server.address().port;
  let browser;
  let {app,win}=await launch();
  try{
    assert.match(await win.innerText('#storageStatus'),/已启用/);
    await win.screenshot({path:path.join(qa,'studio.png')});
    const put=(file,body)=>fs.writeFileSync(path.join(materialDir,file),body);
    put('作业.md',homework);
    put('往年题1.md',exam);
    put('往年题2.md','2025 '+exam);
    put('往年题3.md',exam);
    put('老师课件.md','课件内容'.repeat(7300)+mapping);
    const pdf=await app.evaluate(async({BrowserWindow})=>{
      const w=new BrowserWindow({show:false});
      await w.loadURL('data:text/html,'+encodeURIComponent('<h1>scan 1</h1><div style="break-before:page">'+
        'The second page contains readable native PDF text and should preserve its original page number.</div>'+
        '<h1 style="break-before:page">scan 3</h1>'));
      const pdf=await w.webContents.printToPDF({});
      w.destroy();
      return pdf.toString('base64');
    });
    put('课件扫描.pdf',Buffer.from(pdf,'base64'));
    put('往年题扫描.png',Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/F2kAAAAASUVORK5CYII=','base64'));
    const profile=async(name,prefix)=>{
      await win.fill('#profileName',name);await win.fill('#baseUrl',url+prefix);await win.fill('#apiKey',secret);
    };
    await profile('模拟服务','/v1');
    await win.click('#fetchModelsBtn');
    await win.waitForSelector('#defaultModel option:nth-child(4)',{state:'attached'});
    await win.click('#newProfileBtn');
    assert(await win.isChecked('#streamEnabled'));
    await profile('第二服务','/second');
    await win.uncheck('#streamEnabled');
    await win.selectOption('#thinkingFormat','effort');
    await win.fill('#manualModel','plan-custom');
    await win.click('#addModelBtn');
    await win.waitForSelector('#defaultModel option:nth-child(6)',{state:'attached'});
    await win.selectOption('#defaultModel',{label:'模拟服务 / planner'});
    assert(await win.isDisabled('#defaultEffort'));
    await win.selectOption('#defaultModel',{label:'模拟服务 / alias'});
    assert.deepEqual(await win.locator('#defaultEffort option').evaluateAll(nodes=>nodes.map(n=>n.value)),['default','low','high']);
    await win.selectOption('#defaultModel',{label:'模拟服务 / gpt-5.4'});
    await win.selectOption('#defaultEffort','medium');
    assert.match(await win.locator('[data-effort=inventory] option:checked').textContent(),/中/);
    await win.selectOption('[data-effort=inventory]','low');
    await win.selectOption('[data-effort=crosswalk]','xhigh');
    await win.selectOption('[data-stage=crosswalk]',{label:'模拟服务 / deepseek-v4-pro'});
    await win.selectOption('[data-stage=practice]',{label:'第二服务 / plan-custom'});
    assert.equal(await win.inputValue('[data-effort=crosswalk]'),'default');
    assert.deepEqual(await win.locator('[data-effort=crosswalk] option').evaluateAll(nodes=>nodes.map(n=>n.value)),['default','none','high','max']);
    await win.selectOption('[data-effort=crosswalk]','max');
    await win.selectOption('[data-effort=practice]','high');
    await win.setViewportSize({width:940,height:640});
    assert(await win.evaluate(()=>[...document.querySelectorAll('.step,.workspace,aside')].every(e=>e.scrollWidth<=e.clientWidth+1)));
    assert(await win.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    await win.screenshot({path:path.join(qa,'thinking-small.png'),scale:'css'});
    await win.setViewportSize({width:1250,height:850});
    assert(!fs.readFileSync(path.join(data,'profiles.json'),'utf8').includes(secret));
    await app.evaluate(({dialog},dir)=>{dialog.showOpenDialog=async()=>({canceled:false,filePaths:[dir]});},materialDir);
    await win.click('#pickFolderBtn');
    await win.waitForSelector('.item');
    await win.selectOption('#profileSelect',{label:'模拟服务'});
    await win.screenshot({path:path.join(qa,'thinking.png'),scale:'css'});
    await win.selectOption('#profileSelect',{label:'第二服务'});
    await win.click('#runAllBtn');
    await win.waitForFunction(()=>document.querySelector('#summary').classList.contains('error'),null,{timeout:25000});
    console.log(await win.innerText('#log'));
    const project=()=>JSON.parse(fs.readFileSync(path.join(output,'.course-review-studio.json')));
    const interrupted=project();
    const inventoryCheckpoint=interrupted.checkpoints.inventory;
    assert(inventoryCheckpoint);
    const expectedOcrTasks=interrupted.materials.filter(material=>!material.duplicateOf)
      .reduce((total,material)=>total+Math.ceil((material.ocrPages||[]).length/3),0);
    assert.equal(Object.keys(inventoryCheckpoint.completed).length,expectedOcrTasks+1);
    const expectedInventoryRequests=expectedOcrTasks+inventoryBatches(interrupted.materials).length;
    assert.equal(inventoryCheckpoint.total,expectedInventoryRequests);
    assert.match(inventoryCheckpoint.pending.failure,/结果未知/);
    assert.equal(interrupted.stages.inventory,undefined);
    assert.equal(interrupted.usage.filter(item=>item.stage==='inventory').length,expectedOcrTasks+1);
    assert.equal(requests.filter(r=>r.model==='gpt-5.4'&&!r.images).length,2);
    const firstInventoryText=requests.find(r=>r.model==='gpt-5.4'&&!r.images).text;
    assert.notEqual(firstInventoryText,failedInventoryText);
    assert(!JSON.stringify(interrupted).includes(secret));
    await closeAndWait(app);
    ({app,win}=await launch());
    assert.match(await win.inputValue('#defaultModel'),/gpt-5.4/);
    assert.match(await win.inputValue('[data-stage=practice]'),/plan-custom/);
    await app.evaluate(({dialog},dir)=>{dialog.showOpenDialog=async()=>({canceled:false,filePaths:[dir]});},output);
    await win.click('#restoreBtn');
    await win.waitForFunction(()=>document.querySelector('#status-inventory').textContent.includes('结果未知'));
    assert.match(await win.locator('[data-id=inventory]').textContent(),/续跑/);
    let warningText='';
    const confirmation=new Promise((resolve,reject)=>win.once('dialog',async dialog=>{
      try{
        warningText=dialog.message();
        assert.match(warningText,/可能再次计费/);
        await dialog.accept();
        resolve();
      }catch(error){reject(error);}
    }));
    await win.click('.mode-button[data-mode=all]');
    await win.click('#runAllBtn');
    await confirmation;
    await win.waitForSelector('#openOutputBtn:enabled',{timeout:25000});
    assert.equal(await win.locator('#status-inventory').textContent(),'已完成');
    assert.equal(await win.locator('#status-crosswalk').textContent(),'已完成');
    assert.equal(await win.locator('#status-practice').textContent(),'已完成');
    assert.equal(requests.filter(r=>r.model==='gpt-5.4'&&!r.images&&r.text===firstInventoryText).length,1);
    assert.equal(requests.filter(r=>r.model==='gpt-5.4'&&!r.images&&r.text===failedInventoryText).length,2);
    const result=project();
    assert.equal(result.questions.length,4);
    assert.equal(result.questions.filter(q=>q.countable&&q.evidenceType==='ocr').length,1);
    const mixedPdf=result.materials.find(material=>material.name==='课件扫描.pdf');
    assert.equal(mixedPdf.pageCount,3);
    assert.deepEqual(mixedPdf.ocrPages,[1,3]);
    assert.deepEqual(mixedPdf.pages.map(page=>page.source||'text'),['ocr','text','ocr']);
    assert.match(mixedPdf.pages[1].text,/second page contains readable native PDF text/);
    assert.deepEqual(result.checkpoints,{});
    assert.equal(result.usage.filter(item=>item.stage==='inventory').length,expectedInventoryRequests);
    const mappedRequests=requests.filter(r=>r.model==='deepseek-v4-pro').length;
    assert.deepEqual(result.stages.crosswalk.cacheUsage,{reportedRequests:mappedRequests,unreportedRequests:0,
      inputTokens:40*mappedRequests,cacheHitTokens:10*mappedRequests});
    const log=await win.innerText('#log');
    assert.match(log,/断点已保存 \d+ \/ \d+ · 输入缓存命中 25\.0% · 10 \/ 40 token/);
    assert.match(log,/已完成考点与课件映射 · 阶段汇总 · 输入缓存命中 25\.0%/);
    assert.match(log,/已完成扫描识别与逐题提取 · 阶段汇总 · 输入缓存未上报（\d+ 个请求）/);
    assert.deepEqual(result.topics[0].coverage,{exam:3,homework:1,papers:3,weightedExam:2.5,weightedHomework:1,
      weightedPapers:2.5,ocrExam:1,ocrHomework:0});
    assert(requests.some(r=>r.model==='gpt-5.4'&&r.images));
    assert(requests.some(r=>r.model==='deepseek-v4-pro'&&r.text.includes(vision)));
    assert(requests.some(r=>r.model==='deepseek-v4-pro'&&r.text.includes(mapping)));
    assert(requests.some(r=>r.model==='plan-custom'&&r.url.startsWith('/second')));
    assert(requests.filter(r=>r.model==='gpt-5.4').every(r=>r.effort==='low'&&!r.thinking));
    assert(requests.filter(r=>r.model==='deepseek-v4-pro').every(r=>r.effort==='max'&&r.thinking?.type==='enabled'));
    assert(requests.filter(r=>r.model==='plan-custom').every(r=>r.effort==='high'));
    assert(requests.filter(r=>r.url==='/v1/chat/completions').every(r=>r.stream===true));
    assert(requests.filter(r=>r.url==='/second/chat/completions').every(r=>r.stream===false));
    assert.equal(result.stages.crosswalk.model.effort,'max');
    assert.equal(result.modelSelections.defaultEffort,'medium');
    assert(!JSON.stringify(result).includes(secret));
    assert(!fs.readFileSync(result.outputPath,'utf8').includes(secret));
    await win.screenshot({path:path.join(qa,'complete.png')});
    await closeAndWait(app);
    ({app,win}=await launch());
    assert.match(await win.inputValue('#defaultModel'),/gpt-5.4/);
    assert.match(await win.inputValue('[data-stage=practice]'),/plan-custom/);
    assert.equal(await win.isChecked('#streamEnabled'),false);
    await app.evaluate(({dialog},dir)=>{dialog.showOpenDialog=async()=>({canceled:false,filePaths:[dir]});},output);
    assert.equal(await win.inputValue('#defaultEffort'),'medium');
    assert.equal(await win.inputValue('[data-effort=inventory]'),'low');
    assert.equal(await win.inputValue('[data-effort=practice]'),'high');
    await win.selectOption('[data-effort=crosswalk]','none');
    await win.click('#restoreBtn');
    await win.waitForSelector('#openOutputBtn:enabled');
    assert.equal(await win.inputValue('[data-effort=crosswalk]'),'max');
    await win.click('[data-id=crosswalk]');
    await win.waitForFunction(()=>document.querySelector('#summary').textContent.includes('阶段完成'));
    assert(!project().stages.practice && !project().outputPath && await win.isDisabled('#openOutputBtn'));
    await win.click('#runAllBtn');
    await win.waitForSelector('[data-id=html]:enabled');
    await win.click('#runAllBtn');
    await win.waitForSelector('#openOutputBtn:enabled');
    assert.notEqual(result.outputPath,project().outputPath);
    await app.evaluate(({shell})=>{shell.openPath=async()=>'';});
    assert(await win.isEnabled('#exportTabletBtn'));
    await win.click('#exportTabletBtn');
    await win.waitForFunction(()=>document.querySelector('#summary').textContent.includes('平板离线版已生成'));
    const tabletPath=fs.readdirSync(output).filter(name=>name.endsWith('平板离线版.html')).map(name=>path.join(output,name)).at(-1);
    assert(tabletPath&&fs.existsSync(tabletPath));
    const tabletHtml=fs.readFileSync(tabletPath,'utf8');
    assert(!tabletHtml.includes(materialDir));
    assert(!/href=["'](?:file:|https?:|\.\.\/)/i.test(tabletHtml));
    assert.match(tabletHtml,/data-embedded-source="m\d+"/);
    assert.match(tabletHtml,/data-page="1"/);

    browser=await chromium.launch({channel:'msedge',headless:true});
    for (const [width,height] of [[1440,900],[390,844]]){
      const page=await browser.newPage({viewport:{width,height},offline:true});
      await page.goto(pathToFileURL(result.outputPath).href);
      await page.waitForSelector('#crosswalk');
      assert.match(await page.locator('#ledger').innerText(),/OCR 引文匹配 · 半权计分/);
      const checks=await page.evaluate(()=>({
        width:innerWidth,overflow:document.documentElement.scrollWidth>innerWidth,
        anchors:[...document.querySelectorAll('a[href^="#"]')].filter(a=>!document.getElementById(a.hash.slice(1))).length,
        collapsed:!document.querySelector('details').open,formula:!!document.querySelector('math'),
        jump:!!document.querySelector('a[href$="#page=1"]')
      }));
      console.log(checks);
      assert.deepEqual(checks,{width,overflow:false,anchors:0,collapsed:true,formula:true,jump:true});
      await page.screenshot({path:path.join(qa,'guide-'+width+'.png'),fullPage:true});
      await page.fill('#search','不存在');
      assert.equal(await page.locator('#crosswalk tbody tr:visible').count(),0);
      await page.fill('#search','信道');
      await page.selectOption('#level','补充');
      assert.equal(await page.locator('#crosswalk tbody tr:visible').count(),0);
      await page.selectOption('#level','优先');
      assert.equal(await page.locator('#crosswalk tbody tr:visible').count(),1);
      await page.click('summary');
      assert(await page.locator('details').evaluate(d=>d.open));
      await page.close();
    }
    const stateOnDisk=project();
    const textMaterial=stateOnDisk.materials.find(material=>path.basename(material.path)==='作业.md');
    assert(textMaterial);
    const tabletPage=await browser.newPage({viewport:{width:390,height:844},offline:true});
    await tabletPage.goto(pathToFileURL(tabletPath).href);
    await tabletPage.waitForSelector('#crosswalk');
    const popupPromise=tabletPage.waitForEvent('popup');
    await tabletPage.locator('a[data-embedded-source="'+textMaterial.id+'"]').first().click();
    const sourcePage=await popupPromise;
    await sourcePage.waitForLoadState('domcontentloaded');
    assert.match(await sourcePage.locator('body').innerText(),/计算理想信道可传输速率/);
    await sourcePage.close();
    await tabletPage.close();

    const beforeChanges=requests.length;
    const oldOutput=project().outputPath;
    const sourceFile=path.join(materialDir,'作业.md');
    const originalStat=fs.statSync(sourceFile);
    fs.writeFileSync(sourceFile,updatedHomework);
    fs.utimesSync(sourceFile,originalStat.atime,originalStat.mtime);
    await closeAndWait(app);
    ({app,win}=await launch());
    await app.evaluate(({dialog},dir)=>{dialog.showOpenDialog=async()=>({canceled:false,filePaths:[dir]});},output);
    await win.click('#restoreBtn');
    await win.waitForFunction(()=>document.querySelector('#status-inventory').textContent==='需重跑');
    for(const id of ['inventory','crosswalk','practice','html'])assert.equal(await win.innerText('#status-'+id),'需重跑');
    assert(await win.isDisabled('#openOutputBtn'));
    assert(await win.isDisabled('#exportTabletBtn'));
    assert(await win.isDisabled('[data-id=crosswalk]'));
    assert(await win.isEnabled('[data-id=inventory]'));
    assert.match(await win.innerText('#summary'),/作业.md/);
    assert.equal(requests.length,beforeChanges);
    assert(fs.existsSync(oldOutput));
    assert(fs.existsSync(tabletPath));
    for(const width of [940,1250]){
      await win.setViewportSize({width,height:850});
      assert(await win.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
      assert(await win.evaluate(()=>[...document.querySelectorAll('.step,.workspace,aside,footer')].every(e=>e.scrollWidth<=e.clientWidth+1)));
      await win.screenshot({path:path.join(qa,'source-updates-'+width+'.png'),scale:'css'});
    }
    await win.click('#runAllBtn');
    await win.waitForFunction(()=>document.querySelector('#status-inventory').textContent==='已完成');
    assert(project().stages.inventory&&!project().stages.crosswalk);
    assert(requests.slice(beforeChanges).some(request=>request.text.includes(updatedHomework)));
    assert.equal(project().questions.find(question=>question.category==='homework').summary,updatedHomework);
    await win.click('.mode-button[data-mode=all]');
    await win.click('#runAllBtn');
    await win.waitForSelector('#openOutputBtn:enabled',{timeout:25000});
    const updatedOutput=project().outputPath;
    assert.notEqual(updatedOutput,oldOutput);
    assert(fs.existsSync(oldOutput));
    assert.equal(project().sourceStatus,undefined);
    const afterRebuild=requests.length;
    fs.appendFileSync(path.join(materialDir,'老师课件.md'),'\n课件新增了补充说明。');
    await win.evaluate(()=>window.dispatchEvent(new Event('focus')));
    await win.waitForFunction(()=>document.querySelector('#status-crosswalk').textContent==='需重跑');
    assert(await win.isDisabled('#openOutputBtn'));
    assert(await win.isDisabled('#exportTabletBtn'));
    const exportError=await win.evaluate(async source=>{
      try {await window.courseReview.exportTablet(source);return '';}
      catch(error){return error.message;}
    },updatedOutput);
    assert.match(exportError,/第一阶段/);
    assert.equal(requests.length,afterRebuild);
    assert(fs.existsSync(updatedOutput));
    console.log('Desktop smoke passed',requests.length,'local model requests');
  }catch(e){
    console.error('desktop test failure:',e);
    if(win&&!win.isClosed())console.error('renderer document:',await win.evaluate(()=>document.documentElement?.outerHTML||'no document').catch(error=>'unavailable: '+error.message));
    throw e;
  }
  finally{await browser?.close();await app.close().catch(()=>{});}
}
main().catch(e=>{console.error(e);process.exitCode=1;}).finally(()=>{
  server.close();
  fs.rmSync(fixture,{recursive:true,force:true,maxRetries:3});
});
