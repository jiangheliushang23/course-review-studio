const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const http = require('http');
const https = require('https');
const dns = require('dns');
const net = require('net');
const { execFile } = require('child_process');
const { promisify } = require('util');
const { DOMParser } = require('@xmldom/xmldom');
const { pathToFileURL } = require('url');
const AdmZip = require('adm-zip');
const mammoth = require('mammoth');
const { PDFParse } = require('pdf-parse');
const XLSX = require('xlsx');

const execFileAsync = promisify(execFile);
const SUPPORTED = new Set(['.pdf', '.ppt', '.pptx', '.doc', '.docx', '.xls', '.xlsx', '.xlsm', '.csv', '.txt', '.md', '.jpg', '.jpeg', '.png', '.webp', '.zip']);
const GENERATED_DIRS = new Set(['node_modules', '.git', 'output', 'tmp', 'dist']);
const CATEGORY_RULES = [
  ['supplement', ['网上', '补充', '参考', 'extra', 'supplement', 'additional']],
  ['answer', ['答案', '解析', '解答', 'solution', 'answer', 'key']],
  ['exam', ['往年', '历年', '试卷', '真题', '模拟题', '考试', 'exam', 'paper', 'test']],
  ['homework', ['作业', '习题', '练习', 'homework', 'assignment', 'exercise']],
  ['courseware', ['课件', '讲义', '教学', 'lecture', 'slides', 'slide', 'ppt']],
];

function classify(relativePath) {
  const haystack = relativePath.replace(/\\/g, '/').toLowerCase();
  for (const [category, terms] of CATEGORY_RULES) {
    if (terms.some((term) => haystack.includes(term.toLowerCase()))) return category;
  }
  return 'other';
}

function decodeXml(value) {
  return String(value || '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'");
}

function fileHash(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

function isSupported(filePath) {
  if (/^https?:\/\//i.test(String(filePath))) return true;
  return SUPPORTED.has(path.extname(filePath).toLowerCase());
}

function walkFiles(root, { excludePaths = [], onError } = {}) {
  const output = [];
  const excluded = excludePaths.map(dir => path.resolve(dir)).filter(dir => {
    const relative = path.relative(root, dir);
    return relative && relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative);
  });
  function visit(current) {
    try {
      const stat = fs.lstatSync(current);
      if (stat.isSymbolicLink()) return;
      if (stat.isDirectory()) {
        if (current !== root && (GENERATED_DIRS.has(path.basename(current).toLowerCase()) ||
          excluded.some(dir => path.relative(dir, current) === ''))) return;
        for (const entry of fs.readdirSync(current)) visit(path.join(current, entry));
        return;
      }
      if (stat.isFile() && isSupported(current)) output.push(current);
    } catch (error) {
      if (!onError) throw error;
      onError(error, current);
    }
  }
  visit(root);
  return output.sort((a, b) => a.localeCompare(b));
}

function normalizeInputs(inputPaths, options = {}) {
  const files = [];
  for (const input of inputPaths || []) {
    if (!input) continue;
    if (/^https?:\/\//i.test(String(input))) {
      files.push(String(input));
      continue;
    }
    try {
      const stat = fs.statSync(input);
      if (stat.isDirectory()) files.push(...walkFiles(input, options));
      else if (stat.isFile() && isSupported(input)) files.push(input);
      else throw new Error('暂不支持此格式 ' + input);
    } catch (error) {
      if (options.onError) options.onError(error, input);
      else if (error.code === 'ENOENT') throw new Error('资料不存在，请移除或重新选择 ' + input);
      else throw error;
    }
  }
  const unique = [...new Set(files)];
  if (unique.length > 300) throw new Error('一次最多导入 300 个文件，请分组选择资料。');
  return unique;
}

async function extractPdf(buffer) {
  const parser = new PDFParse({ data: buffer });
  try {
    const result = await parser.getText();
    const pages = (result.pages || []).map((page) => ({ pageNumber: page.num, text: page.text || '' }));
    const visionPages = pages.filter((page) => page.text.trim().length < 40).map((page) => page.pageNumber).filter(Number.isFinite);
    let scannedPages = [];
    if (visionPages.length) {
      const screenshots = await parser.getScreenshot({
        scale: 1,
        partial: visionPages,
        desiredWidth: 1200,
        imageDataUrl: true,
        imageBuffer: false,
      });
      scannedPages = (screenshots.pages || []).map((page) => ({ pageNumber: page.pageNumber, dataUrl: page.dataUrl }));
    }
    const markedText = pages.length
      ? pages.map((page) => `【PDF 阅读器第 ${page.pageNumber} 页】\n${page.text}`).join('\n\n')
      : (result.text || '');
    return { text: markedText, pageCount: result.total || null, unit: '页', pages, visionPages: scannedPages };
  } finally {
    await parser.destroy();
  }
}

function extractPptx(buffer) {
  const zip = new AdmZip(buffer);
  const xml = name => new DOMParser().parseFromString(zip.readAsText(name) || '<empty/>', 'text/xml');
  const order = Array.from(xml('ppt/presentation.xml').getElementsByTagNameNS('*', 'sldId'));
  const rels = Array.from(xml('ppt/_rels/presentation.xml.rels').getElementsByTagNameNS('*', 'Relationship'));
  const targets = new Map(rels.map(rel => [rel.getAttribute('Id'), rel.getAttribute('Target')]));
  const entries = order.length ? order.map(node => {
    const rel = Array.from(node.attributes).find(a => a.localName === 'id' && a.prefix);
    const target = targets.get(rel?.value);
    const entry = target && zip.getEntry(path.posix.resolve('/ppt', target).slice(1));
    if (!entry) throw new Error('幻灯片顺序与文件内容不一致');
    return entry;
  }) : zip.getEntries().filter(e => /^ppt\/slides\/slide\d+\.xml$/i.test(e.entryName))
    .sort((a,b) => a.entryName.localeCompare(b.entryName, 'en', {numeric:true}));
  const slides = entries.map((entry, index) => {
    const xml = entry.getData().toString('utf8');
    const texts = [...xml.matchAll(/<(?:a|m):t(?:\s[^>]*)?>([\s\S]*?)<\/(?:a|m):t>/g)].map((match) => decodeXml(match[1]));
    return `【幻灯片 ${index + 1}】\n${texts.join(' ')}`.trim();
  });
  return { text: slides.join('\n\n'), pageCount: slides.length, pages: slides, warning: order.length ? null : '缺少放映顺序，幻灯片编号待核实' };
}

async function convertLegacy(filePath, tempRoot, format) {
  const dir = fs.mkdtempSync(path.join(tempRoot, 'convert-'));
  const file = path.join(dir, 'source' + path.extname(filePath));
  const output = path.join(dir, 'source.' + format);
  const options = { timeout: 90000, windowsHide: true };
  fs.copyFileSync(filePath, file);
  const office = path.join(process.env.ProgramFiles || 'C:\\Program Files', 'LibreOffice', 'program', 'soffice.com');
  if (fs.existsSync(office)) {
    try {
      await execFileAsync(office, ['-env:UserInstallation=' + pathToFileURL(path.join(tempRoot, 'lo')).href,
        '--headless', '--convert-to', format, '--outdir', dir, file], options);
      if (fs.existsSync(output)) return output;
    } catch { /* Fall back to desktop Office. */ }
  }
  const ppt = format === 'pptx';
  const command = [
    '$ErrorActionPreference = "Stop"',
    '$office = New-Object -ComObject ' + (ppt ? 'PowerPoint' : 'Word') + '.Application',
    'try { $office.AutomationSecurity = 3',
    ppt ? '$doc = $office.Presentations.Open($env:CRS_SOURCE, $true, $false, $false)' :
      '$doc = $office.Documents.Open($env:CRS_SOURCE, $false, $true, $false)',
    ppt ? '$doc.SaveAs($env:CRS_OUTPUT, 24)' : '$doc.SaveAs2($env:CRS_OUTPUT, 16)',
    '} finally { if ($doc) { ' + (ppt ? '$doc.Close()' : '$doc.Close(0)') + ' }',
    'if (!$office.Visible) { $office.Quit() } }',
  ].join('; ');
  try {
    await execFileAsync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command],
      { ...options, env: { ...process.env, CRS_SOURCE: file, CRS_OUTPUT: output } });
    if (fs.existsSync(output)) return output;
  } catch { /* The caller records an extraction warning. */ }
  return null;
}

function isPrivateAddress(address) {
  const family = net.isIP(address);
  if (family === 4) {
    const parts = address.split('.').map(Number);
    const [a, b] = parts;
    return a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) ||
      (a === 100 && b >= 64 && b <= 127) || a >= 224;
  }
  if (family === 6) {
    const lower = new URL('http://[' + address + ']').hostname.slice(1,-1);
    if (lower.startsWith('::ffff:')) return isPrivateAddress(lower.slice(7));
    return !/^[23]/.test(lower) || lower === '::' || lower === '::1' || lower.startsWith('fc') || lower.startsWith('fd') ||
      lower.startsWith('fe8') || lower.startsWith('fe9') || lower.startsWith('fea') || lower.startsWith('feb') ||
      lower.startsWith('::ffff:127.') || lower.startsWith('::ffff:10.') || lower.startsWith('::ffff:192.168.');
  }
  return true;
}

async function safeLookup(hostname, options, callback) {
  try {
    const records = await dns.promises.lookup(hostname, { all: true, verbatim: true });
    if (!records.length || records.some((record) => isPrivateAddress(record.address))) {
      callback(new Error('网页地址解析到本地或私有网络，已拒绝访问。'));
      return;
    }
    if (options?.all) callback(null, records);
    else {
      const chosen = options?.family ? records.find((record) => record.family === options.family) : records[0];
      if (!chosen) callback(new Error('网页地址没有可用的公网 IP 地址。'));
      else callback(null, chosen.address, chosen.family);
    }
  } catch (error) {
    callback(error);
  }
}

async function requestPublicUrl(inputUrl, redirects = 0) {
  const url = new URL(inputUrl);
  if (!['http:', 'https:'].includes(url.protocol)) throw new Error('网页链接必须以 http:// 或 https:// 开头。');
  if (url.username || url.password) throw new Error('网页链接中不能包含用户名或密码。');
  const hostname = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (['localhost', 'localhost.localdomain'].includes(hostname) || (net.isIP(hostname) && isPrivateAddress(hostname))) {
    throw new Error('不支持 localhost 或私有网络网页地址。');
  }
  const transport = url.protocol === 'https:' ? https : http;
  const result = await new Promise((resolve, reject) => {
    const request = transport.request(url, {
      method: 'GET',
      lookup: safeLookup,
      headers: { 'User-Agent': 'CourseReviewStudio/0.1', Accept: 'text/html,text/plain,application/xhtml+xml' },
      timeout: 12000,
    }, (response) => {
      if ([301, 302, 303, 307, 308].includes(response.statusCode)) {
        response.resume();
        resolve({ redirect: response.headers.location, status: response.statusCode });
        return;
      }
      if (response.statusCode < 200 || response.statusCode >= 300) {
        response.resume();
        reject(new Error(`网页请求失败，HTTP ${response.statusCode}。`));
        return;
      }
      const contentType = String(response.headers['content-type'] || '').toLowerCase();
      if (contentType && !/(text\/html|text\/plain|application\/xhtml\+xml)/.test(contentType)) {
        response.resume();
        reject(new Error(`网页内容类型不受支持：${contentType}`));
        return;
      }
      const chunks = [];
      let bytes = 0;
      response.on('data', (chunk) => {
        bytes += chunk.length;
        if (bytes > 8 * 1024 * 1024) {
          request.destroy(new Error('网页正文超过 8 MB 限制。'));
          return;
        }
        chunks.push(chunk);
      });
      response.on('end', () => resolve({ body: Buffer.concat(chunks).toString('utf8'), contentType }));
    });
    request.on('timeout', () => request.destroy(new Error('网页请求超时。')));
    request.on('error', reject);
    request.end();
  });
  if (result.redirect) {
    if (redirects >= 5) throw new Error('网页重定向次数过多。');
    return requestPublicUrl(new URL(result.redirect, url).toString(), redirects + 1);
  }
  return result;
}

function extractHtmlText(html) {
  const title = decodeXml(String(html).match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] || '');
  const text = decodeXml(String(html)
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style|noscript|svg)[^>]*>[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<\/(p|div|article|section|h[1-6]|li|tr|br|main)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
      .replace(/&#(\d+);/g, (_match, code) => {
        try { return String.fromCodePoint(Number(code)); } catch { return ' '; }
      })
    .replace(/&#x([0-9a-f]+);/gi, (_match, code) => {
      try { return String.fromCodePoint(parseInt(code, 16)); } catch { return ' '; }
    })
    .replace(/&nbsp;/g, ' ')
    .replace(/[ \t\r\f]+/g, ' ')
    .replace(/\n\s*\n+/g, '\n\n')
    .trim());
  return { title, text };
}

async function extractOne(filePath, root, tempRoot) {
  if (/^https?:\/\//i.test(String(filePath))) {
    const fetched = await requestPublicUrl(filePath);
    const page = extractHtmlText(fetched.body);
    return {
      id: '', path: filePath, relativePath: page.title || filePath, name: page.title || filePath,
      extension: '.url', categoryGuess: 'supplement', size: Buffer.byteLength(fetched.body),
      sha256: fileHash(Buffer.from(fetched.body)), text: `网页：${new URL(filePath).hostname}\n标题：${page.title}\n\n${page.text}`,
      pageCount: null, pages: [], imageDataUrl: null, visionPages: [], warning: null,
    };
  }
  const extension = path.extname(filePath).toLowerCase();
  const buffer = fs.readFileSync(filePath);
  const relativePath = path.relative(root, filePath) || path.basename(filePath);
  const base = {
    path: filePath,
    relativePath,
    name: path.basename(filePath),
    extension,
    categoryGuess: classify(relativePath),
    size: buffer.length,
    sha256: fileHash(buffer),
    text: '',
    pageCount: null,
    pages: [],
    imageDataUrl: null,
    warning: null,
  };

  if (extension === '.pdf') {
    try {
      const result = await extractPdf(buffer);
      return { ...base, ...result };
    } catch (error) {
      return { ...base, warning: `PDF 提取失败：${error.message}` };
    }
  }
  if (extension === '.pptx') {
    try {
      return { ...base, ...extractPptx(buffer), unit: '张' };
    } catch (error) {
      return { ...base, warning: `PPTX 提取失败：${error.message}` };
    }
  }
  if (extension === '.ppt') {
    const converted = await convertLegacy(filePath, tempRoot, 'pptx');
    if (converted) {
      try {
        const result = extractPptx(fs.readFileSync(converted));
        return { ...base, ...result, unit: '张', warning: result.warning };
      } catch (error) {
        return { ...base, warning: `旧版 PPT 转换后提取失败：${error.message}` };
      }
    }
    return { ...base, warning: '未能提取旧版 PPT。请安装 LibreOffice 或桌面版 PowerPoint 后重试，或另存为 PPTX。' };
  }
  if (extension === '.docx') {
    try {
      const result = await mammoth.extractRawText({ buffer });
      return { ...base, text: result.value || '', warning: result.messages?.length ? result.messages.map((item) => item.message).join('；') : null };
    } catch (error) {
      return { ...base, warning: `DOCX 提取失败：${error.message}` };
    }
  }
  if (extension === '.doc') {
    const converted = await convertLegacy(filePath, tempRoot, 'docx');
    if (converted) {
      try {
        const result = await mammoth.extractRawText({ path: converted });
        return { ...base, text: result.value || '', warning: null };
      } catch (error) {
        return { ...base, warning: `旧版 DOC 转换后提取失败：${error.message}` };
      }
    }
    return { ...base, warning: '未能提取旧版 DOC。请安装 LibreOffice 或桌面版 Word 后重试，或另存为 DOCX。' };
  }
  if (['.xls', '.xlsx', '.xlsm', '.csv'].includes(extension)) {
    try {
      const workbook = XLSX.read(buffer, { type: 'buffer', cellText: true, cellDates: true });
      const sheets = workbook.SheetNames.map((sheetName) => {
        const sheet = workbook.Sheets[sheetName];
        return `【工作表：${sheetName}】\n${XLSX.utils.sheet_to_csv(sheet, { blankrows: false })}`;
      });
      return { ...base, text: sheets.join('\n\n'), pageCount: workbook.SheetNames.length, unit: '个工作表', pages: workbook.SheetNames };
    } catch (error) {
      return { ...base, warning: `Excel 提取失败：${error.message}` };
    }
  }
  if (extension === '.zip') {
    const outputDir = path.join(tempRoot, `zip-${crypto.randomUUID()}`);
    fs.mkdirSync(outputDir, { recursive: true });
    try {
      const zip = new AdmZip(buffer);
      const allEntries = zip.getEntries().filter(entry => !entry.isDirectory);
      const entries = allEntries.slice(0, 300);
      const nested = [];
      let uncompressedBytes = 0;
      for (const entry of entries) {
        const declaredSize = Number(entry.header?.size || 0);
        if (declaredSize > 50 * 1024 * 1024 || uncompressedBytes + declaredSize > 150 * 1024 * 1024) continue;
        const extracted = path.resolve(outputDir, entry.entryName);
        if (entry.entryName.includes(':') || nested.includes(extracted)) continue;
        if (!extracted.startsWith(`${path.resolve(outputDir)}${path.sep}`)) continue;
        if (!isSupported(extracted) || path.extname(extracted).toLowerCase() === '.zip') continue;
        fs.mkdirSync(path.dirname(extracted), { recursive: true });
        fs.writeFileSync(extracted, entry.getData());
        uncompressedBytes += declaredSize;
        if (fs.existsSync(extracted) && isSupported(extracted) && path.extname(extracted).toLowerCase() !== '.zip') nested.push(extracted);
      }
      const children = [];
      for (const nestedPath of nested) {
        const child = await extractOne(nestedPath, outputDir, tempRoot);
        child.relativePath = `${relativePath} :: ${path.relative(outputDir, nestedPath)}`;
        child.name = path.basename(nestedPath);
        if (child.categoryGuess === 'other') child.categoryGuess = base.categoryGuess;
        child.sourceArchivePath = filePath;
        child.path = filePath;
        children.push(child);
      }
      const visionPages = children.flatMap((child) => (child.visionPages || []).map((page) => ({ ...page, label: `${child.relativePath} · 第 ${page.pageNumber} 页` })));
      const imagePages = children.filter((child) => child.imageDataUrl).map((child) => ({ dataUrl: child.imageDataUrl, label: child.relativePath }));
      return { ...base, text: children.map((item) => `[${item.relativePath}]\n${item.text}`).join('\n\n'), visionPages: [...visionPages, ...imagePages], children, warning: children.length ? (allEntries.length > children.length ? '压缩包内跳过 ' + (allEntries.length - children.length) + ' 个不支持或超过限制的条目' : null) : '压缩包内没有可提取的支持格式文件。' };
    } catch (error) {
      return { ...base, warning: `ZIP 提取失败：${error.message}` };
    }
  }
  if (['.txt', '.md'].includes(extension)) return { ...base, text: buffer.toString('utf8') };
  if (['.jpg', '.jpeg', '.png', '.webp'].includes(extension)) {
    const mime = extension === '.jpg' || extension === '.jpeg' ? 'image/jpeg' : `image/${extension.slice(1)}`;
    return { ...base, imageDataUrl: `data:${mime};base64,${buffer.toString('base64')}`, pageCount: 1, unit: '张', warning: null };
  }
  return base;
}

async function extractMaterials(inputPaths, onProgress, options = {}) {
  const files = normalizeInputs(inputPaths, options);
  const localInputs = (inputPaths || []).filter((input) => !/^https?:\/\//i.test(String(input)) && fs.existsSync(input));
  const firstLocal = localInputs[0];
  const root = localInputs.length === 1 && fs.statSync(firstLocal).isDirectory()
    ? firstLocal
    : (firstLocal ? path.dirname(firstLocal) : process.cwd());
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'course-review-studio-'));
  const materials = [];
  try {
    for (let index = 0; index < files.length; index += 1) {
      const material = await extractOne(files[index], root, tempRoot);
      material.id = `m${String(index + 1).padStart(4, '0')}`;
      materials.push(material);
      onProgress?.({ current: index + 1, total: files.length, name: material.relativePath });
    }
    const byHash = new Map();
    for (const material of materials) {
      const existing = byHash.get(material.sha256);
      material.duplicateOf = existing?.id || null;
      if (!existing) byHash.set(material.sha256, material);
    }
    return { materials, root, tempRoot };
  } catch (error) {
    fs.rmSync(tempRoot, { recursive: true, force: true });
    throw error;
  }
}

module.exports = {
  extractMaterials,
  classify,
  normalizeInputs,
  extractHtmlText,
  isPrivateAddress,
};
