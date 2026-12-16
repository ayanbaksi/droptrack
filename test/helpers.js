import { io as connect } from 'socket.io-client';
import { engines } from './engines.js';
import { createApp } from '../server/app.js';
import { createRouters } from '../server/routing/index.js';
import { offset } from '../shared/geo.js';

export const T0 = Date.parse('2026-12-16T09:30:00Z');
export const quiet = { warn() {}, error() {}, log() {}, info() {} };
// A shop somewhere fictional; tests use straight-line routing (×1.3) around it.
export const SHOP = { lat: 12.9, lng: 77.6 };
export const at = (m, brg) => offset(SHOP, m, brg);

export function manualClock(start = T0) {
  let t = start;
  return { now: () => t, set: (v) => (t = v), advance: (ms) => (t += ms) };
}

/** A fake web-push module that records what it was asked to send. */
export function fakeWebPush({ failWith = null } = {}) {
  const sent = [];
  return {
    sent,
    failWith,
    generateVAPIDKeys: () => ({ publicKey: 'BFakePublicKey_' + 'x'.repeat(60), privateKey: 'fake-private' }),
    setVapidDetails() {},
    async sendNotification(sub, body) {
      const fail = typeof this.failWith === 'function' ? this.failWith(sub) : this.failWith;
      if (fail) {
        const err = new Error('push failed');
        err.statusCode = fail;
        throw err;
      }
      sent.push({ endpoint: sub.endpoint, payload: JSON.parse(body) });
    },
  };
}

const generous = { windowMs: 60_000, max: 10_000 };

export { engines } from './engines.js';

/** Starts the app on a random port, on `store` or a fresh store of `engine` (SQLite by default). */
export async function startServer({ clock = manualClock(), webPush = fakeWebPush(), limits = {}, config = {}, engine = engines[0], store } = {}) {
  store ??= await engine.open();
  const created = createApp({ store, clock, webPush, logger: quiet, config: { clientDist: '/nonexistent', ...config }, routers: createRouters({ logger: quiet }), limits: { login: generous, ...limits } });
  await created.start();
  await new Promise((resolve) => created.httpServer.listen(0, resolve));
  const base = `http://localhost:${created.httpServer.address().port}`;
  const api = async (method, path, { body, key, token, headers = {} } = {}) => {
    const res = await fetch(base + path, {
      method,
      headers: { 'content-type': 'application/json', ...(key ? { 'x-dispatcher-key': key } : {}), ...(token ? { 'x-rider-token': token } : {}), ...headers },
      body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
    });
    const text = await res.text();
    let parsed = text;
    try {
      parsed = text ? JSON.parse(text) : null;
    } catch {}
    return { status: res.status, body: parsed, headers: res.headers };
  };
  const sockets = [];
  const client = () => {
    const s = connect(base, { transports: ['websocket'], forceNew: true, reconnection: false });
    sockets.push(s);
    return s;
  };

  /** A shop with riders (all on shift) and their PINs. */
  async function shopWithRiders({ riders = ['Asha Rao', 'Vikram Das'], settings = {} } = {}) {
    const res = await api('POST', '/api/shops', { body: { name: 'Test Shop', lat: SHOP.lat, lng: SHOP.lng, ...settings } });
    const key = res.body.dispatcherKey;
    const shop = res.body.shop;
    if (Object.keys(settings).length) await api('PATCH', '/api/shop', { key, body: settings });
    const out = [];
    for (const name of riders) {
      const r = await api('POST', '/api/riders', { key, body: { name } });
      const login = await api('POST', '/api/rider/login', { body: { shopCode: shop.code, pin: r.body.pin } });
      await api('POST', '/api/rider/shift', { token: login.body.token, body: { online: true } });
      out.push({ ...r.body.rider, pin: r.body.pin, token: login.body.token });
    }
    return { shop, key, riders: out };
  }
  const order = async (key, { dropAt = at(1500, 90), ...body } = {}) =>
    (await api('POST', '/api/orders', { key, body: { customerName: 'Meera Iyer', address: '14 Test Street', lat: dropAt.lat, lng: dropAt.lng, items: '2 loaves', promisedInMin: 45, ...body } })).body.order;
  const fix = (p, dt = 0, extra = {}) => ({ lat: p.lat, lng: p.lng, accuracy: 8, at: clock.now() + dt, ...extra });
  /** Send a location fix as a rider, advancing the clock first. */
  const move = async (rider, p, { advanceMs = 5000 } = {}) => {
    clock.advance(advanceMs);
    return (await api('POST', '/api/rider/location', { token: rider.token, body: { points: [fix(p)] } })).body;
  };

  const stop = async () => {
    for (const s of sockets) s.close();
    await created.close();
    await store.close();
  };
  return { ...created, store, base, api, client, clock, webPush, shopWithRiders, order, fix, move, stop };
}

export const emit = (socket, event, payload) => new Promise((resolve) => socket.emit(event, payload, resolve));

export const once = (socket, event, filter = () => true, timeoutMs = 3000) =>
  new Promise((resolve, reject) => {
    const t = setTimeout(() => {
      socket.off(event, handler);
      reject(new Error(`timed out waiting for ${event}`));
    }, timeoutMs);
    const handler = (payload) => {
      if (!filter(payload)) return;
      clearTimeout(t);
      socket.off(event, handler);
      resolve(payload);
    };
    socket.on(event, handler);
  });

/** Collects every payload of an event (for "never received" checks). */
export function collect(socket, event) {
  const got = [];
  socket.on(event, (p) => got.push(p));
  return got;
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
