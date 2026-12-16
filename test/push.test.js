import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, fakeWebPush, at, engines } from './helpers.js';

const sub = (n) => ({ endpoint: `https://push.example/${n}`, keys: { p256dh: 'p'.repeat(20), auth: 'a'.repeat(10) } });

for (const engine of engines) {
  describe(engine.name, () => {
    test('VAPID keys are generated once, kept in the store and published in /api/config', async () => {
      const store = await engine.open();
      const s = await startServer({ engine, store });
      const cfg = (await s.api('GET', '/api/config')).body;
      assert.match(cfg.vapidPublicKey, /^BFakePublicKey_/);
      assert.equal((await store.getSetting('vapid')).publicKey, cfg.vapidPublicKey);
      assert.equal(cfg.demo, false);
      assert.match(cfg.tileAttribution, /OpenStreetMap/);
      await s.stop();
    });

    test('subscriptions are validated; failed and late alerts go to the shop, delivered to the customer', async () => {
      const s = await startServer({ engine });
      const { key, riders } = await s.shopWithRiders({ riders: ['Asha Rao'] });
      assert.equal((await s.api('POST', '/api/push/shop', { key, body: { subscription: { endpoint: 'http://insecure' } } })).body.error, 'invalid_subscription');
      await s.api('POST', '/api/push/shop', { key, body: { subscription: sub('shop') } });
      const o = await s.order(key);
      await s.api('POST', `/api/track/${o.trackToken}/push`, { body: { subscription: sub('cust') } });
      await s.api('POST', `/api/orders/${o.id}/assign`, { key, body: { riderId: riders[0].id } });
      await s.api('POST', `/api/rider/orders/${o.id}/status`, { token: riders[0].token, body: { status: 'picked_up' } });
      await s.api('POST', `/api/rider/orders/${o.id}/status`, { token: riders[0].token, body: { status: 'failed', reason: 'Customer not reachable' } });
      const toShop = s.webPush.sent.filter((p) => p.endpoint.endsWith('/shop'));
      assert.equal(toShop.length, 1);
      assert.match(toShop[0].payload.title, /failed/);
      assert.match(toShop[0].payload.body, /Customer not reachable/);
      assert.equal(toShop[0].payload.url, `/board/orders/${o.id}`);
      const o2 = await s.order(key);
      await s.api('POST', `/api/track/${o2.trackToken}/push`, { body: { subscription: sub('cust2') } });
      await s.api('POST', `/api/orders/${o2.id}/assign`, { key, body: { riderId: riders[0].id } });
      await s.api('POST', `/api/rider/orders/${o2.id}/status`, { token: riders[0].token, body: { status: 'picked_up' } });
      await s.move(riders[0], at(300, 90));
      await s.api('POST', `/api/rider/orders/${o2.id}/deliver`, { token: riders[0].token, body: { code: o2.handoffCode } });
      const toCust = s.webPush.sent.filter((p) => p.endpoint.endsWith('/cust2'));
      assert.ok(toCust.some((p) => /delivered/.test(p.payload.title) && p.payload.url === `/t/${o2.trackToken}`));
      assert.equal(s.webPush.sent.filter((p) => p.endpoint.endsWith('/cust')).length, 0, 'the failed order\'s customer gets an in-app notice, not a push');
      await s.stop();
    });

    test('a subscription the push service reports gone (410) is deleted', async () => {
      const webPush = fakeWebPush({ failWith: (x) => (x.endpoint.endsWith('/gone') ? 410 : null) });
      const s = await startServer({ engine, webPush });
      const { key } = await s.shopWithRiders({ riders: [] });
      await s.api('POST', '/api/push/shop', { key, body: { subscription: sub('gone') } });
      await s.api('POST', '/api/push/shop', { key, body: { subscription: sub('ok') } });
      const shopId = (await s.api('GET', '/api/shop', { key })).body.shop.id;
      const res = await s.ctx.push.send('shop', shopId, { title: 't', body: 'b' });
      assert.deepEqual(res, { sent: 1, removed: 1, failed: 0 });
      assert.deepEqual((await s.store.listPushSubscriptions('shop', shopId)).map((x) => x.endpoint), ['https://push.example/ok']);
      await s.api('DELETE', '/api/push', { body: { endpoint: 'https://push.example/ok' } });
      assert.equal((await s.store.listPushSubscriptions('shop', shopId)).length, 0);
      await s.stop();
    });
  });
}
