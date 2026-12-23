const { normalizeBaseUrl } = require('./llm');
const { formats, capability } = require('./thinking');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

function getStorePath(app) {
  return path.join(app.getPath('userData'), 'profiles.json');
}

function ensureStore(storePath) {
  fs.mkdirSync(path.dirname(storePath), { recursive: true });
  if (!fs.existsSync(storePath)) {
    fs.writeFileSync(storePath, JSON.stringify({ version: 1, profiles: [] }, null, 2), 'utf8');
  }
}

function readStore(storePath) {
  ensureStore(storePath);
  try {
    const parsed = JSON.parse(fs.readFileSync(storePath, 'utf8'));
    return parsed && Array.isArray(parsed.profiles) ? parsed : { version: 1, profiles: [] };
  } catch {
    throw new Error('无法读取模型配置，已保留原文件。');
  }
}

function writeStore(storePath, store) {
  ensureStore(storePath);
  const temporary = `${storePath}.${crypto.randomUUID()}.tmp`;
  fs.writeFileSync(temporary, JSON.stringify(store, null, 2), 'utf8');
  fs.renameSync(temporary, storePath);
}

function hideProfile(profile) {
  return {
    id: profile.id,
    name: profile.name,
    baseUrl: profile.baseUrl,
    models: Array.isArray(profile.models) ? profile.models : [],
    stream: profile.stream !== false,
    thinkingFormat: profile.thinkingFormat || 'auto',
    efforts: Object.fromEntries((profile.models||[]).map(model=>[model,capability(profile,model)])),
    createdAt: profile.createdAt,
    updatedAt: profile.updatedAt,
    hasApiKey: Boolean(profile.apiKeyEncrypted),
  };
}

async function encryptApiKey(safeStorage, apiKey) {
  if (!apiKey) return '';
  if (!(await safeStorage.isAsyncEncryptionAvailable())) {
    throw new Error('Windows 安全存储当前不可用，未保存 API Key。');
  }
  return `safe:${(await safeStorage.encryptStringAsync(apiKey)).toString('base64')}`;
}

async function decryptApiKey(safeStorage, encrypted) {
  if (!encrypted) return '';
  if (!encrypted.startsWith('safe:') && !encrypted.startsWith('dpapi:')) {
    throw new Error('API Key 存储格式不可识别，请重新保存该配置。');
  }
  if (!(await safeStorage.isAsyncEncryptionAvailable())) {
    throw new Error('Windows 安全存储当前不可用，无法读取 API Key。');
  }
  const bytes = Buffer.from(encrypted.slice(encrypted.indexOf(':') + 1), 'base64');
  const result = await safeStorage.decryptStringAsync(bytes);
  return typeof result === 'string' ? result : result.result;
}

function listProfiles(app) {
  const store = readStore(getStorePath(app));
  return store.profiles.map(hideProfile);
}

function getProfile(app, id) {
  const store = readStore(getStorePath(app));
  const profile = store.profiles.find((item) => item.id === id);
  if (!profile) throw new Error(`找不到模型配置 ${id}`);
  return profile;
}

async function getApiKey(app, safeStorage, id) {
  return decryptApiKey(safeStorage, getProfile(app, id).apiKeyEncrypted);
}

async function saveProfile(app, safeStorage, input) {
  const storePath = getStorePath(app);
  const store = readStore(storePath);
  const now = new Date().toISOString();
  const existing = input.id ? store.profiles.find((item) => item.id === input.id) : null;
  const baseUrl = normalizeBaseUrl(input.baseUrl);
  const changed = existing && existing.baseUrl !== baseUrl;
  if (changed && existing.apiKeyEncrypted && !input.apiKey) throw new Error('服务地址已修改，请重新输入该地址的密钥或新建服务。');
  const manual = changed ? [] : (existing?.manual || []);
  const thinkingFormat=input.thinkingFormat ?? existing?.thinkingFormat ?? 'auto';
  if(!Object.hasOwn(formats,thinkingFormat)) throw new Error('未知的思考参数格式。');
  if (input.manualId?.trim()) manual.push(input.manualId.trim());
  const record = {
    id: existing?.id || crypto.randomUUID(),
    name: String(input.name || '').trim() || '未命名配置',
    baseUrl,
    stream: input.stream === undefined ? existing?.stream !== false : input.stream === true,
    thinkingFormat,
    declaredEfforts:changed?{}:input.declaredEfforts || existing?.declaredEfforts || {},
    manual: [...new Set(manual)],
    models: [...new Set([...(changed ? [] : input.models || existing?.models || []), ...manual])],
    apiKeyEncrypted: input.apiKey
      ? await encryptApiKey(safeStorage, String(input.apiKey))
      : (existing?.apiKeyEncrypted || ''),
    createdAt: existing?.createdAt || now,
    updatedAt: now,
  };
  if (!record.baseUrl) throw new Error('请填写 Base URL。');
  const index = store.profiles.findIndex((item) => item.id === record.id);
  if (index >= 0) store.profiles[index] = record;
  else store.profiles.push(record);
  writeStore(storePath, store);
  return hideProfile(record);
}

function deleteProfile(app, id) {
  const storePath = getStorePath(app);
  const store = readStore(storePath);
  store.profiles = store.profiles.filter((item) => item.id !== id);
  writeStore(storePath, store);
  return true;
}

module.exports = {
  getApiKey,
  getProfile,
  listProfiles,
  saveProfile,
  deleteProfile,
};
