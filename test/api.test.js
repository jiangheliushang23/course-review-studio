const test = require('node:test');
const assert = require('node:assert/strict');
const { normalizeBaseUrl, listModels, chatCompletion, extractJson } = require('../src/core/llm');
const profiles = require('../src/core/profiles');
const fs = require('fs');
const os = require('os');
const path = require('path');

test('normalizes API endpoints and parses model responses', async () => {
  assert.equal(normalizeBaseUrl('https://example.test/v1/chat/completions/'), 'https://example.test/v1');
  const originalFetch = global.fetch;
  global.fetch = async (url, options) => {
    assert.equal(url, 'https://example.test/v1/models');
    assert.equal(options.headers.Authorization, 'Bearer secret');
    return new Response(JSON.stringify({ data: [{ id: 'model-b' }, { id: 'model-a' }] }), { status: 200 });
  };
  try { assert.deepEqual(await listModels({ baseUrl: 'https://example.test/v1', apiKey: 'secret' }), ['model-a', 'model-b']); }
  finally { global.fetch = originalFetch; }
});

test('parses strict JSON and fenced JSON', () => {
  assert.deepEqual(extractJson('{"ok":true}'), { ok: true });
  assert.deepEqual(extractJson('```json\n{"ok":true}\n```'), { ok: true });
  assert.throws(() => extractJson('no json'), /有效 JSON/);
});

test('encrypts API keys before writing profile metadata', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'crs-profile-test-'));
  const app = { getPath: () => root };
  const safeStorage = {
    isAsyncEncryptionAvailable: async () => true,
    encryptStringAsync: async (text) => Buffer.from([...text].reverse().join(''), 'utf8'),
    decryptStringAsync: async (buffer) => [...buffer.toString('utf8')].reverse().join(''),
  };
  try {
    const saved = await profiles.saveProfile(app, safeStorage, { name: 'Test', baseUrl: 'https://example.test/v1', apiKey: 'secret-token' });
    assert.equal(saved.hasApiKey, true);
    const disk = fs.readFileSync(path.join(root, 'profiles.json'), 'utf8');
    assert.doesNotMatch(disk, /secret-token/);
    assert.equal(await profiles.getApiKey(app, safeStorage, saved.id), 'secret-token');
    assert.equal(profiles.listProfiles(app)[0].hasApiKey, true);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
