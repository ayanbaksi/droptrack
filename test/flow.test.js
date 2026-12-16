import { test, before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, at, SHOP, engines } from './helpers.js';

for (const engine of engines) {
  describe(engine.name, () => {
    let s;
    before(async () => (s = await startServer({ engine })));
    after(() => s.stop());

    test('an order goes new → assigned → picked up → on the way → arrived → delivered, each step on the timeline', async () => {
      const { key, riders } = await s.shopWithRiders();
      const [asha] = riders;
      const o = await s.order(key);
      assert.equal(o.status, 'new');
      assert.equal(o.number, 1001);
      assert.match(o.handoffCode, /^\d{4}$/);
      const assigned = await s.api('POST', `/api/orders/${o.id}/assign`, { key, body: { riderId: asha.id } });
      assert.equal(assigned.body.order.status, 'assigned');
      let plan = (await s.api('GET', '/api/rider/me', { token: asha.token })).body;
      assert.deepEqual(plan.stops.map((x) => x.kind), ['pickup', 'drop']);
      assert.equal(plan.orders[0].handoffCode, undefined, 'riders never see the handoff code');
      plan = (await s.api('POST', `/api/rider/orders/${o.id}/status`, { token: asha.token, body: { status: 'picked_up' } })).body;
      assert.equal(plan.orders[0].status, 'picked_up');
      await s.move(asha, SHOP);
      await s.move(asha, at(300, 90), { advanceMs: 40_000 });
      assert.equal((await s.store.getOrder(o.id)).status, 'on_the_way', 'leaving the shop starts the trip');
      await s.move(asha, at(900, 90), { advanceMs: 90_000 });
      await s.move(asha, at(1480, 90), { advanceMs: 90_000 });
      assert.equal((await s.store.getOrder(o.id)).status, 'arrived', 'within 50 m of the drop');
      const done = await s.api('POST', `/api/rider/orders/${o.id}/deliver`, { token: asha.token, body: { code: o.handoffCode } });
      assert.equal(done.status, 200);
      const detail = (await s.api('GET', `/api/orders/${o.id}`, { key })).body;
      assert.equal(detail.order.status, 'delivered');
      assert.equal(detail.order.deliveredLate, false);
      assert.deepEqual(
        detail.events.filter((e) => e.type === 'status').map((e) => e.status),
        ['new', 'assigned', 'picked_up', 'on_the_way', 'arrived', 'delivered'],
      );
      assert.equal(detail.events.find((e) => e.status === 'arrived').actor, 'system');
      const rider = await s.store.getRider(asha.id);
      assert.equal(rider.status, 'online', 'back to idle once the batch is done');
      assert.equal(rider.lat, null, 'and their position is forgotten');
    });

    test('status rules: illegal jumps are refused and failed/cancelled need a reason', async () => {
      const { key, riders } = await s.shopWithRiders({ riders: ['Ravi Kumar'] });
      const o = await s.order(key);
      assert.equal((await s.api('POST', `/api/orders/${o.id}/status`, { key, body: { status: 'delivered' } })).body.error, 'invalid_transition');
      assert.equal((await s.api('POST', `/api/orders/${o.id}/status`, { key, body: { status: 'cancelled' } })).body.error, 'reason_required');
      await s.api('POST', `/api/orders/${o.id}/assign`, { key, body: { riderId: riders[0].id } });
      assert.equal((await s.api('POST', `/api/rider/orders/${o.id}/status`, { token: riders[0].token, body: { status: 'delivered' } })).body.error, 'invalid_transition');
      const cancelled = await s.api('POST', `/api/orders/${o.id}/status`, { key, body: { status: 'cancelled', reason: 'Customer called to cancel' } });
      assert.equal(cancelled.body.order.status, 'cancelled');
      assert.equal(cancelled.body.order.cancelReason, 'Customer called to cancel');
      assert.equal((await s.api('POST', `/api/orders/${o.id}/status`, { key, body: { status: 'new' } })).body.error, 'order_closed');
    });

    test('a failed delivery records the reason, alerts the dispatcher and frees the rider', async () => {
      const { key, riders } = await s.shopWithRiders({ riders: ['Sana Sheikh'] });
      const o = await s.order(key);
      await s.api('POST', `/api/orders/${o.id}/assign`, { key, body: { riderId: riders[0].id } });
      await s.api('POST', `/api/rider/orders/${o.id}/status`, { token: riders[0].token, body: { status: 'picked_up' } });
      const noReason = await s.api('POST', `/api/rider/orders/${o.id}/status`, { token: riders[0].token, body: { status: 'failed' } });
      assert.equal(noReason.body.error, 'reason_required');
      await s.api('POST', `/api/rider/orders/${o.id}/status`, { token: riders[0].token, body: { status: 'failed', reason: 'Customer not reachable' } });
      const got = await s.store.getOrder(o.id);
      assert.equal(got.status, 'failed');
      assert.equal(got.failReason, 'Customer not reachable');
      assert.equal((await s.store.getRider(riders[0].id)).status, 'online');
      const dup = await s.api('POST', `/api/orders/${o.id}/duplicate`, { key });
      assert.equal(dup.body.order.status, 'new');
      assert.equal(dup.body.order.priority, 'urgent');
      assert.match(dup.body.order.notes, /Retry of #/);
    });

    test('order input is validated', async () => {
      const { key } = await s.shopWithRiders({ riders: [] });
      const bad = async (body) => (await s.api('POST', '/api/orders', { key, body: { customerName: 'A', address: 'B', lat: SHOP.lat, lng: SHOP.lng, ...body } })).body;
      assert.equal((await bad({ customerName: '' })).field, 'customerName');
      assert.equal((await bad({ lat: 'x' })).field, 'location');
      assert.equal((await bad({ lat: SHOP.lat + 1 })).error, 'too_far');
      assert.equal((await bad({ payment: 'card' })).field, 'payment');
      assert.equal((await bad({ priority: 'asap' })).field, 'priority');
      assert.equal((await bad({ promisedAt: s.clock.now() - 3600_000 })).field, 'promisedAt');
      const ok = await bad({ payment: 'cod', codAmount: 45000, priority: 'urgent' });
      assert.equal(ok.order.codAmount, 45000);
      const prepaid = await bad({ payment: 'prepaid', codAmount: 999 });
      assert.equal(prepaid.order.codAmount, 0, 'prepaid orders carry no cash');
    });

    test('manual assignment respects the batch limit and offline riders', async () => {
      const { key, riders } = await s.shopWithRiders({ riders: ['Kiran Patel', 'Off Shift'], settings: { batchSize: 2 } });
      await s.api('POST', '/api/rider/shift', { token: riders[1].token, body: { online: false } });
      const os = [await s.order(key), await s.order(key), await s.order(key)];
      for (const o of os.slice(0, 2)) assert.equal((await s.api('POST', `/api/orders/${o.id}/assign`, { key, body: { riderId: riders[0].id } })).status, 200);
      assert.equal((await s.api('POST', `/api/orders/${os[2].id}/assign`, { key, body: { riderId: riders[0].id } })).body.error, 'batch_full');
      assert.equal((await s.api('POST', `/api/orders/${os[2].id}/assign`, { key, body: { riderId: riders[1].id } })).body.error, 'rider_offline');
      const un = await s.api('POST', `/api/orders/${os[0].id}/assign`, { key, body: { riderId: null } });
      assert.equal(un.body.order.status, 'new');
      assert.equal(un.body.order.riderId, null);
      // A rider with orders can't end their shift.
      assert.equal((await s.api('POST', '/api/rider/shift', { token: riders[0].token, body: { online: false } })).body.error, 'rider_has_orders');
    });
  });
}
