import { test, before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, SHOP, engines } from './helpers.js';
import { sha256 } from '../server/domain/secrets.js';

for (const engine of engines) {
  describe(engine.name, () => {
    let s;
    before(async () => (s = await startServer({ engine, limits: { login: { windowMs: 60_000, max: 3 } } })));
    after(() => s.stop());

    test('creating a shop shows the dispatcher key once and stores only its hash', async () => {
      const res = await s.api('POST', '/api/shops', { body: { name: 'Corner Pharmacy', lat: SHOP.lat, lng: SHOP.lng } });
      assert.equal(res.status, 201);
      assert.match(res.body.dispatcherKey, /^dk_/);
      assert.match(res.body.shop.code, /^[A-Z2-9]{6}$/);
      const stored = await s.store.getShop(res.body.shop.id);
      assert.equal(stored.dispatcherKeyHash, sha256(res.body.dispatcherKey));
      assert.equal(JSON.stringify(stored).includes(res.body.dispatcherKey), false);
      assert.equal((await s.api('GET', '/api/shop', { key: res.body.dispatcherKey })).body.shop.name, 'Corner Pharmacy');
      assert.equal((await s.api('POST', '/api/shops', { body: { name: '', lat: 1, lng: 1 } })).body.field, 'name');
    });

    test('dispatcher endpoints need a valid key, and rotating it locks the old one out', async () => {
      const { key } = await s.shopWithRiders({ riders: [] });
      assert.equal((await s.api('GET', '/api/board')).status, 401);
      assert.equal((await s.api('GET', '/api/board', { key: 'dk_wrong_wrong_wrong' })).status, 401);
      assert.equal((await s.api('GET', '/api/board', { headers: { authorization: `Bearer ${key}` } })).status, 200);
      const rotated = await s.api('POST', '/api/shop/rotate-key', { key });
      assert.equal((await s.api('GET', '/api/board', { key })).status, 401);
      assert.equal((await s.api('GET', '/api/board', { key: rotated.body.dispatcherKey })).status, 200);
    });

    test('one shop can never see or touch another shop\'s orders or riders', async () => {
      const a = await s.shopWithRiders({ riders: ['Asha Rao'] });
      const b = await s.shopWithRiders({ riders: ['Ben Thomas'] });
      const o = await s.order(a.key);
      assert.equal((await s.api('GET', `/api/orders/${o.id}`, { key: b.key })).status, 404);
      assert.equal((await s.api('POST', `/api/orders/${o.id}/assign`, { key: b.key, body: { riderId: b.riders[0].id } })).status, 404);
      assert.equal((await s.api('POST', `/api/orders/${o.id}/assign`, { key: a.key, body: { riderId: b.riders[0].id } })).body.error, 'rider_not_found');
      assert.equal((await s.api('GET', '/api/orders', { key: b.key })).body.orders.length, 0);
    });

    test('riders log in with shop code + PIN; wrong PINs fail and are rate limited', async () => {
      const { shop, key } = await s.shopWithRiders({ riders: [] });
      const r = await s.api('POST', '/api/riders', { key, body: { name: 'Dev Rao', vehicle: 'bike' } });
      assert.match(r.body.pin, /^\d{6}$/);
      const ok = await s.api('POST', '/api/rider/login', { body: { shopCode: shop.code.toLowerCase(), pin: r.body.pin } });
      assert.equal(ok.status, 200);
      assert.match(ok.body.token, /^rt_/);
      assert.equal((await s.api('GET', '/api/rider/me', { token: ok.body.token })).body.rider.name, 'Dev Rao');
      assert.equal((await s.api('GET', '/api/rider/me', { token: 'rt_nope' })).status, 401);
      const bad = () => s.api('POST', '/api/rider/login', { body: { shopCode: shop.code, pin: '000000' } });
      assert.equal((await bad()).status, 401);
      await bad();
      await bad();
      assert.equal((await bad()).status, 429);
    });

    test('rotating a rider\'s PIN signs out their sessions; the new PIN works', async () => {
      const { shop, key, riders } = await s.shopWithRiders({ riders: ['Zara Ali'] });
      const rot = await s.api('POST', `/api/riders/${riders[0].id}/rotate-pin`, { key });
      assert.notEqual(rot.body.pin, riders[0].pin);
      assert.equal((await s.api('GET', '/api/rider/me', { token: riders[0].token })).status, 401);
      assert.equal((await s.api('POST', '/api/rider/login', { body: { shopCode: shop.code, pin: rot.body.pin } })).status, 200);
      const all = await s.api('POST', '/api/riders/rotate-pins', { key });
      assert.equal(all.body.pins.length, 1);
    });

    test('a rider can only act on their own orders', async () => {
      const { key, riders } = await s.shopWithRiders({ riders: ['Asha Rao', 'Vikram Das'] });
      const o = await s.order(key);
      await s.api('POST', `/api/orders/${o.id}/assign`, { key, body: { riderId: riders[0].id } });
      assert.equal((await s.api('POST', `/api/rider/orders/${o.id}/status`, { token: riders[1].token, body: { status: 'picked_up' } })).status, 404);
      assert.equal((await s.api('POST', `/api/rider/orders/${o.id}/deliver`, { token: riders[1].token, body: { code: o.handoffCode } })).status, 404);
      assert.equal((await s.api('POST', `/api/rider/orders/${o.id}/messages`, { token: riders[1].token, body: { body: 'hi' } })).status, 404);
    });

    test('settings are validated', async () => {
      const { key } = await s.shopWithRiders({ riders: [] });
      const ok = await s.api('PATCH', '/api/shop', { key, body: { handlingSec: 90, batchSize: 4, linkExpiryMin: 60, autoAssign: true, name: 'Night Kitchen' } });
      assert.equal(ok.body.shop.batchSize, 4);
      assert.equal(ok.body.shop.autoAssign, true);
      assert.equal((await s.api('PATCH', '/api/shop', { key, body: { batchSize: 40 } })).body.field, 'batchSize');
      assert.equal((await s.api('PATCH', '/api/shop', { key, body: { timezone: 'Mars/Olympus' } })).body.field, 'timezone');
    });
  });
}
