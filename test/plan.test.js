import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildPlan, chooseRider, sequenceOf, timePlan } from '../server/domain/plan.js';
import { offset, haversine } from '../shared/geo.js';

const shop = { lat: 12.9, lng: 77.6 };
const at = (m, brg) => offset(shop, m, brg);
const dist = (a, b) => haversine(a, b) * 1.3;
let n = 0;
const order = (p, over = {}) => ({ id: `o${++n}`, lat: p.lat, lng: p.lng, status: 'assigned', priority: 'normal', createdAt: n, promisedAt: Infinity, stopSeq: null, ...over });
const rider = (id, over = {}) => ({ id, name: id, active: true, status: 'online', lat: null, lng: null, speedMps: 5.5, ...over });

test('plan: the stop being served first, then parcels on board in their fixed order, then a pickup and new drops', () => {
  const a = order(at(2000, 0), { status: 'picked_up', stopSeq: 2 });
  const b = order(at(500, 0), { status: 'arrived', stopSeq: 1 });
  const c = order(at(1000, 180), { status: 'on_the_way', stopSeq: 3 });
  const d = order(at(3000, 90));
  const e = order(at(800, 90));
  const stops = buildPlan({ shop, orders: [a, b, c, d, e], dist });
  assert.deepEqual(
    stops.map((s) => (s.kind === 'pickup' ? `pickup(${s.orderIds.join('+')})` : s.orderId)),
    [b.id, a.id, c.id, `pickup(${d.id}+${e.id})`, e.id, d.id],
  );
  assert.deepEqual([...sequenceOf(stops).values()], [1, 2, 3, 4, 5]);
});

test('timePlan adds travel at the rider speed and handling at every stop', () => {
  const stops = [{ kind: 'drop', lat: at(1100, 0).lat, lng: at(1100, 0).lng }];
  const t = timePlan({ position: shop, stops, dist: (a, b) => haversine(a, b), speedMps: 5.5, handlingSec: 120, now: 0 });
  assert.ok(Math.abs(t.arrivals[0] - 200_000) < 500, `arrival ${t.arrivals[0]}`);
  assert.ok(Math.abs(t.seconds - 320) < 1);
});

test('auto-assign: an idle rider at the shop beats a busy rider who would have to come back', () => {
  const busy = rider('busy', { status: 'on_delivery', ...at(3000, 270) });
  const idle = rider('idle');
  const ordersByRider = new Map([['busy', [order(at(3500, 270), { status: 'on_the_way', stopSeq: 1 })]]]);
  const { riderId, ranking } = chooseRider({ order: order(at(1500, 90), { status: 'new' }), riders: [busy, idle], ordersByRider, shop, dist });
  assert.equal(riderId, 'idle');
  assert.ok(ranking[0].addedSec < ranking[1].addedSec);
});

test('auto-assign batches: a rider still at the shop with a drop the same way wins over an idle rider', () => {
  const loading = rider('loading', { status: 'on_delivery', ...shop });
  const idle = rider('idle');
  const ordersByRider = new Map([['loading', [order(at(2000, 90))]]]);
  const { riderId } = chooseRider({ order: order(at(2300, 95), { status: 'new' }), riders: [idle, loading], ordersByRider, shop, dist });
  assert.equal(riderId, 'loading', 'one more drop 300 m further on adds less time than a whole new trip');
  // In the opposite direction, the idle rider is cheaper.
  const other = chooseRider({ order: order(at(2000, 270), { status: 'new' }), riders: [idle, loading], ordersByRider, shop, dist });
  assert.equal(other.riderId, 'idle');
});

test('auto-assign skips riders who are offline or at the batch limit, and returns null when nobody can go', () => {
  const full = rider('full', { status: 'on_delivery' });
  const off = rider('off', { status: 'offline' });
  const ordersByRider = new Map([['full', [order(at(100, 0)), order(at(200, 0))]]]);
  const res = chooseRider({ order: order(at(500, 0), { status: 'new' }), riders: [full, off], ordersByRider, shop, dist, batchSize: 2 });
  assert.equal(res.riderId, null);
  assert.deepEqual(res.ranking.map((r) => r.skipped).sort(), ['batch_full', 'offline']);
});

test('auto-assign avoids making someone else\'s order late', () => {
  const now = 0;
  const loading = rider('loading', { status: 'on_delivery', ...shop });
  const idle = rider('idle');
  // The loading rider's order is due very soon; a detour first would make it late.
  const tight = order(at(1200, 0), { promisedAt: now + 8 * 60_000 });
  const ordersByRider = new Map([['loading', [tight]]]);
  const res = chooseRider({ order: order(at(900, 10), { status: 'new', priority: 'urgent' }), riders: [loading, idle], ordersByRider, shop, dist, now });
  assert.equal(res.riderId, 'idle');
  assert.equal(res.ranking.find((r) => r.riderId === 'loading').penaltySec, 600);
});
