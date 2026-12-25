const EXTENDED_EFFORTS = new Set(['medium', 'high', 'xhigh', 'max']);

function timeoutPolicy(effort='default', {requestChars=0}={}) {
  const extended = EXTENDED_EFFORTS.has(effort);
  const base = {
    headersMs: extended ? 600_000 : 180_000,
    idleMs: 120_000,
    totalMs: extended ? 1_800_000 : 900_000,
  };
  const size = Math.max(0, Number(requestChars) || 0);
  const extraWindows = Math.max(0, Math.ceil(size / 8_000) - 1);
  return {
    headersMs: Math.min(base.headersMs + extraWindows * 60_000, extended ? 900_000 : 600_000),
    idleMs: Math.min(base.idleMs + extraWindows * 30_000, 300_000),
    totalMs: Math.min(base.totalMs + extraWindows * 120_000, extended ? 3_600_000 : 1_800_000),
  };
}

function timeoutError(phase, milliseconds) {
  const seconds = Math.round(milliseconds / 1000);
  const description = phase === 'headers' ? `模型服务在 ${seconds} 秒内没有返回响应头。请检查服务地址、网络连接和服务负载` :
    phase === 'idle' ? `模型流在 ${seconds} 秒内没有新数据。请检查网络或服务端流式连接` :
      `模型请求运行达到 ${seconds} 秒总时限。可减少当前批次题目或检查服务端生成时限`;
  const error = new Error(`${description}，请求已终止。`);
  error.name = 'TimeoutError';
  error.code = 'REQUEST_TIMEOUT';
  error.phase = phase;
  error.timeoutMs = milliseconds;
  return error;
}

function createRequestGuard({effort='default', signal, policy, requestChars=0}={}) {
  const activePolicy=policy||timeoutPolicy(effort,{requestChars});
  const controller = new AbortController();
  let phase = 'headers';
  let phaseTimer = null;
  let totalTimer = null;
  let disposed = false;

  function abort(reason) {
    if (!controller.signal.aborted) controller.abort(reason);
  }

  function externalAbort() {
    abort(signal?.reason || new DOMException('The operation was aborted.', 'AbortError'));
  }

  function armPhase(nextPhase, milliseconds) {
    clearTimeout(phaseTimer);
    phase = nextPhase;
    phaseTimer = setTimeout(() => abort(timeoutError(nextPhase, milliseconds)), milliseconds);
  }

  if (signal?.aborted) externalAbort();
  else signal?.addEventListener('abort', externalAbort, {once:true});

  if (!controller.signal.aborted) {
    totalTimer = setTimeout(() => abort(timeoutError('total', activePolicy.totalMs)), activePolicy.totalMs);
    armPhase('headers', activePolicy.headersMs);
  }

  return {
    signal: controller.signal,
    policy:activePolicy,
    get phase() { return phase; },
    onResponse() {
      if (!controller.signal.aborted) armPhase('idle', activePolicy.idleMs);
    },
    onActivity() {
      if (!controller.signal.aborted && phase === 'idle') armPhase('idle', activePolicy.idleMs);
    },
    wait(promise) {
      if (controller.signal.aborted) return Promise.reject(controller.signal.reason);
      return new Promise((resolve, reject) => {
        let settled = false;
        const finish = (callback, value) => {
          if (settled) return;
          settled = true;
          controller.signal.removeEventListener('abort', onAbort);
          callback(value);
        };
        const onAbort = () => finish(reject, controller.signal.reason);
        controller.signal.addEventListener('abort', onAbort, {once:true});
        Promise.resolve(promise).then(value => finish(resolve, value), error => finish(reject, error));
      });
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      clearTimeout(phaseTimer);
      clearTimeout(totalTimer);
      signal?.removeEventListener('abort', externalAbort);
    },
  };
}

module.exports = { createRequestGuard, timeoutPolicy };
