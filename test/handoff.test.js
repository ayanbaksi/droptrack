import { test, before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, at, engines } from './helpers.js';
import { checkHandoff, newHandoffCode, MAX_HANDOFF_ATTEMPTS } from '../server/domain/secrets.js';

test('handoff codes are four digits and never the obvious ones', () => {
  const seq = [0, 1111, 1234, 4821];
  const code = newHandoffCode(() => seq.shift());
  assert.equal(code, '4821');
  for (let i = 0; i < 200; i++) assert.match(newHandoffCode(), /^\d{4}$/);
});

test('checkHandoff counts wrong tries and locks at the limit', () => {
  const o = { handoffCode: '0482', handoffAttempts: 0, handoffLocked: false };
  assert.deepEqual(checkHandoff(o, '0482'), { ok: true, attempts: 0, locked: false });
  assert.equal(checkHandoff(o, '482').ok, false, 'leading zeros matter');
  const r = checkHandoff({ ...o, handoffAttempts: 3 }, '1111');
  assert.equal(r.attemptsLeft, 1);
  const last = checkHandoff({ ...o, handoffAttempts: MAX_HANDOFF_ATTEMPTS - 1 }, '1111');
  assert.equal(last.error, 'locked');
  assert.equal(checkHandoff({ ...o, handoffLocked: true }, '0482').error, 'locked', 'even the right code once locked');
});

for (const engine of engines) {
  describe(engine.name, () => {
    let s;
    before(async () => (s = await startServer({ engine })));
    after(() => s.stop());

    async function onTheWay() {
      const { key, riders } = await s.shopWithRiders({ riders: ['Asha Rao'] });
      const o = await s.order(key);
      await s.api('POST', `/api/orders/${o.id}/assign`, { key, body: { riderId: riders[0].id } });
      await s.api('POST', `/api/rider/orders/${o.id}/status`, { token: riders[0].token, body: { status: 'picked_up' } });
      await s.move(riders[0], at(400, 90));
      assert.equal((await s.store.getOrder(o.id)).status, 'on_the_way');
      return { key, rider: riders[0], o };
    }

    test('the rider needs the customer\'s code to complete; wrong codes show attempts left', async () => {
      const { rider, o } = await onTheWay();
      const wrong = await s.api('POST', `/api/rider/orders/${o.id}/deliver`, { token: rider.token, body: { code: o.handoffCode === '9999' ? '8888' : '9999' } });
      assert.equal(wrong.status, 422);
      assert.equal(wrong.body.error, 'wrong_code');
      assert.equal(wrong.body.attemptsLeft, 4);
      const plan = (await s.api('GET', '/api/rider/me', { token: rider.token })).body;
      assert.equal(plan.orders[0].handoffAttemptsLeft, 4);
      const right = await s.api('POST', `/api/rider/orders/${o.id}/deliver`, { token: rider.token, body: { code: o.handoffCode } });
      assert.equal(right.status, 200);
      const events = (await s.store.listEvents(o.id)).map((e) => e.type === 'status' ? e.status : e.type);
      assert.deepEqual(events.slice(-4), ['on_the_way', 'handoff_failed', 'arrived', 'delivered'], 'completing from on the way records the arrival too');
    });

    test('five wrong codes lock the handoff, alert the shop, and only the shop can confirm it', async () => {
      const { key, rider, o } = await onTheWay();
      const wrong = o.handoffCode === '9999' ? '8888' : '9999';
      for (let i = 0; i < 4; i++) assert.equal((await s.api('POST', `/api/rider/orders/${o.id}/deliver`, { token: rider.token, body: { code: wrong } })).status, 422);
      const locked = await s.api('POST', `/api/rider/orders/${o.id}/deliver`, { token: rider.token, body: { code: wrong } });
      assert.equal(locked.status, 423);
      assert.equal((await s.api('POST', `/api/rider/orders/${o.id}/deliver`, { token: rider.token, body: { code: o.handoffCode } })).status, 423);
      assert.equal((await s.store.getOrder(o.id)).handoffLocked, true);
      assert.equal((await s.api('POST', `/api/orders/${o.id}/override-delivery`, { key, body: {} })).body.error, 'reason_required');
      const done = await s.api('POST', `/api/orders/${o.id}/override-delivery`, { key, body: { reason: 'Customer confirmed on the phone' } });
      assert.equal(done.body.order.status, 'delivered');
    });

    test('a proof photo is checked, stored and served to the shop and the customer', async () => {
      const { key, rider, o } = await onTheWay();
      const bad = await s.api('POST', `/api/rider/orders/${o.id}/deliver`, { token: rider.token, body: { code: o.handoffCode, photo: 'data:image/jpeg;base64,AAAA' } });
      assert.equal(bad.body.error, 'invalid_photo');
      const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(200, 7)]);
      const ok = await s.api('POST', `/api/rider/orders/${o.id}/deliver`, { token: rider.token, body: { code: o.handoffCode, photo: `data:image/jpeg;base64,${jpeg.toString('base64')}` } });
      assert.equal(ok.status, 200);
      const shopPhoto = await fetch(`${s.base}/api/orders/${o.id}/photo`, { headers: { 'x-dispatcher-key': key } });
      assert.equal(shopPhoto.headers.get('content-type'), 'image/jpeg');
      assert.equal(Buffer.from(await shopPhoto.arrayBuffer()).length, jpeg.length);
      assert.equal((await fetch(`${s.base}/api/track/${o.trackToken}/photo`)).status, 200);
    });
  });
}
