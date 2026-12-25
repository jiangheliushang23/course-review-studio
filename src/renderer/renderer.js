
const api=window.courseReview;
const $=s=>document.querySelector(s), $$=s=>[...document.querySelectorAll(s)];
const modelKey='review-models';
const state={profiles:[],sources:[],categories:{},stageSelections:{},defaultSelection:null,profileId:'',stages:[],done:{},checkpoints:{},sourceStatus:null,mode:'all',running:false,tabletExporting:false,outputPath:'',activeRequest:null};
state.defaultEffort='default';
state.stageEfforts={};
const current=()=>state.profiles.find(p=>p.id===state.profileId);
const fromValue=value=>value?JSON.parse(value):null;
const valueOf=selection=>selection?JSON.stringify({profileId:selection.profileId,model:selection.model}):'';
function log(message,kind='') {
  const line=document.createElement('div');
  line.textContent=new Date().toLocaleTimeString()+'　'+message;
  line.className=kind;
  const box=$('#log');
  box.append(line);box.scrollTop=box.scrollHeight;
  const status=$('#summary');
  status.textContent=status.title=message;
  status.className=kind;
}
function failure(error){
  log(String(error.message||error).replace(/^Error invoking remote method '.*?': (?:Error: )?/,''),'error');
}
function updateRequestStatus(){
  const request=state.activeRequest;
  if(!request)return;
  const elapsed=Math.max(0,Math.floor((Date.now()-request.startedAt)/1000));
  const duration=elapsed<60?elapsed+' 秒':Math.floor(elapsed/60)+' 分 '+String(elapsed%60).padStart(2,'0')+' 秒';
  const activity=request.receivedBytes
    ?'已接收 '+(request.receivedBytes<1024?request.receivedBytes+' B':(request.receivedBytes/1024).toFixed(1)+' KB')
    :(request.streamed?'等待首段流式数据':'等待响应数据');
  const total=request.timeouts?.totalMs;
  const totalText=total?(total/60000<60?Math.round(total/60000)+' 分钟总时限':Math.round(total/3600000*10)/10+' 小时总时限'):'';
  const message=[request.label,activity,duration,totalText].filter(Boolean).join(' · ');
  const status=$('#summary');
  status.textContent=status.title=message;
  status.className='';
}
function on(selector,action){
  $(selector).addEventListener('click',()=>Promise.resolve().then(action).catch(failure));
}
function remember(){
  const {stageSelections,defaultSelection,profileId,defaultEffort,stageEfforts}=state;
  localStorage.setItem(modelKey,JSON.stringify({stageSelections,defaultSelection,profileId,defaultEffort,stageEfforts}));
}
function renderEfforts(){
  const {labels,budgets}=state.thinking;
  for(const select of $$('#defaultEffort,.stage-effort')){
    const id=select.dataset.effort;
    const pick=state.stageSelections[id]||state.defaultSelection;
    const profile=state.profiles.find(p=>p.id===pick?.profileId);
    const config=profile?.efforts?.[pick?.model];
    const levels=config?.levels||[];
    const inherits=id&&pick&&valueOf(pick)===valueOf(state.defaultSelection)&&levels.length;
    const label=k=>config?.format==='budget'&&budgets[k]?labels[k]+' · '+budgets[k]:labels[k];
    select.replaceChildren();
    if(inherits) select.add(new Option('跟随 · '+label(state.defaultEffort),''));
    select.add(new Option('服务默认','default'));
    for(const level of levels) select.add(new Option(label(level),level));
    const chosen=id?state.stageEfforts[id]:state.defaultEffort;
    if(chosen && chosen!=='default' && !levels.includes(chosen)){
      if(id) delete state.stageEfforts[id]; else state.defaultEffort='default';
      log((pick?.model||'当前模型')+' 的思考选项已变化，已重置强度。');
    }
    select.value=id?(state.stageEfforts[id]??(inherits?'':'default')):state.defaultEffort;
    select.disabled=state.running||!levels.length;
    select.title=!pick?'未选择模型':!levels.length?'没有已知的可调档位，使用服务默认':
      pick.model+' · '+select.selectedOptions[0].textContent+' · '+(state.thinking.formats[config.format]||'enable_thinking + reasoning_effort');
  }
}
function setDefault(selection){
  if(valueOf(state.defaultSelection)!==valueOf(selection)){
    state.defaultEffort='default';
    for(const id of Object.keys(state.stageEfforts)) if(!state.stageSelections[id]) delete state.stageEfforts[id];
  }
  state.defaultSelection=selection;
}
function renderModels(){
  const options=state.profiles.flatMap(p=>p.models.map(model=>({label:p.name+' / '+model,value:valueOf({profileId:p.id,model})})));
  for(const select of $$('#defaultModel,.stage-model')){
    const id=select.dataset.stage;
    const selection=id?state.stageSelections[id]:state.defaultSelection;
    select.replaceChildren(new Option(id?'跟随默认模型':'选择默认模型',''));
    for (const option of options) select.add(new Option(option.label,option.value));
    const key=valueOf(selection);
    if (key&&!options.some(item=>item.value===key)) select.add(new Option('不可用 · '+selection.model,key));
    select.value=key;
    select.title=select.selectedOptions[0]?.textContent||'';
  }
  renderEfforts();
  remember();
}
function renderProfile(){
  const profile=current();
  const picker=$('#profileSelect');
  picker.replaceChildren(new Option('新建服务',''),...state.profiles.map(p=>new Option(p.name,p.id)));
  picker.value=profile?.id||'';
  $('#profileName').value=profile?.name||'';
  $('#baseUrl').value=profile?.baseUrl||'';
  $('#thinkingFormat').value=profile?.thinkingFormat||'auto';
  $('#streamEnabled').checked=profile?.stream!==false;
  $('#apiKey').value=$('#manualModel').value='';
  $('#apiKey').placeholder=profile?.hasApiKey?'已加密保存，留空保留':'本地服务可留空';
  $('#profileHint').textContent=profile?'当前服务有 '+profile.models.length+' 个模型':'尚未保存服务';
  $('#deleteProfileBtn').disabled=!profile;
  renderModels();
}
async function save(manualId=''){
  const input={id:current()?.id,name:$('#profileName').value,baseUrl:$('#baseUrl').value,apiKey:$('#apiKey').value.trim(),manualId};
  const result=await api.saveProfile({...input,thinkingFormat:$('#thinkingFormat').value,stream:$('#streamEnabled').checked});
  state.profiles=result.profiles;
  state.profileId=result.profile.id;
  if(manualId) setDefault({profileId:state.profileId,model:manualId});
  renderProfile();
  log(manualId?'已设为默认模型 · '+manualId:'已保存服务 · '+result.profile.name,'success');
  return result.profile;
}
async function discover(){
  busy(true);
  try{
    const p=await save();
    log('正在获取 '+p.name+' 的模型列表');
    const result=await api.listModels({profileId:p.id});
    state.profiles=result.profiles;
    renderProfile();
    log(result.models.length?'已获取 '+result.models.length+' 个模型':'未返回模型，可手动输入模型 ID',result.models.length?'success':'error');
  }catch(e){failure(e);$('#profileHint').textContent='获取失败，可手动输入模型 ID';}
  finally{busy(false);}
}
async function removeProfile(){
  if(!current()||!confirm('删除服务“'+current().name+'”及其本地密钥？'))return;
  state.profiles=await api.deleteProfile(state.profileId);
  if(state.defaultSelection?.profileId===state.profileId)setDefault(null);
  for(const [id,v] of Object.entries(state.stageSelections)) if(v.profileId===state.profileId){
    delete state.stageSelections[id];
    delete state.stageEfforts[id];
  }
  state.profileId=state.profiles[0]?.id||'';
  renderProfile();log('已删除服务');
}

function renderStages(){
  const symbols=['scan-text','book-open','route','file-code'];
  state.stages.forEach((stage,i)=>{
    const row=document.createElement('div');
    row.className='step';
    row.innerHTML='<i data-icon="'+symbols[i]+'"></i><b></b><small class="status"></small>'+
      (stage.usesModel?'<select class="stage-model"></select><select class="stage-effort"></select>':'<small class="local">本地生成</small>')+
      '<button class="stage-run tint">运行</button>';
    row.querySelector('b').textContent=stage.name;
    const status=row.querySelector('.status');
    status.id='status-'+stage.id;
    const select=row.querySelector('select');
    if(select){
      select.dataset.stage=stage.id;
      select.setAttribute('aria-label',stage.name);
      select.onchange=()=>{
        delete state.stageEfforts[stage.id];
        if(select.value) state.stageSelections[stage.id]=fromValue(select.value);
        else delete state.stageSelections[stage.id];
        renderModels();
      };
      const effort=row.querySelector('.stage-effort');
      effort.dataset.effort=stage.id;
      effort.setAttribute('aria-label',stage.name+'思考强度');
      effort.onchange=()=>{
        if(effort.value)state.stageEfforts[stage.id]=effort.value;
        else delete state.stageEfforts[stage.id];
        renderEfforts();remember();
      };
    }
    const run=row.querySelector('button');
    run.title='单独运行'+stage.name;
    run.dataset.id=stage.id;
    run.onclick=()=>generate(stage.id).catch(failure);
    $('#stageList').append(row);
  });
}
function refresh(){
  state.stages.forEach((s,i)=>{
    const status=$('#status-'+s.id);
    const done=state.done[s.id];
    const checkpoint=state.checkpoints[s.id];
    const pending=checkpoint?.pending;
    const hasCheckpoint=!done&&checkpoint;
    const stale=state.sourceStatus?.needsRebuild;
    status.className='status'+(done?' success':pending||stale?' warning':'');
    const pendingHint=pending?.failure&&pending.failure!=='请求失败，结果未知'?' · '+pending.failure:'';
    status.textContent=done?'已完成':stale?'需重跑':pending?'结果未知 · '+checkpoint.completed+'/'+checkpoint.total+pendingHint:
      hasCheckpoint?'断点 '+checkpoint.completed+'/'+checkpoint.total:'未运行';
    status.title=done?new Date(done.completedAt).toLocaleString()+(done.model?' '+done.model.model+' · '+state.thinking.labels[done.model.effort||'default']:''):
      stale?state.sourceStatus.message:pending?'上次请求可能已经计费。重试可能再次计费。'+(pending.label?' · '+pending.label:''):
      hasCheckpoint?'已成功保存的请求会跳过并继续。':'';
    const btn=$('.stage-run[data-id="'+s.id+'"]');
    btn.disabled=state.running || (i>0&&!state.done[state.stages[i-1].id]);
    btn.innerHTML=done?'<i data-icon="refresh-cw"></i>重跑':hasCheckpoint?'<i data-icon="refresh-cw"></i>续跑':'<i data-icon="play"></i>运行';
  });
  $('#openOutputBtn').disabled=state.running||!state.outputPath;
  const tabletButton=$('#exportTabletBtn');
  tabletButton.disabled=state.running||state.tabletExporting||!state.outputPath;
  tabletButton.innerHTML=state.tabletExporting?'<i data-icon="book-open-text"></i>正在打包…':'<i data-icon="book-open-text"></i>生成平板离线版';
  $('#runAllBtn span').textContent=state.running?'处理中':state.mode==='all'?'一键生成':state.done.html?'重新开始':'下一阶段';
  $('#deleteProfileBtn').disabled=state.running||!current();
}
function busy(running,stop=false){
  state.running=running;
  $$('button,input,select').forEach(el=>el.disabled=running);
  $('#stopBtn').hidden=!stop;
  $('#stopBtn').disabled=false;
  renderEfforts();
  refresh();
}
function applyProject(p){
  state.done=p?.stages||{};
  state.checkpoints=p?.checkpoints||{};
  state.sourceStatus=p?.sourceStatus||null;
  state.outputPath=p?.outputPath||'';
  refresh();
}
async function refreshLoadedProject(){
  const dir=$('#outputDir').value;
  if(state.running||state.tabletExporting||state.checkingSources||!dir||!state.sources.length)return;
  state.checkingSources=true;
  try{
    const project=await api.loadState(dir);
    if(dir!==$('#outputDir').value||state.running||!project||JSON.stringify(project.sourcePaths)!==JSON.stringify(state.sources)||
      !state.sources.every(s=>(state.categories[s]||'auto')===(project.categories?.[s]||'auto')))return;
    const changed=project.sourceStatus?.needsRebuild&&project.sourceStatus.message!==state.sourceStatus?.message;
    applyProject(project);
    if(changed)log(project.sourceStatus.message,'error');
  }finally{state.checkingSources=false;}
}
function renderSources(){
  $('#sourceList').replaceChildren();
  $('#empty').hidden=!!state.sources.length;
  $('#sourceCount').textContent=state.sources.length?state.sources.length+' 项':'';
  for(const source of state.sources){
    const row=document.createElement('div');
    row.className='item';
    row.innerHTML='<i data-icon="file-text"></i><span></span><select aria-label="资料分类"></select><button class="plain" title="移除"><i data-icon="x"></i></button>';
    const span=row.querySelector('span');
    span.title=source;
    span.textContent=/^https?:/i.test(source)?source:source.split(/[\\/]/).at(-1);
    const select=row.querySelector('select');
    for(const [key,label] of Object.entries({auto:'自动分类',exam:'往年题',courseware:'老师课件',homework:'平时作业',answer:'答案',supplement:'补充资料'}))select.add(new Option(label,key));
    select.value=state.categories[source]||'auto';
    select.onchange=()=>{state.categories[source]=select.value;applyProject(null);};
    row.querySelector('button').onclick=()=>{
      state.sources=state.sources.filter(s=>s!==source);
      delete state.categories[source];applyProject(null);renderSources();
    };
    $('#sourceList').append(row);
  }
}
async function addSources(paths){
  if(!paths?.length||state.running)return;
  if(!state.sources.length){
    const defaults=await api.defaults(paths[0]);
    $('#courseName').value||=defaults.courseName;
    $('#outputDir').value||=defaults.outputDir;
  }
  state.sources=[...new Set([...state.sources,...paths])];
  applyProject(null);renderSources();log('已添加 '+state.sources.length+' 项资料');
}
async function restore(){
  const dir=await api.pickFolder('打开包含项目数据的输出文件夹');
  if(!dir)return;
  const project=await api.loadState(dir);
  if(!project)throw new Error('此文件夹没有项目数据，请选择之前的输出文件夹。');
  state.sources=project.sourcePaths;
  state.categories=project.categories||{};
  $('#courseName').value=project.courseName;
  $('#outputDir').value=dir;
  const saved=project.modelSelections||{};
  state.stageSelections=saved.stageSelections||{};
  state.defaultSelection=saved.defaultSelection||null;
  state.stageEfforts=saved.stageEfforts||{};
  state.defaultEffort=saved.defaultEffort||'default';
  applyProject(project);renderSources();renderModels();
  mode('step');
  if(project.sourceStatus?.needsRebuild)log(project.sourceStatus.message,'error');
  else log('已打开 '+project.courseName+' · '+project.counts.topics+' 个考点','success');
}
function mode(value){
  state.mode=value;
  $$('.mode-button').forEach(btn=>btn.classList.toggle('active',btn.dataset.mode===value));
  refresh();
}

async function generate(stageId,next=false){
  if(!state.sources.length)throw new Error('请添加课程资料。');
  const input={sourcePaths:state.sources,categories:state.categories,courseName:$('#courseName').value.trim(),
    defaultEffort:state.defaultEffort,stageEfforts:state.stageEfforts,
    outputDir:$('#outputDir').value,defaultSelection:state.defaultSelection,stageSelections:state.stageSelections,stageId};
  const previous=await api.loadState(input.outputDir);
  const sameSources=previous&&JSON.stringify(previous.sourcePaths)===JSON.stringify(input.sourcePaths)&&
    state.sources.every(s=>(input.categories[s]||'auto')===(previous.categories?.[s]||'auto'));
  if(sameSources)applyProject(previous);
  if(next)stageId=sameSources?state.stages.find(s=>!previous.stages?.[s.id])?.id||'inventory':'inventory';
  input.stageId=stageId;
  if(sameSources&&previous.sourceStatus?.needsRebuild&&stageId&&stageId!=='inventory')throw new Error(previous.sourceStatus.message);
  if((!stageId||stageId==='inventory')&&previous&&(!sameSources||previous.courseName!==input.courseName)){
    if(!confirm('所选目录已有“'+previous.courseName+'”的项目数据。替换阶段记录并保留原 HTML？'))return;
    input.replaceProject=true;
  }
  const stageIndex=stageId?state.stages.findIndex(s=>s.id===stageId):
    sameSources?state.stages.findIndex(s=>!previous.stages?.[s.id]):-1;
  const startIndex=stageId?stageIndex:stageIndex<0?0:stageIndex;
  const needed=state.stages.slice(startIndex).filter(s=>s.usesModel&&(!stageId||s.id===stageId));
  for(const s of needed){
    const pick=state.stageSelections[s.id]||state.defaultSelection;
    if(!pick||!state.profiles.some(p=>p.id===pick.profileId&&p.models.includes(pick.model)))throw new Error('请为“'+s.name+'”选择可用模型。');
  }
  const resumeStage=stageId||(!sameSources||stageIndex<0?'inventory':state.stages[stageIndex]?.id||'inventory');
  const pending=!previous?.stages?.[resumeStage]?previous?.checkpoints?.[resumeStage]?.pending:null;
  if(pending&&!confirm('“'+(pending.label||'上次模型请求')+'”的结果没有确认保存，上次请求可能已经计费。继续会重试该请求，可能再次计费。是否继续？'))return;
  busy(true,true);
  try{
    const result=stageId?await api.runStage(input):await api.runAll(input);
    applyProject(result);
    log((result.outputPath?'已生成 HTML':'阶段完成')+' · '+result.counts.topics+' 个考点 · '+result.counts.questions+' 道题 · '+result.counts.notes+' 条备注','success');
  }catch(e){
    failure(e);
    const saved=await api.loadState(input.outputDir);
    if(saved && JSON.stringify(saved.sourcePaths)===JSON.stringify(input.sourcePaths)) applyProject(saved);
  }finally{busy(false);}
}
async function init(){
  const info=await api.appInfo();
  $('#storageStatus').textContent=info.safeStorage?'Windows 安全存储已启用':'安全存储不可用';
  state.stages=info.stages;
  state.thinking=info.thinking;
  for(const [key,label] of Object.entries(info.thinking.formats)) $('#thinkingFormat').add(new Option(label,key));
  state.profiles=await api.listProfiles();
  const stored=localStorage.getItem(modelKey);
  if(stored)Object.assign(state,JSON.parse(stored));
  if(!current())state.profileId=state.profiles[0]?.id||'';
  renderStages();renderProfile();refresh();
  setInterval(updateRequestStatus,1000);
  api.onProgress(p=>{
    if(p.type==='sources-changed')applyProject({sourceStatus:{needsRebuild:true,message:p.message}});
    if(p.type==='stage-start')$('#status-'+p.stage).textContent='运行中';
    if(p.type==='stage-done')$('#status-'+p.stage).textContent='已完成';
    if(p.type==='checkpoint-pending')$('#status-'+p.stage).textContent='请求中 · '+p.completed+'/'+p.total;
    if(p.type==='checkpoint')$('#status-'+p.stage).textContent='断点 '+p.completed+'/'+p.total;
    if(p.type==='request-start'){
      state.activeRequest={stage:p.stage,label:p.label,startedAt:p.startedAt,receivedBytes:0,streamed:p.streamed,timeouts:p.timeouts};
      updateRequestStatus();
    }
    if(p.type==='request-progress'&&state.activeRequest?.stage===p.stage){
      state.activeRequest.receivedBytes=p.receivedBytes;
      updateRequestStatus();
    }
    if(p.type==='request-finish'&&state.activeRequest?.stage===p.stage)state.activeRequest=null;
    if(p.type==='extract')log('提取 '+p.current+' / '+p.total+' · '+p.name);
    if(p.message)log(p.message,['warning','sources-changed','request-error'].includes(p.type)?'error':'');
  });
  on('#saveProfileBtn',()=>save());
  on('#newProfileBtn',()=>{state.profileId='';renderProfile();$('#profileName').focus();});
  $('#profileSelect').onchange=e=>{state.profileId=e.target.value;renderProfile();};
  on('#fetchModelsBtn',discover);
  on('#deleteProfileBtn',removeProfile);
  on('#addModelBtn',()=>{
    const id=$('#manualModel').value.trim();
    if(!id)throw new Error('请输入模型 ID。');
    return save(id);
  });
  $('#defaultModel').onchange=e=>{setDefault(fromValue(e.target.value));renderModels();};
  $('#defaultEffort').onchange=e=>{state.defaultEffort=e.target.value;renderEfforts();remember();};
  $('#thinkingFormat').onchange=()=>{
    $('#profileHint').textContent='参数格式将在保存服务后生效。';
  };
  on('#pickFilesBtn',async()=>addSources(await api.pickSources()));
  on('#pickFolderBtn',async()=>{const dir=await api.pickFolder('选择资料文件夹');if(dir)await addSources([dir]);});
  on('#pickOutputBtn',async()=>{const dir=await api.pickFolder('选择输出文件夹');if(dir){$('#outputDir').value=dir;applyProject(null);}});
  on('#urlBtn',()=>{$('#urlRow').hidden=!$('#urlRow').hidden;$('#urlInput').focus();});
  on('#addUrlBtn',async()=>{
    let url;
    try{url=new URL($('#urlInput').value);}catch{throw new Error('请输入完整网页链接。');}
    if(!/^https?:$/.test(url.protocol)||url.username||url.password)throw new Error('请使用公开的 HTTP(S) 网页。');
    await addSources([url.href]);
    $('#urlInput').value='';$('#urlRow').hidden=true;
  });
  for(const [selector,btn] of [['#manualModel','#addModelBtn'],['#urlInput','#addUrlBtn']]){
    $(selector).onkeydown=e=>{if(e.key==='Enter')$(btn).click();};
  }
  on('#restoreBtn',restore);
  function reset(){state.sources=[];state.categories={};applyProject(null);renderSources();log('等待导入资料');}
  on('#clearFilesBtn',reset);
  on('#newProjectBtn',()=>{$('#outputDir').value=$('#courseName').value='';$('#log').replaceChildren();reset();mode('all');});
  const drop=$('#dropZone');
  document.addEventListener('dragover',e=>{e.preventDefault();drop.classList.add('drag');});
  document.addEventListener('dragleave',()=>drop.classList.remove('drag'));
  document.addEventListener('drop',e=>{
    e.preventDefault();drop.classList.remove('drag');
    if(!state.running)addSources(api.getDroppedPaths(Array.from(e.dataTransfer.files))).catch(failure);
  });
  $$('.mode-button').forEach(btn=>btn.onclick=()=>mode(btn.dataset.mode));
  on('#runAllBtn',()=>generate(null,state.mode==='step'));
  on('#openOutputBtn',async()=>{
    await refreshLoadedProject();
    if(!state.outputPath)throw new Error(state.sourceStatus?.message||'请先生成 HTML 复习指南。');
    const error=await api.openPath(state.outputPath);if(error)throw new Error(error);
  });
  on('#exportTabletBtn',async()=>{
    if(!state.outputPath)throw new Error('请先生成普通 HTML 复习指南。');
    state.tabletExporting=true;refresh();
    try{
      const tabletPath=await api.exportTablet(state.outputPath);
      log('平板离线版已生成 · '+tabletPath,'success');
      const error=await api.openPath(tabletPath);
      if(error)throw new Error(error);
    }finally{state.tabletExporting=false;await refreshLoadedProject();refresh();}
  });
  on('#stopBtn',async()=>{await api.stop();log('正在停止');});
  on('#clearLogBtn',()=>$('#log').replaceChildren());
  let focusCheckTimer;
  window.addEventListener('focus',()=>{
    clearTimeout(focusCheckTimer);
    focusCheckTimer=setTimeout(()=>refreshLoadedProject().catch(failure),150);
  });
  log(state.profiles.length?'已载入 '+state.profiles.length+' 个服务':'等待配置模型服务');
  document.body.dataset.ready='true';
}
init().catch(failure);
