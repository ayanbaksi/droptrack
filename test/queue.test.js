import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createOfflineQueue } from '../shared/offlineQueue.js';

const loc = (at) => ({ lat: 12.9, lng: 77.6, at });

test('replay keeps the exact order: locations batched, each status on its own, in between', async () => {
  const q = createOfflineQueue();
  q.push('location', loc(1));
  q.push('location', loc(2));
  q.push('status', { orderId: 'o1', status: 'picked_up' });
  q.push('location', loc(3));
  q.push('status', { orderId: 'o1', status: 'arrived' });
  const sent = [];
  const res = await q.flush(async (b) => {
    sent.push(b.kind === 'location' ? `loc:${b.points.map((p) => p.at).join(',')}` : `status:${b.item.status}`);
    return { ok: true };
  });
  assert.deepEqual(sent, ['loc:1,2', 'status:picked_up', 'loc:3', 'status:arrived']);
  assert.deepEqual(res, { sent: 5, dropped: [], remaining: 0 });
});

test('a network failure mid-replay stops there and keeps the rest, in order, for next time', async () => {
  const q = createOfflineQueue();
  q.push('location', loc(1));
  q.push('status', { orderId: 'o1', status: 'picked_up' });
  q.push('location', loc(2));
  let n = 0;
  const res = await q.flush(async () => {
    if (++n === 2) throw new Error('offline');
    return { ok: true };
  });
  assert.equal(res.remaining, 2);
  assert.deepEqual(q.items().map((i) => i.kind), ['status', 'location']);
  const sent = [];
  await q.flush(async (b) => (sent.push(b.kind), { ok: true }));
  assert.deepEqual(sent, ['status', 'location']);
  assert.equal(q.size(), 0);
});

test('a change the server refuses for good is dropped and reported, and replay carries on', async () => {
  const q = createOfflineQueue();
  q.push('status', { orderId: 'o1', status: 'arrived' });
  q.push('location', loc(5));
  const res = await q.flush(async (b) => (b.kind === 'status' ? { ok: false, permanent: true, error: 'order_closed' } : { ok: true }));
  assert.equal(res.dropped.length, 1);
  assert.equal(res.dropped[0].error, 'order_closed');
  assert.equal(res.sent, 1);
  assert.equal(q.size(), 0);
});

test('the outbox survives a reload and stays bounded on a long outage without losing status changes', async () => {
  const mem = new Map();
  const storage = { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, v) };
  const q = createOfflineQueue({ storage, maxPoints: 100 });
  q.push('status', { orderId: 'o1', status: 'picked_up' });
  for (let i = 0; i < 300; i++) q.push('location', loc(i));
  q.push('status', { orderId: 'o1', status: 'arrived' });
  const again = createOfflineQueue({ storage, maxPoints: 100 });
  assert.equal(again.counts().statuses, 2);
  assert.ok(again.counts().locations <= 100);
  const ats = again.items().filter((i) => i.kind === 'location').map((i) => i.data.at);
  assert.deepEqual(ats, [...ats].sort((a, b) => a - b), 'still in time order');
  assert.equal(ats.at(-1), 299, 'the newest points are kept');
  assert.deepEqual(again.pendingStatus('o1').map((s) => s.status), ['picked_up', 'arrived']);
});

test('concurrent flushes share one replay', async () => {
  const q = createOfflineQueue();
  q.push('location', loc(1));
  let calls = 0;
  const send = async () => {
    calls++;
    await new Promise((r) => setTimeout(r, 20));
    return { ok: true };
  };
  await Promise.all([q.flush(send), q.flush(send)]);
  assert.equal(calls, 1);
});
