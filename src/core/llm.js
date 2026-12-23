const {declaredLevels, parameters} = require('./thinking');

function normalizeBaseUrl(value) {
  let base = String(value || '').trim().replace(/\/+$/, '');
  base = base.replace(/\/chat\/completions$/i, '').replace(/\/models$/i, '');
  let url;
  try { url = new URL(base); } catch { throw new Error('请填写完整的模型服务地址，包含协议和接口前缀。'); }
  if (url.username || url.password || url.search || url.hash || !['https:', 'http:'].includes(url.protocol))
    throw new Error('模型地址需要 HTTP(S)，不能含账号、密码、查询参数或片段。');
  if (url.protocol === 'http:' && !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))
    throw new Error('远程模型服务请使用 HTTPS，本机可用 http://127.0.0.1。');
  return url.href.replace(/\/+$/, '');
}

function modelsUrl(baseUrl) {
  return `${normalizeBaseUrl(baseUrl)}/models`;
}

function completionsUrl(baseUrl) {
  return `${normalizeBaseUrl(baseUrl)}/chat/completions`;
}

function authHeaders(apiKey) {
  const headers = {
    'Content-Type': 'application/json',
  };
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
  return headers;
}

async function parseResponse(response, effort='default') {
  const text = await response.text();
  let body;
  try {
    body = text ? JSON.parse(text) : {};
  } catch {
    body = { raw: text };
  }
  if (!response.ok) {
    if (effort!=='default' && [400,422].includes(response.status) &&
      /thinking|reasoning|effort|思考|推理强度/i.test(JSON.stringify(body))) {
      const error=new Error('服务拒绝了思考参数，请改用「服务默认」或检查服务的参数格式。');
      error.code='EFFORT_REJECTED';
      throw error;
    }
    const hint = {401:'密钥无效',403:'没有访问权限',404:'请检查接口前缀或模型 ID',413:'请求内容过大',429:'请求过快或额度不足'}[response.status];
    throw new Error('模型服务返回 HTTP ' + response.status + ' · ' + (hint || '请检查模型、输入格式和上下文限制'));
  }
  return body;
}

async function modelCatalog({ baseUrl, apiKey }) {
  if (!baseUrl) throw new Error('请填写 Base URL。');
  const response = await fetch(modelsUrl(baseUrl), {
    method: 'GET',
    headers: authHeaders(apiKey), redirect: 'error',
    signal: AbortSignal.timeout(30000),
  });
  const body = await parseResponse(response);
  const rows = Array.isArray(body.data) ? body.data : (Array.isArray(body.models) ? body.models : []);
  const models = [...new Set(rows.map(item => typeof item === 'string' ? item : item?.id || item?.name)
    .filter(id => typeof id === 'string' && id.trim()))].sort((a,b) => a.localeCompare(b));
  const declaredEfforts = Object.create(null);
  const router = /(^|\.)openrouter\.ai$/.test(new URL(baseUrl).hostname);
  for (const row of rows) {
    const id=typeof row==='string'?row:row?.id||row?.name;
    const levels=declaredLevels(row);
    if (id && (levels || router)) declaredEfforts[id]=levels || [];
  }
  return {models,declaredEfforts};
}

async function listModels(options) {
  return (await modelCatalog(options)).models;
}

async function chatCompletion({ baseUrl, apiKey, model, messages, temperature, maxTokens, signal, thinking, effort='default' }) {
  if (!baseUrl) throw new Error('请填写 Base URL。');
  if (!model) throw new Error('请先选择模型。');
  const response = await fetch(completionsUrl(baseUrl), {
    method: 'POST',
    headers: authHeaders(apiKey), redirect: 'error',
    body: JSON.stringify({
      model,
      messages,
      ...parameters(thinking,effort),
      temperature,
      max_tokens: maxTokens,
      stream: false,
    }),
    signal: AbortSignal.any([AbortSignal.timeout(['high','xhigh','max'].includes(effort)?600000:180000), ...(signal ? [signal] : [])]),
  });
  const body = await parseResponse(response,effort);
  if (body.choices?.[0]?.finish_reason === 'length') throw new Error('模型输出达到长度限制，请选择支持更长输出的模型。');
  const message = body.choices?.[0]?.message;
  if (!message) throw new Error('模型服务没有返回可用的 message。');
  return {
    text: typeof message.content === 'string'
      ? message.content
      : (Array.isArray(message.content)
        ? message.content.map((part) => typeof part === 'string' ? part : (part?.text || '')).join('\n')
        : JSON.stringify(message.content || '')),
    usage: body.usage || null,
    raw: body,
  };
}

function extractJson(text) {
  const raw = String(text || '').trim();
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)\s*```/i);
  const candidate = fenced ? fenced[1].trim() : raw;
  try {
    return JSON.parse(candidate);
  } catch {
    const first = candidate.indexOf('{');
    const last = candidate.lastIndexOf('}');
    if (first >= 0 && last > first) return JSON.parse(candidate.slice(first, last + 1));
    const firstArray = candidate.indexOf('[');
    const lastArray = candidate.lastIndexOf(']');
    if (firstArray >= 0 && lastArray > firstArray) return JSON.parse(candidate.slice(firstArray, lastArray + 1));
    throw new Error('模型输出不是有效 JSON。');
  }
}

module.exports = {
  chatCompletion,
  extractJson,
  listModels,
  modelCatalog,
  normalizeBaseUrl,
};
