# Storage

Everything DropTrack keeps goes through one object with the same methods on two engines:

- `createSqliteStore(file)` in [`sqlite.js`](sqlite.js): Node's built-in `node:sqlite`, the default.
- `createPostgresStore(url)` in [`postgres.js`](postgres.js): PostgreSQL through a `pg` pool. It
  is async (it runs the migrations before resolving).

[`index.js`](index.js) picks one from the environment, in one place: PostgreSQL when
`DATABASE_URL` is set, SQLite otherwise, and logs `Storage: PostgreSQL` or `Storage: SQLite`
(never the URL). Services never write SQL; they call these methods. Every method is `async`
even though `node:sqlite` is synchronous.

| Area | Methods |
| --- | --- |
| Settings (VAPID keys, PIN pepper, demo credentials) | `getSetting`, `setSetting` |
| Shops | `createShop`, `getShop`, `getShopByCode`, `getShopByKeyHash`, `listShops`, `updateShop`, `nextOrderNumber` |
| Riders and sessions | `createRider`, `getRider`, `getRiderByPinHash`, `listRiders`, `updateRider`, `createRiderSession`, `getRiderSession`, `touchRiderSession`, `deleteRiderSession`, `deleteRiderSessions` |
| Orders and their timeline | `createOrder`, `createOrders`, `getOrder`, `getOrderByToken`, `listOrders`, `listRiderOrders`, `updateOrder`, `updateOrderIf`, `assignOrder`, `recordHandoffAttempt`, `addEvent`, `addEvents`, `listEvents` |
| Location trail and daily distance | `addTrail`, `listTrail`, `pruneTrail`, `addRiderDistance`, `addRiderDistances`, `listRiderDays` |
| Chat and proof photos | `addMessage`, `listMessages`, `savePhoto`, `getPhoto` |
| Web Push | `savePushSubscription`, `listPushSubscriptions`, `deletePushSubscription` |
| Lifecycle | `close` (closes the pool on PostgreSQL), `engine` (`'sqlite'` or `'postgres'`) |

Records are plain objects with camelCase fields. Times are epoch milliseconds (whole numbers),
money is integer paise, booleans are real booleans, ids of events and messages are numbers. The
column maps in [`columns.js`](columns.js) are the single place where camelCase meets
snake_case; both engines use them.

## Operations that must not race

On PostgreSQL every call is real I/O, so two requests can interleave between a read and a
write. These methods are atomic on both engines (a transaction or a single statement), and the
services use them for anything that must happen once:

- `nextOrderNumber(shopId, count = 1)`: hands out the next number, or reserves a block of
  `count` and returns the first (`UPDATE ... RETURNING`).
- `updateOrderIf(id, expect, patch)`: compare-and-set. Applies `patch` only if every field in
  `expect` still has that value (null matches NULL); returns the order, or null if it had
  changed. Status changes, ratings and the "late" and "nearby" alerts go through it.
- `assignOrder(orderId, riderId, { expect, patch, maxLoad, loadStatuses })`: locks the rider
  row, counts their orders in `loadStatuses` against `maxLoad`, then compare-and-sets the
  order. Returns `{ order }` or `{ error: 'batch_full' | 'conflict' }`.
- `recordHandoffAttempt(orderId, judge, at)`: locks the order, calls the synchronous
  `judge(order)` and saves the attempt count and lock on a wrong code in the same transaction.
  Returns `{ order, result }`.

Bulk writes (`createOrders`, `addEvents`, `addRiderDistances`, and `addTrail` for a batch of
fixes) are a few statements on PostgreSQL rather than one round trip per row.

## Schema changes

SQLite creates its tables with `CREATE TABLE IF NOT EXISTS` on open. PostgreSQL keeps a
numbered list in `MIGRATIONS` in `postgres.js` and a `schema_migrations` table; on startup it
applies the missing ones in one transaction under an advisory lock, so a restart, or several
processes starting at once, apply each exactly once. To change the schema, append a migration
with the next number (never edit one that has shipped) and make the same change in `sqlite.js`.

## Tests

`test/store.test.js` runs against this interface, and `test/engines.js` lists the engines the
store, API and socket tests run on: SQLite always, PostgreSQL too when `PG_TEST_URL` is set
(each store gets a new `droptrack_test_...` database that is dropped when it closes).
`test/concurrency.test.js` fires parallel requests at the operations above.

## More than one process

With PostgreSQL several processes can share the data safely, but live updates would also need a
Socket.IO adapter (Redis or Postgres) so every process sees every room, the in-memory rate
limiters would need to move to a shared store, and only one process should run the demo
simulator.
