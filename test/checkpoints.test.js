const test = require('node:test');
const assert = require('node:assert/strict');
const { fingerprint, countCompleted, checkpointMatches, upgradeInventoryCheckpoint, summarizeCheckpoints } = require('../src/core/checkpoints');

test('checkpoint fingerprints are stable by key order and change with inputs or configuration', () => {
  const input = { source: { fileHash: 'abc', batch: 2 }, model: { id: 'model-a', effort: 'low' } };
  const reordered = { model: { effort: 'low', id: 'model-a' }, source: { batch: 2, fileHash: 'abc' } };
  const expected = fingerprint(input);
  assert.equal(fingerprint(reordered), expected);
  assert.notEqual(fingerprint({ ...input, source: { ...input.source, batch: 3 } }), expected);
  assert.notEqual(fingerprint({ ...input, model: { ...input.model, effort: 'high' } }), expected);
  assert.notEqual(fingerprint({ ...input, promptRevision: 2 }), expected);
});

test('checkpoint matching rejects changed fingerprints and summaries omit fingerprints and results', () => {
  const checkpoint = {
    version: 1,
    fingerprint: 'private-fingerprint',
    total: 3,
    completed: { first: { data: { secretText: 'material text' } } },
    pending: { label: '第二批次', model: 'model-a', effort: 'medium', startedAt: '2026-01-01T00:00:00.000Z', attempt: 2 },
  };
  assert.equal(countCompleted(checkpoint), 1);
  assert.equal(checkpointMatches(checkpoint, 'private-fingerprint'), true);
  assert.equal(checkpointMatches(checkpoint, 'changed'), false);
  assert.equal(checkpointMatches({ ...checkpoint, version: 0 }, 'private-fingerprint'), false);
  const summary = summarizeCheckpoints({ inventory: checkpoint });
  assert.deepEqual(summary.inventory, {
    completed: 1,
    total: 3,
    pending: {
      label: '第二批次', model: 'model-a', effort: 'medium',
      startedAt: '2026-01-01T00:00:00.000Z', failedAt: '', failure: '', attempt: 2,
    },
  });
  assert.equal(JSON.stringify(summary).includes('private-fingerprint'), false);
  assert.equal(JSON.stringify(summary).includes('material text'), false);
});

test('inventory checkpoint upgrade keeps OCR progress and drops old text batches',()=>{
  const checkpoint={version:1,fingerprint:'old',total:4,completed:{
    'ocr:m0001:1,2':{data:{pages:[{pageNumber:1,text:'已转录'}]}},
    'inventory:m0001':{data:{questions:[{summary:'旧批次结果'}]}},
    'inventory:m0001,m0002':{data:{questions:[]}},
  },pending:{unitId:'inventory:m0001',label:'旧逐题批次',attempt:2}};
  const upgraded=upgradeInventoryCheckpoint(checkpoint,'new');
  assert.equal(upgraded.fingerprint,'new');
  assert.deepEqual(Object.keys(upgraded.completed),['ocr:m0001:1,2']);
  assert.equal(upgraded.total,1);
  assert.equal(upgraded.pending,checkpoint.pending);
});
