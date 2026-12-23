
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');
const katex = require('katex');
const { pageNumber, names } = require('./evidence');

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

function renderReviewHtml(state, outputDir, fileName = '课程复习指南.html') {
  const { materials=[], questions=[], routes={} } = state;
  const topics = [...state.topics].sort((a,b)=>a.priorityRank-b.priorityRank);
  const sources = new Map(materials.map(m=>[m.id,m])), qs = new Map(questions.map(q=>[q.id,q]));
  const notes = names([...(state.notes||[]),...topics.flatMap(t=>(t.uncertainties||[]).map(u=>t.name+' · '+u)),
    ...questions.filter(q=>!q.countable).map(q=>q.materialId+' '+q.questionLabel+' · '+(q.damageNote||'题目待核实'))]);
  const link = (id,label)=>'<a href="#'+esc(id)+'">'+esc(label)+'</a>';
  function source(m,location='',short=false) {
    if (!m?.path) return '待核实';
    const web = /^https?:\/\//i.test(m.path);
    const title = esc((short?m.id:m.relativePath || m.name)+(location?' · '+location:''));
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
    return q?link(q.id,path.basename(title,m?.extension)+' · '+q.questionLabel)+(q.countable?'':' <mark>待核实</mark>'):'';
  };
  const qlinks = ids => [...new Set(ids||[])].map(question).join('<br>');
  const active = materials.filter(m=>!m.duplicateOf && m.categoryGuess!=='archive');
  const stats = [
    ['去重资料',active.length],['试卷文件',active.filter(m=>m.categoryGuess==='exam').length],
    ['可计真题',questions.filter(q=>q.countable && q.category==='exam').length],
    ['可计作业题',questions.filter(q=>q.countable && q.category==='homework').length],['考点',topics.length]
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
  const ledger=table(['原题号','类别','原文件','题目','考点','证据'],questions.map(q=>({
    id:q.id,cells:[esc(q.questionLabel),labels[q.category],source(sources.get(q.materialId),q.location),
      rich(q.summary),topics.filter(t=>[...(t.examQuestions||[]),...(t.homeworkQuestions||[])].includes(q.id)).map(t=>link('route-'+t.id,t.name)).join('、') || esc(q.topicNames?.join('、')),
      q.countable?'已核实':'<mark>待核实</mark> '+esc(q.damageNote)]
  })),'ledger');
  const files=table(['编号','文件','类别','长度','提取记录'],materials.map(m=>({
    id:m.id,cells:[esc(m.id),source(m)+(m.sourceArchivePath?'<br>原压缩包内文件':'')+
      (path.isAbsolute(path.relative(outputDir,m.path))?'<br>'+esc(m.path):''),labels[m.categoryGuess]||'其他',
      m.pageCount?esc(m.pageCount+' '+m.unit):'',m.duplicateOf?'重复副本 '+link(m.duplicateOf,m.duplicateOf):
      esc(m.warning || (m.ocrPages?.length?'包含 OCR，待核实':'已提取'))]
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
  const html = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; base-uri 'none'">
<title>${title}</title><style>${css}</style></head><body><main>
<header><small>课程复习 Studio　/　${esc(new Date(state.generatedAt||Date.now()).toLocaleDateString('zh-CN'))}</small>
<h1>${title}</h1><div class="stats">${stats.map(([k,v])=>'<div><strong>'+v+'</strong>'+k+'</div>').join('')}</div>
<p>按文件内容去重。仅统计可在原文匹配引文的题目，扫描识别需核对。样本频次不代表考试概率。</p></header>
<nav><a href="#rank">优先级</a><a href="#mapping">考点对照</a><a href="#practice">练习</a><a href="#questions">原题</a><a href="#sources">资料</a><a href="#notes">待核实</a><a href="#answers">答案</a></nav>
<section id="rank"><h2>复习优先级</h2><ol>${priority}</ol></section>
<section id="mapping"><h2>考点与课件对照表</h2>
<div class="tools"><input type="search" id="search" placeholder="搜索考点、资料或题号"><select id="level" aria-label="优先级"><option value="">全部优先级</option><option>优先</option><option>巩固</option><option>补充</option></select><small id="count"></small></div>
${crosswalk}</section><section id="practice"><h2>练习路线</h2>${practice}</section>
<section id="questions"><h2>逐题索引</h2>${questions.length?ledger:'本次未识别到可列出的题目。'}</section>
<section id="sources"><h2>资料目录</h2><p>PDF 采用阅读器页码，PPT 采用放映顺序。压缩包内的文件链接指向原压缩包。网页原文需联网查看。</p>${files}</section>
<section id="notes"><h2>待核实事项</h2>${unresolved.length?'<ul>'+unresolved.map(u=>'<li>'+esc(u)+'</li>').join('')+'</ul>':'本次没有额外标记。'}</section>
<section id="answers"><h2>参考答案与易错点</h2><p>以下为模型整理的解题思路，请以教师原解为准。</p>${answers}</section></main>
<script>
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
module.exports = {renderReviewHtml};
