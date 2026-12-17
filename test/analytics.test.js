import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { shopAnalytics, ordersCsv, csvCell, daysBack } from '../server/services/analytics.js';
import { startServer, engines } from './helpers.js';

const NOW = Date.parse('2026-12-16T12:00:00Z');
const MIN = 60_000;
async function fixture(engine) {
  const store = await engine.open();
  const shop = await store.createShop({ id: 'shp_1', code: 'ABC234', name: 'Shop', lat: 12.9, lng: 77.6, dispatcherKeyHash: 'h', createdAt: 0 });
  await store.createRider({ id: 'r1', shopId: 'shp_1', name: 'Asha Rao', pinHash: 'a', createdAt: 0 });
  await store.createRider({ id: 'r2', shopId: 'shp_1', name: 'Vikram Das', pinHash: 'b', colorIndex: 1, createdAt: 0 });
  let n = 0;
  const add = (over) => store.createOrder({ id: `o${++n}`, shopId: 'shp_1', number: 1000 + n, customerName: 'C', address: 'A', lat: 12.9, lng: 77.6, promisedAt: 0, status: 'delivered', trackToken: `t${n}`, handoffCode: '1234', createdAt: NOW - 2 * 3600_000, updatedAt: 0, ...over });
  const t = NOW - 2 * 3600_000;
  await add({ riderId: 'r1', deliveredAt: t + 30 * MIN, deliveredLate: false, rating: 5, distanceM: 2000 });
  await add({ riderId: 'r1', deliveredAt: t + 50 * MIN, deliveredLate: true, rating: 3 });
  await add({ riderId: 'r2', deliveredAt: t + 20 * MIN, deliveredLate: false });
  await add({ riderId: 'r2', status: 'failed', failReason: 'Not home' });
  await add({ status: 'cancelled', cancelReason: '=HYPERLINK("http://x")', createdAt: NOW - 3 * 86400_000 });
  await store.addRiderDistance('r1', '2026-12-16', 5200);
  await store.addRiderDistance('r2', '2026-12-16', 2300);
  return { store, shop };
}

test('daysBack lists local days, oldest first', () => {
  const d = daysBack(NOW, 3, 'Asia/Kolkata');
  assert.deepEqual(d, ['2026-12-14', '2026-12-15', '2026-12-16']);
});

test('daysBack keeps exactly N consecutive days across a DST change', () => {
  // Just past local midnight the morning after US fall-back (a 25 h local day). Stepping by a
  // fixed 24 h used to land twice on the same date, so de-duplication dropped a day.
  const now = Date.parse('2025-11-03T04:30:00Z'); // 2025-11-02, 23:30 America/New_York
  const d = daysBack(now, 5, 'America/New_York');
  assert.deepEqual(d, ['2025-10-29', '2025-10-30', '2025-10-31', '2025-11-01', '2025-11-02']);
  assert.equal(new Set(d).size, 5);
  assert.equal(d.at(-1), '2025-11-02'); // ends on the local "today"
});

test('CSV cells are quoted and spreadsheet formulas are neutralised', () => {
  assert.equal(csvCell('plain'), 'plain');
  assert.equal(csvCell('a,b'), '"a,b"');
  assert.equal(csvCell('say "hi"'), '"say ""hi"""');
  assert.equal(csvCell('=SUM(A1)'), `"'=SUM(A1)"`);
  assert.equal(csvCell('+91 phone'), `"'+91 phone"`);
  assert.equal(csvCell(null), '');
  assert.equal(csvCell(42), '42');
});

for (const engine of engines) {
  describe(engine.name, () => {
    test('analytics: deliveries, on-time %, average time, distance, ratings and a per-rider table', async () => {
      const { store, shop } = await fixture(engine);
      const a = await shopAnalytics({ store, shop, now: NOW, days: 30 });
      assert.equal(a.daily.length, 30);
      assert.equal(a.totals.delivered, 3);
      assert.equal(a.totals.onTimePct, 66.7);
      assert.equal(a.totals.avgDeliveryMin, 33.3);
      assert.equal(a.totals.failed, 1);
      assert.equal(a.totals.cancelled, 1);
      assert.equal(a.totals.distanceKm, 7.5);
      assert.equal(a.totals.avgRating, 4);
      const today = a.daily.at(-1);
      assert.equal(today.day, '2026-12-16');
      assert.deepEqual(today.byRider, { r1: 2, r2: 1 });
      const asha = a.riders.find((r) => r.name === 'Asha Rao');
      assert.deepEqual([asha.delivered, asha.onTimePct, asha.distanceKm, asha.avgRating], [2, 50, 5.2, 4]);
      assert.equal(a.riders[0].name, 'Asha Rao', 'busiest first');
      await store.close();
    });

    test('the orders CSV has a header and one row per order, oldest first', async () => {
      const { store, shop } = await fixture(engine);
      const csv = await ordersCsv({ store, shop, now: NOW, days: 30 });
      const lines = csv.trim().split('\r\n');
      assert.equal(lines[0], 'order,created,promised,delivered,status,on_time,minutes,rider,customer,address,priority,payment,cod_inr,distance_km,rating,reason');
      assert.equal(lines.length, 6);
      assert.match(lines[1], /^1005,/, 'the cancelled order from 3 days ago comes first');
      assert.match(lines[1], /"'=HYPERLINK\(""http:\/\/x""\)"$/);
      assert.match(lines[2], /,delivered,yes,30,Asha Rao,/);
      await store.close();
    });

    test('the analytics and CSV endpoints need the dispatcher key', async () => {
      const s = await startServer({ engine });
      const { key } = await s.shopWithRiders({ riders: [] });
      assert.equal((await s.api('GET', '/api/analytics')).status, 401);
      const a = await s.api('GET', '/api/analytics?days=7', { key });
      assert.equal(a.body.daily.length, 7);
      const res = await fetch(`${s.base}/api/analytics/orders.csv`, { headers: { 'x-dispatcher-key': key } });
      assert.match(res.headers.get('content-type'), /text\/csv/);
      assert.match(res.headers.get('content-disposition'), /attachment; filename="?droptrack-[a-z0-9]+-30d\.csv"?/);
      await s.stop();
    });
  });
}
