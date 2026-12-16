// PostgreSQL specifics: connection settings, and migrations that are safe to run again and
// from several processes at once. The DB tests are skipped unless PG_TEST_URL is set.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { poolConfig, createPostgresStore, migrate, MIGRATIONS } from '../server/store/postgres.js';
import { PG_TEST_URL, createTestDatabase } from './engines.js';

const skip = PG_TEST_URL ? false : 'set PG_TEST_URL to run the PostgreSQL tests';
const quiet = { warn() {}, log() {} };

test('SSL is on only when the URL or PGSSLMODE asks for it, and then accepts hosted certificates', () => {
  const plain = poolConfig('postgres://u:p@localhost:5432/db', {});
  assert.equal(plain.ssl, false);
  const neon = poolConfig('postgresql://u:p@ep-x.neon.tech/db?sslmode=require&application_name=dt', {});
  assert.deepEqual(neon.ssl, { rejectUnauthorized: false });
  assert.equal(neon.connectionString, 'postgresql://u:p@ep-x.neon.tech/db?application_name=dt', 'sslmode is handled here, not by pg');
  assert.deepEqual(poolConfig('postgres://u:p@h/db', { PGSSLMODE: 'require' }).ssl, { rejectUnauthorized: false });
  assert.equal(poolConfig('postgres://u:p@h/db?sslmode=disable', { PGSSLMODE: 'require' }).ssl, false, 'the URL wins over the environment');
  assert.deepEqual(poolConfig('postgres://u:p@h/db?ssl=true', {}).ssl, { rejectUnauthorized: false });
});

test('migrations run once: reopening the database applies nothing and keeps the data', { skip }, async () => {
  const db = await createTestDatabase();
  try {
    const a = await createPostgresStore(db.url, { logger: quiet });
    await a.createShop({ id: 'shp_1', code: 'ABC234', name: 'Corner Pharmacy', lat: 12.9, lng: 77.6, dispatcherKeyHash: 'h1', createdAt: 1 });
    assert.deepEqual(await migrate(a.pool), [], 'nothing left to apply');
    await a.close();
    const b = await createPostgresStore(db.url, { logger: quiet });
    assert.equal((await b.getShop('shp_1')).name, 'Corner Pharmacy');
    assert.equal(await b.nextOrderNumber('shp_1'), 1001);
    const { rows } = await b.pool.query('SELECT version FROM schema_migrations ORDER BY version');
    assert.deepEqual(rows.map((r) => r.version), MIGRATIONS.map((m) => m.version));
    await b.close();
  } finally {
    await db.drop();
  }
});

test('several processes starting at once on an empty database migrate it exactly once', { skip }, async () => {
  const db = await createTestDatabase();
  const pools = Array.from({ length: 5 }, () => new pg.Pool(poolConfig(db.url)));
  try {
    const applied = await Promise.all(pools.map((p) => migrate(p)));
    assert.equal(applied.filter((a) => a.length === MIGRATIONS.length).length, 1, 'one process applied them');
    assert.equal(applied.filter((a) => a.length === 0).length, pools.length - 1, 'the others found them done');
    const { rows } = await pools[0].query('SELECT COUNT(*)::int AS n FROM schema_migrations');
    assert.equal(rows[0].n, MIGRATIONS.length);
  } finally {
    await Promise.all(pools.map((p) => p.end()));
    await db.drop();
  }
});

test('numbers, booleans, JSON and bytes come back as the same JavaScript types as on SQLite', { skip }, async () => {
  const db = await createTestDatabase();
  const s = await createPostgresStore(db.url, { logger: quiet });
  try {
    const shop = await s.createShop({ id: 'shp_1', code: 'ABC234', name: 'Shop', lat: 12.9, lng: 77.6, dispatcherKeyHash: 'h1', createdAt: 1_765_000_000_123 });
    assert.equal(shop.createdAt, 1_765_000_000_123);
    assert.equal(typeof shop.nextNumber, 'number');
    assert.equal(shop.autoAssign, false);
    assert.equal(shop.keyRotatedAt, null);
    await s.setSetting('demo', { list: [1, 2], s: 'x' });
    await s.setSetting('plain', 'text');
    assert.deepEqual(await s.getSetting('demo'), { list: [1, 2], s: 'x' });
    assert.equal(await s.getSetting('plain'), 'text');
    await s.createRider({ id: 'r1', shopId: 'shp_1', name: 'R', pinHash: 'p', createdAt: 2 });
    const o = await s.createOrder({ id: 'o1', shopId: 'shp_1', number: 1001, customerName: 'C', address: 'A', lat: 12.91, lng: 77.61, promisedAt: 10.6, status: 'new', trackToken: 't', handoffCode: '0482', createdAt: 5, updatedAt: 5 });
    assert.equal(o.promisedAt, 11, 'whole milliseconds');
    assert.equal(o.handoffCode, '0482');
    assert.equal(o.lat, 12.91);
    assert.equal(o.hasPhoto, false);
    const e = await s.addEvent({ orderId: 'o1', type: 'status', status: 'new', actor: 'dispatcher', at: 5 });
    assert.equal(typeof e.id, 'number');
    assert.equal(typeof (await s.listEvents('o1'))[0].id, 'number');
  } finally {
    await s.close();
    await db.drop();
  }
});
