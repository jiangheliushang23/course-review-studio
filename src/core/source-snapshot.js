const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { normalizeInputs } = require('./extractor');

const isWeb = value => /^https?:\/\//i.test(value);
const sourceKey = value => isWeb(value) ? value : process.platform === 'win32' ? path.resolve(value).toLowerCase() : path.resolve(value);

// Always hash the bytes. File size and modification time alone can miss saved edits.
async function captureSources(sourcePaths, { outputDir, signal } = {}) {
  const files=[], errors=[];
  const onError=(error,file)=>errors.push({path:file,code:error.code || 'UNSUPPORTED'});
  let inputs;
  try { inputs=normalizeInputs(sourcePaths,{excludePaths:outputDir?[outputDir]:[],onError}); }
  catch(error) { onError(error,''); inputs=[]; }
  for (const file of inputs) {
    signal?.throwIfAborted();
    if (isWeb(file)) { files.push({path:file,remote:true}); continue; }
    try {
      const before=await fs.promises.stat(file);
      const hash=crypto.createHash('sha256');
      let size=0;
      for await (const chunk of fs.createReadStream(file,{signal})) { hash.update(chunk); size+=chunk.length; }
      const after=await fs.promises.stat(file);
      if (before.size!==after.size || before.mtimeMs!==after.mtimeMs || before.ctimeMs!==after.ctimeMs ||
        before.ino!==after.ino || size!==after.size) {
        errors.push({path:file,code:'UNSTABLE'});
        continue;
      }
      files.push({path:file,size,sha256:hash.digest('hex')});
    } catch(error) {
      signal?.throwIfAborted();
      onError(error,file);
    }
  }
  signal?.throwIfAborted();
  return {version:1,files,errors};
}

// ZIP child hashes describe entries, so only the outer archive belongs in this snapshot.
function snapshotFromMaterials(materials) {
  if (!Array.isArray(materials) || !materials.length) return null;
  const files=[];
  for (const material of materials.filter(item=>!item.sourceArchivePath)) {
    if (typeof material.path!=='string' || !material.path) return null;
    if (isWeb(material.path)) files.push({path:material.path,remote:true});
    else {
      if (!/^[a-f0-9]{64}$/i.test(material.sha256 || '')) return null;
      files.push({path:material.path,sha256:material.sha256,size:material.size});
    }
  }
  return files.length?{version:1,files,errors:[]}:null;
}

function sourceChanges(previous, current) {
  const changes=current.errors.map(error=>({...error,type:'unreadable'}));
  if (!previous || previous.version!==1 || !Array.isArray(previous.files)) {
    return [{type:'unverified',path:''},...changes];
  }
  const before=new Map(previous.files.map(file=>[sourceKey(file.path),file]));
  const after=new Map(current.files.map(file=>[sourceKey(file.path),file]));
  for (const [key,file] of before) {
    const next=after.get(key);
    if (!next) {
      if (!changes.some(change=>change.path && sourceKey(change.path)===key)) changes.push({type:'removed',path:file.path});
    } else if (file.sha256!==next.sha256 || Boolean(file.remote)!==Boolean(next.remote)) {
      changes.push({type:'modified',path:next.path});
    }
  }
  for (const [key,file] of after) if (!before.has(key)) changes.push({type:'added',path:file.path});
  return changes;
}

function sourceChangeMessage(changes) {
  const labels={modified:'已修改',added:'已新增',removed:'已移除',unreadable:'无法读取',unverified:'旧项目来源无法验证'};
  const summary=Object.entries(labels).map(([type,label])=>{
    const count=changes.filter(change=>change.type===type).length;
    return count?label+(type==='unverified'?'':' '+count+' 项'):'';
  }).filter(Boolean).join('、');
  const examples=changes.filter(change=>change.path).slice(0,3).map(change=>path.basename(change.path)).join('、');
  return '资料发生变化（'+summary+(examples?' · '+examples:'')+'），请从第一阶段重新识别。后续阶段需重跑，已有 HTML 文件已保留。';
}

module.exports = { captureSources, snapshotFromMaterials, sourceChanges, sourceChangeMessage };
