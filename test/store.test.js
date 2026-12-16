import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { engines } from './engines.js';

const shopRow = (over = {}) => ({ id: 'shp_1', code: 'ABC234', name: 'Corner Pharmacy', lat: 12.9, lng: 77.6, dispatcherKeyHash: 'h1', createdAt: 1, ...over });
const orderRow = (over = {}) => ({ id: 'ord_1', shopId: 'shp_1', number: 1001, customerName: 'A B', address: 'X', lat: 12.91, lng: 77.61, promisedAt: 10, status: 'new', trackToken: 'tok1', handoffCode: '4821', createdAt: 5, updatedAt: 5, ...over });

for (const engine of engines) {
  describe(engine.name, () => {
    test('settings round-trip JSON and shops come back as plain camelCase objects with booleans', async () => {
      const s = await engine.open();
      await s.setSetting('vapid', { publicKey: 'p' });
      assert.deepEqual(await s.getSetting('vapid'), { publicKey: 'p' });
      assert.equal(await s.getSetting('missing'), null);
      const shop = await s.createShop(shopRow({ autoAssign: true }));
      assert.equal(shop.autoAssign, true);
      assert.equal(shop.isDemo, false);
      assert.equal(shop.handlingSec, 120);
      assert.equal((await s.getShopByCode('abc234')).id, 'shp_1', 'codes are case-insensitive');
      assert.equal((await s.getShopByKeyHash('h1')).name, 'Corner Pharmacy');
      assert.equal((await s.updateShop('shp_1', { batchSize: 5 })).batchSize, 5);
      await s.close();
    });

    test('unknown fields throw instead of being dropped', async () => {
      const s = await engine.open();
      await assert.rejects(() => s.createShop(shopRow({ colour: 'red' })), /unknown field "colour"/);
      await s.createShop(shopRow());
      await assert.rejects(() => s.updateShop('shp_1', { nmae: 'typo' }), /unknown field/);
      await s.close();
    });

    test('order numbers count up per shop and orders filter by status, time and rider', async () => {
      const s = await engine.open();
      await s.createShop(shopRow());
      await s.createShop(shopRow({ id: 'shp_2', code: 'XYZ234', dispatcherKeyHash: 'h2' }));
      assert.deepEqual([await s.nextOrderNumber('shp_1'), await s.nextOrderNumber('shp_1'), await s.nextOrderNumber('shp_2')], [1001, 1002, 1001]);
      await s.createRider({ id: 'rdr_1', shopId: 'shp_1', name: 'R', pinHash: 'p', createdAt: 1 });
      await s.createOrder(orderRow());
      await s.createOrder(orderRow({ id: 'ord_2', number: 1002, trackToken: 'tok2', status: 'assigned', riderId: 'rdr_1', stopSeq: 2, createdAt: 20 }));
      await s.createOrder(orderRow({ id: 'ord_3', number: 1003, trackToken: 'tok3', status: 'picked_up', riderId: 'rdr_1', stopSeq: 1, createdAt: 30 }));
      assert.deepEqual((await s.listOrders('shp_1')).map((o) => o.id), ['ord_3', 'ord_2', 'ord_1'], 'newest first');
      assert.deepEqual((await s.listOrders('shp_1', { statuses: ['new'] })).map((o) => o.id), ['ord_1']);
      assert.deepEqual((await s.listOrders('shp_1', { from: 10, to: 25 })).map((o) => o.id), ['ord_2']);
      assert.deepEqual((await s.listRiderOrders('rdr_1')).map((o) => o.id), ['ord_3', 'ord_2'], 'by stop sequence');
      assert.equal((await s.getOrderByToken('tok2')).number, 1002);
      assert.equal((await s.listOrders('shp_2')).length, 0);
      await s.close();
    });

    test('trail, distance per day, events, messages, photos and push subscriptions', async () => {
      const s = await engine.open();
      await s.createShop(shopRow());
      await s.createRider({ id: 'rdr_1', shopId: 'shp_1', name: 'R', pinHash: 'p', createdAt: 1 });
      await s.createOrder(orderRow());
      await s.addTrail('rdr_1', [{ at: 100, lat: 1, lng: 2, accuracy: 5 }, { at: 200, lat: 1.1, lng: 2.1 }, { at: 200, lat: 9, lng: 9 }]);
      assert.deepEqual((await s.listTrail('rdr_1')).map((p) => p.at), [100, 200], 'duplicate timestamps are ignored');
      assert.equal(await s.pruneTrail(150), 1);
      await s.addRiderDistance('rdr_1', '2026-12-16', 1200);
      await s.addRiderDistance('rdr_1', '2026-12-16', 300);
      assert.deepEqual(await s.listRiderDays('shp_1', '2026-12-01', '2026-12-31'), [{ riderId: 'rdr_1', day: '2026-12-16', distanceM: 1500 }]);
      const e = await s.addEvent({ orderId: 'ord_1', type: 'status', status: 'new', actor: 'dispatcher', at: 5 });
      assert.ok(e.id > 0);
      assert.equal((await s.listEvents('ord_1'))[0].actor, 'dispatcher');
      await s.addMessage({ orderId: 'ord_1', sender: 'customer', body: 'hi', at: 6 });
      assert.equal((await s.listMessages('ord_1'))[0].body, 'hi');
      await s.savePhoto('ord_1', { mime: 'image/jpeg', data: Buffer.from([0xff, 0xd8, 1]), at: 7 });
      assert.deepEqual([...(await s.getPhoto('ord_1')).data], [0xff, 0xd8, 1]);
      await s.savePushSubscription({ endpoint: 'https://push.example/1', scope: 'order', targetId: 'ord_1', keys: { p256dh: 'k', auth: 'a' }, createdAt: 1 });
      assert.equal((await s.listPushSubscriptions('order', 'ord_1'))[0].keys.auth, 'a');
      assert.equal((await s.listPushSubscriptions('shop', 'ord_1')).length, 0);
      await s.deletePushSubscription('https://push.example/1');
      assert.equal((await s.listPushSubscriptions('order', 'ord_1')).length, 0);
      await s.close();
    });

    test('rider sessions and PIN lookups', async () => {
      const s = await engine.open();
      await s.createShop(shopRow());
      await s.createRider({ id: 'rdr_1', shopId: 'shp_1', name: 'R', pinHash: 'pinhash', createdAt: 1 });
      assert.equal((await s.getRiderByPinHash('shp_1', 'pinhash')).id, 'rdr_1');
      await assert.rejects(() => s.createRider({ id: 'rdr_2', shopId: 'shp_1', name: 'Q', pinHash: 'pinhash', createdAt: 1 }), /unique/i);
      await s.createRiderSession({ tokenHash: 't', riderId: 'rdr_1', createdAt: 1 });
      assert.equal((await s.getRiderSession('t')).riderId, 'rdr_1');
      await s.deleteRiderSessions('rdr_1');
      assert.equal(await s.getRiderSession('t'), null);
      await s.close();
    });
  });
}
