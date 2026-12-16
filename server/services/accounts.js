// Shops, dispatcher keys, riders, PINs and rider sessions. Secrets are only ever stored
// hashed: dispatcher keys and rider session tokens as SHA-256, PINs as an HMAC under a
// server-side pepper (see domain/secrets.js). Each is shown once, when created or rotated.
import { randomBytes } from 'node:crypto';
import { isPoint } from '../../shared/geo.js';
import { ACTIVE } from '../../shared/status.js';
import { createRateLimiter } from '../domain/ratelimit.js';
import { newDispatcherKey, newId, newPin, newRiderToken, newShopCode, pinHash, sha256 } from '../domain/secrets.js';
import { fail, notFound } from './errors.js';

const VEHICLES = ['scooter', 'bike', 'cycle', 'walk'];
const validTz = (tz) => {
  try {
    new Intl.DateTimeFormat('en', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
};

export function createAccounts(ctx, { loginLimit = { windowMs: 10 * 60_000, max: 8 } } = {}) {
  const { store, clock, bus } = ctx;
  const logins = createRateLimiter({ ...loginLimit, now: clock.now });
  let pepper = null;
  const getPepper = async () => {
    if (pepper) return pepper;
    pepper = await store.getSetting('pin_pepper');
    if (!pepper) {
      pepper = randomBytes(32).toString('hex');
      await store.setSetting('pin_pepper', pepper);
    }
    return pepper;
  };

  function settingsPatch(input, { creating = false } = {}) {
    const out = {};
    if (input.name !== undefined || creating) {
      const name = String(input.name ?? '').trim();
      if (!name || name.length > 60) fail(400, 'invalid_field', { field: 'name' });
      out.name = name;
    }
    if (input.address !== undefined) out.address = String(input.address).trim().slice(0, 200);
    if (input.lat !== undefined || input.lng !== undefined || creating) {
      const p = { lat: Number(input.lat), lng: Number(input.lng) };
      if (!isPoint(p)) fail(400, 'invalid_field', { field: 'location' });
      Object.assign(out, p);
    }
    const intIn = (field, lo, hi) => {
      if (input[field] === undefined) return;
      const v = Math.round(Number(input[field]));
      if (!Number.isFinite(v) || v < lo || v > hi) fail(400, 'invalid_field', { field });
      out[field] = v;
    };
    intIn('handlingSec', 30, 900);
    intIn('batchSize', 1, 8);
    intIn('linkExpiryMin', 15, 1440);
    if (input.autoAssign !== undefined) out.autoAssign = Boolean(input.autoAssign);
    if (input.timezone !== undefined) {
      if (!validTz(input.timezone)) fail(400, 'invalid_field', { field: 'timezone' });
      out.timezone = input.timezone;
    }
    return out;
  }

  async function uniqueCode() {
    for (let i = 0; i < 20; i++) {
      const code = newShopCode();
      if (!(await store.getShopByCode(code))) return code;
    }
    fail(500, 'no_code');
  }

  async function newRiderPin(shopId) {
    const pep = await getPepper();
    for (let i = 0; i < 50; i++) {
      const pin = newPin();
      if (!(await store.getRiderByPinHash(shopId, pinHash(pep, shopId, pin)))) return pin;
    }
    fail(500, 'no_pin');
  }

  const api = {
    async createShop(input, { code, dispatcherKey, mapMode = 'real', isDemo = false } = {}) {
      const fields = settingsPatch(input, { creating: true });
      const key = dispatcherKey ?? newDispatcherKey();
      const shop = await store.createShop({
        id: newId('shp'),
        code: code ?? (await uniqueCode()),
        address: '',
        handlingSec: 120,
        batchSize: 3,
        linkExpiryMin: 120,
        autoAssign: false,
        timezone: 'Asia/Kolkata',
        ...fields,
        dispatcherKeyHash: sha256(key),
        mapMode,
        isDemo,
        createdAt: clock.now(),
      });
      return { shop, dispatcherKey: key };
    },
    async authDispatcher(key) {
      if (typeof key !== 'string' || key.length < 8 || key.length > 100) return null;
      return store.getShopByKeyHash(sha256(key));
    },
    async rotateDispatcherKey(shop) {
      const key = newDispatcherKey();
      await store.updateShop(shop.id, { dispatcherKeyHash: sha256(key), keyRotatedAt: clock.now() });
      bus.emit('shop:key-rotated', shop.id);
      return key;
    },
    async updateSettings(shop, input) {
      const patch = settingsPatch(input);
      const updated = await store.updateShop(shop.id, patch);
      bus.emit('shop', updated);
      return updated;
    },

    async createRider(shop, input, { pin, simulated = false } = {}) {
      const name = String(input.name ?? '').trim();
      if (!name || name.length > 40) fail(400, 'invalid_field', { field: 'name' });
      const vehicle = input.vehicle ?? 'scooter';
      if (!VEHICLES.includes(vehicle)) fail(400, 'invalid_field', { field: 'vehicle' });
      const used = new Set((await store.listRiders(shop.id, { includeInactive: true })).map((r) => r.colorIndex));
      let colorIndex = 0;
      while (used.has(colorIndex) && colorIndex < 7) colorIndex++;
      const thePin = pin ?? (await newRiderPin(shop.id));
      if (!/^\d{4,8}$/.test(thePin)) fail(400, 'invalid_field', { field: 'pin' });
      const hash = pinHash(await getPepper(), shop.id, thePin);
      if (await store.getRiderByPinHash(shop.id, hash)) fail(409, 'pin_taken');
      const rider = await store.createRider({ id: newId('rdr'), shopId: shop.id, name, vehicle, colorIndex, pinHash: hash, status: 'offline', active: true, simulated, createdAt: clock.now() });
      bus.emit('rider', rider);
      return { rider, pin: thePin };
    },
    async getRiderForShop(shop, id) {
      const r = await store.getRider(id);
      if (!r || r.shopId !== shop.id) notFound('rider_not_found');
      return r;
    },
    async updateRider(shop, id, input) {
      const r = await api.getRiderForShop(shop, id);
      const patch = {};
      if (input.name !== undefined) {
        const name = String(input.name).trim();
        if (!name || name.length > 40) fail(400, 'invalid_field', { field: 'name' });
        patch.name = name;
      }
      if (input.vehicle !== undefined) {
        if (!VEHICLES.includes(input.vehicle)) fail(400, 'invalid_field', { field: 'vehicle' });
        patch.vehicle = input.vehicle;
      }
      if (input.active === false) {
        const busy = await store.listRiderOrders(r.id, { statuses: [...ACTIVE] });
        if (busy.length) fail(409, 'rider_has_orders');
        Object.assign(patch, { active: false, status: 'offline', lat: null, lng: null });
        await store.deleteRiderSessions(r.id);
      }
      const updated = await store.updateRider(r.id, patch);
      bus.emit('rider', updated);
      return updated;
    },
    async rotatePin(shop, riderId) {
      const r = await api.getRiderForShop(shop, riderId);
      const pin = await newRiderPin(shop.id);
      await store.updateRider(r.id, { pinHash: pinHash(await getPepper(), shop.id, pin) });
      await store.deleteRiderSessions(r.id);
      bus.emit('rider:signed-out', r.id);
      return pin;
    },
    async rotateAllPins(shop) {
      const out = [];
      for (const r of await store.listRiders(shop.id)) out.push({ riderId: r.id, name: r.name, pin: await api.rotatePin(shop, r.id) });
      await store.updateShop(shop.id, { pinsRotatedAt: clock.now() });
      return out;
    },

    /** Shop code + PIN. Rate limited per shop code and client address. */
    async riderLogin(shopCode, pin, ip = '') {
      const code = String(shopCode ?? '').trim().toUpperCase();
      const lim = logins.hit(`${code}|${ip}`);
      if (!lim.ok) fail(429, 'too_many_attempts', { retryAfterMs: lim.resetAt - clock.now() });
      const shop = await store.getShopByCode(code);
      if (!shop || !/^\d{4,8}$/.test(String(pin ?? ''))) fail(401, 'invalid_login');
      const rider = await store.getRiderByPinHash(shop.id, pinHash(await getPepper(), shop.id, String(pin)));
      if (!rider) fail(401, 'invalid_login');
      logins.reset(`${code}|${ip}`);
      const token = newRiderToken();
      await store.createRiderSession({ tokenHash: sha256(token), riderId: rider.id, createdAt: clock.now() });
      return { token, rider, shop };
    },
    async authRider(token) {
      if (typeof token !== 'string' || !token.startsWith('rt_')) return null;
      const session = await store.getRiderSession(sha256(token));
      if (!session) return null;
      const rider = await store.getRider(session.riderId);
      if (!rider?.active) return null;
      if (clock.now() - session.lastSeenAt > 60_000) await store.touchRiderSession(session.tokenHash, clock.now());
      return { rider, shop: await store.getShop(rider.shopId) };
    },
    logout: (token) => store.deleteRiderSession(sha256(String(token))),

    async setShift(rider, online) {
      if (online) {
        if (rider.status !== 'offline') return rider;
        const updated = await store.updateRider(rider.id, { status: 'online', shiftStartedAt: clock.now() });
        bus.emit('rider', updated);
        return updated;
      }
      const busy = await store.listRiderOrders(rider.id, { statuses: [...ACTIVE] });
      if (busy.length) fail(409, 'rider_has_orders', { count: busy.length });
      const updated = await store.updateRider(rider.id, { status: 'offline', shiftStartedAt: null, lat: null, lng: null, heading: null, lastFixAt: null });
      bus.emit('rider', updated);
      return updated;
    },
  };
  return api;
}
