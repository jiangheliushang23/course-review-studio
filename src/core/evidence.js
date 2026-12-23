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

module.exports = { list, names, str, clean, evidence, mergeInventory, materialBatches, pageNumber };
