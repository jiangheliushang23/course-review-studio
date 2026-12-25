const {declaredLevels, parameters} = require('./thinking');
const {createRequestGuard} = require('./request-timeout');

const ERROR_DETAIL_LIMIT = 1200;
const ERROR_RAW_LIMIT = 2400;
const STATUS_HINTS = {
  400: '请求格式或参数不被服务接受',
  401: '密钥无效',
  403: '没有访问权限',
  404: '请检查接口前缀或模型 ID',
  408: '服务端等待请求超时',
  413: '请求内容过大',
  429: '请求过快或额度不足',
  500: '服务端内部错误，可能与模型 ID、参数格式、输入长度或上游负载有关',
  502: '上游模型服务返回了无效响应',
  503: '模型服务暂时不可用或正在限流',
  504: '模型服务网关等待上游响应超时',
  524: '上游模型服务响应超时',
};

function redactSensitive(value) {
  return String(value || '')
    .replace(/Bearer\s+[^\s,;"']+/gi, 'Bearer [redacted]')
    .replace(/((?:api[-_ ]?key|authorization|access[-_ ]?token|password|secret)\s*[:=]\s*["']?)[^\s,"'}]+/gi, '$1[redacted]');
}

function compactText(value, limit = ERROR_DETAIL_LIMIT) {
  const text = redactSensitive(value).replace(/\s+/g, ' ').trim();
  return text.length > limit ? text.slice(0, limit - 1) + '…' : text;
}

function valueText(value) {
  if (value == null) return '';
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (Array.isArray(value)) return value.map(valueText).filter(Boolean).join('; ');
  if (typeof value === 'object') {
    for (const key of ['message', 'msg', 'detail', 'reason', 'error', 'title']) {
      const text = valueText(value[key]);
      if (text) return text;
    }
    try { return JSON.stringify(value); } catch { return ''; }
  }
  return '';
}

function serviceErrorDetails(body, rawText = '') {
  const providerError = body?.error;
  const detail = [
    providerError?.message,
    providerError?.detail,
    typeof providerError === 'string' ? providerError : '',
    body?.message,
    body?.detail,
    body?.error_description,
    body?.title,
    valueText(providerError),
  ].map(valueText).map(value => compactText(value)).find(Boolean) || compactText(rawText);
  const providerCode = [
    providerError?.code,
    providerError?.type,
    body?.code,
    body?.type,
    body?.error_code,
  ].map(valueText).map(value => compactText(value, 160)).find(Boolean) || '';
  return {
    detail,
    code: providerCode,
    rawSnippet: compactText(rawText, ERROR_RAW_LIMIT),
  };
}

function isContextLimitError(status, code, detail) {
  return status === 413 || /context[_ -]?(?:length|window|limit|size)|maximum context|prompt.{0,24}(?:too long|longer|length)|input.{0,24}(?:too long|longer|length)|too many tokens|token.{0,24}(?:limit|max|exceed|overflow)|sequence.{0,24}(?:too long|length)|上下文|提示词过长|输入(?:内容)?(?:过长|超出|太长)|token(?:数)?(?:限制|超出)|长度超出/i.test(`${code} ${detail}`);
}

function isRetryableStatus(status) {
  return [408, 409, 425, 429, 500, 502, 503, 504, 524].includes(status);
}

function headerValue(headers, name) {
  try { return headers?.get?.(name) || ''; } catch { return ''; }
}

function createServiceError({status = 0, body = {}, rawText = '', headers, transport = 'http'} = {}) {
  const details = serviceErrorDetails(body, rawText);
  const contextLimit = isContextLimitError(status, details.code, details.detail);
  const statusLabel = status ? `HTTP ${status}` : '响应';
  const prefix = transport === 'stream' ? '模型服务流式错误' : `模型服务返回 ${statusLabel}`;
  const detail = details.code && details.detail && !details.detail.toLowerCase().includes(details.code.toLowerCase())
    ? `${details.code}: ${details.detail}` : details.detail;
  const hint = contextLimit
    ? '疑似超过上下文限制，请自动缩小当前批次题目或减少输出要求后重试'
    : (STATUS_HINTS[status] || '请检查模型、输入格式、服务端日志和上下文限制');
  const error = new Error([prefix, detail, hint].filter(Boolean).join(' · '));
  error.name = transport === 'stream' ? 'ModelStreamError' : 'ModelServiceError';
  error.code = contextLimit ? 'CONTEXT_LIMIT' : transport === 'stream' ? 'MODEL_STREAM_ERROR' : 'MODEL_HTTP_ERROR';
  error.status = status || 0;
  error.providerCode = details.code;
  error.detail = details.detail;
  error.rawSnippet = details.rawSnippet;
  error.contextLimit = contextLimit;
  error.retryable = !contextLimit && isRetryableStatus(status);
  error.requestId = headerValue(headers, 'x-request-id') || headerValue(headers, 'request-id');
  error.diagnostic = {
    status: error.status,
    code: error.code,
    providerCode: error.providerCode,
    detail: error.detail,
    contextLimit: error.contextLimit,
    retryable: error.retryable,
    requestId: error.requestId,
    transport,
  };
  return error;
}

function parseResponseBody(text) {
  const raw = String(text || '').trim();
  if (!raw) return {};
  try { return JSON.parse(raw); } catch {}
  const events = [];
  for (const line of raw.split(/\r?\n/)) {
    if (!line.startsWith('data:')) continue;
    const value = line.slice(5).replace(/^ /, '').trim();
    if (!value || value === '[DONE]') continue;
    try { events.push(JSON.parse(value)); } catch {}
  }
  return events.find(event => event?.error) || { raw };
}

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

function reportResponseProgress(onProgress, receivedBytes, startedAt) {
  if (typeof onProgress !== 'function') return;
  try { onProgress({receivedBytes, elapsedMs:Date.now()-startedAt}); } catch {}
}

async function readResponseText(response, guard, onProgress, startedAt=Date.now()) {
  if (!guard || !response.body?.getReader) return response.text();
  const reader=response.body.getReader();
  const decoder=new TextDecoder();
  let text='',receivedBytes=0;
  try {
    while(true){
      const {value,done}=await guard.wait(reader.read());
      if(done)break;
      if(value?.byteLength){
        guard.onActivity();
        receivedBytes+=value.byteLength;
        reportResponseProgress(onProgress,receivedBytes,startedAt);
      }
      text+=decoder.decode(value,{stream:true});
    }
    return text+decoder.decode();
  }catch(error){
    await reader.cancel(error).catch(()=>{});
    throw error;
  }finally{
    reader.releaseLock();
  }
}

async function parseResponse(response, effort='default', guard=null, onProgress, startedAt=Date.now()) {
  const text = await readResponseText(response,guard,onProgress,startedAt);
  const body = parseResponseBody(text);
  if (!response.ok) {
    if (effort!=='default' && [400,422].includes(response.status) &&
      /thinking|reasoning|effort|思考|推理强度/i.test(JSON.stringify(body))) {
      const details = serviceErrorDetails(body, text);
      const error=new Error('服务拒绝了思考参数，请改用「服务默认」或检查服务的参数格式。'+(details.detail?' · '+details.detail:''));
      error.code='EFFORT_REJECTED';
      error.status=response.status;
      error.providerCode=details.code;
      error.detail=details.detail;
      error.diagnostic={status:response.status,code:error.code,providerCode:details.code,detail:details.detail,transport:'http'};
      throw error;
    }
    throw createServiceError({status:response.status,body,rawText:text,headers:response.headers});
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

function messageText(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.map(part => typeof part === 'string' ? part : (part?.text || '')).join('\n');
  return JSON.stringify(content || '');
}

function completionResult(body, response) {
  if (body?.error) {
    throw createServiceError({status:response?.ok ? 0 : response?.status,body,headers:response?.headers});
  }
  if (body.choices?.[0]?.finish_reason === 'length') throw new Error('模型输出达到长度限制，请选择支持更长输出的模型。');
  const message = body.choices?.[0]?.message;
  if (!message) throw new Error('模型服务没有返回可用的 message。');
  return {text:messageText(message.content),usage:body.usage||null,raw:body};
}

async function parseStream(response, guard=null, onProgress, startedAt=Date.now()) {
  if (!response.body?.getReader) throw new Error('模型服务未返回可读取的流式响应。');
  const reader=response.body.getReader();
  const decoder=new TextDecoder();
  let buffer='', dataLines=[], text='', usage=null, finishReason=null, done=false, receivedBytes=0;
  function dispatch() {
    if (!dataLines.length) return;
    const raw=dataLines.join('\n');
    dataLines=[];
    if(raw==='[DONE]'){done=true;return;}
    let chunk;
    try{chunk=JSON.parse(raw);}catch{throw new Error('模型服务返回了无法解析的流式数据。');}
    if(chunk.error) throw createServiceError({body:chunk,rawText:raw,transport:'stream'});
    if(chunk.usage) usage=chunk.usage;
    for(const choice of chunk.choices||[]){
      if(choice.finish_reason) finishReason=choice.finish_reason;
      if(choice.delta?.content!=null)text+=messageText(choice.delta.content);
    }
  }
  function line(raw) {
    const value=raw.endsWith('\r')?raw.slice(0,-1):raw;
    if(!value){dispatch();return;}
    if(value.startsWith(':'))return;
    if(value.startsWith('data:'))dataLines.push(value.slice(5).replace(/^ /,''));
  }
  try{
    while(!done){
      const {value,done:ended}=guard?await guard.wait(reader.read()):await reader.read();
      if(ended)break;
      if(value?.byteLength){
        guard?.onActivity();
        receivedBytes+=value.byteLength;
        reportResponseProgress(onProgress,receivedBytes,startedAt);
      }
      buffer+=decoder.decode(value,{stream:true});
      let newline;
      while((newline=buffer.indexOf('\n'))>=0){
        const current=buffer.slice(0,newline);buffer=buffer.slice(newline+1);line(current);
        if(done)break;
      }
    }
    if(!done){
      buffer+=decoder.decode();
      if(buffer)line(buffer);
      dispatch();
    }
  }catch(error){
    await reader.cancel(error).catch(()=>{});
    throw error;
  }finally{
    if(done) await reader.cancel().catch(()=>{});
    reader.releaseLock();
  }
  if(finishReason==='length') throw new Error('模型输出达到长度限制，请选择支持更长输出的模型。');
  if(!text) throw new Error('模型服务没有返回可用的流式内容。');
  return {text,usage,raw:null};
}

function normalizeTimeoutError(error,guard) {
  if(error?.name!=='TimeoutError'||guard.signal.aborted)return error;
  const phase=guard.phase;
  const timeoutMs=phase==='headers'?guard.policy.headersMs:guard.policy.idleMs;
  const phaseLabel=phase==='headers'?'响应头':'流式数据';
  const normalized=new Error(`模型服务或网络在等待${phaseLabel}时返回超时，应用等待上限为 ${Math.round(timeoutMs/1000)} 秒。请检查服务端或代理的超时限制。`);
  normalized.name='TimeoutError';
  normalized.code='UPSTREAM_TIMEOUT';
  normalized.phase=phase;
  normalized.timeoutMs=timeoutMs;
  return normalized;
}

async function chatCompletion({ baseUrl, apiKey, model, messages, temperature, maxTokens, signal, thinking, effort='default', stream=true, requestChars=0, onProgress }) {
  if (!baseUrl) throw new Error('请填写 Base URL。');
  if (!model) throw new Error('请先选择模型。');
  const startedAt=Date.now();
  const guard=createRequestGuard({effort,signal,requestChars});
  try {
    const response = await guard.wait(fetch(completionsUrl(baseUrl), {
      method: 'POST',
      headers: {...authHeaders(apiKey),Accept:stream?'text/event-stream':'application/json'}, redirect: 'error',
      body: JSON.stringify({
        model,
        messages,
        ...parameters(thinking,effort),
        temperature,
        max_tokens: maxTokens,
        stream: stream === true,
      }),
      signal: guard.signal,
    }));
    guard.onResponse();
    if(stream && response.ok && response.headers.get('content-type')?.toLowerCase().includes('text/event-stream'))
      return await parseStream(response,guard,onProgress,startedAt);
    const body = await parseResponse(response,effort,guard,onProgress,startedAt);
    return completionResult(body,response);
  }catch(error){
    if(guard.signal.aborted)throw guard.signal.reason||error;
    throw normalizeTimeoutError(error,guard);
  }finally{
    guard.dispose();
  }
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
  createServiceError,
  extractJson,
  parseResponseBody,
  listModels,
  modelCatalog,
  normalizeBaseUrl,
  parseStream,
};
