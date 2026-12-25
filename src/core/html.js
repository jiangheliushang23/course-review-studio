
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');
const crypto = require('node:crypto');
const katex = require('katex');
const { pageNumber, names, questionWeight } = require('./evidence');

const esc = value => String(value ?? '').replace(/[<>&"']/g, c => ({'<':'&lt;','>':'&gt;','&':'&amp;','"':'&quot;',"'":'&#39;'}[c]));
const labels = {exam:'往年题',homework:'作业',courseware:'老师课件',supplement:'补充资料',answer:'参考答案',other:'其他',archive:'压缩包'};
function rich(value) {
  return String(value || '').split(/(\$\$[^$]+\$\$|\$[^$\n]+\$)/g).map((part,i)=>{
    if (!(i%2)) return esc(part).replace(/\n/g,'<br>');
    const displayMode = part.startsWith('$$');
    try {
      return '<span class="math">'+katex.renderToString(part.slice(displayMode?2:1,displayMode?-2:-1),
        {output:'mathml',displayMode,trust:false,maxExpand:500,maxSize:10})+'</span>';
    } catch { return esc(part); }
  }).join('');
}

function table(headers,rows,id) {
  return '<table id="'+id+'"><thead><tr>'+headers.map(h=>'<th>'+h+'</th>').join('')+'</tr></thead><tbody>'+
    rows.map(({id,level='',cells})=>'<tr id="'+esc(id)+'" data-level="'+esc(level)+'">'+
      cells.map((c,i)=>'<td data-title="'+headers[i]+'">'+(c||'—')+'</td>').join('')+'</tr>').join('')+'</tbody></table>';
}

const sourceTypes = {
  '.pdf':'application/pdf', '.ppt':'application/vnd.ms-powerpoint',
  '.pptx':'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  '.doc':'application/msword', '.docx':'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xls':'application/vnd.ms-excel', '.xlsx':'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.xlsm':'application/vnd.ms-excel.sheet.macroEnabled.12', '.csv':'text/csv;charset=utf-8',
  '.txt':'text/plain;charset=utf-8', '.md':'text/plain;charset=utf-8',
  '.jpg':'image/jpeg', '.jpeg':'image/jpeg', '.png':'image/png', '.webp':'image/webp', '.zip':'application/zip',
};

function scriptJson(value) {
  return JSON.stringify(value).replace(/</g,'\\u003c').replace(/\u2028/g,'\\u2028').replace(/\u2029/g,'\\u2029');
}

async function prepareTabletSources(materials, expectedFiles = []) {
  const files=[];
  const materialsById={};
  const pathToFile=new Map();
  const urlToFile=new Map();
  const missing=[];
  const expectedHashes=new Map(expectedFiles.filter(file=>!file.remote).map(file=>[path.resolve(file.path),file.sha256]));
  for (const material of materials) {
    if (!material?.id) continue;
    if (/^https?:\/\//i.test(String(material.path||''))) {
      let fileId=urlToFile.get(material.path);
      if (fileId) {materialsById[material.id]=fileId;continue;}
      const body=Buffer.from(String(material.text||''),'utf8');
      fileId='f'+String(files.length+1).padStart(4,'0');
      files.push({name:(material.name||'网页资料')+'.txt',type:'text/plain;charset=utf-8',data:body.toString('base64'),download:false});
      materialsById[material.id]=fileId;
      urlToFile.set(material.path,fileId);
      continue;
    }
    let stat;
    try {stat=material.path?await fs.promises.stat(material.path):null;}
    catch (error) {if(error.code!=='ENOENT')throw new Error('无法读取平板离线资料 '+(material.relativePath||material.name||material.id)+'：'+error.message);}
    if (!stat?.isFile()) {
      missing.push((material.relativePath||material.name||material.id)+' 原文件导出时不存在');
      continue;
    }
    const resolved=path.resolve(material.path);
    let fileId=pathToFile.get(resolved);
    if (!fileId) {
      const extension=path.extname(material.path).toLowerCase();
      let data;
      try {data=await fs.promises.readFile(material.path);}
      catch (error) {throw new Error('无法读取平板离线资料 '+(material.relativePath||material.name||material.id)+'：'+error.message);}
      const expected=expectedHashes.get(resolved);
      if (expected && crypto.createHash('sha256').update(data).digest('hex')!==expected) {
        const error=new Error('资料内容在导出期间发生变化，请从第一阶段重新识别。');
        error.code='SOURCES_CHANGED';
        throw error;
      }
      fileId='f'+String(files.length+1).padStart(4,'0');
      files.push({name:path.basename(material.path),type:sourceTypes[extension]||'application/octet-stream',
        data:data.toString('base64'),download:!['.pdf','.txt','.md','.csv','.jpg','.jpeg','.png','.webp'].includes(extension)});
      pathToFile.set(resolved,fileId);
    }
    materialsById[material.id]=fileId;
  }
  return {files,materialsById,missing};
}

function renderReviewHtml(state, outputDir, fileName = '课程复习指南.html', options = {}) {
  const { materials=[], questions=[], routes={} } = state;
  const tablet=options.tablet===true;
  const topics = [...state.topics].sort((a,b)=>a.priorityRank-b.priorityRank);
  const sources = new Map(materials.map(m=>[m.id,m])), qs = new Map(questions.map(q=>[q.id,q]));
  const tabletSources=tablet?options.tabletSources:null;
  if (tablet&&!tabletSources) throw new Error('平板离线版资料尚未打包。');
  const notes = names([...(state.notes||[]),...(tabletSources?.missing||[]),...topics.flatMap(t=>(t.uncertainties||[]).map(u=>t.name+' · '+u)),
    ...questions.filter(q=>!q.countable).map(q=>q.materialId+' '+q.questionLabel+' · '+(q.exclusionReason||q.damageNote||'题目待核实'))]);
  const tabletBytes=tablet?tabletSources.files.reduce((sum,file)=>sum+Math.floor(file.data.length*3/4),0):0;
  const link = (id,label)=>'<a href="#'+esc(id)+'">'+esc(label)+'</a>';
  function source(m,location='',short=false) {
    if (!m?.path) return '待核实';
    const web = /^https?:\/\//i.test(m.path);
    const title = esc((short?m.id:m.relativePath || m.name)+(location?' · '+location:''));
    if (tablet) {
      if (!tabletSources.materialsById[m.id]) return title+' <mark>未能内嵌原资料</mark>';
      const page=pageNumber(location);
      const pageAttr=!web && m.extension === '.pdf' && page && page<=m.pageCount?' data-page="'+page+'"':'';
      return '<a href="#sources" data-embedded-source="'+esc(m.id)+'"'+pageAttr+'>'+title+'</a>';
    }
    if (!web && (!path.isAbsolute(m.path) || !fs.existsSync(m.path))) {
      notes.push((m.relativePath||m.name)+' 原文件不存在');
      return title+' <mark>缺失</mark>';
    }
    const rel = path.relative(outputDir,m.path);
    const href = web?m.path:path.isAbsolute(rel)?pathToFileURL(m.path).href:rel.split(path.sep).map(encodeURIComponent).join('/');
    const page = pageNumber(location);
    const fragment = !m.sourceArchivePath && m.extension === '.pdf' && page && page<=m.pageCount?'#page='+page:'';
    return '<a href="'+esc(href+fragment)+'" target="_blank" rel="noopener noreferrer">'+title+'</a>';
  }
  const locations = rows => (rows||[]).map(l=>source(sources.get(l.materialId),l.location)+
    (l.heading?' · '+esc(l.heading):'')+(l.status==='待核实'?' <mark>待核实</mark>':'')).join('<br>');
  const question = id => {
    const q = qs.get(id);
    const m = sources.get(q?.materialId);
    const title = m?.name || m?.relativePath || q?.materialId;
    return q?link(q.id,path.basename(title,m?.extension)+' · '+q.questionLabel)+
      (!q.countable?' <mark>待核实 · 不计分</mark>':q.evidenceType==='ocr'?' <small>OCR · 半权计分</small>':''):'';
  };
  const qlinks = ids => [...new Set(ids||[])].map(question).join('<br>');
  const active = materials.filter(m=>!m.duplicateOf && m.categoryGuess!=='archive');
  const countableExamQuestions=questions.filter(q=>q.countable && q.category==='exam');
  const paperIdentities=new Set(countableExamQuestions.map(q=>q.paperIdentity||q.materialId));
  const stats = [
    ['去重资料',active.length],['试卷文件',active.filter(m=>m.categoryGuess==='exam').length],['试卷身份',paperIdentities.size],
    ['可计真题',countableExamQuestions.length],
    ['可计作业题',questions.filter(q=>q.countable && q.category==='homework').length],
    ['OCR 计分题',questions.filter(q=>q.countable && q.evidenceType==='ocr').length],['考点',topics.length]
  ];

  const priority = topics.map(t=>'<li>'+link('route-'+t.id,t.name)+' <small>'+esc(t.level)+'</small><div>'+rich(t.priorityReason)+'</div></li>').join('');
  const crosswalk = table(['考点','掌握要求','作业','往年题','老师课件','补充资料','先做'],topics.map(t=>({
    id:t.id,level:t.level,cells:[link('route-'+t.id,t.name)+'<br><small>'+esc(t.level)+'</small>',rich(t.masteryTarget),qlinks(t.homeworkQuestions),
      qlinks(t.examQuestions),locations(t.teacherLocations)||'<mark>未找到老师课件对应页</mark>',locations(t.supplementLocations),question(t.recommendedProblem)]
  })),'crosswalk');
  const practice = topics.map(t=>{
    const r=routes[t.id] || {};
    const steps = [['读课件',r.read,locations(t.teacherLocations)],['基础题',r.basic,qlinks(t.homeworkQuestions?.slice(0,2))],
      ['综合题',r.integrated,qlinks(t.examQuestions?.slice(0,2))],['自查',r.selfCheck||t.masteryTarget,'']];
    return '<article id="route-'+esc(t.id)+'"><h3>'+esc(t.priorityRank)+' · '+esc(t.name)+'</h3>'+
      steps.map(([name,text,links])=>'<div class="step"><b>'+name+'</b><div>'+rich(text)+(links?'<div>'+links+'</div>':'')+'</div></div>').join('')+
      link('answer-'+t.id,'查看解题思路')+'</article>';
  }).join('');
  const ledger=table(['原题号','类别','原文件','题目','考点','计分与证据'],questions.map(q=>({
    id:q.id,cells:[esc(q.questionLabel),labels[q.category],source(sources.get(q.materialId),q.location)+
      (q.paperHeading?'<br><small>试卷身份　'+esc(q.paperHeading)+'</small>':''),
      rich(q.summary),topics.filter(t=>[...(t.examQuestions||[]),...(t.homeworkQuestions||[])].includes(q.id)).map(t=>link('route-'+t.id,t.name)).join('、') || esc(q.topicNames?.join('、')),
      (q.countable ? (q.evidenceType==='ocr'?'OCR 引文匹配 · 半权计分':'原文引文匹配 · 全权计分') :
        '<mark>待核实 · 不计分</mark> '+esc(q.exclusionReason||q.damageNote))+
      '<br><small>计分权重 '+questionWeight(q)+'</small>'+(q.quote?'<br><small>引文　'+rich(q.quote)+'</small>':'')]
  })),'ledger');
  const files=table(['编号','文件','类别','长度','提取记录'],materials.map(m=>({
    id:m.id,cells:[esc(m.id),source(m)+(m.sourceArchivePath?'<br>原压缩包内文件':'')+
      (!tablet&&m.path&&!/^https?:\/\//i.test(m.path)&&path.isAbsolute(path.relative(outputDir,m.path))?'<br>'+esc(m.path):''),labels[m.categoryGuess]||'其他',
      m.pageCount?esc(m.pageCount+' '+m.unit):'',m.duplicateOf?'重复副本 '+link(m.duplicateOf,m.duplicateOf):
      esc([m.warning,m.ocrPages?.length?'第 '+m.ocrPages.join('、')+' 页为 OCR，清晰题可半权计分，识别仍需对照原件':''].filter(Boolean).join(' · ') || '已提取')]
  })),'files');
  const answers=topics.map(t=>{
    const r = routes[t.id]||{};
    return '<div id="answer-'+esc(t.id)+'"><details><summary>'+esc(t.name)+'</summary><p>'+rich(r.answer||'缺少参考解答，待核实')+'</p>'+
      (r.pitfall?'<p><b>易错点</b>　'+rich(r.pitfall)+'</p>':'')+(r.convention?'<p><b>适用约定</b>　'+rich(r.convention)+'</p>':'')+
      locations(t.answerLocations)+'<p>'+link('route-'+t.id,'返回练习')+'</p></details></div>';
  }).join('');
  const unresolved=[...new Set(notes)];
  stats.push(['待核实项',unresolved.length]);
  const title = esc((state.courseName||'课程')+'复习指南');
  const css=fs.readFileSync(path.join(__dirname,'guide.css'),'utf8');
  const tabletNotice=tablet?'<p class="offline-note">平板离线版已内嵌 '+tabletSources.files.length+' 份资料，约 '+(tabletBytes/1024/1024).toFixed(1)+' MiB。首次打开可能较慢。PDF 页码跳转取决于平板浏览器，Office 原件会下载后交给相应应用。网页资料仅保存已提取文字。</p>':'';
  const tabletFileMap=tablet?Object.fromEntries(tabletSources.files.map((file,index)=>['f'+String(index+1).padStart(4,'0'),file])):{};
  const tabletData=tablet?'<script>const tabletFiles='+scriptJson(tabletFileMap)+';const tabletMaterials='+scriptJson(tabletSources.materialsById)+'</script>':'';
  const tabletHandler=tablet?`document.addEventListener('click',event=>{
 const source=event.target.closest('a[data-embedded-source]');
 if(!source)return;
 event.preventDefault();
 const file=tabletFiles[tabletMaterials[source.dataset.embeddedSource]];
 if(!file)return;
 const binary=atob(file.data),bytes=new Uint8Array(binary.length);
 for(let i=0;i<binary.length;i++)bytes[i]=binary.charCodeAt(i);
 const objectUrl=URL.createObjectURL(new Blob([bytes],{type:file.type}));
 const opener=document.createElement('a');
 opener.href=objectUrl+(source.dataset.page?'#page='+source.dataset.page:'');
 opener.target='_blank';opener.rel='noopener noreferrer';
 if(file.download)opener.download=file.name;
 document.body.append(opener);opener.click();opener.remove();
 setTimeout(()=>URL.revokeObjectURL(objectUrl),10*60*1000);
});`:'';
  const html = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; base-uri 'none'">
<title>${title}</title><style>${css}</style></head><body><main>
<header><small>课程复习 Studio　/　${esc(new Date(state.generatedAt||Date.now()).toLocaleDateString('zh-CN'))}</small>
<h1>${title}</h1><div class="stats">${stats.map(([k,v])=>'<div><strong>'+v+'</strong>'+k+'</div>').join('')}</div>
<p>资料按文件内容去重。试卷频次按识别出的试卷身份统计，身份优先使用试卷标题中的年份、学期、考试类型和套卷信息，并归一化空格、标点及中文数字。缺少可靠标题时回退到文件身份。完整清晰且引文匹配的普通文字题按权重 1 计分，OCR 题按权重 0.5 计分。题量与试卷频次均使用该权重，同一试卷在同一考点取最高来源权重。缺损题保留出处并排除计分。OCR 引文匹配只检查转录文字，识别结果仍需对照原件。半权重是排序规则，样本频次不代表考试概率。</p>${tabletNotice}</header>
<nav><a href="#rank">优先级</a><a href="#mapping">考点对照</a><a href="#practice">练习</a><a href="#questions">原题</a><a href="#sources">资料</a><a href="#notes">待核实</a><a href="#answers">答案</a></nav>
<section id="rank"><h2>复习优先级</h2><ol>${priority}</ol></section>
<section id="mapping"><h2>考点与课件对照表</h2>
<div class="tools"><input type="search" id="search" placeholder="搜索考点、资料或题号"><select id="level" aria-label="优先级"><option value="">全部优先级</option><option>优先</option><option>巩固</option><option>补充</option></select><small id="count"></small></div>
${crosswalk}</section><section id="practice"><h2>练习路线</h2>${practice}</section>
<section id="questions"><h2>逐题索引</h2>${questions.length?ledger:'本次未识别到可列出的题目。'}</section>
<section id="sources"><h2>资料目录</h2><p>${tablet?'本文件包含原资料副本。压缩包内资料打开其原压缩包。网页原文离线时显示提取文字。':'PDF 采用阅读器页码，PPT 采用放映顺序。压缩包内的文件链接指向原压缩包。网页原文需联网查看。'}</p>${files}</section>
<section id="notes"><h2>待核实事项</h2>${unresolved.length?'<ul>'+unresolved.map(u=>'<li>'+esc(u)+'</li>').join('')+'</ul>':'本次没有额外标记。'}</section>
<section id="answers"><h2>参考答案与易错点</h2><p>以下为模型整理的解题思路，请以教师原解为准。</p>${answers}</section></main>
${tabletData}
<script>
${tabletHandler}
const search=document.querySelector('#search'),level=document.querySelector('#level');
const rows=[...document.querySelectorAll('#crosswalk tbody tr')];
function filter(){
 const q=search.value.trim().toLowerCase();
 for(const r of rows) r.hidden=!!((level.value&&r.dataset.level!==level.value)||!r.textContent.toLowerCase().includes(q));
 document.querySelector('#count').textContent=rows.filter(r=>!r.hidden).length+' / '+rows.length+' 个考点';
}
search.oninput=level.onchange=filter;filter();
</script></body></html>`;
  fs.mkdirSync(outputDir, {recursive:true});
  const name=String(fileName).replace(/\.html$/i,'').replace(/[<>:"/\\|?*\x00-\x1f]/g,'_').replace(/^[.\s]+|[.\s]+$/g,'').slice(0,100) || '课程复习指南';
  const stem=/^(?:con|aux|nul|prn|com\d|lpt\d)(?:\.|$)/i.test(name)?'_'+name:name;
  for(let i=1;;i++) {
    const target=path.join(outputDir,stem+(i===1?'':' ('+i+')')+'.html');
    try {fs.writeFileSync(target,html,{flag:'wx'});return target;}
    catch(e){if(e.code!=='EEXIST')throw e;}
  }
}

async function renderTabletHtml(state, outputDir, fileName = '课程复习指南-平板离线版.html') {
  const tabletSources=await prepareTabletSources(state.materials||[],state.sourceSnapshot?.files);
  return renderReviewHtml(state,outputDir,fileName,{tablet:true,tabletSources});
}

module.exports = {renderReviewHtml,renderTabletHtml};
