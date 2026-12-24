const test = require('node:test');
const assert = require('node:assert/strict');
const { readUsage, summarizeCacheUsage, describeCacheUsage } = require('../src/core/usage');

test('reads DeepSeek input cache fields and falls back to the OpenAI-compatible cache field', () => {
  assert.deepEqual(readUsage({total_tokens:125, prompt_tokens:100, prompt_cache_hit_tokens:80, prompt_cache_miss_tokens:20,
    prompt_tokens_details:{cached_tokens:70}}),{tokens:125,inputTokens:100,cacheHitTokens:80});
  assert.deepEqual(readUsage({prompt_cache_hit_tokens:80,prompt_cache_miss_tokens:20}),
    {tokens:null,inputTokens:100,cacheHitTokens:80});
  assert.deepEqual(readUsage({total_tokens:125,prompt_tokens:100,prompt_tokens_details:{cached_tokens:0}}),
    {tokens:125,inputTokens:100,cacheHitTokens:0});
});

test('keeps missing or inconsistent reporting distinct from zero cache hits', () => {
  for (const raw of [null,{total_tokens:50},{prompt_tokens:40},{prompt_tokens:40,prompt_cache_hit_tokens:41},
    {prompt_tokens:40,prompt_cache_hit_tokens:10,prompt_cache_miss_tokens:29},{prompt_cache_hit_tokens:10}]) {
    assert.equal(readUsage(raw).cacheHitTokens,null);
    assert.match(describeCacheUsage(summarizeCacheUsage([readUsage(raw)])),/未上报/);
  }
  const knownMiss=readUsage({prompt_tokens:40,prompt_cache_hit_tokens:0,prompt_cache_miss_tokens:40});
  assert.match(describeCacheUsage(summarizeCacheUsage([knownMiss])),/命中 0\.0% · 0 \/ 40 token/);
});

test('weights cache rates by reported input tokens and excludes unreported or legacy usage', () => {
  const rows=[{tokens:900},readUsage(null),{inputTokens:100,cacheHitTokens:100},{inputTokens:900,cacheHitTokens:0}];
  const summary=summarizeCacheUsage(rows,5);
  assert.deepEqual(summary,{reportedRequests:2,unreportedRequests:3,inputTokens:1000,cacheHitTokens:100});
  assert.match(describeCacheUsage(summary),/命中 10\.0% · 100 \/ 1000 token · 另有 3 个请求未上报/);
  assert.equal(describeCacheUsage(summarizeCacheUsage([])),'无模型请求');
  assert.doesNotMatch(describeCacheUsage(summarizeCacheUsage([{inputTokens:0,cacheHitTokens:0}])),/NaN|%/);
});
