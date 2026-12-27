import { test } from 'node:test';
import assert from 'node:assert/strict';
import { radar, replayDay, replayDays, shiftPlan } from '../server/services/ops.js';
import { lateChance, riskLevel } from '../shared/risk.js';
import { haversine } from '../shared/geo.js';
import { at, engines, SHOP, startServer } from './helpers.js';

const NOW = Date.parse('2026-12-16T09:30:00Z');
const MIN = 60_000;
const shop = { ...SHOP, id: 's', timezone: 'Asia/Kolkata', batchSize: 3, handlingSec: 120 };
const dist = (a, b) => haversine(a, b);

test('the chance of being late rises with the ETA and is even at the promise', () => {
  const c = (min) => lateChance({ etaAt: NOW + min * MIN, promisedAt: NOW + 20 * MIN, now: NOW });
  assert.equal(c(20), 0.5);
  assert.ok(c(5) < 0.02 && c(5) < c(15) && c(15) < c(25) && c(35) > 0.85);
  assert.deepEqual([riskLevel(0.1), riskLevel(0.3), riskLevel(0.7)], ['ok', 'watch', 'high']);
});

test('radar suggests a free rider for a risky order, and only when that is sooner', () => {
  const rider = (id, over) => ({ id, name: id, active: true, status: 'online', speedMps: 5.5, ...over });
  const order = { id: 'o1', number: 1, customerName: 'C', status: 'assigned', riderId: 'far', ...at(1500, 90), priority: 'normal', createdAt: NOW, etaAt: NOW + 30 * MIN, promisedAt: NOW + 15 * MIN };
  const far = rider('far', { status: 'on_delivery', ...at(6000, 270) });
  const [hit] = radar({ shop, orders: [order], riders: [far, rider('near')], dist, now: NOW });
  assert.equal(hit.level, 'high');
  assert.equal(hit.rescue.riderId, 'near');
  assert.ok(hit.rescue.etaAt < order.etaAt && hit.rescue.chance < hit.chance);
  const [none] = radar({ shop, orders: [order], riders: [far], dist, now: NOW });
  assert.equal(none.rescue, null);
  const [aboard] = radar({ shop, orders: [{ ...order, status: 'on_the_way' }], riders: [far, rider('near')], dist, now: NOW });
  assert.equal(aboard.rescue, null, 'a parcel already with a rider cannot be moved');
});

test('replay strings a batch together and rides home after it', async () => {
  const t = NOW - 86400_000;
  const o = (id, p, picked, closed, over) => ({ id, number: 1, customerName: 'C', ...p, riderId: 'r', createdAt: t, promisedAt: t + 40 * MIN, pickedUpAt: t + picked * MIN, closedAt: t + closed * MIN, status: 'delivered', ...over });
  const orders = [o('a', at(900, 0), 10, 16), o('b', at(1500, 20), 10, 22, { deliveredLate: true }), o('c', at(700, 200), 60, 66), o('x', at(700, 200), 60, 66, { status: 'cancelled', riderId: null, pickedUpAt: null })];
  const day = '2026-12-15';
  const res = await replayDay({ shop, riders: [{ id: 'r', name: 'R' }], orders, day, route: async (points) => ({ points, distanceM: dist(...points) }) });
  assert.equal(res.orders.length, 4);
  const shape = res.legs.map((l) => [Math.round((l.from - t) / MIN), Math.round((l.to - t) / MIN), l.loaded]);
  assert.deepEqual(shape.slice(0, 2), [[10, 16, true], [16, 22, true]]);
  assert.equal(shape[2][2], false, 'then home');
  for (const [i, l] of res.legs.entries()) if (i) assert.ok(l.from >= res.legs[i - 1].to, 'never in two places');
  assert.deepEqual(replayDays(orders, shop.timezone), [{ day, count: 4 }]);
});

test('the shift plan follows the weekday and turns orders into riders', () => {
  const orders = [];
  // Four weeks: 12 orders at 13:00 IST on Thursdays, 2 on every other day.
  for (let d = 1; d <= 28; d++) {
    const noon = Date.parse('2026-12-16T07:40:00Z') - d * 86400_000;
    const thursday = new Date(noon).getUTCDay() === 4;
    for (let i = 0; i < (thursday ? 12 : 2); i++) orders.push({ status: 'delivered', createdAt: noon, pickedUpAt: noon + 5 * MIN, deliveredAt: noon + 20 * MIN });
  }
  const plan = shiftPlan({ shop, orders, now: NOW });
  const [thu, fri] = plan.days;
  assert.equal(thu.day, '2026-12-17');
  assert.ok(thu.hours[13].orders > 2 * fri.hours[13].orders);
  assert.ok(thu.hours[13].riders > fri.hours[13].riders && fri.hours[13].riders >= 1);
  assert.equal(thu.hours[4].riders, 0);
  assert.equal(shiftPlan({ shop, orders: [], now: NOW }).days[0].orders, 0);
});

for (const engine of engines)
  test(`radar, replay and shift plan over HTTP [${engine.name}]`, async () => {
    const s = await startServer({ engine });
    try {
      const { key, riders } = await s.shopWithRiders();
      const o = await s.order(key, { promisedInMin: 5 });
      let r = await s.api('GET', '/api/radar', { key });
      assert.equal(r.body.items[0].id, o.id);
      assert.equal(r.body.items[0].guess, true);
      await s.api('POST', `/api/orders/${o.id}/assign`, { key, body: { riderId: riders[0].id } });
      r = await s.api('GET', '/api/radar', { key });
      assert.equal(r.body.items[0].riderId, riders[0].id);
      assert.equal((await s.api('GET', '/api/radar')).status, 401);
      const rep = await s.api('GET', '/api/replay', { key });
      assert.equal(rep.status, 200);
      assert.deepEqual(rep.body.days, []);
      assert.equal((await s.api('GET', '/api/shift-plan', { key })).body.days.length, 7);
    } finally {
      await s.stop();
    }
  });
