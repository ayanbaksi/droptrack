import { test, before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, at, emit, once, collect, sleep, engines } from './helpers.js';

for (const engine of engines) {
  describe(engine.name, () => {
    let s;
    before(async () => (s = await startServer({ engine })));
    after(() => s.stop());

    async function scene() {
      const a = await s.shopWithRiders({ riders: ['Asha Rao', 'Vikram Das'] });
      const b = await s.shopWithRiders({ riders: ['Other Shop Rider'] });
      const orderA = await s.order(a.key, { dropAt: at(1500, 90) });
      const orderB = await s.order(a.key, { dropAt: at(1500, 270) });
      await s.api('POST', `/api/orders/${orderA.id}/assign`, { key: a.key, body: { riderId: a.riders[0].id } });
      await s.api('POST', `/api/orders/${orderB.id}/assign`, { key: a.key, body: { riderId: a.riders[1].id } });
      return { a, b, orderA, orderB };
    }

    test('room joins need the same credentials as the API', async () => {
      const c = s.client();
      assert.equal((await emit(c, 'dispatch:join', { key: 'dk_nope_nope_nope' })).error, 'invalid_dispatcher_key');
      assert.equal((await emit(c, 'rider:join', { token: 'rt_nope' })).error, 'invalid_rider_token');
      assert.equal((await emit(c, 'track:join', { token: 'nope' })).error, 'link_not_found');
      assert.equal((await emit(c, 'rider:location', { points: [] })).error, 'not_joined');
    });

    test('location fans out to the right dispatcher and customer only, and only while the parcel is on board', async () => {
      const { a, b, orderA, orderB } = await scene();
      const dispA = s.client();
      const dispB = s.client();
      const custA = s.client();
      const custB = s.client();
      const joined = await emit(dispA, 'dispatch:join', { key: a.key });
      assert.equal(joined.board.orders.length, 2);
      await emit(dispB, 'dispatch:join', { key: b.key });
      const viewA = await emit(custA, 'track:join', { token: orderA.trackToken });
      assert.equal(viewA.view.handoffCode, orderA.handoffCode, 'the customer sees their code');
      assert.equal(viewA.view.position, null);
      await emit(custB, 'track:join', { token: orderB.trackToken });
      const otherShop = collect(dispB, 'board:rider');
      const custALoc = collect(custA, 'track:location');
      const custBLoc = collect(custB, 'track:location');

      // Assigned but not picked up: the dispatcher sees the rider, the customer doesn't yet.
      const seen = once(dispA, 'board:rider', (r) => r.id === a.riders[0].id && r.lat != null);
      await s.move(a.riders[0], at(50, 90));
      await seen;
      await sleep(50);
      assert.equal(custALoc.length, 0);

      await s.api('POST', `/api/rider/orders/${orderA.id}/status`, { token: a.riders[0].token, body: { status: 'picked_up' } });
      const got = once(custA, 'track:location');
      await s.move(a.riders[0], at(400, 90), { advanceMs: 60_000 });
      const loc = await got;
      assert.ok(Math.abs(loc.position.lat - at(400, 90).lat) < 1e-4);
      assert.equal(loc.stopsBefore, 0);
      assert.ok(Array.isArray(loc.path) && loc.path.length >= 2, 'next stop: the path is shown');
      assert.ok(loc.etaAt > s.clock.now());

      // Rider B moving reaches customer B's room only.
      await s.api('POST', `/api/rider/orders/${orderB.id}/status`, { token: a.riders[1].token, body: { status: 'picked_up' } });
      const gotB = once(custB, 'track:location');
      await s.move(a.riders[1], at(400, 270));
      await gotB;
      await sleep(50);
      assert.ok(custALoc.every((l) => Math.abs(l.position.lat - at(400, 270).lat) > 1e-6 || Math.abs(l.position.lng - at(400, 270).lng) > 1e-6), 'A never sees rider B');
      const bCount = custBLoc.length;

      // After delivery, customer A gets the final status but no more positions.
      await s.move(a.riders[0], at(1490, 90), { advanceMs: 120_000 });
      const delivered = once(custA, 'track:update', (v) => v.status === 'delivered');
      await s.api('POST', `/api/rider/orders/${orderA.id}/deliver`, { token: a.riders[0].token, body: { code: orderA.handoffCode } });
      const final = await delivered;
      assert.equal(final.position, null);
      assert.equal(final.handoffCode, null);
      const before = custALoc.length;
      await s.move(a.riders[0], at(1300, 90));
      await s.move(a.riders[1], at(700, 270), { advanceMs: 60_000 });
      await sleep(80);
      assert.equal(custALoc.length, before, 'no positions after delivery');
      assert.equal(custBLoc.length, bCount + 1);
      assert.equal(otherShop.length, 0, 'another shop never hears about these riders');
    });

    test('a customer behind another stop sees the rider but no path, with the number of stops before them', async () => {
      const a = await s.shopWithRiders({ riders: ['Batch Rider'] });
      const first = await s.order(a.key, { dropAt: at(500, 0) });
      const second = await s.order(a.key, { dropAt: at(1500, 0) });
      for (const o of [first, second]) await s.api('POST', `/api/orders/${o.id}/assign`, { key: a.key, body: { riderId: a.riders[0].id } });
      await s.api('POST', `/api/rider/orders/${first.id}/status`, { token: a.riders[0].token, body: { status: 'picked_up', all: true } });
      const cust = s.client();
      await emit(cust, 'track:join', { token: second.trackToken });
      const got = once(cust, 'track:location');
      await s.move(a.riders[0], at(200, 0));
      const loc = await got;
      assert.equal(loc.stopsBefore, 1);
      assert.equal(loc.path, null);
      assert.ok(loc.position);
    });

    test('chat over sockets reaches the customer, the rider and the shop; outsiders are refused', async () => {
      const { a, orderA } = await scene();
      const disp = s.client();
      const cust = s.client();
      const rider = s.client();
      const stranger = s.client();
      await emit(disp, 'dispatch:join', { key: a.key });
      await emit(cust, 'track:join', { token: orderA.trackToken });
      await emit(rider, 'rider:join', { token: a.riders[0].token });
      const atShop = once(disp, 'chat:message', (m) => m.orderId === orderA.id);
      const atRider = once(rider, 'chat:message');
      const sent = await emit(cust, 'chat:send', { token: orderA.trackToken, body: 'Please ring twice' });
      assert.equal(sent.ok, true);
      assert.equal((await atShop).message.body, 'Please ring twice');
      assert.equal((await atRider).message.sender, 'customer');
      const reply = once(cust, 'chat:message', (m) => m.message.sender === 'rider');
      await emit(rider, 'chat:send', { orderId: orderA.id, body: 'Will do' });
      assert.equal((await reply).message.body, 'Will do');
      assert.equal((await emit(stranger, 'chat:send', { orderId: orderA.id, body: 'hi' })).error, 'not_allowed');
      assert.equal((await emit(stranger, 'chat:send', { token: orderA.trackToken, body: 'hi' })).error, 'not_joined');
    });

    test('rotating the dispatcher key kicks connected boards out of the room', async () => {
      const a = await s.shopWithRiders({ riders: [] });
      const disp = s.client();
      await emit(disp, 'dispatch:join', { key: a.key });
      const revoked = once(disp, 'auth:revoked');
      await s.api('POST', '/api/shop/rotate-key', { key: a.key });
      assert.equal((await revoked).reason, 'key_rotated');
      const orders = collect(disp, 'board:order');
      await s.api('POST', '/api/riders', { key: a.key, body: { name: 'x' } }).catch(() => {});
      await sleep(50);
      assert.equal(orders.length, 0);
    });
  });
}
