# Storage

Everything DropTrack keeps goes through one object, created by `createSqliteStore(file)` in
[`sqlite.js`](sqlite.js). Services never write SQL; they call these methods. Every method is
`async` even though `node:sqlite` is synchronous, so a networked database can sit behind the
same interface without touching the services or the tests.

| Area | Methods |
| --- | --- |
| Settings (VAPID keys, PIN pepper, demo credentials) | `getSetting`, `setSetting` |
| Shops | `createShop`, `getShop`, `getShopByCode`, `getShopByKeyHash`, `listShops`, `updateShop`, `nextOrderNumber` |
| Riders and sessions | `createRider`, `getRider`, `getRiderByPinHash`, `listRiders`, `updateRider`, `createRiderSession`, `getRiderSession`, `touchRiderSession`, `deleteRiderSession`, `deleteRiderSessions` |
| Orders and their timeline | `createOrder`, `getOrder`, `getOrderByToken`, `listOrders`, `listRiderOrders`, `updateOrder`, `addEvent`, `listEvents` |
| Location trail and daily distance | `addTrail`, `listTrail`, `pruneTrail`, `addRiderDistance`, `listRiderDays` |
| Chat and proof photos | `addMessage`, `listMessages`, `savePhoto`, `getPhoto` |
| Web Push | `savePushSubscription`, `listPushSubscriptions`, `deletePushSubscription` |
| Lifecycle | `close` |

Records are plain objects with camelCase fields. Times are epoch milliseconds, money is
integer paise, booleans are real booleans. The column maps at the top of `sqlite.js` are the
single place where camelCase meets snake_case.

`test/store.test.js` runs against this interface, not against SQLite, so it is also the
contract any other backend has to pass.

## Moving to Postgres

1. Write `server/store/postgres.js` exporting `createPostgresStore(url)` with the same
   methods, using `pg` and the same column names (the schema in `sqlite.js` is plain SQL and
   ports almost unchanged; `INTEGER` times become `BIGINT`).
2. `nextOrderNumber` must be atomic: an `UPDATE shops SET next_number = next_number + 1 ...
   RETURNING next_number` does it.
3. Pick the store in `server/index.js` from an env var such as `DATABASE_URL`.
4. Run `test/store.test.js` against it, then the full suite.

With a shared database you can run more than one process, but live updates would also need a
Socket.IO adapter (Redis or Postgres) so every process sees every room, and the in-memory
rate limiters would need to move to a shared store.
