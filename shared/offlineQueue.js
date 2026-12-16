// The rider app's outbox. When the network drops, location points and status changes are
// queued (and persisted, so a reload doesn't lose them) and replayed strictly in the order
// they happened once the connection is back. Runs unchanged in the browser and in tests.
//
//   queue.push('location', point)        queue.push('status', { orderId, status, ... })
//   await queue.flush(send)               // send({ kind: 'location', points }) / send({ kind: 'status', item })
//
// `send` resolves { ok: true }, or { ok: false, permanent: true, error } when the server
// refused the item for good (it's dropped and reported), and throws or resolves { ok: false }
// for a transient failure (flushing stops and everything from that item on is kept).
const memoryStorage = () => {
  const m = new Map();
  return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, v), removeItem: (k) => m.delete(k) };
};

export function createOfflineQueue({ storage = memoryStorage(), key = 'droptrack:outbox', maxPoints = 600, batchSize = 50 } = {}) {
  let state = { seq: 0, items: [] };
  try {
    const saved = JSON.parse(storage.getItem(key) || 'null');
    if (saved && Array.isArray(saved.items)) state = saved;
  } catch {}
  let flushing = null;
  const listeners = new Set();
  const save = () => {
    try {
      storage.setItem(key, JSON.stringify(state));
    } catch {}
    for (const l of listeners) l(api.counts());
  };

  // Keep the outbox bounded on a long outage: thin the oldest half of the location points
  // (every other one), never touching status changes.
  function compact() {
    const locs = state.items.filter((i) => i.kind === 'location');
    if (locs.length <= maxPoints) return;
    const half = locs.slice(0, Math.floor(locs.length / 2));
    const drop = new Set(half.filter((_, i) => i % 2 === 1).map((i) => i.seq));
    state.items = state.items.filter((i) => !drop.has(i.seq));
  }

  const api = {
    push(kind, data) {
      if (kind !== 'location' && kind !== 'status') throw new Error(`unknown kind ${kind}`);
      state.seq += 1;
      state.items.push({ seq: state.seq, kind, data });
      compact();
      save();
      return state.seq;
    },
    items: () => state.items.map((i) => ({ ...i })),
    size: () => state.items.length,
    counts: () => ({
      locations: state.items.filter((i) => i.kind === 'location').length,
      statuses: state.items.filter((i) => i.kind === 'status').length,
    }),
    /** Pending status changes for an order (so the UI can show them optimistically). */
    pendingStatus: (orderId) => state.items.filter((i) => i.kind === 'status' && i.data.orderId === orderId).map((i) => i.data),
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    clear() {
      state.items = [];
      save();
    },
    /**
     * Replay everything in order. Consecutive location points go as one batch (up to
     * `batchSize`); each status change goes on its own. Returns { sent, dropped, remaining }.
     */
    flush(send) {
      if (flushing) return flushing;
      flushing = (async () => {
        const result = { sent: 0, dropped: [], remaining: 0 };
        try {
          while (state.items.length) {
            const head = state.items[0];
            let batch;
            let count;
            if (head.kind === 'location') {
              const run = [];
              for (const i of state.items) {
                if (i.kind !== 'location' || run.length >= batchSize) break;
                run.push(i);
              }
              batch = { kind: 'location', points: run.map((i) => i.data) };
              count = run.length;
            } else {
              batch = { kind: 'status', item: head.data };
              count = 1;
            }
            let res;
            try {
              res = await send(batch);
            } catch {
              break;
            }
            if (res?.ok) result.sent += count;
            else if (res?.permanent) result.dropped.push({ ...batch, error: res.error });
            else break;
            state.items.splice(0, count);
            save();
          }
        } finally {
          result.remaining = state.items.length;
          flushing = null;
        }
        return result;
      })();
      return flushing;
    },
  };
  return api;
}
