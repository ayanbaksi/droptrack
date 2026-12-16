// SQLite storage on Node's built-in node:sqlite (DatabaseSync). This is the only file that
// talks SQL. Every method is async and returns plain objects (camelCase fields, epoch-ms
// times, booleans as true/false, JSON decoded), so a Postgres store can replace it without
// any caller changing. The interface is documented in ./README.md.
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { TABLES, checkFields } from './columns.js';

const SCHEMA = `
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;
PRAGMA busy_timeout = 5000;

CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);

CREATE TABLE IF NOT EXISTS shops (
  id TEXT PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  address TEXT NOT NULL DEFAULT '',
  lat REAL NOT NULL,
  lng REAL NOT NULL,
  timezone TEXT NOT NULL DEFAULT 'Asia/Kolkata',
  dispatcher_key_hash TEXT NOT NULL UNIQUE,
  handling_sec INTEGER NOT NULL DEFAULT 120,
  batch_size INTEGER NOT NULL DEFAULT 3,
  link_expiry_min INTEGER NOT NULL DEFAULT 120,
  auto_assign INTEGER NOT NULL DEFAULT 0,
  map_mode TEXT NOT NULL DEFAULT 'real' CHECK (map_mode IN ('real', 'demo')),
  is_demo INTEGER NOT NULL DEFAULT 0,
  next_number INTEGER NOT NULL DEFAULT 1001,
  created_at INTEGER NOT NULL,
  key_rotated_at INTEGER,
  pins_rotated_at INTEGER
);

CREATE TABLE IF NOT EXISTS riders (
  id TEXT PRIMARY KEY,
  shop_id TEXT NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  vehicle TEXT NOT NULL DEFAULT 'scooter',
  color_index INTEGER NOT NULL DEFAULT 0,
  pin_hash TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'offline' CHECK (status IN ('offline', 'online', 'on_delivery')),
  active INTEGER NOT NULL DEFAULT 1,
  lat REAL,
  lng REAL,
  accuracy REAL,
  heading REAL,
  last_fix_at INTEGER,
  speed_mps REAL,
  shift_started_at INTEGER,
  simulated INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  UNIQUE (shop_id, pin_hash)
);
CREATE INDEX IF NOT EXISTS riders_shop ON riders (shop_id);

CREATE TABLE IF NOT EXISTS rider_sessions (
  token_hash TEXT PRIMARY KEY,
  rider_id TEXT NOT NULL REFERENCES riders(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS rider_sessions_rider ON rider_sessions (rider_id);

CREATE TABLE IF NOT EXISTS orders (
  id TEXT PRIMARY KEY,
  shop_id TEXT NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
  number INTEGER NOT NULL,
  customer_name TEXT NOT NULL,
  address TEXT NOT NULL,
  lat REAL NOT NULL,
  lng REAL NOT NULL,
  items TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '',
  payment TEXT NOT NULL DEFAULT 'prepaid' CHECK (payment IN ('cod', 'prepaid')),
  cod_amount INTEGER NOT NULL DEFAULT 0,
  priority TEXT NOT NULL DEFAULT 'normal' CHECK (priority IN ('normal', 'urgent')),
  promised_at INTEGER NOT NULL,
  status TEXT NOT NULL,
  rider_id TEXT REFERENCES riders(id) ON DELETE SET NULL,
  stop_seq INTEGER,
  track_token TEXT NOT NULL UNIQUE,
  handoff_code TEXT NOT NULL,
  handoff_attempts INTEGER NOT NULL DEFAULT 0,
  handoff_locked INTEGER NOT NULL DEFAULT 0,
  eta_at INTEGER,
  late INTEGER NOT NULL DEFAULT 0,
  late_notified INTEGER NOT NULL DEFAULT 0,
  nearby_notified INTEGER NOT NULL DEFAULT 0,
  distance_m REAL,
  created_at INTEGER NOT NULL,
  assigned_at INTEGER,
  picked_up_at INTEGER,
  delivered_at INTEGER,
  closed_at INTEGER,
  delivered_late INTEGER,
  fail_reason TEXT,
  cancel_reason TEXT,
  rating INTEGER,
  rating_comment TEXT,
  rated_at INTEGER,
  has_photo INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL,
  UNIQUE (shop_id, number)
);
CREATE INDEX IF NOT EXISTS orders_shop ON orders (shop_id, created_at);
CREATE INDEX IF NOT EXISTS orders_rider ON orders (rider_id, status);
CREATE INDEX IF NOT EXISTS orders_status ON orders (shop_id, status);

CREATE TABLE IF NOT EXISTS order_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  type TEXT NOT NULL,
  status TEXT,
  actor TEXT NOT NULL,
  note TEXT,
  lat REAL,
  lng REAL,
  at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS order_events_order ON order_events (order_id, id);

CREATE TABLE IF NOT EXISTS trail (
  rider_id TEXT NOT NULL REFERENCES riders(id) ON DELETE CASCADE,
  at INTEGER NOT NULL,
  lat REAL NOT NULL,
  lng REAL NOT NULL,
  accuracy REAL,
  speed REAL,
  PRIMARY KEY (rider_id, at)
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS rider_days (
  rider_id TEXT NOT NULL REFERENCES riders(id) ON DELETE CASCADE,
  day TEXT NOT NULL,
  distance_m REAL NOT NULL DEFAULT 0,
  PRIMARY KEY (rider_id, day)
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  sender TEXT NOT NULL CHECK (sender IN ('customer', 'rider', 'shop', 'system')),
  body TEXT NOT NULL,
  at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS messages_order ON messages (order_id, id);

CREATE TABLE IF NOT EXISTS photos (
  order_id TEXT PRIMARY KEY REFERENCES orders(id) ON DELETE CASCADE,
  mime TEXT NOT NULL,
  data BLOB NOT NULL,
  at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS push_subscriptions (
  endpoint TEXT PRIMARY KEY,
  scope TEXT NOT NULL CHECK (scope IN ('shop', 'order')),
  target_id TEXT NOT NULL,
  keys_json TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS push_target ON push_subscriptions (scope, target_id);
`;

const encode = (type, v) => {
  if (v === undefined || v === null) return null;
  if (type === 'b') return v ? 1 : 0;
  if (type === 'j') return JSON.stringify(v);
  // Integer columns hold whole numbers (times in ms, counts); round a computed fraction.
  if (type === 'i' && typeof v === 'number' && !Number.isInteger(v)) return Math.round(v);
  return v;
};
const decode = (type, v) => {
  if (v === null || v === undefined) return null;
  if (type === 'b') return v === 1 || v === 1n;
  if (type === 'j') return JSON.parse(v);
  if (type === 'i' && typeof v === 'bigint') return Number(v);
  return v;
};

export function createSqliteStore(file = ':memory:') {
  if (file !== ':memory:') mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec(SCHEMA);

  const stmts = new Map();
  const q = (sql) => {
    if (!stmts.has(sql)) stmts.set(sql, db.prepare(sql));
    return stmts.get(sql);
  };
  const fromRow = (table, row) => {
    if (!row) return null;
    const out = {};
    for (const [k, [c, t]] of Object.entries(TABLES[table])) out[k] = decode(t, row[c]);
    return out;
  };
  const check = checkFields;
  const insert = (table, obj) => {
    check(table, obj);
    const keys = Object.keys(obj);
    const sql = `INSERT INTO ${table} (${keys.map((k) => TABLES[table][k][0]).join(', ')}) VALUES (${keys.map(() => '?').join(', ')})`;
    return q(sql).run(...keys.map((k) => encode(TABLES[table][k][1], obj[k])));
  };
  const update = (table, id, patch) => {
    check(table, patch);
    const keys = Object.keys(patch).filter((k) => k !== 'id');
    if (!keys.length) return;
    const sql = `UPDATE ${table} SET ${keys.map((k) => `${TABLES[table][k][0]} = ?`).join(', ')} WHERE id = ?`;
    q(sql).run(...keys.map((k) => encode(TABLES[table][k][1], patch[k])), id);
  };
  const updateIf = (id, expect, patch) => {
    check('orders', expect);
    check('orders', patch);
    const keys = Object.keys(patch).filter((k) => k !== 'id');
    const exp = Object.keys(expect);
    const cond = exp.map((k) => ` AND ${TABLES.orders[k][0]} IS ?`).join('');
    const expArgs = exp.map((k) => encode(TABLES.orders[k][1], expect[k]));
    if (!keys.length) return Boolean(q(`SELECT 1 FROM orders WHERE id = ?${cond}`).get(id, ...expArgs));
    const sql = `UPDATE orders SET ${keys.map((k) => `${TABLES.orders[k][0]} = ?`).join(', ')} WHERE id = ?${cond}`;
    return Number(q(sql).run(...keys.map((k) => encode(TABLES.orders[k][1], patch[k])), id, ...expArgs).changes) > 0;
  };
  const one = (table, sql, ...args) => fromRow(table, q(sql).get(...args));
  const many = (table, sql, ...args) => q(sql).all(...args).map((r) => fromRow(table, r));
  const tx = (fn) => {
    db.exec('BEGIN');
    try {
      const r = fn();
      db.exec('COMMIT');
      return r;
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  };

  return {
    engine: 'sqlite',

    // ---------------------------------------------------------------- settings
    async getSetting(key) {
      const row = q('SELECT value FROM settings WHERE key = ?').get(key);
      return row ? JSON.parse(row.value) : null;
    },
    async setSetting(key, value) {
      q('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, JSON.stringify(value));
    },

    // ---------------------------------------------------------------- shops
    async createShop(shop) {
      insert('shops', shop);
      return this.getShop(shop.id);
    },
    getShop: async (id) => one('shops', 'SELECT * FROM shops WHERE id = ?', id),
    getShopByCode: async (code) => one('shops', 'SELECT * FROM shops WHERE code = ?', String(code ?? '').toUpperCase()),
    getShopByKeyHash: async (hash) => one('shops', 'SELECT * FROM shops WHERE dispatcher_key_hash = ?', hash),
    listShops: async () => many('shops', 'SELECT * FROM shops ORDER BY created_at, id'),
    async updateShop(id, patch) {
      update('shops', id, patch);
      return this.getShop(id);
    },
    /**
     * Atomically hands out the shop's next order number (#1001, #1002, ...). With `count` it
     * reserves a block of that many consecutive numbers and returns the first.
     */
    async nextOrderNumber(shopId, count = 1) {
      return tx(() => {
        const row = q('SELECT next_number FROM shops WHERE id = ?').get(shopId);
        if (!row) throw new Error(`shops: no shop "${shopId}"`);
        q('UPDATE shops SET next_number = next_number + ? WHERE id = ?').run(count, shopId);
        return Number(row.next_number);
      });
    },

    // ---------------------------------------------------------------- riders
    async createRider(rider) {
      insert('riders', rider);
      return this.getRider(rider.id);
    },
    getRider: async (id) => one('riders', 'SELECT * FROM riders WHERE id = ?', id),
    getRiderByPinHash: async (shopId, pinHash) => one('riders', 'SELECT * FROM riders WHERE shop_id = ? AND pin_hash = ? AND active = 1', shopId, pinHash),
    listRiders: async (shopId, { includeInactive = false } = {}) =>
      many('riders', `SELECT * FROM riders WHERE shop_id = ? ${includeInactive ? '' : 'AND active = 1'} ORDER BY created_at, id`, shopId),
    async updateRider(id, patch) {
      update('riders', id, patch);
      return this.getRider(id);
    },

    // ---------------------------------------------------------------- rider sessions
    async createRiderSession({ tokenHash, riderId, createdAt }) {
      q('INSERT INTO rider_sessions (token_hash, rider_id, created_at, last_seen_at) VALUES (?, ?, ?, ?)').run(tokenHash, riderId, createdAt, createdAt);
    },
    async getRiderSession(tokenHash) {
      const r = q('SELECT * FROM rider_sessions WHERE token_hash = ?').get(tokenHash);
      return r ? { tokenHash: r.token_hash, riderId: r.rider_id, createdAt: Number(r.created_at), lastSeenAt: Number(r.last_seen_at) } : null;
    },
    async touchRiderSession(tokenHash, at) {
      q('UPDATE rider_sessions SET last_seen_at = ? WHERE token_hash = ?').run(at, tokenHash);
    },
    async deleteRiderSession(tokenHash) {
      q('DELETE FROM rider_sessions WHERE token_hash = ?').run(tokenHash);
    },
    async deleteRiderSessions(riderId) {
      q('DELETE FROM rider_sessions WHERE rider_id = ?').run(riderId);
    },

    // ---------------------------------------------------------------- orders
    async createOrder(order) {
      insert('orders', order);
      return this.getOrder(order.id);
    },
    getOrder: async (id) => one('orders', 'SELECT * FROM orders WHERE id = ?', id),
    getOrderByToken: async (token) => one('orders', 'SELECT * FROM orders WHERE track_token = ?', token),
    /** `statuses` filters by status; `from`/`to` by created_at (to is exclusive). Newest first. */
    async listOrders(shopId, { statuses, from, to, limit = 500 } = {}) {
      const where = ['shop_id = ?'];
      const args = [shopId];
      if (statuses?.length) {
        where.push(`status IN (${statuses.map(() => '?').join(', ')})`);
        args.push(...statuses);
      }
      if (from != null) where.push('created_at >= ?') && args.push(from);
      if (to != null) where.push('created_at < ?') && args.push(to);
      return many('orders', `SELECT * FROM orders WHERE ${where.join(' AND ')} ORDER BY created_at DESC, rowid DESC LIMIT ?`, ...args, limit);
    },
    async listRiderOrders(riderId, { statuses } = {}) {
      const args = [riderId];
      let filter = '';
      if (statuses?.length) {
        filter = `AND status IN (${statuses.map(() => '?').join(', ')})`;
        args.push(...statuses);
      }
      return many('orders', `SELECT * FROM orders WHERE rider_id = ? ${filter} ORDER BY COALESCE(stop_seq, 9999), created_at, rowid`, ...args);
    },
    async updateOrder(id, patch) {
      update('orders', id, patch);
      return this.getOrder(id);
    },
    /**
     * Compare-and-set: applies `patch` only if every field in `expect` still has the given
     * value (null matches NULL). Returns the updated order, or null if it had changed.
     */
    async updateOrderIf(id, expect, patch) {
      return tx(() => (updateIf(id, expect, patch) ? one('orders', 'SELECT * FROM orders WHERE id = ?', id) : null));
    },
    /**
     * Assigns an order to a rider in one transaction: checks the rider's load (orders in
     * `loadStatuses`, this one excluded) against `maxLoad` (null skips the check), then
     * applies `patch` plus the rider id if the order still matches `expect`.
     * Returns { order } or { error: 'batch_full' | 'conflict' }.
     */
    async assignOrder(orderId, riderId, { expect = {}, patch = {}, maxLoad = null, loadStatuses = [] } = {}) {
      return tx(() => {
        if (maxLoad != null && loadStatuses.length) {
          const { n } = q(`SELECT COUNT(*) AS n FROM orders WHERE rider_id = ? AND id <> ? AND status IN (${loadStatuses.map(() => '?').join(', ')})`).get(riderId, orderId, ...loadStatuses);
          if (Number(n) >= maxLoad) return { error: 'batch_full' };
        }
        if (!updateIf(orderId, expect, { ...patch, riderId })) return { error: 'conflict' };
        return { order: one('orders', 'SELECT * FROM orders WHERE id = ?', orderId) };
      });
    },
    /**
     * Checks a handoff code with the order locked: `judge(order)` (synchronous) returns
     * { ok, attempts, locked, ... }; on a failure the new attempt count and lock are saved in
     * the same transaction, so parallel guesses can't share an attempt.
     * Returns { order (as it was before), result }, or null if there is no such order.
     */
    async recordHandoffAttempt(orderId, judge, at) {
      return tx(() => {
        const order = one('orders', 'SELECT * FROM orders WHERE id = ?', orderId);
        if (!order) return null;
        const result = judge(order);
        if (!result.ok) update('orders', orderId, { handoffAttempts: result.attempts, handoffLocked: result.locked, updatedAt: at });
        return { order, result };
      });
    },
    /** Bulk insert (the demo history). */
    async createOrders(orders) {
      tx(() => {
        for (const o of orders) insert('orders', o);
      });
    },

    // ---------------------------------------------------------------- timeline
    async addEvent(e) {
      const { lastInsertRowid } = insert('order_events', e);
      return { ...e, id: Number(lastInsertRowid) };
    },
    async addEvents(events) {
      tx(() => {
        for (const e of events) insert('order_events', e);
      });
    },
    listEvents: async (orderId) => many('order_events', 'SELECT * FROM order_events WHERE order_id = ? ORDER BY at, id', orderId),

    // ---------------------------------------------------------------- location trail
    async addTrail(riderId, points) {
      const st = q('INSERT OR IGNORE INTO trail (rider_id, at, lat, lng, accuracy, speed) VALUES (?, ?, ?, ?, ?, ?)');
      tx(() => {
        for (const p of points) st.run(riderId, p.at, p.lat, p.lng, p.accuracy ?? null, p.speed ?? null);
      });
    },
    async listTrail(riderId, from = 0, to = Number.MAX_SAFE_INTEGER, limit = 2000) {
      return q('SELECT at, lat, lng, accuracy, speed FROM trail WHERE rider_id = ? AND at >= ? AND at < ? ORDER BY at DESC LIMIT ?')
        .all(riderId, from, to, limit)
        .map((r) => ({ at: Number(r.at), lat: r.lat, lng: r.lng, accuracy: r.accuracy, speed: r.speed }))
        .reverse();
    },
    async pruneTrail(before) {
      return Number(q('DELETE FROM trail WHERE at < ?').run(before).changes);
    },
    async addRiderDistance(riderId, day, meters) {
      q('INSERT INTO rider_days (rider_id, day, distance_m) VALUES (?, ?, ?) ON CONFLICT(rider_id, day) DO UPDATE SET distance_m = distance_m + excluded.distance_m').run(riderId, day, meters);
    },
    /** Bulk version of addRiderDistance: rows of { riderId, day, meters }. */
    async addRiderDistances(rows) {
      const st = q('INSERT INTO rider_days (rider_id, day, distance_m) VALUES (?, ?, ?) ON CONFLICT(rider_id, day) DO UPDATE SET distance_m = distance_m + excluded.distance_m');
      tx(() => {
        for (const r of rows) st.run(r.riderId, r.day, r.meters);
      });
    },
    async listRiderDays(shopId, fromDay, toDay) {
      return q('SELECT d.rider_id, d.day, d.distance_m FROM rider_days d JOIN riders r ON r.id = d.rider_id WHERE r.shop_id = ? AND d.day >= ? AND d.day <= ? ORDER BY d.day, d.rider_id')
        .all(shopId, fromDay, toDay)
        .map((r) => ({ riderId: r.rider_id, day: r.day, distanceM: r.distance_m }));
    },

    // ---------------------------------------------------------------- chat
    async addMessage(m) {
      const { lastInsertRowid } = insert('messages', m);
      return { ...m, id: Number(lastInsertRowid) };
    },
    listMessages: async (orderId, limit = 200) => many('messages', 'SELECT * FROM messages WHERE order_id = ? ORDER BY id DESC LIMIT ?', orderId, limit).reverse(),

    // ---------------------------------------------------------------- proof photos
    async savePhoto(orderId, { mime, data, at }) {
      q('INSERT INTO photos (order_id, mime, data, at) VALUES (?, ?, ?, ?) ON CONFLICT(order_id) DO UPDATE SET mime = excluded.mime, data = excluded.data, at = excluded.at').run(orderId, mime, data, at);
    },
    async getPhoto(orderId) {
      const r = q('SELECT mime, data, at FROM photos WHERE order_id = ?').get(orderId);
      return r ? { mime: r.mime, data: Buffer.from(r.data), at: Number(r.at) } : null;
    },

    // ---------------------------------------------------------------- web push
    async savePushSubscription({ endpoint, scope, targetId, keys, createdAt }) {
      q('INSERT INTO push_subscriptions (endpoint, scope, target_id, keys_json, created_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(endpoint) DO UPDATE SET scope = excluded.scope, target_id = excluded.target_id, keys_json = excluded.keys_json').run(
        endpoint,
        scope,
        targetId,
        JSON.stringify(keys),
        createdAt,
      );
    },
    async listPushSubscriptions(scope, targetId) {
      return q('SELECT * FROM push_subscriptions WHERE scope = ? AND target_id = ?')
        .all(scope, targetId)
        .map((r) => ({ endpoint: r.endpoint, scope: r.scope, targetId: r.target_id, keys: JSON.parse(r.keys_json), createdAt: Number(r.created_at) }));
    },
    async deletePushSubscription(endpoint) {
      q('DELETE FROM push_subscriptions WHERE endpoint = ?').run(endpoint);
    },

    async close() {
      db.close();
    },
  };
}
