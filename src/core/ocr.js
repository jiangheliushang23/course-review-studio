const OCR_QUALITIES = new Set(['clear','partial','unreadable']);
const text = value => typeof value === 'string' ? value.trim() : '';

function normalizeOcrPages(data, expectedPages, allowLegacy = false) {
  const fail = () => { throw new Error('扫描识别的页码、文字或质量记录不完整，断点保留待重试。'); };
  if (!Array.isArray(data?.pages) || data.pages.length !== expectedPages.length) fail();
  const expected = new Set(expectedPages);
  const pages = new Map();
  for (const row of data.pages) {
    const number = Number(row?.pageNumber);
    if (!Number.isInteger(number) || !expected.has(number) || pages.has(number) || typeof row?.text !== 'string') fail();
    const legacy = allowLegacy && row.quality === undefined && row.issues === undefined;
    if (!legacy && (!OCR_QUALITIES.has(row.quality) || !Array.isArray(row.issues) ||
        row.issues.some(issue => typeof issue !== 'string' || !issue.trim()))) fail();
    if (!legacy && row.quality !== 'unreadable' && !text(row.text)) fail();
    pages.set(number, {pageNumber:number, text:text(row.text), source:'ocr',
      ocrQuality:legacy?'unassessed':row.quality, ocrIssues:legacy?[]:row.issues.map(text)});
  }
  return expectedPages.map(number => pages.get(number));
}

function applyOcrPages(material, pages) {
  material.pages ||= [];
  for (const page of pages) {
    const index = material.pages.findIndex((item,i) => (item?.pageNumber ?? i+1) === page.pageNumber);
    const previous = index < 0 ? null : material.pages[index];
    const nativeText = previous?.source === 'ocr' ? previous.nativeText :
      typeof previous === 'string' ? previous : previous?.text;
    const value = {...page, ...(nativeText ? {nativeText} : {})};
    if (index < 0) material.pages.push(value);
    else material.pages[index] = value;
  }
  material.pages.sort((a,b) => a.pageNumber-b.pageNumber);
  material.ocrPages = [...new Set([...(material.ocrPages || []),...pages.map(page=>page.pageNumber)])].sort((a,b)=>a-b);
  material.text = material.pages.map((page,i) => {
    const number = page.pageNumber ?? i+1;
    return (page.source === 'ocr' ? `【OCR 第 ${number} 页】` : `【PDF 阅读器第 ${number} 页】`)+'\n'+page.text;
  }).join('\n\n');
}

module.exports = { normalizeOcrPages, applyOcrPages };
