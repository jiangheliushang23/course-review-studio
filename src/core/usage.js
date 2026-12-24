function tokenCount(value) {
  return Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function readUsage(usage) {
  const deepSeekHit = tokenCount(usage?.prompt_cache_hit_tokens);
  const deepSeekMiss = tokenCount(usage?.prompt_cache_miss_tokens);
  const deepSeekTotal = deepSeekHit !== null && deepSeekMiss !== null ? tokenCount(deepSeekHit + deepSeekMiss) : null;
  const inputTokens = tokenCount(usage?.prompt_tokens) ?? deepSeekTotal;
  const hit = deepSeekHit ?? tokenCount(usage?.prompt_tokens_details?.cached_tokens);
  const cacheHitTokens = inputTokens !== null && hit !== null && hit <= inputTokens &&
    (deepSeekTotal === null || deepSeekTotal === inputTokens) ? hit : null;
  return {tokens:tokenCount(usage?.total_tokens), inputTokens, cacheHitTokens};
}

function summarizeCacheUsage(rows, completedRequests = rows.length) {
  let reportedRequests = 0;
  let inputTokens = 0;
  let cacheHitTokens = 0;
  for (const row of rows) {
    const input = tokenCount(row.inputTokens);
    const hit = tokenCount(row.cacheHitTokens);
    if (input === null || hit === null || hit > input) continue;
    reportedRequests++;
    inputTokens += input;
    cacheHitTokens += hit;
  }
  return {reportedRequests, unreportedRequests:Math.max(completedRequests,rows.length)-reportedRequests, inputTokens, cacheHitTokens};
}

function describeCacheUsage({reportedRequests, unreportedRequests, inputTokens, cacheHitTokens}) {
  if (!reportedRequests) return unreportedRequests ? '输入缓存未上报（'+unreportedRequests+' 个请求）' : '无模型请求';
  const rate = inputTokens ? ' '+(cacheHitTokens/inputTokens*100).toFixed(1)+'%' : '';
  const coverage = unreportedRequests ? ' · 另有 '+unreportedRequests+' 个请求未上报' : '';
  return '输入缓存命中'+rate+' · '+cacheHitTokens+' / '+inputTokens+' token'+coverage;
}

module.exports = { readUsage, summarizeCacheUsage, describeCacheUsage };
