const crypto = require('node:crypto');

const list = value => Array.isArray(value) ? value : [];
const str = value => typeof value === 'string' || typeof value === 'number' ? String(value).trim() : '';
const clean = value => str(value).replace(/\s+/g, '').toLowerCase();
const names = values => [...new Set(list(values).map(str).filter(Boolean))];

function splitText(text, limit) {
  const parts = [];
  while (text.length > limit) {
    const offset = text.lastIndexOf('\n', limit);
    const end = offset > limit / 2 ? offset + 1 : limit;
    parts.push(text.slice(0, end));
    text = text.slice(end);
  }
  if (text) parts.push(text);
  return parts;
}

function materialBatches(materials, limit = 12500) {
  const packets = [];
  for (const m of materials) {
    if (m.duplicateOf || !m.text.trim()) continue;
    const header = ['【资料 ' + m.id + '】', m.relativePath, '类别 ' + m.categoryGuess, ''].join('\n');
    const pages = m.text.split(/(?=^【(?:PDF 阅读器第 |幻灯片 |工作表：|OCR 第 ))/m);
    for (const page of pages) {
      const marker = page.match(/^【(?:PDF 阅读器第 |幻灯片 |工作表：|OCR 第 ).+?】/)?.[0] || '';
      for (const [i,part] of splitText(page, limit - 500).entries()) {
        const body = (i ? marker + '（续）\n' : '') + part + '\n';
        let packet = packets.at(-1);
        if (!packet || packet.text.length + header.length + body.length > limit ||
          (!packet.ids.has(m.id) && packet.ids.size >= 4)) {
          packet = { ids: new Set(), text: '' };
          packets.push(packet);
        }
        if (!packet.ids.has(m.id)) packet.text += header;
        packet.ids.add(m.id);
        packet.text += body;
      }
    }
  }
  return packets;
}

function lineRecords(text) {
  const rows=[];
  for(let start=0;start<text.length;){
    const newline=text.indexOf('\n',start);
    const end=newline<0?text.length:newline+1;
    rows.push({start,end,text:text.slice(start,end).replace(/\r?\n$/,'').trim()});
    start=end;
  }
  return rows;
}

function isPaperHeading(line) {
  return /^(?:(?:19|20)\d{2}\s*[-–—~至]\s*(?:19|20)\d{2}(?:\s*(?:学年|年|第|[《【])|\s+[^\n]{0,24}(?:试卷|试题|考试))|(?:19|20)\d{2}\s*年?[^\n]{0,36}(?:期中|期末|考试|试卷|试题)|未标年份附卷|第[一二三四五六七八九十\d]+套(?:试卷|试题)|(?:期中|期末)(?:考试|试卷|试题))/.test(line);
}

function chineseNumber(value) {
  const digits = {零:0,〇:0,一:1,二:2,两:2,三:3,四:4,五:5,六:6,七:7,八:8,九:9};
  if (/^\d+$/.test(value)) return String(Number(value));
  if ([...value].every(char => Object.hasOwn(digits,char)))
    return [...value].map(char => digits[char]).join('');
  let total=0, section=0, current=0;
  const units={十:10,百:100,千:1000};
  for (const char of value) {
    if (Object.hasOwn(digits,char)) current=digits[char];
    else if (units[char]) {
      section+=(current||1)*units[char];
      current=0;
    }
  }
  return String(total+section+current);
}

function normalizePaperHeading(value) {
  return str(value).normalize('NFKC').toLocaleLowerCase('zh-CN')
    .replace(/[至到~～–—−]/g,'-')
    .replace(/第\s*([一二三四五六七八九十百千两零〇\d]+)\s*(?=学期|套|卷|版|次|阶段)/g,
      (_,number)=>'第'+chineseNumber(number))
    .replace(/[\s\p{P}\p{S}]+/gu,'');
}

function paperContent(text, headingRow) {
  const body=headingRow ? text.slice(headingRow.end) : text;
  return body.normalize('NFKC')
    .replace(/【(?:PDF 阅读器第 \d+ 页|OCR 第 \d+ 页|幻灯片 \d+)】/g,'')
    .replace(/\s+/g,'').toLocaleLowerCase('zh-CN');
}

function hasStrongPaperHeading(heading) {
  const value=str(heading);
  return /(?:19|20)\d{2}/.test(value) && /学年|学期|期中|期末|考试|试卷|试题/.test(value);
}

function identifyPaper(material, text, paperIndex) {
  const headingRow=lineRecords(text).find(row=>isPaperHeading(row.text));
  const heading=headingRow?.text||'';
  const normalizedHeading=normalizePaperHeading(heading);
  const normalizedContent=paperContent(text,headingRow);
  if (normalizedHeading && hasStrongPaperHeading(heading)) {
    return {paperIndex,paperHeading:heading,paperIdentity:'paper-v2:'+normalizedHeading,
      paperIdentitySource:'heading',paperIdentityConfidence:0.94,
      paperSignature:crypto.createHash('sha256').update(normalizedContent,'utf8').digest('hex')};
  }
  if (normalizedHeading && normalizedContent.length>=12) {
    const contentHash=crypto.createHash('sha256').update(normalizedContent,'utf8').digest('hex');
    return {paperIndex,paperHeading:heading,paperIdentity:'paper-v2:'+normalizedHeading+':'+contentHash,
      paperIdentitySource:'heading-content',paperIdentityConfidence:0.98,paperSignature:contentHash};
  }
  return {paperIndex,paperHeading:heading,paperIdentity:'material:'+material.id+':paper:'+paperIndex,
    paperIdentitySource:'material-fallback',paperIdentityConfidence:0.5};
}

function paperDescriptors(material) {
  if (!material || !material.text?.trim()) return [];
  return examPapers(material.text).map((text,paperIndex)=>({...identifyPaper(material,text,paperIndex),text}));
}

function paperIdentityForQuestion(material, question) {
  const descriptors=paperDescriptors(material);
  if (descriptors.length===1) return descriptors[0];
  const candidates=[question?.quote,question?.summary].map(clean).filter(value=>value.length>=6);
  for (const quote of candidates) {
    const matches=descriptors.filter(paper=>paperContent(paper.text,
      lineRecords(paper.text).find(row=>isPaperHeading(row.text))).includes(quote));
    if (matches.length===1) return matches[0];
  }
  return null;
}

function ensurePaperIdentities(state) {
  const materials=new Map(list(state?.materials).map(m=>[m.id,m]));
  for (const question of list(state?.questions)) {
    if (question.category!=='exam') continue;
    const material=materials.get(question.materialId);
    const descriptor=paperIdentityForQuestion(material,question);
    if (descriptor) {
      question.paperIdentity=descriptor.paperIdentity;
      question.paperHeading=descriptor.paperHeading;
      question.paperIndex=descriptor.paperIndex;
      question.paperIdentitySource=descriptor.paperIdentitySource;
      question.paperIdentityConfidence=descriptor.paperIdentityConfidence;
    } else {
      question.paperIdentity ||= 'material:'+question.materialId;
      question.paperIdentitySource ||= 'material-fallback';
      question.paperIdentityConfidence ||= 0.5;
      question.paperIndex ||= 0;
    }
  }
  return state;
}

function isSectionHeading(line) {
  return /^(?:[一二三四五六七八九十百]+[、．.]|第[一二三四五六七八九十\d]+[大题])/.test(line);
}

function isExamAppendixHeading(line) {
  return /^(?:原图|原卷|扫描|照片|试卷|题目|历年题)(?:文件名)?索引\s*$/.test(line);
}

function examPapers(text) {
  const rows=lineRecords(text);
  const firstPaper=rows.find(row=>isPaperHeading(row.text));
  const appendix=rows.find(row=>isExamAppendixHeading(row.text));
  if(firstPaper&&appendix&&appendix.start>firstPaper.start)text=text.slice(0,appendix.start);
  const starts=lineRecords(text).filter(row=>isPaperHeading(row.text)).map(row=>row.start);
  if(starts.length<2)return [text];
  const boundaries=[0,...starts.slice(1)];
  return boundaries.map((start,index)=>text.slice(start,boundaries[index+1]??text.length));
}

function questionEntries(text) {
  return lineRecords(text).filter(row=>{
    if(isSectionHeading(row.text))return false;
    if(/^\d{1,3}\s*[.．、]\s*(?:填空|选择|判断|简答|计算|论述|证明|设计|综合).{0,12}题/.test(row.text))return false;
    return /^(?:\d{1,3}\s*[.．、)]|[（(]\s*\d{1,3}\s*[）)]|[一二三四五六七八九十]+[、．.])\s*\S/.test(row.text);
  });
}

function contextForQuestion(text, offset) {
  let paper='',section='',page='';
  for(const row of lineRecords(text)){
    if(row.start>=offset)break;
    if(isPaperHeading(row.text))paper=row.text;
    if(isSectionHeading(row.text))section=row.text;
    if(/^【(?:PDF 阅读器第 |幻灯片 |OCR 第 )/.test(row.text))page=row.text;
  }
  return [...new Set([paper,section,page].filter(Boolean))].join('\n');
}

function splitQuestionText(text, limit) {
  const parts=[];
  for(let start=0;start<text.length;){
    // Continuation packets also need their source page, even when a single question exceeds the limit.
    const marker=start?contextForQuestion(text,start).split('\n').find(line=>/^【(?:PDF 阅读器第 |幻灯片 |OCR 第 )/.test(line)):'';
    const prefix=marker&&marker.length+1<limit?marker+'\n':'';
    const size=Math.max(1,limit-prefix.length);
    let end=Math.min(text.length,start+size);
    if(end<text.length){
      const newline=text.lastIndexOf('\n',end-1);
      if(newline>start+size/2)end=newline+1;
    }
    parts.push(prefix+text.slice(start,end));
    start=end;
  }
  return parts;
}

function questionGroups(text, maxQuestions, maxChars) {
  const entries=questionEntries(text);
  if(!entries.length)return splitQuestionText(text,maxChars).map((part,index)=>({text:part,questionCount:0,continued:index>0}));
  const groups=[];
  let currentText=text.slice(0,entries[0].start),currentQuestions=0;
  for(let i=0;i<entries.length;i++){
    const entry=entries[i],end=entries[i+1]?.start??text.length;
    const question=text.slice(entry.start,end);
    if(currentQuestions&&(currentQuestions>=maxQuestions||currentText.length+question.length>maxChars)){
      groups.push({text:currentText,questionCount:currentQuestions});
      currentText=contextForQuestion(text,entry.start);
      if(currentText)currentText+='\n';
      currentQuestions=0;
    }
    currentText+=question;
    currentQuestions++;
  }
  if(currentText)groups.push({text:currentText,questionCount:currentQuestions});
  return groups.flatMap(group=>splitQuestionText(group.text,maxChars).map((part,index)=>({
    text:part,questionCount:index===0?group.questionCount:0,continued:index>0,
  })));
}

function inventoryBatches(materials, limit=12500, maxQuestions=15) {
  const packets=[];
  let regularRun=[];
  function flushRegular(){
    if(regularRun.length)packets.push(...materialBatches(regularRun,limit));
    regularRun=[];
  }
  for(const material of materials){
    if(material.duplicateOf||!material.text?.trim())continue;
    if(!['exam','homework'].includes(material.categoryGuess)){
      regularRun.push(material);
      continue;
    }
    flushRegular();
    const papers=material.categoryGuess==='exam'?examPapers(material.text):[material.text];
    const header=['【资料 '+material.id+'】',material.relativePath,'类别 '+material.categoryGuess,''].join('\n');
    const maxBody=Math.max(1,limit-header.length-1);
    for(const [paperIndex,paper] of papers.entries()){
      const identity=identifyPaper(material,paper,paperIndex);
      const title=lineRecords(paper).find(row=>isPaperHeading(row.text))?.text||
        (papers.length>1?'试卷 '+(paperIndex+1):material.name||material.relativePath);
      const groups=questionGroups(paper,maxQuestions,maxBody);
      for(const [groupIndex,group] of groups.entries()){
        const parts=splitText(group.text,maxBody);
        for(const [partIndex,part] of parts.entries()){
          const questionLabel=group.continued||partIndex>0?'续段':group.questionCount?`约 ${group.questionCount} 题`:'';
          packets.push({ids:new Set([material.id]),text:header+part,
            label:[title,questionLabel].filter(Boolean).join(' · '),
            ...identity,groupIndex,partIndex});
        }
      }
    }
  }
  flushRegular();
  return packets;
}

function pageNumber(location) {
  return Number(str(location).match(/(?:幻灯片|第|[pP](?:age)?\.?|[sS]lide)\s*(\d+)|^(\d+)\s*[页张]/)?.slice(1).find(Boolean) || 0);
}

function ocrQuoteContext(text, offset) {
  const body=clean(text);
  const positions=[...questionEntries(text).map(entry=>({...entry,level:/^[(（]/.test(entry.text)?2:1})),
    ...lineRecords(text).filter(entry=>isSectionHeading(entry.text)).map(entry=>({...entry,level:0}))]
    .sort((a,b)=>a.start-b.start).map(entry=>({...entry,offset:clean(text.slice(0,entry.start)).length}));
  const index=positions.findLastIndex(entry=>entry.offset<=offset);
  if(index<0)return {text:body};
  const entry=positions[index];
  const next=positions.slice(index+1).find(item=>item.level<=entry.level);
  let context=body.slice(entry.offset,next?.offset)+body.slice(0,positions[0].offset);
  let level=entry.level;
  for(let i=index-1;i>=0&&level>0;i--){
    if(positions[i].level>=level)continue;
    context+=body.slice(positions[i].offset,positions[i+1]?.offset);
    level=positions[i].level;
  }
  return {text:context,number:entry.level>0?entry.text.match(/\d+/)?.[0]:undefined,
    start:entry.level>0?entry.offset:undefined,end:next?.offset??body.length};
}

// A quotation match establishes provenance, not OCR accuracy or human verification.
function citationEvidence(material, location, quote, questionLabel='') {
  const result = {matched:false, type:'text', reason:''};
  const reject = reason => ({...result, reason});
  if (!material || material.duplicateOf) return reject('来源无效或为重复资料');
  if (!location || /不明|待核实|未知/.test(location)) return reject('题目位置待核实');
  const number = pageNumber(location);
  let text = material.text, page;
  const paged = ['.pptx','.ppt','.pdf'].includes(material.extension) || material.ocrPages?.length;
  if (paged) {
    const references=str(location).match(/第\s*\d+\s*页|幻灯片\s*\d+|(?:page|slide|p)\.?\s*\d+/gi)||[];
    if (!number || number > material.pageCount || references.length>1 ||
        /\d\s*[-–—~至、,，]\s*(?:第\s*)?\d/.test(location) || material.warning?.includes('编号待核实'))
      return reject('页码无效或顺序待核实');
    page = list(material.pages).find((item,i)=>(item?.pageNumber ?? i+1)===number);
    result.type = material.ocrPages?.includes(number) || page?.source === 'ocr' ? 'ocr' : 'text';
    text = page?.text ?? page;
  }
  else if (material.unit === '个工作表') {
    const sheet = list(material.pages).find(name => location.includes(name));
    if (!sheet) return reject('工作表位置待核实');
    text = text.split('【工作表：' + sheet + '】')[1]?.split('【工作表：')[0];
  }
  const needle = clean(quote), body = clean(text);
  if (needle.length < (result.type === 'ocr' ? 6 : 3) || !body.includes(needle))
    return reject('引文未匹配所引页或摘录过短');
  if (result.type === 'ocr') {
    if (!['clear','partial'].includes(page?.ocrQuality)) return reject('OCR 缺少可用的识别质量记录');
    if (page.ocrIssues?.length) return reject('OCR 页面存在识别风险 · '+page.ocrIssues.join('、'));
    if (body.indexOf(needle) !== body.lastIndexOf(needle)) return reject('OCR 引文在所引页重复，无法定位题目');
    // Include the numbered question and shared stem, so a clean short quote cannot hide missing conditions.
    const context=ocrQuoteContext(str(text),body.indexOf(needle));
    if(context.start!==undefined) result.anchor=context.start;
    if(body.indexOf(needle)+needle.length>context.end) return reject('OCR 引文跨越不同题目，需重新定位');
    const labelNumber=str(questionLabel).match(/\d+/g)?.at(-1);
    if(context.number && labelNumber && Number(context.number)!==Number(labelNumber))
      return reject('OCR 引文对应题号与提取题号不一致');
    if (hasRecognitionRisk(context.text)) return reject('OCR 同题或共享题干含无法辨认内容');
    if (page.ocrQuality === 'partial' && !hasRecognitionRisk(body))
      return reject('OCR 局部缺损未定位，需核对原页');
  }
  return {...result, matched:true};
}

const hasRecognitionRisk = value => /待核实|待确认|无法辨认|无法识别|看不清|辨认不清|字迹不清|模糊不清|(?:题干|条件|公式|文字|图示?|参数)(?:缺损|缺失|不清)|缺少(?:题干|条件|公式|文字|图示?|参数)|乱码|\[\s*(?:不清|模糊|缺字)|�|[?？]{2,}|\[(?:illegible|unclear|unreadable)\]/i.test(str(value));

function evidence(material, location, quote) {
  const result = citationEvidence(material,location,quote);
  return result.matched && result.type === 'text';
}

const questionWeight = question => question?.countable ? (question.evidenceType === 'ocr' ? 0.5 : 1) : 0;

function questionCoverage(exams, homework) {
  exams = exams.filter(q=>questionWeight(q)>0);
  homework = homework.filter(q=>questionWeight(q)>0);
  const papers = new Map();
  for (const q of exams) {
    const identity=q.paperIdentity||q.materialId;
    papers.set(identity,Math.max(papers.get(identity)||0,questionWeight(q)));
  }
  const sum = rows => rows.reduce((total,q)=>total+questionWeight(q),0);
  return {papers:papers.size,exam:exams.length,homework:homework.length,
    weightedPapers:[...papers.values()].reduce((total,weight)=>total+weight,0),
    weightedExam:sum(exams),weightedHomework:sum(homework),
    ocrExam:exams.filter(q=>q.evidenceType==='ocr').length,ocrHomework:homework.filter(q=>q.evidenceType==='ocr').length};
}

function coverageReason(coverage) {
  const c = coverage;
  return c.papers+' 份试卷 · 真题 '+c.exam+' 题 · 作业 '+c.homework+' 题'+
    (c.ocrExam || c.ocrHomework ? ' · 其中 OCR 真题 '+c.ocrExam+' 题、作业 '+c.ocrHomework+' 题按半权计分' : '');
}

function mergeInventory(parts, state) {
  const topics = new Map(), questions = new Map(), questionAliases = new Map(), ocrAnchors = new Map();
  const materials = new Map(state.materials.map(m => [m.id, m]));
  const addTopic = (name, row = {}) => {
    const key = clean(name);
    if (!key) return;
    if (!topics.has(key)) topics.set(key, { id:'t' + String(topics.size+1).padStart(3,'0'), name:str(name) });
    const topic = topics.get(key);
    topic.masteryTarget ||= str(row.masteryTarget);
    topic.priorityReason ||= str(row.priorityReason);
  };
  for (const { data, ids, paperIdentity, paperHeading, paperIdentitySource, paperIdentityConfidence, paperIndex } of parts) {
    state.notes.push(...names(data.notes));
    for (const row of list(data.topics)) addTopic(row?.name, row);
    for (const row of list(data.questions)) {
      if (!row) continue;
      const m = materials.get(row.materialId);
      const label = str(row.questionLabel), location = str(row.location), summary = str(row.summary);
      if (!m || !ids.has(m.id) || m.duplicateOf) {
        state.notes.push('题目来源无效，已排除 ' + label + ' ' + summary);
        continue;
      }
      if (['answer','courseware','supplement'].includes(m.categoryGuess)) continue;
      const category = ['exam','homework'].includes(m.categoryGuess) ? m.categoryGuess :
        (['exam','homework'].includes(row.category) ? row.category : 'other');
      if (m.categoryGuess === 'other' && category !== 'other') m.categoryGuess = category;
      const descriptor=!paperIdentity&&category==='exam'?paperIdentityForQuestion(m,row):null;
      const identity=paperIdentity||descriptor?.paperIdentity||'material:'+m.id;
      const labelKey = [m.id, category, identity, clean(label) || clean(summary), pageNumber(location) || clean(location)].join('|');
      const tags = names(row.topicNames);
      tags.forEach(name => addTopic(name));
      const citation = citationEvidence(m,location,row.quote,label);
      const anchorKey=citation.type==='ocr'&&citation.anchor!==undefined ? [m.id,category,pageNumber(location),'ocr',citation.anchor].join('|') : '';
      const alias=questionAliases.get(labelKey), aliasQuestion=questions.get(alias);
      const compatible=!aliasQuestion || citation.anchor===undefined || aliasQuestion.evidenceAnchor===undefined || aliasQuestion.evidenceAnchor===citation.anchor;
      const key=(anchorKey&&ocrAnchors.get(anchorKey)) || (compatible&&alias) || anchorKey || labelKey;
      questionAliases.set(labelKey,key);
      if(anchorKey)ocrAnchors.set(anchorKey,key);
      const exclusionReason = category === 'other' ? '资料类别待核实' :
        !label || /待|不明/.test(label) ? '原题号待核实' :
        !summary ? '题干为空' :
        str(row.damageNote) || (hasRecognitionRisk(summary) ? '题干含识别缺损或待核实内容' : '') ||
        (row.countable === false ? '模型标记不可计分' : '') ||
        (!(citation.type === 'ocr' ? ['已核实','OCR 匹配'] : ['已核实']).includes(row.status) ? '题目识别状态待核实' : '') ||
        (!citation.matched ? citation.reason : '');
      const countable = !exclusionReason;
      const previous = questions.get(key);
      const question = { id:previous?.id || 'q'+String(questions.size+1).padStart(4,'0'), materialId:m.id,
        paperIdentity:identity,paperHeading:str(paperHeading||descriptor?.paperHeading),
        paperIdentitySource:paperIdentitySource||descriptor?.paperIdentitySource||'material-fallback',
        paperIdentityConfidence:Number(paperIdentityConfidence||descriptor?.paperIdentityConfidence)||0.5,
        paperIndex:Number.isInteger(paperIndex)?paperIndex:(descriptor?.paperIndex||0),
        questionLabel:label || '题号待核实', location, summary, category, topicNames:tags,
        quote:str(row.quote), damageNote:str(row.damageNote), evidenceType:citation.type, evidenceAnchor:citation.anchor, exclusionReason,
        countable, scoreWeight:countable ? (citation.type === 'ocr' ? 0.5 : 1) : 0,
        status:countable ? (citation.type === 'ocr' ? 'OCR 匹配' : '已核实') : '待核实' };
      if (!previous || (!previous.countable && countable)) questions.set(key,question);
      else if (previous.countable === countable) previous.topicNames = names([...previous.topicNames,...tags]);
    }
  }
  state.questions = [...questions.values()];
  state.topics = [...topics.values()];
  for (const m of state.materials.filter(m => !m.duplicateOf && ['exam','homework'].includes(m.categoryGuess))) {
    if (!state.questions.some(q => q.materialId === m.id)) state.notes.push(m.relativePath + ' 未提取到题目');
  }
  if (!state.topics.length) throw new Error('未能识别考点，请检查资料分类、扫描识别结果及所选模型。');
  state.inventoryTopics = state.topics;
  state.inventoryNotes = [...new Set(state.notes)];
}

module.exports = { list, names, str, clean, evidence, citationEvidence, questionWeight, questionCoverage, coverageReason,
  mergeInventory, materialBatches, inventoryBatches, pageNumber, normalizePaperHeading, paperDescriptors,
  paperIdentityForQuestion, ensurePaperIdentities };
