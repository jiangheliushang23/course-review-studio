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
  return /^(?:(?:19|20)\d{2}\s*[-–—~至]\s*(?:19|20)\d{2}(?:\s*(?:学年|年|第|[《【])|\s+[^\n]{0,24}(?:试卷|试题|考试))|未标年份附卷|第[一二三四五六七八九十\d]+套(?:试卷|试题)|(?:期中|期末)(?:考试|试卷|试题))/.test(line);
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
  let paper='',section='';
  for(const row of lineRecords(text)){
    if(row.start>=offset)break;
    if(isPaperHeading(row.text))paper=row.text;
    if(isSectionHeading(row.text))section=row.text;
  }
  return [...new Set([paper,section].filter(Boolean))].join('\n');
}

function questionGroups(text, maxQuestions, maxChars) {
  const entries=questionEntries(text);
  if(!entries.length)return splitText(text,maxChars).map((part,index)=>({text:part,questionCount:0,continued:index>0}));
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
  return groups.flatMap(group=>splitText(group.text,maxChars).map((part,index)=>({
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
      const title=lineRecords(paper).find(row=>isPaperHeading(row.text))?.text||
        (papers.length>1?'试卷 '+(paperIndex+1):material.name||material.relativePath);
      const groups=questionGroups(paper,maxQuestions,maxBody);
      for(const [groupIndex,group] of groups.entries()){
        const parts=splitText(group.text,maxBody);
        for(const [partIndex,part] of parts.entries()){
          const questionLabel=group.continued||partIndex>0?'续段':group.questionCount?`约 ${group.questionCount} 题`:'';
          packets.push({ids:new Set([material.id]),text:header+part,
            label:[title,questionLabel].filter(Boolean).join(' · '),
            paperIndex,groupIndex,partIndex});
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

// A model-provided reference is only verified when its quotation matches the cited page.
function evidence(material, location, quote) {
  if (!material || material.duplicateOf || !location || /不明|待核实|未知/.test(location)) return false;
  const number = pageNumber(location);
  let text = material.text;
  if (['.pptx','.ppt','.pdf'].includes(material.extension)) {
    if (!number || number > material.pageCount || material.ocrPages?.includes(number) ||
        material.warning?.includes('编号待核实')) return false;
    const page = material.pages[number - 1];
    text = page?.text ?? page;
  } else if (material.ocrPages?.length) return false;
  else if (material.unit === '个工作表') {
    const sheet = material.pages.find(name => location.includes(name));
    if (!sheet) return false;
    text = text.split('【工作表：' + sheet + '】')[1]?.split('【工作表：')[0];
  }
  return clean(quote).length >= 3 && clean(text).includes(clean(quote));
}

function mergeInventory(parts, state) {
  const topics = new Map(), questions = new Map();
  const materials = new Map(state.materials.map(m => [m.id, m]));
  const addTopic = (name, row = {}) => {
    const key = clean(name);
    if (!key) return;
    if (!topics.has(key)) topics.set(key, { id:'t' + String(topics.size+1).padStart(3,'0'), name:str(name) });
    const topic = topics.get(key);
    topic.masteryTarget ||= str(row.masteryTarget);
    topic.priorityReason ||= str(row.priorityReason);
  };
  for (const { data, ids } of parts) {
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
      const key = [m.id, category, clean(label) || clean(summary), pageNumber(location) || clean(location)].join('|');
      const tags = names(row.topicNames);
      tags.forEach(name => addTopic(name));
      if (questions.has(key)) {
        const q = questions.get(key);
        q.topicNames = names([...q.topicNames,...tags]);
        continue;
      }
      const verified = category !== 'other' && label && !/待|不明/.test(label) && row.status === '已核实' &&
        !str(row.damageNote) && row.countable !== false && evidence(m,location,row.quote);
      questions.set(key, { id:'q'+String(questions.size+1).padStart(4,'0'), materialId:m.id,
        questionLabel:label || '题号待核实', location, summary, category, topicNames:tags,
        quote:str(row.quote), damageNote:str(row.damageNote), countable:!!verified, status:verified ? '已核实' : '待核实' });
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

module.exports = { list, names, str, clean, evidence, mergeInventory, materialBatches, inventoryBatches, pageNumber };
