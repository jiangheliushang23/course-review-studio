const labels = {
  default: '服务默认', none: '关闭', minimal: '极低', low: '低', medium: '中',
  high: '高', xhigh: '超高', max: '最大', enabled: '开启',
};
const graded = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];
const toggle = ['none', 'enabled'];
const formats = {
  auto: '自动识别', effort: 'reasoning_effort', nested: 'reasoning.effort',
  deepseek: 'DeepSeek · thinking + effort', thinking: 'thinking.type',
  boolean: 'enable_thinking', budget: '千问 · thinking_budget', off: '仅服务默认',
};
const budgets = { low: 1024, medium: 4096, high: 8192 };
const spec = (levels, format='effort') => ({ levels, format });
const off = spec([], 'off');

function declaredLevels(row) {
  if (!row || typeof row !== 'object') return undefined;
  // DeepSeek lists only the levels available with thinking turned on.
  if (Array.isArray(row.effort?.supported_levels)) {
    return graded.filter(k => k === 'none' ? row.reasoning?.mandatory !== true : row.effort.supported_levels.includes(k));
  }
  const value = row.reasoning?.supported_efforts ?? row.supported_reasoning_efforts;
  if (!Array.isArray(value) && row.reasoning?.supported_efforts !== null) return undefined;
  return graded.filter(k => (k !== 'none' || row.reasoning?.mandatory !== true) &&
    (!Array.isArray(value) || value.includes(k)));
}

function matchModel(model, host) {
  const name = model.toLowerCase().split('/').at(-1).replace(/-\d{4}-\d{2}-\d{2}$/, '');
  const ali = /(?:^|\.)(?:aliyuncs\.com|aliyun\.com)$/.test(host);
  if (/^gpt-5\.(?:2|4|5)(?:-mini|-nano)?$/.test(name)) return spec(['none','low','medium','high','xhigh']);
  if (name === 'gpt-5.1') return spec(['none','low','medium','high']);
  if (/^gpt-5(?:-mini|-nano)?$/.test(name)) return spec(['minimal','low','medium','high']);
  if (/^gpt-6(?:\.3-astra|\.2-(?:astra|sol)|\.1-sol|-astra)$/.test(name)) return spec(['low','medium','high','xhigh']);
  if (/^gpt-6(?:\.1-terra|-luna)$/.test(name)) return spec(['none','low','medium','high','xhigh']);
  if (/^(?:o1|o3|o3-mini|o4-mini)$/.test(name)) return spec(['low','medium','high']);
  if (/^gemini-2\.5-flash(?:-lite)?$/.test(name)) return spec(['none','low','medium','high']);
  if (/^gemini-(?:2\.5-pro|3\.1-pro|4-carbon)(?:-preview)?$/.test(name)) return spec(['low','medium','high']);
  if (/^gemini-(?:3-flash|3\.1-flash-lite)(?:-preview)?$/.test(name)) return spec(['minimal','low','medium','high']);
  if (/^gemini-(?:4-neon|4-hydrogen)$/.test(name)) return spec(['low','medium','high','xhigh']);
  if (name === 'gemini-helium') return spec(['minimal','low','medium','high','xhigh']);
  if (/^deepseek-(?:flash|v4(?:\.1)?-(?:pro|flash)(?:-0731|-0813)?)$/.test(name)) {
    if (ali) return spec(name==='deepseek-v4-pro'?['none','high','max']:['none','low','high','max'],'aliEffort');
    return spec(['none','low','high','max'],'deepseek');
  }
  if (/^kimi-k2\.[56]$/.test(name)) return spec(toggle,ali?'boolean':'thinking');
  if (ali && /^kimi\/kimi-k3/i.test(model)) return off;
  if (ali && name==='kimi-k3') return spec(['none','low','high','max'],'aliEffort');
  if (ali && name==='kimi-k3.1-pro') return spec(['none','low','medium','high','max'],'aliEffort');
  if (ali && /^glm-5(?:\.[12])?$/.test(name)) return spec(['high','max']);
  if (ali && /^minimax-m(?:4|3\.1-flash)$/.test(name)) return spec(['low','medium','high','xhigh','max']);
  if (ali && /^glm-5\.(?:3(?:-prime|-flashx?)?|4)$/.test(name)) return spec(['low','high','max']);
  if (/^kimi-k3(?:\.1-pro(?:-highspeed)?)?$/.test(name) && !ali) return spec(['low','high','max']);
  if (/^qwen4-(?:max|35b-a3b)$/.test(name)) return spec(['none','low','high','xhigh']);
  if (/^qwen(?:3\.8-(?:max(?:-0902)?|flash|omni-flash|27b|2\.4t-a95b)|3\.6-flash)$/.test(name)) return spec(['none','low','medium','xhigh']);
  if (/^qwen(?:3\.5-(?:plus|flash)|3\.6-plus|3\.7-(?:max|plus|flash)|3-vl-plus)$/.test(name))
    return spec(['none','low','medium','high'],'budget');
  return off;
}

function capability(profile, model) {
  const host = new URL(profile.baseUrl).hostname;
  const native = matchModel(model, host);
  const mode = profile.thinkingFormat || 'auto';
  const declared = Object.hasOwn(profile.declaredEfforts || {},model) ? profile.declaredEfforts[model] : undefined;
  if (mode === 'auto') {
    if (host === 'openrouter.ai' || host.endsWith('.openrouter.ai'))
      return spec(declared ?? native.levels.filter(k=>graded.includes(k)), 'nested');
    if (declared) {
      if (host === 'api.deepseek.com' || native.format === 'deepseek') return spec(declared, 'deepseek');
      if (native.format === 'aliEffort') return spec(declared, 'aliEffort');
      return spec(declared, 'effort');
    }
    return native;
  }
  if (mode === 'effort' || mode === 'nested') return spec(declared ?? graded,mode);
  if (mode === 'boolean' || mode === 'thinking') return spec(toggle,mode);
  if (mode === 'deepseek') return spec(declared ?? ['none','low','high','max'],mode);
  if (mode === 'budget') return spec(['none','low','medium','high'],mode);
  return off;
}

function parameters(config, effort='default') {
  if (effort === 'default') return {};
  if (!config?.levels.includes(effort)) throw new Error('所选模型不支持此思考强度，请重新选择或使用服务默认。');
  const enabled=effort!=='none';
  const thinking={type:enabled?'enabled':'disabled'};
  switch (config.format) {
    case 'effort': return {reasoning_effort:effort};
    case 'nested': return {reasoning:{effort}};
    case 'thinking': return {thinking};
    case 'deepseek': return enabled?{thinking,reasoning_effort:effort}:{thinking};
    case 'aliEffort': return enabled?{enable_thinking:true,reasoning_effort:effort}:{enable_thinking:false};
    case 'boolean': return {enable_thinking:enabled};
    case 'budget': return enabled?{enable_thinking:true,thinking_budget:budgets[effort]}:{enable_thinking:false};
    default: throw new Error('未知的思考参数格式。');
  }
}

function stageSelection(input,id) {
  const selection=input.stageSelections?.[id] || input.defaultSelection;
  if (!selection) return null;
  const same=selection.profileId===input.defaultSelection?.profileId && selection.model===input.defaultSelection?.model;
  const effort=input.stageEfforts?.[id] ?? (same?input.defaultEffort:undefined) ?? 'default';
  return {profileId:selection.profileId,model:selection.model,effort};
}
module.exports={labels,formats,budgets,declaredLevels,capability,parameters,stageSelection};
