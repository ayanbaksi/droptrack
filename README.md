# DropTrack

**Live delivery tracking for small shops that run their own riders.** A bakery, a pharmacy or a grocery with two to ten delivery riders gets three apps in one: a **dispatcher board** to take orders, batch them and watch every rider on a map; a **rider PWA** that lists the stops in order and shares location only during a delivery; and a **tracking link** for the customer, with no login, that shows a live ETA, the rider on the map and a 4-digit handoff code. Orders are batched with nearest neighbour + 2-opt, ETAs follow each rider's real speed, and a 50 m geofence marks the rider as arrived on its own.

_Live demo link goes here after deploy._

The demo server (`DEMO=1`) runs **Sunrise Bakery** in a fictional town, with four simulated riders driving its streets, new orders arriving on a timer and 30 days of seeded history. Everything in it (the town, the shop, the customers) is made up, and every screen that shows simulated data says so.

| Dispatcher board | Order detail |
| --- | --- |
| ![The live board: open orders, the demo town map with riders and routes, and each rider's planned stops](docs/screenshots/board.png) | ![An order's drawer: actions, details, the handoff code, the tracking link and the timeline](docs/screenshots/order-detail.png) |

## Why it matters

Small shops that deliver with their own staff usually run dispatch on phone calls and a group chat: "where are you?", "is my order coming?", "which of you is near Lotus Lane?". The large platforms solve this with tracking, batching and proof of delivery, but they take a cut of every order and own the customer. DropTrack gives a shop the same basics on its own server: the customer gets a link instead of having to call, the dispatcher sees who is free and who is running late before the customer does, and a delivery only counts when the rider types the code the customer reads out.

## Features

**Dispatcher board**
- **Orders and a full status flow.** `new → assigned → picked_up → on_the_way → arrived → delivered`, or `failed` / `cancelled` with a reason. The server enforces who may make each move (dispatcher, rider or system), and every change goes onto the order's **timeline** with who made it and when.
- **Live map** of every rider on delivery, each drop and the planned route, with Queue / Active / Done lists beside it. Late orders show a badge and a count in the top bar.
- **Manual assign** by dragging an order onto a rider's lane (or picking a rider in the drawer), and **auto-assign** for new orders, with a report of why each rider was or wasn't chosen.
- **Batching.** Each rider's drops are ordered by nearest neighbour, then untangled with 2-opt; urgent orders always come first. Batch size is a shop setting.
- **ETA and lateness** per stop, recomputed on every location fix. An order whose ETA passes its promised time turns late on the board and alerts the dispatcher once.
- **Order drawer** with the handoff code, the tracking link, chat with the customer and rider, the proof photo, and actions (confirm delivered, mark failed, cancel, duplicate).
- **Parcels to watch.** Every open order gets a chance of being late, from its ETA, its promise and how far away it still is ([`shared/risk.js`](shared/risk.js)). If another rider could bring a parcel sooner without making anyone else late, one button moves it.
- **Replay** any of the last 31 days on the map, with the order load behind the slider and a jump to the next late order. Collections and handovers play at their recorded times; the ride between them is estimated.
- **Shift plan.** Past orders become an hourly forecast for the next seven days with the riders each hour needs. Set how many riders you have and the short hours are marked.
- **Guided demo and search.** Open `/?tour=1` for a walk through the product. <kbd>Ctrl</kbd>/<kbd>⌘</kbd> + <kbd>K</kbd> finds any page, action or open order.
- **Analytics** for 7, 14, 30 or 90 days: deliveries, on-time rate against a 90% target, average order-to-door time, distance ridden and ratings, a per-day chart by rider, a per-rider table, and **CSV export**.
- **Settings**: shop details and location, time zone, handling time per stop, batch size, link expiry, auto-assign on or off, riders (add, deactivate, rotate PINs), dispatcher key rotation and browser alerts.

**Rider PWA** (installable, `/rider`)
- Log in with the shop code and a PIN. PINs are 6 digits, stored as an HMAC under a server-side pepper, shown once, and login is rate limited.
- **On shift / off shift** toggle. Location is shared only while on a delivery, and the app says so in a banner the whole time.
- **Current stop** card with Start trip, Hand over, chat and Can't deliver, then the rest of the stops in order with their ETAs. Cash to collect and today's totals.
- **Handoff**: a keypad for the customer's 4-digit code, **5 tries** before the order locks and the dispatcher is alerted, and an optional proof photo (downscaled on the phone before upload).
- **Offline queue.** When the network drops, location points and status changes are kept (in `localStorage`, so a reload doesn't lose them) and replayed in order when the connection is back.

**Customer tracking link** (`/t/:token`, no login)
- A live ETA, the rider's first name and vehicle, how many stops before yours, and a progress bar.
- The rider on the map **only while your parcel is with them**, and only on your link.
- The **handoff code**, a "your rider is here" state when the geofence fires, a late banner with the new ETA, and chat with the shop and rider.
- **Notify me** through Web Push (picked up, nearby, running late, delivered), with in-app toasts when push isn't available.
- After delivery, a rating with a comment. Failed and cancelled orders say why. The link expires a while after the order closes (two hours by default) and then shows a clear "this link has expired" page.

**Polish**
- Responsive from a phone to a wide screen, light and dark themes, a reconnect banner when the live connection drops, and empty, loading and error states on every page, plus a 404.
- Accessible charts: every chart has a table view and a keyboard-reachable tooltip, and status is always an icon and a word, never colour alone.
- Fonts self-hosted with `@fontsource` (Archivo and Manrope).

## Screens

| Auto-assign report | Analytics |
| --- | --- |
| ![Auto-assign batched three new orders onto the rider at the shop and lists the cost for each rider](docs/screenshots/auto-assign.png) | ![30 days of deliveries per rider, on-time rate against a 90% target, and the rider table](docs/screenshots/analytics.png) |

| Customer tracking | Delivered | Rider stops | Rider handoff |
| --- | --- | --- | --- |
| ![The tracking page with the rider at the door and the 4-digit code](docs/screenshots/tracking-phone.png) | ![A delivered order with the rating form and timeline](docs/screenshots/tracking-delivered.png) | ![The rider app: on delivery, today's totals, the map and the pickup](docs/screenshots/rider-stops.png) | ![The handoff keypad with two digits entered and five tries left](docs/screenshots/rider-handoff.png) |

| Light theme | Home page |
| --- | --- |
| ![The dispatcher board in the light theme](docs/screenshots/board-light.png) | ![The landing page with a live map and the three apps](docs/screenshots/landing.png) |

## How it works

```mermaid
flowchart LR
  subgraph Browsers
    D[Dispatcher board]
    R[Rider PWA]
    C[Customer link]
  end
  subgraph Server[Node 22 server]
    API[Express 5 REST API]
    IO[Socket.IO rooms<br/>shop:id · rider:id · order:id]
    SVC[Services<br/>orders · tracking · chat · notify]
    DOM[Domain<br/>plan · batching · ETA · geofence]
    RT[Routers<br/>A* demo graph · OSRM · straight line]
    BUS((Event bus))
    ST[(Store<br/>SQLite or PostgreSQL)]
  end
  WP[Web Push services]
  R -- GPS fixes, status --> IO
  D -- orders, assign --> API
  C -- chat, rating --> API
  API --> SVC
  IO --> SVC
  SVC --> DOM --> RT
  SVC --> ST
  SVC --> BUS --> IO
  BUS --> WP
  IO -- board, plan, ETA, location --> D & R & C
```

Every write goes through a service, which saves it through the store and emits an event on an in-process bus. The socket layer turns events into messages for the right **rooms**: `shop:<id>` gets the full board, `rider:<id>` gets that rider's plan, and `order:<id>` gets one order's public view. A customer can only join the room of the order whose token they hold, and a rider only their own.

### A location fix, end to end

```mermaid
sequenceDiagram
  participant P as Rider phone
  participant S as Server
  participant B as Board (shop room)
  participant C as Customer (order room)
  P->>S: rider:location [points]
  S->>S: validate (speed, age, accuracy, order)
  S->>S: rolling speed, geofences (50 m drop, 80 m shop)
  S->>S: replan, ETA per stop, late check
  S-->>B: board:rider (position, plan, ETAs)
  S-->>C: track:location (position, ETA, stops before you)
  S-->>P: rider:eta
```

**Validation.** A fix is rejected (not stored, not sent on) if it implies more than 45 m/s since the last accepted fix, is more than 30 s in the future or six hours in the past, has accuracy worse than 500 m, or comes from a rider who is off shift or has no active delivery. Points replayed from the offline queue go through the same checks in order.

**Geofence.** Browser GPS is noisy, so a fix counts as inside when its accuracy circle reaches the radius, with the credit capped at 25 m so a vague fix can't "arrive" from across town. Inside 50 m of a drop, the order moves to `arrived` and the customer sees "your rider is here"; inside 400 m they get a "nearby" push once; leaving the shop's 80 m radius with parcels starts the trip.

### Assignment and batching

A rider's **plan** is their remaining stops in order. An order they have arrived at comes first, then parcels already on board in the order fixed when they were batched (so the list doesn't reshuffle under the rider's thumb), then a pickup at the shop and the new drops.

**Auto-assign** tries the order on every rider and picks the one for whom it adds the least time: getting back to the shop, finishing what they already carry, and the new drop. Making another order late costs a 10-minute penalty per order. Riders who are off shift or at the batch limit are skipped. A rider at the shop who is about to leave with a drop in the same direction usually wins over an idle rider across town, which is how batches form. The report shows each rider's added minutes or the reason they were skipped.

**Stop order** within a batch is nearest neighbour from the shop, then 2-opt until no swap shortens the path. The path is open (riders don't have to come back), and urgent orders are ordered as their own group first.

### ETA and lateness

The ETA of each stop is the road distance along the plan, divided by the rider's rolling average speed, plus a handling allowance (45 s by default) for every stop before it. The speed is an exponentially weighted average of observed speeds, ignoring samples while the rider is dwelling at a stop or across long gaps, and clamped between 2.5 and 14 m/s; a rider with no history starts at 5.5 m/s (about 20 km/h). An order is late when its ETA passes its promised time; the dispatcher gets one alert, the customer sees a banner with the new time, and the flag clears if the rider catches up.

### Privacy

```mermaid
flowchart TB
  F[Rider GPS fix] --> Q{Rider on delivery?}
  Q -- no --> X[Dropped: not stored, not shown]
  Q -- yes --> SH[Shop board: position, rounded to 5 decimals]
  SH --> O{Customer's parcel with this rider?}
  O -- yes --> CU[That customer's link: position and route to them]
  O -- no --> N[Customer sees status and ETA only]
```

- A rider's position exists for others only while they are on delivery. Off shift or idle, the board shows the rider without a location.
- A customer sees the rider only between pickup and handoff of **their** order, never the other drops in the batch (they see "2 stops before yours"), and only the rider's first name.
- Tracking tokens are 22 random characters. The page shows the customer's first name, never the full name or phone. Chat closes and the link expires after the order closes.
- The location trail is kept for analytics and pruned after `TRAIL_DAYS` (7 by default).

## Maps and routing

- **Demo mode** draws a fictional town as SVG (streets, a river, a park, landmarks) with pan, zoom and pinch, and routes on its street graph with **A\*** over travel time (arterials faster than lanes). No tiles are loaded.
- **Real mode** uses **Leaflet** with OpenStreetMap tiles by default, with the attribution shown on the map. Set `VITE_TILE_URL` at build time (or `TILE_URL` at run time) to use another tile provider, and `TILE_ATTRIBUTION` to match. The public OSM tile servers have a [usage policy](https://operations.osmfoundation.org/policies/tiles/); a busy shop should use a commercial or self-hosted tile server.
- **Road distance** in real mode is the straight line × `ROAD_FACTOR` (1.3 by default), which is good enough for ranking riders and ordering stops. Set `OSRM_URL` to a self-hosted [OSRM](https://project-osrm.org/) server to draw real routes; only the route drawn for each rider calls OSRM, results are cached briefly, requests time out after 4 s, and any failure falls back to the estimate.

## Honest limits

- **Browser geolocation is only as good as the phone.** Indoors and between tall buildings a fix can be 50 to 100 m off, which is why the geofence gives limited credit for accuracy, why the rider can enter the handoff code before the geofence fires, and why the dispatcher can confirm a delivery from the board.
- **Background tracking.** A web app can't share location reliably with the screen off: iOS and Android suspend it. The rider app sends location while it is open and queues points while offline; a native app (see the roadmap) is the real fix.
- **Straight-line distance** in real mode without OSRM ignores rivers and one-way streets; ETAs are an estimate that improves as the rider moves.
- **Push needs a supported browser.** Web Push works in current Chrome, Edge and Firefox, and in Safari on iPhone once the site is added to the home screen. Without it there are in-app toasts.
- **One process.** Rooms, rate limits and the simulator live in one Node process. PostgreSQL gives several processes a shared, race-safe store, but scaling out also needs a Socket.IO adapter and shared rate limits (see [`server/store/README.md`](server/store/README.md)).
- **The demo shop is locked.** On the public demo, the dispatcher key and rider PINs can't be rotated and riders can't be deactivated, so the next visitor can still log in. Create your own shop at `/start` to try those.

## Stack

Node 22 (`node:sqlite`, `node:test`), Express 5, Socket.IO 4, `web-push`, and `pg` (node-postgres) when PostgreSQL is used. React 19 with React Router 7 and Leaflet, built by Vite. The demo map and the charts are hand-written SVG, with no map or chart library in demo mode. No database server needed by default, no ORM and no CSS framework.

## Run it locally

Needs Node 22.13 or newer.

```bash
npm install
npm run build
npm start              # http://localhost:3000, open /start to create a shop
DEMO=1 npm start       # the demo: Sunrise Bakery, four simulated riders, 30 days of history
```

In the demo, the board opens with the dispatcher key `demo-dispatch-key`, riders log in with shop code `BAKERY` and PINs `1111`, `2222`, `3333` and `4444`, and the home page has a button that opens a live customer link. For development with hot reload, run `npm run dev:server` and `npm run dev:client` in two terminals (or `npm run dev` for both) and open http://localhost:5173.

| Variable | Default | What it does |
| --- | --- | --- |
| `PORT` | `3000` | HTTP port |
| `DATABASE_FILE` | `data/droptrack.db` | SQLite file (created if missing). Ignored when `DATABASE_URL` is set |
| `DATABASE_URL` | none | PostgreSQL connection string; when set, DropTrack stores everything there instead of SQLite (see [Storage](#storage)). Keep it in your host's environment settings, never in the repo |
| `PGSSLMODE` | none | `require` turns on SSL for PostgreSQL when the URL doesn't say `?sslmode=require` itself |
| `DEMO` | off | `1` seeds Sunrise Bakery with four riders, 30 days of history and starts the simulator |
| `DEMO_SPEED` | `3` | How many times faster than real life the simulated riders move and orders arrive (0.5 to 20) |
| `DEMO_SEED` | `11` | Seed for the demo data and simulator |
| `OSRM_URL` | none | OSRM server for real routes; without it, straight line × road factor |
| `ROAD_FACTOR` | `1.3` | Multiplier from straight-line to road distance (1 to 3) |
| `TILE_URL`, `TILE_ATTRIBUTION` | OpenStreetMap | Map tiles for real-mode shops, read at run time |
| `VITE_TILE_URL`, `VITE_TILE_ATTRIBUTION` | none | The same, baked in at build time (take precedence) |
| `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` | generated | Web Push keys. Generated and stored on first run if unset |
| `VAPID_SUBJECT` | `mailto:droptrack@example.com` | Contact the push services see; set your own |
| `TRUST_PROXY` | off | `1` behind a reverse proxy, so rate limits see the client address |
| `TRAIL_DAYS` | `7` | How long raw location points are kept |

## Storage

DropTrack keeps everything in one store with two interchangeable engines behind the same interface ([`server/store/README.md`](server/store/README.md)). The engine is chosen at startup and logged as `Storage: SQLite` or `Storage: PostgreSQL` (the connection string itself is never logged).

- **SQLite (default).** With `DATABASE_URL` unset, data lives in the `DATABASE_FILE` SQLite file, using Node's built-in `node:sqlite`. Nothing to install; good for local development, the tests and a single server with a disk. The demo (`DEMO=1`) runs in memory and reseeds on every start unless `DATABASE_FILE` is set.
- **PostgreSQL.** Set `DATABASE_URL` (for example `postgresql://user:password@host/dbname?sslmode=require`) and DropTrack uses PostgreSQL through a `pg` connection pool. Use this on hosts without a persistent disk, such as Render's free web service. The tables are created on first start, and a small numbered `schema_migrations` table records which schema changes have run, so restarts and later upgrades are safe; several processes starting at once migrate only once. In demo mode the demo town is seeded once and kept across restarts.

**A free PostgreSQL database.** [Neon](https://neon.tech), [Supabase](https://supabase.com) and [Render Postgres](https://render.com/docs/postgresql) all have free tiers; the owner creates the account and the database, then copies its connection string. Put that string in your host's environment settings (in Render: the service's **Environment** tab, where the blueprint already lists `DATABASE_URL`), never in the repo, a commit or the `Dockerfile`: it contains the database password.

**SSL.** Hosted databases need SSL. When the URL has `sslmode=require` (Neon and Supabase include it; add it to Render's external URL), or `PGSSLMODE=require` is set, DropTrack connects over SSL without verifying the certificate chain (`rejectUnauthorized: false`), which is what these free tiers need; the connection is still encrypted. Without either setting it connects without SSL, which is right for a local server or a host's private network.

**Concurrency.** On PostgreSQL requests really run in parallel, so everything that must not race is one statement or one transaction: order numbers come from an atomic `UPDATE ... RETURNING`, status changes are compare-and-set updates (a second, concurrent change re-checks the rules against the fresh order), assignment locks the rider row while it counts their load, so parallel auto-assign runs can't give an order to two riders or overfill a batch, and handoff-code attempts are counted with the order row locked. Location trails are written with one `INSERT ... SELECT unnest(...)` per batch of fixes, and the demo's 30 days of history with a few multi-row inserts.

## API

The dispatcher endpoints take the key in an `X-Dispatcher-Key` header, the rider endpoints a session token in `X-Rider-Token`, and the tracking endpoints the order's token in the path. Errors are JSON: `{ "error": "code" }`.

| Who | Endpoints |
| --- | --- |
| Anyone | `GET /api/health`, `GET /api/config`, `POST /api/shops` (create a shop, rate limited) |
| Dispatcher | `GET /api/board`, `GET/PATCH /api/shop`, `POST /api/shop/rotate-key`, riders (`GET/POST /api/riders`, `PATCH /api/riders/:id`, PIN rotation, `GET /api/riders/:id/trail`), orders (`GET/POST /api/orders`, `PATCH /api/orders/:id`, `POST .../assign`, `.../status`, `.../duplicate`, `.../messages`, `POST /api/orders/auto-assign`), `GET /api/analytics`, `GET /api/analytics/orders.csv`, `POST /api/push/shop` |
| Rider | `POST /api/rider/login`, `/logout`, `GET /api/rider/me`, `POST /api/rider/shift`, `/location`, `/orders/:id/status`, `/orders/:id/deliver`, `/orders/:id/messages` |
| Customer | `GET /api/track/:token`, `POST /api/track/:token/messages`, `/rating`, `/push`, `GET /api/track/:token/photo` |

Live updates use Socket.IO: `dispatch:join`, `rider:join` and `track:join` put a client in its room, and riders send `rider:location` and `rider:status` over the same connection.

## Tests

```bash
npm test                                                                  # SQLite only
PG_TEST_URL=postgres://postgres:postgres@127.0.0.1:5432/postgres npm test  # SQLite and PostgreSQL
```

`npm test` runs 93 tests in 18 files (90 pass, and the 3 PostgreSQL-only tests are skipped), using `node:test` with an in-memory SQLite store, a hand-driven clock, a fake `web-push` and a mocked `fetch`. Nothing touches the network.

With `PG_TEST_URL` set, the store, API and socket tests run once per engine: 144 tests, all passing. Each PostgreSQL store in a run gets its own freshly created, randomly named database (`droptrack_test_...`) on that server, dropped again when the test closes it; the URL only needs a user allowed to create databases. To get a server locally:

```bash
docker run --rm -e POSTGRES_PASSWORD=postgres -p 5432:5432 postgres:16
```

CI runs both engines against a `postgres:16` service.

- `flow.test.js` and `auth.test.js` cover the status flow and who may make each move, the timeline, failed deliveries, manual assignment limits, dispatcher keys, isolation between shops, rider PINs and sessions, login rate limits and PIN rotation.
- `queue.test.js` covers the rider's offline outbox: replay in order, stopping on a network failure, dropping changes the server refuses for good, and surviving a reload.
- `plan.test.js` and `batching.test.js` cover plan order, auto-assign choosing the cheapest rider and forming batches, the batch limit, nearest neighbour, 2-opt and urgent orders first.
- `eta.test.js`, `location.test.js` and `tracking.test.js` cover the rolling speed, ETAs and lateness, fix validation, geofence arrival with noisy accuracy, and replanning as riders move.
- `handoff.test.js` covers the code check, the attempt limit and lock, and the dispatcher override.
- `customer.test.js` covers the public view (first name only, position only while the parcel is on board), chat rate limits, ratings and link expiry.
- `sockets.test.js` runs real Socket.IO clients: room joins with the same credentials as the API, location fan-out only while the parcel is on board, chat, and key rotation kicking boards out.
- `routing.test.js` covers A\* on the demo graph, the straight-line estimate and the OSRM router with a mocked `fetch` (parsing, caching, timeout and fallback).
- `push.test.js`, `analytics.test.js`, `store.test.js` and `demo.test.js` cover push subscriptions and expired ones, analytics and CSV export, the store interface, and the demo seed and its locked credentials.
- `concurrency.test.js` fires 20 requests at once: order numbers, auto-assign runs, manual assignments against the batch limit, reassignments, status changes, wrong handoff codes, ratings and overlapping trail batches must not collide.
- `postgres.test.js` covers SSL settings, migrations running twice and from several processes at once, and that PostgreSQL returns the same JavaScript types as SQLite.

## Deploy

The repo includes a `render.yaml` blueprint for Render's free web service, which supports WebSockets. It builds with `npm ci --include=dev && npm run build`, starts with `npm start` and runs the demo (`DEMO=1`). The free instance sleeps when idle and has no persistent disk, so the demo reseeds after a restart. For a real shop, set `DEMO` to `0` and either paste a PostgreSQL connection string into `DATABASE_URL` in Render's dashboard (the blueprint asks for it and never stores it; see [Storage](#storage)) or attach a disk and point `DATABASE_FILE` at it, and set `VAPID_PUBLIC_KEY` and `VAPID_PRIVATE_KEY` (generate them once with `npx web-push generate-vapid-keys`) so push subscriptions survive restarts.

A `Dockerfile` is included for any container host. It builds the client in one stage and runs as a non-root user with a health check on `/api/health`:

```bash
docker build -t droptrack .
docker run -p 3000:3000 -v droptrack-data:/data droptrack            # your own shop, at /start
docker run -p 3000:3000 -v droptrack-data:/data -e DEMO=1 droptrack  # the demo
docker run -p 3000:3000 -e DATABASE_URL droptrack                      # PostgreSQL, URL taken from your shell
```

The image contains no secrets; pass `DATABASE_URL` and the VAPID keys at run time.

Run a single instance: the live rooms and the simulator live in one process. Serve it over HTTPS, since browsers only give location and push to secure pages.

## Roadmap

- **More than one instance** on PostgreSQL: a Socket.IO adapter and shared rate limits ([notes](server/store/README.md)).
- **A native rider app** (React Native) for reliable background location and a better camera flow.
- **SMS and WhatsApp** for sending the tracking link and the code to customers who won't open a browser link.
- Delivery zones and fees, time-slot booking, and a public order form for the shop's own website.

## License

[MIT](LICENSE) © Ayan Baksi. Map data © OpenStreetMap contributors when real-mode tiles are used.

Repository: [github.com/ayanbaksi/droptrack](https://github.com/ayanbaksi/droptrack)
