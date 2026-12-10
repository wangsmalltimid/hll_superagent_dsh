import { setTimeout as delay } from 'node:timers/promises';

// One independent FIFO per model. Waiting requests can leave on disconnect/timeout.
export class ModelQueue {
  constructor(limits = {}) {
    this.limits = limits;
    this.defaultLimit = limits.default ?? 8;
    this.active = new Map();
    this.waiting = [];
    this.maxWaiting = limits.maxWaiting ?? 64;
  }
  limitFor(modelId) { return this.limits[modelId] ?? this.defaultLimit; }
  stats() { return { active: Object.fromEntries(this.active), waiting: this.waiting.length }; }

  slot(modelId) {
    let released = false;
    return () => { if (!released) { released = true; this.release(modelId); } };
  }

  acquire(modelId, signal) {
    signal?.throwIfAborted();
    const active = this.active.get(modelId) ?? 0;
    if (active < this.limitFor(modelId)) {
      this.active.set(modelId, active + 1);
      return Promise.resolve(this.slot(modelId));
    }
    if (this.waiting.length >= this.maxWaiting) return Promise.reject(Object.assign(new Error('本机排队已满，请稍后重试。'), { status: 503, code: 'queue_full' }));
    return new Promise((resolve, reject) => {
      const entry = { modelId, grant: () => { signal?.removeEventListener('abort', cancel); resolve(this.slot(modelId)); } };
      const cancel = () => {
        const index = this.waiting.indexOf(entry);
        if (index >= 0) this.waiting.splice(index, 1);
        reject(signal.reason);
      };
      this.waiting.push(entry);
      signal?.addEventListener('abort', cancel, { once: true });
    });
  }

  release(modelId) {
    const next = this.waiting.findIndex(entry => entry.modelId === modelId);
    if (next >= 0) { this.waiting.splice(next, 1)[0].grant(); return; }
    const active = this.active.get(modelId) ?? 1;
    if (active <= 1) this.active.delete(modelId);
    else this.active.set(modelId, active - 1);
  }
}

export const RETRYABLE = new Set([429, 502, 503, 504]);

export async function withRetry(attempt, {
  retries = 2, baseDelayMs = 600, signal,
  sleep = (ms, options) => delay(ms, undefined, options), onRetry = () => {},
} = {}) {
  for (let index = 0; ; index++) {
    signal?.throwIfAborted();
    const result = await attempt(index);
    if (!RETRYABLE.has(result.status) || index >= retries) return result;
    const header = result.response?.headers?.get?.('retry-after');
    const seconds = header == null ? NaN : Number(header);
    const supplied = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(header) - Date.now();
    const wait = Number.isFinite(supplied) ? Math.max(0, supplied) : baseDelayMs * 2 ** index + Math.floor(Math.random() * 250);
    onRetry({ attempt: index, status: result.status, delay: wait });
    await result.response?.body?.cancel().catch(() => {});
    await sleep(wait, { signal });
  }
}
