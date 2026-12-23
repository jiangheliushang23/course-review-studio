const test=require('node:test');
const assert=require('node:assert/strict');
const {capability,parameters,stageSelection,declaredLevels}=require('../src/core/thinking');
const {chatCompletion,modelCatalog}=require('../src/core/llm');
const sample={baseUrl:'https://sample.test/v1'};
const options=(model,profile=sample)=>capability(profile,model);
test('model-specific Chat Completions reasoning levels',()=>{
  assert.deepEqual(options('openai/gpt-5.4-2026-03-05').levels,['none','low','medium','high','xhigh']);
  assert.deepEqual(options('gpt-6.3-astra').levels,['low','medium','high','xhigh']);
  assert.deepEqual(options('gemini-3-flash-preview').levels,['minimal','low','medium','high']);
  assert.deepEqual(options('o3-mini').levels,['low','medium','high']);
  assert.deepEqual(options('kimi-k3').levels,['low','high','max']);
  assert.deepEqual(options('kimi-k2.7-code').levels,[]);
  assert.deepEqual(options('kimi-k2.6').levels,['none','enabled']);
  assert.deepEqual(options('kimi/kimi-k3',{baseUrl:'https://dashscope.aliyuncs.com'}).levels,[]);
  assert.deepEqual(options('qwen4-max').levels,['none','low','high','xhigh']);
  assert.deepEqual(options('gpt-4o').levels,[]);
  assert.deepEqual(parameters(options('no-id'),'default'),{});
  assert.throws(()=>parameters(options('gpt-4o'),'low'),/不支持/);
  assert.throws(()=>parameters(options('gpt-5.4'),'minimal'),/不支持/);
});
test('each vendor receives only its own fields',()=>{
  assert.deepEqual(parameters(options('gpt-5.4'),'none'),{reasoning_effort:'none'});
  assert.deepEqual(parameters(options('deepseek-v4-pro'),'none'),{thinking:{type:'disabled'}});
  assert.deepEqual(parameters(options('deepseek-v4-pro'),'max'),{thinking:{type:'enabled'},reasoning_effort:'max'});
  assert.deepEqual(parameters(options('kimi-k2.6'),'enabled'),{thinking:{type:'enabled'}});
  assert.deepEqual(parameters(options('qwen3.5-plus'),'medium'),{enable_thinking:true,thinking_budget:4096});
  assert.deepEqual(parameters(options('qwen3.5-plus'),'none'),{enable_thinking:false});
  assert.deepEqual(parameters(options('alias',{...sample,thinkingFormat:'nested'}),'high'),{reasoning:{effort:'high'}});
  assert.deepEqual(parameters(options('deepseek-v4-pro',{baseUrl:'https://dashscope.aliyuncs.com'}),'high'),{enable_thinking:true,reasoning_effort:'high'});
});
test('project defaults inherit only on identical model and profile',()=>{
  const input={defaultSelection:{model:'gpt-5.4',profileId:'provider'}};
  assert.equal(stageSelection(input,'practice').effort,'default');
  input.defaultEffort='medium';
  input.stageEfforts={inventory:'low',practice:'default'};
  assert.equal(stageSelection(input,'inventory').effort,'low');
  assert.equal(stageSelection(input,'practice').effort,'default');
  assert.equal(stageSelection(input,'crosswalk').effort,'medium');
  input.stageSelections={crosswalk:{model:'gpt-5.4',profileId:'another'}};
  assert.equal(stageSelection(input,'crosswalk').effort,'default');
});
test('gateway discovery respects mandatory reasoning and filters unknown levels',async t=>{
  t.mock.method(global,'fetch',async()=>Response.json({data:[
    {id:'alias',reasoning:{supported_efforts:['none','high','low','unknown'],mandatory:true}}, {id:'gpt-5.4'}]}));
  const baseUrl='https://openrouter.ai/api/v1';
  const profile={baseUrl,...await modelCatalog({baseUrl})};
  assert.deepEqual(options('alias',profile),{levels:['low','high'],format:'nested'});
  assert.deepEqual(options('gpt-5.4',profile).levels,[]);
  assert.deepEqual(declaredLevels({reasoning:{supported_efforts:null}}),['none','minimal','low','medium','high','xhigh','max']);
});
test('DeepSeek model discovery keeps the separate thinking switch and server levels',async t=>{
  t.mock.method(global,'fetch',async()=>Response.json({data:[
    {id:'deepseek-v4-pro',effort:{supported_levels:['high','max','unknown'],default_level:'high'}},
    {id:'new-model',effort:{supported_levels:['low','high']}}
  ]}));
  const baseUrl='https://api.deepseek.com/v1';
  const profile={baseUrl,...await modelCatalog({baseUrl})};
  const pro=options('deepseek-v4-pro',profile);
  assert.deepEqual(pro.levels,['none','high','max']);
  assert.deepEqual(parameters(pro,'default'),{});
  assert.deepEqual(parameters(pro,'none'),{thinking:{type:'disabled'}});
  assert.throws(()=>parameters(pro,'low'),/不支持/);
  assert.deepEqual(parameters(options('new-model',profile),'low'),{thinking:{type:'enabled'},reasoning_effort:'low'});
  assert.deepEqual(options('deepseek-v4-pro',{...profile,thinkingFormat:'deepseek'}).levels,pro.levels);
});
test('reasoning defaults stay unchanged, streaming is enabled by default, and unsupported effort is not retried',async t=>{
  const calls=[];
  t.mock.method(global,'fetch',async(_,opts)=>{
    const body=JSON.parse(opts.body);
    calls.push(body);
    if(body.reasoning_effort) return Response.json({error:{message:'reasoning_effort invalid'}},{status:400});
    return Response.json({choices:[{message:{content:'ok'}}]});
  });
  const args={...sample,model:'gpt-5.4',messages:[],thinking:options('gpt-5.4')};
  await chatCompletion(args);
  assert.deepEqual(calls[0],{model:'gpt-5.4',messages:[],stream:true});
  await assert.rejects(chatCompletion({...args,effort:'high'}),/服务默认/);
  assert.equal(calls.length,2);
});
