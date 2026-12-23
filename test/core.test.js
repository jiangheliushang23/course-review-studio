const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const AdmZip = require('adm-zip');
const XLSX = require('xlsx');
const { extractMaterials, extractHtmlText, isPrivateAddress } = require('../src/core/extractor');
const { renderReviewHtml } = require('../src/core/html');

function tempDir() { return fs.mkdtempSync(path.join(os.tmpdir(), 'crs-test-')); }

test('extracts Excel sheets and zip contents while rejecting zip traversal', async () => {
  const root = tempDir();
  try {
    const workbook = XLSX.utils.book_new();
    const sheet = XLSX.utils.aoa_to_sheet([['题号', '考点'], ['一.1', '信道容量']]);
    XLSX.utils.book_append_sheet(workbook, sheet, '题目');
    const excelPath = path.join(root, '作业.xlsx');
    fs.writeFileSync(excelPath, XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' }));

    const zipPath = path.join(root, '历年试卷.zip');
    const zip = new AdmZip();
    zip.addFile('../outside.txt', Buffer.from('must not escape'));
    zip.addFile('2025/试卷.md', Buffer.from('# 试卷\n## 三.1 香农容量', 'utf8'));
    zip.writeZip(zipPath);

    const result = await extractMaterials([root]);
    const excel = result.materials.find((item) => item.extension === '.xlsx');
    const archive = result.materials.find((item) => item.extension === '.zip');
    assert.match(excel.text, /工作表：题目/);
    assert.match(excel.text, /信道容量/);
    assert.equal(excel.unit, '个工作表');
    assert.match(archive.text, /香农容量/);
    assert.equal(archive.children.length, 2);
    assert.equal(fs.existsSync(path.resolve(result.tempRoot, 'outside.txt')), false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('sanitizes HTML snippets and identifies private addresses', () => {
  const result = extractHtmlText('<title>课程 &amp; 复习</title><script>secret()</script><h1>香农&#x5BB9;&#x91CF;</h1><p>A &gt; B</p>');
  assert.equal(result.title, '课程 & 复习');
  assert.match(result.text, /香农容量/);
  assert.match(result.text, /A > B/);
  assert.doesNotMatch(result.text, /secret/);
  assert.equal(isPrivateAddress('127.0.0.1'), true);
  assert.equal(isPrivateAddress('192.168.1.4'), true);
  assert.equal(isPrivateAddress('8.8.8.8'), false);
  assert.equal(isPrivateAddress('::ffff:10.0.0.2'), true);
});

test('packages image input for vision OCR and blocks private web pages', async () => {
  const root = tempDir();
  let result;
  try {
    const imagePath = path.join(root, 'scan.png');
    const pixel = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/F2kAAAAASUVORK5CYII=', 'base64');
    fs.writeFileSync(imagePath, pixel);
    result = await extractMaterials([imagePath]);
    assert.match(result.materials[0].imageDataUrl, /^data:image\/png;base64,/);
  } finally {
    if (result?.tempRoot) fs.rmSync(result.tempRoot, { recursive: true, force: true });
    fs.rmSync(root, { recursive: true, force: true });
  }
  await assert.rejects(() => extractMaterials(['http://127.0.0.1/private']), /私有网络/);
});

test('renders an offline guide with escaped source data and working anchors', () => {
  const root = tempDir();
  try {
    const sourcePath = path.join(root, '课件.pdf');
    fs.writeFileSync(sourcePath, 'placeholder');
    const output = renderReviewHtml({
      courseName: '<通信原理>',
      generatedAt: '2026-12-23T00:00:00.000Z',
      materials: [{ id: 'm0001', path: sourcePath, relativePath: '课件.pdf', extension: '.pdf', categoryGuess: 'courseware', pageCount: 20, unit: '页' }],
      topics: [{ id: 't001', name: '<脚本>', priorityRank: 1, masteryTarget: '能解释', teacherLocations: [{ materialId: 'm0001', location: '第 12 页' }] }],
      questions: [],
      routes: { t001: { read: '第 12 页', basic: '作业一', integrated: '真题三', selfCheck: '说明适用条件', answer: '独立检查' } },
      notes: [],
    }, root);
    const html = fs.readFileSync(output, 'utf8');
    assert.match(html, /&lt;通信原理&gt;/);
    assert.match(html, /&lt;脚本&gt;/);
    assert.match(html, /#page=12/);
    assert.match(html, /<details>/);
    assert.doesNotMatch(html, /<details open>/);
    assert.match(html, /作业一/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
