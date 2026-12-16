// The storage engines the store, API and socket tests run against: SQLite always, and
// PostgreSQL too when PG_TEST_URL points at a server (any database on it; the tests only use
// it to create and drop their own). Every Postgres store gets a fresh, randomly named
// database (droptrack_test_...) that is dropped again when the store is closed.
import { randomBytes } from 'node:crypto';
import pg from 'pg';
import { createSqliteStore } from '../server/store/sqlite.js';
import { createPostgresStore, poolConfig } from '../server/store/postgres.js';

export const PG_TEST_URL = process.env.PG_TEST_URL || null;
const quiet = { warn() {}, log() {} };

async function admin(sql) {
  const c = new pg.Client(poolConfig(PG_TEST_URL));
  await c.connect();
  try {
    await c.query(sql);
  } finally {
    await c.end();
  }
}

/** Creates an empty database with the test prefix and returns its name and URL. */
export async function createTestDatabase() {
  const name = `droptrack_test_${process.pid}_${randomBytes(5).toString('hex')}`;
  await admin(`CREATE DATABASE ${name} TEMPLATE template0`);
  const u = new URL(PG_TEST_URL);
  u.pathname = `/${name}`;
  return { name, url: u.toString(), drop: () => admin(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`) };
}

async function openPostgres(opts = {}) {
  const db = await createTestDatabase();
  let store;
  try {
    // allowExitOnIdle: a test that fails before closing its store can't hang the run.
    store = await createPostgresStore(db.url, { logger: quiet, allowExitOnIdle: true, ...opts });
  } catch (err) {
    await db.drop();
    throw err;
  }
  const close = store.close;
  store.close = async () => {
    await close();
    await db.drop();
  };
  return store;
}

export const engines = [{ name: 'sqlite', open: async () => createSqliteStore(':memory:') }];
if (PG_TEST_URL) engines.push({ name: 'postgres', open: openPostgres });
