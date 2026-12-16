import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, manualClock, engines } from './helpers.js';
import { seedDemo, DEMO_SHOP_CODE, DEMO_DISPATCHER_KEY } from '../server/demo/seed.js';
import { createSimulator } from '../server/demo/simulator.js';
import { demoTown } from '../shared/demotown.js';

for (const engine of engines) {
  describe(engine.name, () => {
    test('the demo seed creates the bakery, four riders with known PINs and 30 days of history', async () => {
      const s = await startServer({ engine });
      const { shop, seeded } = await seedDemo(s.ctx, { seed: 11 });
      assert.equal(seeded, true);
      assert.equal(shop.mapMode, 'demo');
      assert.equal(shop.isDemo, true);
      assert.equal((await seedDemo(s.ctx)).seeded, false, 'seeding twice does nothing');
      assert.equal((await s.api('GET', '/api/shop', { key: DEMO_DISPATCHER_KEY })).body.shop.code, DEMO_SHOP_CODE);
      assert.equal((await s.api('POST', '/api/rider/login', { body: { shopCode: DEMO_SHOP_CODE, pin: '1111' } })).body.rider.name, 'Arjun Mehta');
      const a = (await s.api('GET', '/api/analytics', { key: DEMO_DISPATCHER_KEY })).body;
      assert.ok(a.totals.delivered > 500, `${a.totals.delivered} deliveries`);
      assert.ok(a.totals.onTimePct > 70 && a.totals.onTimePct < 99);
      assert.ok(a.totals.distanceKm > 100);
      assert.equal(a.riders.length, 4);
      // The demo's published credentials can't be rotated away by a visitor.
      assert.equal((await s.api('POST', '/api/shop/rotate-key', { key: DEMO_DISPATCHER_KEY })).status, 403);
      assert.equal((await s.api('POST', '/api/riders/rotate-pins', { key: DEMO_DISPATCHER_KEY })).body.error, 'demo_locked');
      assert.equal((await s.api('GET', '/api/shop', { key: DEMO_DISPATCHER_KEY })).status, 200);
      await s.stop();
    });

    test('the simulator drives riders along the streets and completes deliveries through the real code paths', async () => {
      const clock = manualClock();
      const s = await startServer({ engine, clock });
      const { shop } = await seedDemo(s.ctx, { seed: 11 });
      const sim = createSimulator(s.ctx, { shopId: shop.id, speed: 6, seed: 11, tickMs: 1500 });
      await sim.warmUp();
      const board = (await s.api('GET', '/api/board', { key: DEMO_DISPATCHER_KEY })).body;
      assert.ok(board.riders.filter((r) => r.lat != null).length >= 2, 'riders already out on the road');
      const town = demoTown();
      for (const r of board.riders.filter((x) => x.lat != null)) {
        assert.ok(r.lat > town.bbox.minLat && r.lat < town.bbox.maxLat && r.lng > town.bbox.minLng && r.lng < town.bbox.maxLng);
      }
      const before = (await s.store.listOrders(shop.id, { statuses: ['delivered'], from: clock.now() - 1 })).length;
      for (let i = 0; i < 500; i++) {
        clock.advance(1500);
        await sim.tick();
      }
      const after = await s.store.listOrders(shop.id, { from: clock.now() - 3600_000 });
      const delivered = after.filter((o) => o.status === 'delivered');
      assert.ok(delivered.length - before >= 5, `${delivered.length} delivered`);
      const events = await s.store.listEvents(delivered[0].id);
      assert.ok(events.some((e) => e.status === 'arrived' && e.actor === 'system'), 'arrivals come from the geofence');
      sim.stop();
      await s.stop();
    });
  });
}
