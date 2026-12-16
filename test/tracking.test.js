import { test, before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, at, SHOP, engines } from './helpers.js';

for (const engine of engines) {
  describe(engine.name, () => {
    let s;
    before(async () => (s = await startServer({ engine })));
    after(() => s.stop());

    test('privacy: no active order, no location. Fixes are refused and nothing is stored', async () => {
      const { riders } = await s.shopWithRiders({ riders: ['Idle Rider'] });
      const res = await s.move(riders[0], at(100, 0));
      assert.equal(res.accepted, 0);
      assert.equal(res.sharing, false);
      assert.equal(res.rejected[0].reason, 'no_active_order');
      assert.equal((await s.store.listTrail(riders[0].id)).length, 0);
      assert.equal((await s.store.getRider(riders[0].id)).lat, null);
    });

    test('off shift, fixes are refused too', async () => {
      const { key, riders } = await s.shopWithRiders({ riders: ['Asha Rao'] });
      await s.api('POST', '/api/rider/shift', { token: riders[0].token, body: { online: false } });
      await s.api('POST', `/api/orders/${(await s.order(key)).id}/assign`, { key, body: { riderId: riders[0].id, force: true } });
      assert.equal((await s.move(riders[0], SHOP)).rejected[0].reason, 'off_shift');
    });

    test('with an active order, fixes are validated, stored as a trail and update speed and distance', async () => {
      const { key, riders } = await s.shopWithRiders({ riders: ['Asha Rao'] });
      const o = await s.order(key);
      await s.api('POST', `/api/orders/${o.id}/assign`, { key, body: { riderId: riders[0].id } });
      const t = s.clock.now();
      const res = await s.api('POST', '/api/rider/location', {
        token: riders[0].token,
        body: { points: [s.fix(at(300, 90), 20_000), s.fix(SHOP, 0), s.fix(at(150, 90), 10_000), s.fix(at(9000, 90), 25_000)] },
      });
      assert.equal(res.body.accepted, 3, 'shuffled batch is sorted; the teleport is dropped');
      assert.equal(res.body.rejected[0].reason, 'impossible_speed');
      assert.deepEqual((await s.store.listTrail(riders[0].id)).map((p) => p.at), [t, t + 10_000, t + 20_000]);
      const r = await s.store.getRider(riders[0].id);
      assert.ok(Math.abs(r.lat - at(300, 90).lat) < 1e-9);
      assert.ok(r.heading > 80 && r.heading < 100, `heading ${r.heading}`);
      const days = await s.store.listRiderDays((await s.store.getShop(r.shopId)).id, '2026-01-01', '2027-12-31');
      assert.ok(Math.abs(days[0].distanceM - 300) < 5);
      const stale = await s.api('POST', '/api/rider/location', { token: riders[0].token, body: { points: [s.fix(at(310, 90), 5000)] } });
      assert.equal(stale.body.rejected[0].reason, 'out_of_order');
    });

    test('ETA is recomputed on every fix; crossing the promised time flags the order late, once, with an alert', async () => {
      const { key, riders, shop } = await s.shopWithRiders({ riders: ['Slow Rider'], settings: { handlingSec: 60 } });
      await s.api('POST', '/api/push/shop', { key, body: { subscription: { endpoint: 'https://push.example/dispatch', keys: { p256dh: 'p', auth: 'a' } } } });
      const o = await s.order(key, { dropAt: at(3000, 0), promisedInMin: 14 });
      await s.api('POST', `/api/orders/${o.id}/assign`, { key, body: { riderId: riders[0].id } });
      await s.api('POST', `/api/rider/orders/${o.id}/status`, { token: riders[0].token, body: { status: 'picked_up' } });
      await s.move(riders[0], at(200, 0), { advanceMs: 60_000 });
      let got = await s.store.getOrder(o.id);
      // 2800 m × 1.3 at the default 5.5 m/s ≈ 11 min.
      const etaMin = (got.etaAt - s.clock.now()) / 60_000;
      assert.ok(etaMin > 10 && etaMin < 12.5, `eta ${etaMin}`);
      assert.equal(got.late, false);
      // Crawling: the rolling speed drops and the ETA slips past the promise.
      for (let i = 1; i <= 8; i++) await s.move(riders[0], at(200 + i * 40, 0), { advanceMs: 30_000 });
      got = await s.store.getOrder(o.id);
      assert.equal(got.late, true);
      assert.ok(got.etaAt > got.promisedAt);
      const lateEvents = (await s.store.listEvents(o.id)).filter((e) => e.type === 'late');
      assert.equal(lateEvents.length, 1);
      await s.move(riders[0], at(560, 0), { advanceMs: 30_000 });
      assert.equal((await s.store.listEvents(o.id)).filter((e) => e.type === 'late').length, 1, 'announced once');
      assert.ok(s.webPush.sent.some((p) => p.endpoint === 'https://push.example/dispatch' && /running late/.test(p.payload.title)));
      const board = (await s.api('GET', '/api/board', { key })).body;
      assert.equal(board.orders.find((x) => x.id === o.id).late, true);
      void shop;
    });

    test('batches: the next parcel on board goes "on the way" after each delivery, ETAs include earlier stops', async () => {
      const { key, riders } = await s.shopWithRiders({ riders: ['Batch Rider'], settings: { batchSize: 3, handlingSec: 60 } });
      const near = await s.order(key, { dropAt: at(600, 90) });
      const far = await s.order(key, { dropAt: at(1400, 90) });
      for (const o of [far, near]) await s.api('POST', `/api/orders/${o.id}/assign`, { key, body: { riderId: riders[0].id } });
      const plan = (await s.api('GET', '/api/rider/me', { token: riders[0].token })).body;
      assert.deepEqual(plan.stops.map((x) => x.orderId ?? 'shop'), ['shop', near.id, far.id], 'nearest drop first');
      assert.ok(plan.stops[2].etaAt > plan.stops[1].etaAt + 60_000);
      await s.api('POST', `/api/rider/orders/${near.id}/status`, { token: riders[0].token, body: { status: 'picked_up', all: true } });
      await s.move(riders[0], at(300, 90));
      assert.equal((await s.store.getOrder(near.id)).status, 'on_the_way');
      assert.equal((await s.store.getOrder(far.id)).status, 'picked_up');
      await s.move(riders[0], at(590, 90), { advanceMs: 60_000 });
      await s.api('POST', `/api/rider/orders/${near.id}/deliver`, { token: riders[0].token, body: { code: near.handoffCode } });
      assert.equal((await s.store.getOrder(far.id)).status, 'on_the_way');
    });

    test('the customer is told once when the rider is nearby, by push', async () => {
      const { key, riders } = await s.shopWithRiders({ riders: ['Near Rider'] });
      const o = await s.order(key, { dropAt: at(2000, 180) });
      await s.api('POST', `/api/track/${o.trackToken}/push`, { body: { subscription: { endpoint: 'https://push.example/customer', keys: { p256dh: 'p', auth: 'a' } } } });
      await s.api('POST', `/api/orders/${o.id}/assign`, { key, body: { riderId: riders[0].id } });
      await s.api('POST', `/api/rider/orders/${o.id}/status`, { token: riders[0].token, body: { status: 'picked_up' } });
      await s.move(riders[0], at(300, 180));
      const nearby = () => s.webPush.sent.filter((p) => p.endpoint === 'https://push.example/customer' && /nearby/.test(p.payload.title));
      assert.equal(nearby().length, 0);
      await s.move(riders[0], at(1700, 180), { advanceMs: 240_000 });
      await s.move(riders[0], at(1800, 180), { advanceMs: 20_000 });
      assert.equal(nearby().length, 1);
      await s.move(riders[0], at(1990, 180), { advanceMs: 30_000 });
      await s.api('POST', `/api/rider/orders/${o.id}/deliver`, { token: riders[0].token, body: { code: o.handoffCode } });
      assert.ok(s.webPush.sent.some((p) => p.endpoint === 'https://push.example/customer' && /delivered/.test(p.payload.title)));
    });
  });
}
