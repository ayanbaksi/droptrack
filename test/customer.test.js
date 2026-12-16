import { test, before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, at, emit, engines } from './helpers.js';
import { createRateLimiter } from '../server/domain/ratelimit.js';

for (const engine of engines) {
  describe(engine.name, () => {
    let s;
    before(async () => (s = await startServer({ engine })));
    after(() => s.stop());

    async function delivered({ linkExpiryMin = 60 } = {}) {
      const { key, riders } = await s.shopWithRiders({ riders: ['Asha Rao'], settings: { linkExpiryMin } });
      const o = await s.order(key);
      await s.api('POST', `/api/orders/${o.id}/assign`, { key, body: { riderId: riders[0].id } });
      await s.api('POST', `/api/rider/orders/${o.id}/status`, { token: riders[0].token, body: { status: 'picked_up' } });
      await s.move(riders[0], at(300, 90));
      await s.api('POST', `/api/rider/orders/${o.id}/deliver`, { token: riders[0].token, body: { code: o.handoffCode } });
      return { key, rider: riders[0], o };
    }

    test('the tracking page shows only the customer\'s own order, with their code, and no login', async () => {
      const { key, riders } = await s.shopWithRiders({ riders: ['Asha Rao'] });
      const o = await s.order(key, { customerName: 'Meera Iyer', notes: 'Gate code 4411' });
      const view = (await s.api('GET', `/api/track/${o.trackToken}`)).body;
      assert.equal(view.status, 'new');
      assert.equal(view.customerName, 'Meera', 'first name only');
      assert.equal(view.handoffCode, o.handoffCode);
      assert.equal(view.notes, undefined, 'shop notes stay with the shop');
      assert.equal(view.rider, null);
      assert.equal(view.timeline[0].label, 'Order received');
      assert.equal((await s.api('GET', '/api/track/not-a-real-token')).status, 404);
      await s.api('POST', `/api/orders/${o.id}/assign`, { key, body: { riderId: riders[0].id } });
      const v2 = (await s.api('GET', `/api/track/${o.trackToken}`)).body;
      assert.deepEqual(v2.rider, { name: 'Asha', vehicle: 'scooter', colorIndex: 0 });
      assert.equal(v2.position, null, 'no position until the parcel is picked up');
    });

    test('after delivery: no position, no code, a rating once, and the link expires after the set time', async () => {
      const { key, o } = await delivered({ linkExpiryMin: 60 });
      const view = (await s.api('GET', `/api/track/${o.trackToken}`)).body;
      assert.equal(view.status, 'delivered');
      assert.equal(view.position, null);
      assert.equal(view.handoffCode, null);
      assert.equal(view.canRate, true);
      assert.equal(view.expiresAt, view.timeline.at(-1).at + 60 * 60_000);
      assert.equal((await s.api('POST', `/api/track/${o.trackToken}/rating`, { body: { stars: 6 } })).body.field, 'stars');
      const rated = await s.api('POST', `/api/track/${o.trackToken}/rating`, { body: { stars: 5, comment: 'Still warm!' } });
      assert.equal(rated.body.rating, 5);
      assert.equal(rated.body.canRate, false);
      assert.equal((await s.api('POST', `/api/track/${o.trackToken}/rating`, { body: { stars: 1 } })).body.error, 'already_rated');
      assert.equal((await s.api('GET', `/api/orders/${o.id}`, { key })).body.order.ratingComment, 'Still warm!');
      s.clock.advance(59 * 60_000);
      assert.equal((await s.api('GET', `/api/track/${o.trackToken}`)).status, 200);
      s.clock.advance(2 * 60_000);
      const gone = await s.api('GET', `/api/track/${o.trackToken}`);
      assert.equal(gone.status, 410);
      assert.equal(gone.body.error, 'link_expired');
      assert.equal(gone.body.position, undefined);
      assert.equal((await emit(s.client(), 'track:join', { token: o.trackToken })).error, 'link_expired');
      assert.equal((await s.api('POST', `/api/track/${o.trackToken}/messages`, { body: { body: 'hello?' } })).status, 410);
    });

    test('an order still on its way never expires', async () => {
      const { key } = await s.shopWithRiders({ riders: [], settings: { linkExpiryMin: 15 } });
      const o = await s.order(key);
      s.clock.advance(6 * 3600_000);
      assert.equal((await s.api('GET', `/api/track/${o.trackToken}`)).status, 200);
    });

    test('chat is rate limited per sender and length-checked', async () => {
      const { key, riders } = await s.shopWithRiders({ riders: ['Asha Rao'] });
      const o = await s.order(key);
      await s.api('POST', `/api/orders/${o.id}/assign`, { key, body: { riderId: riders[0].id } });
      const say = (body) => s.api('POST', `/api/track/${o.trackToken}/messages`, { body: { body } });
      assert.equal((await say('   ')).body.error, 'empty_message');
      assert.equal((await say('x'.repeat(501))).body.error, 'message_too_long');
      for (let i = 0; i < 5; i++) assert.equal((await say(`msg ${i}`)).status, 201);
      const limited = await say('one too many');
      assert.equal(limited.status, 429);
      assert.ok(limited.body.retryAfterMs > 0);
      // The shop and rider have their own allowance.
      assert.equal((await s.api('POST', `/api/orders/${o.id}/messages`, { key, body: { body: 'We are on it' } })).status, 201);
      assert.equal((await s.api('POST', `/api/rider/orders/${o.id}/messages`, { token: riders[0].token, body: { body: 'Coming' } })).status, 201);
      s.clock.advance(16_000);
      assert.equal((await say('after the window')).status, 201);
      const view = (await s.api('GET', `/api/track/${o.trackToken}`)).body;
      assert.deepEqual(view.messages.slice(-3).map((m) => m.sender), ['shop', 'rider', 'customer']);
    });
  });
}

test('the rate limiter resets after its window', () => {
  let t = 0;
  const l = createRateLimiter({ windowMs: 1000, max: 2, now: () => t });
  assert.equal(l.hit('a').ok, true);
  assert.equal(l.hit('a').ok, true);
  assert.equal(l.hit('a').ok, false);
  assert.equal(l.hit('b').ok, true, 'keys are independent');
  t = 1001;
  assert.equal(l.hit('a').ok, true);
});
