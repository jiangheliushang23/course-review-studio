const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { saveProfile } = require('../src/core/profiles');
const { runStage } = require('../src/core/pipeline');

test('automatically splits an inventory batch after an explicit context-limit error', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'crs-adaptive-inventory-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const sourceDir = path.join(root, 'sources');
  const outputDir = path.join(root, 'output');
  fs.mkdirSync(sourceDir, { recursive: true });
  const lines = ['2025 年期末考试'];
  for (let i = 1; i <= 44; i++) lines.push(`${i}. 计算第 ${i} 题的信道容量，给定带宽、信噪比以及完整的传输条件。` + '补充条件'.repeat(8));
  fs.writeFileSync(path.join(sourceDir, '往年试卷.md'), lines.join('\n'), 'utf8');

  const app = { getPath: () => path.join(root, 'settings') };
  const profile = await saveProfile(app, null, {
    name: '上下文测试服务', baseUrl: 'http://127.0.0.1:18766/v1', models: ['inventory-test'], stream: true,
  });
  const requests = [];
  let failed = false;
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url, 'http://127.0.0.1:18766/v1/chat/completions');
    const request = JSON.parse(options.body);
    const content = request.messages[1].content;
    requests.push(content);
    if (!failed && content.length > 3000) {
      failed = true;
      return Response.json({ error: { message: 'maximum context length exceeded', code: 'context_length_exceeded' } }, { status: 500 });
    }
    const materialId = content.match(/【资料 (m\d+)】/)?.[1] || 'm0001';
    return Response.json({ choices: [{ message: { content: JSON.stringify({
      questions: [{ materialId, category: 'exam', questionLabel: '一.1', location: '第 1 页',
        summary: '信道容量', quote: '信道容量', topicNames: ['信道容量'], status: '已核实', damageNote: '' }],
      topics: [{ name: '信道容量', masteryTarget: '会计算' }],
    }) } }], usage: { total_tokens: 20 } });
  });

  const events = [];
  const result = await runStage({
    sourcePaths: [sourceDir], outputDir, app, safeStorage: null, courseName: '上下文测试',
    categories: {}, defaultSelection: { profileId: profile.id, model: 'inventory-test' },
  }, 'inventory', event => events.push(event));

  assert.equal(requests.length, 3);
  assert.match(events.find(event => event.type === 'warning')?.message || '', /自动拆成 2 个小批次/);
  assert.equal(result.stages.inventory !== undefined, true);
  assert.equal(result.questions.length > 0, true);
});
