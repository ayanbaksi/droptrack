// Parallel requests must not collide. node:sqlite is synchronous, so on SQLite these mostly
// pass by construction; on PostgreSQL every store call is real I/O and requests interleave,
// so they exercise the transactions and compare-and-set updates in server/store/postgres.js.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, at, engines } from './helpers.js';
import { MAX_HANDOFF_ATTEMPTS } from '../server/domain/secrets.js';

const N = 20;
const parallel = (n, fn) => Promise.all(Array.from({ length: n }, (_, i) => fn(i)));

for (const engine of engines) {
  describe(engine.name, () => {
    let s;
    before(async () => (s = await startServer({ engine, limits: { createShop: 100 } })));
    after(() => s.stop());

    test(`${N} parallel order creations get ${N} different, consecutive numbers`, async () => {
      const { key, shop } = await s.shopWithRiders({ riders: [] });
      const orders = await parallel(N, () => s.order(key));
      const numbers = orders.map((o) => o.number).sort((a, b) => a - b);
      assert.equal(new Set(numbers).size, N);
      assert.equal(numbers.at(-1) - numbers[0], N - 1);
      const firsts = await parallel(N, () => s.store.nextOrderNumber(shop.id, 3));
      assert.equal(new Set(firsts).size, N, 'reserved blocks never overlap');
      assert.ok(firsts.every((f) => (f - numbers[0]) % 3 === N % 3));
    });

    test(`${N} parallel auto-assign runs never give an order twice or overfill a rider`, async () => {
      const { key, riders } = await s.shopWithRiders({ riders: ['Asha Rao', 'Vikram Das', 'Kiran Patel'], settings: { batchSize: 3 } });
      const orders = [];
      for (let i = 0; i < N; i++) orders.push(await s.order(key, { dropAt: at(800 + 60 * i, (i * 47) % 360) }));
      const runs = await parallel(N, () => s.api('POST', '/api/orders/auto-assign', { key, body: {} }));
      assert.ok(runs.every((r) => r.status === 200), JSON.stringify(runs.find((r) => r.status !== 200)?.body));
      for (const o of orders) {
        const assigned = (await s.store.listEvents(o.id)).filter((e) => e.type === 'status' && e.status === 'assigned');
        assert.ok(assigned.length <= 1, `order ${o.number} assigned ${assigned.length} times`);
      }
      // Every success reported by a run is a different order.
      const reported = runs.flatMap((r) => r.body.results.filter((x) => x.riderId).map((x) => x.orderId));
      assert.equal(new Set(reported).size, reported.length);
      await s.api('POST', '/api/orders/auto-assign', { key, body: {} });
      let total = 0;
      for (const r of riders) {
        const load = (await s.store.listRiderOrders(r.id, { statuses: ['assigned'] })).length;
        assert.ok(load <= 3, `${r.name} has ${load} orders`);
        total += load;
      }
      assert.equal(total, 9, 'three riders, three parcels each');
      const fresh = await Promise.all(orders.map((o) => s.store.getOrder(o.id)));
      assert.equal(fresh.filter((o) => o.status === 'assigned').length, 9);
      assert.ok(fresh.every((o) => (o.status === 'assigned') === (o.riderId != null)));
    });

    test(`${N} parallel manual assignments to one rider stop at the batch limit`, async () => {
      const { key, riders } = await s.shopWithRiders({ riders: ['Asha Rao'], settings: { batchSize: 3 } });
      const orders = [];
      for (let i = 0; i < N; i++) orders.push(await s.order(key));
      const res = await parallel(N, (i) => s.api('POST', `/api/orders/${orders[i].id}/assign`, { key, body: { riderId: riders[0].id } }));
      assert.equal(res.filter((r) => r.status === 200).length, 3);
      assert.ok(res.filter((r) => r.status !== 200).every((r) => r.body.error === 'batch_full'));
      assert.equal((await s.store.listRiderOrders(riders[0].id)).length, 3);
    });

    test(`${N} parallel reassignments of one order leave it with exactly one rider`, async () => {
      const { key, riders } = await s.shopWithRiders({ riders: ['Asha Rao', 'Vikram Das', 'Kiran Patel', 'Meera Iyer'] });
      const o = await s.order(key);
      const res = await parallel(N, (i) => s.api('POST', `/api/orders/${o.id}/assign`, { key, body: { riderId: riders[i % riders.length].id } }));
      assert.ok(res.every((r) => r.status === 200 || r.body.error === 'order_changed'), JSON.stringify(res.map((r) => r.body.error)));
      const fresh = await s.store.getOrder(o.id);
      const holders = [];
      for (const r of riders) if ((await s.store.listRiderOrders(r.id)).length) holders.push(r.id);
      assert.deepEqual(holders, [fresh.riderId]);
    });

    test(`${N} parallel identical status changes happen once`, async () => {
      const { key, riders } = await s.shopWithRiders({ riders: ['Asha Rao'] });
      const o = await s.order(key);
      await s.api('POST', `/api/orders/${o.id}/assign`, { key, body: { riderId: riders[0].id } });
      const res = await parallel(N, () => s.api('POST', `/api/rider/orders/${o.id}/status`, { token: riders[0].token, body: { status: 'picked_up' } }));
      assert.equal(res.filter((r) => r.status === 200).length, 1);
      assert.ok(res.filter((r) => r.status !== 200).every((r) => r.status === 409));
      assert.equal((await s.store.listEvents(o.id)).filter((e) => e.status === 'picked_up').length, 1);
    });

    test(`${N} parallel wrong handoff codes use up exactly ${MAX_HANDOFF_ATTEMPTS} attempts`, async () => {
      const { key, riders } = await s.shopWithRiders({ riders: ['Asha Rao'] });
      const o = await s.order(key);
      await s.api('POST', `/api/orders/${o.id}/assign`, { key, body: { riderId: riders[0].id } });
      await s.api('POST', `/api/rider/orders/${o.id}/status`, { token: riders[0].token, body: { status: 'picked_up' } });
      await s.move(riders[0], at(400, 90));
      const wrong = o.handoffCode === '9999' ? '8888' : '9999';
      const res = await parallel(N, () => s.api('POST', `/api/rider/orders/${o.id}/deliver`, { token: riders[0].token, body: { code: wrong } }));
      assert.equal(res.filter((r) => r.status === 422).length, MAX_HANDOFF_ATTEMPTS - 1);
      assert.equal(res.filter((r) => r.status === 423).length, N - MAX_HANDOFF_ATTEMPTS + 1);
      const fresh = await s.store.getOrder(o.id);
      assert.equal(fresh.handoffAttempts, MAX_HANDOFF_ATTEMPTS);
      assert.equal(fresh.handoffLocked, true);
      assert.equal((await s.api('POST', `/api/rider/orders/${o.id}/deliver`, { token: riders[0].token, body: { code: o.handoffCode } })).status, 423, 'the right code is too late');
    });

    test(`${N} parallel ratings: only the first counts`, async () => {
      const { key, riders } = await s.shopWithRiders({ riders: ['Asha Rao'] });
      const o = await s.order(key);
      await s.api('POST', `/api/orders/${o.id}/assign`, { key, body: { riderId: riders[0].id } });
      await s.api('POST', `/api/rider/orders/${o.id}/status`, { token: riders[0].token, body: { status: 'picked_up' } });
      await s.move(riders[0], at(300, 90));
      assert.equal((await s.api('POST', `/api/rider/orders/${o.id}/deliver`, { token: riders[0].token, body: { code: o.handoffCode } })).status, 200);
      const res = await parallel(N, (i) => s.api('POST', `/api/track/${o.trackToken}/rating`, { body: { stars: (i % 5) + 1 } }));
      assert.equal(res.filter((r) => r.status === 200).length, 1);
      assert.equal((await s.store.listEvents(o.id)).filter((e) => e.type === 'rating').length, 1);
    });

    test(`${N} parallel trail batches with overlapping fixes store each fix once`, async () => {
      const { shop, riders } = await s.shopWithRiders({ riders: ['Asha Rao'] });
      await parallel(N, (i) => s.store.addTrail(riders[0].id, Array.from({ length: 10 }, (_, j) => ({ at: 1000 * (i + j), lat: 12.9, lng: 77.6, accuracy: 5 }))));
      assert.equal((await s.store.listTrail(riders[0].id)).length, N + 9);
      await parallel(N, (i) => s.store.addRiderDistance(riders[0].id, '2026-12-16', i + 1));
      const [day] = await s.store.listRiderDays(shop.id, '2026-12-16', '2026-12-16');
      assert.equal(day.distanceM, (N * (N + 1)) / 2);
    });
  });
}
