const crypto = require('node:crypto');

function fingerprint(value) {
  const stable = input => {
    if (Array.isArray(input)) return input.map(stable);
    if (input && typeof input === 'object') {
      return Object.fromEntries(Object.keys(input).sort().map(key => [key, stable(input[key])]));
    }
    return input;
  };
  return crypto.createHash('sha256').update(JSON.stringify(stable(value))).digest('hex');
}

function countCompleted(checkpoint) {
  return Object.keys(checkpoint?.completed || {}).length;
}

function checkpointMatches(checkpoint, expectedFingerprint) {
  return Boolean(checkpoint && checkpoint.version === 1 && checkpoint.fingerprint === expectedFingerprint);
}

function upgradeInventoryCheckpoint(checkpoint, expectedFingerprint) {
  const completed=Object.fromEntries(Object.entries(checkpoint?.completed||{}).filter(([unitId])=>unitId.startsWith('ocr:')));
  return {...checkpoint,fingerprint:expectedFingerprint,completed,total:Object.keys(completed).length,updatedAt:new Date().toISOString()};
}

function summarizeCheckpoints(checkpoints = {}) {
  return Object.fromEntries(Object.entries(checkpoints).map(([stage, checkpoint]) => [stage, {
    completed: countCompleted(checkpoint),
    total: Number(checkpoint?.total) || 0,
    pending: checkpoint?.pending ? {
      label: String(checkpoint.pending.label || '模型请求').slice(0, 180),
      model: String(checkpoint.pending.model || ''),
      effort: String(checkpoint.pending.effort || 'default'),
      startedAt: checkpoint.pending.startedAt || '',
      failedAt: checkpoint.pending.failedAt || '',
      failure: checkpoint.pending.failure || '',
      attempt: Number(checkpoint.pending.attempt) || 1,
    } : null,
  }]));
}

module.exports = { fingerprint, countCompleted, checkpointMatches, upgradeInventoryCheckpoint, summarizeCheckpoints };
