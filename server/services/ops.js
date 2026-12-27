// What a dispatcher needs beyond "where is everyone": which open orders are about to miss
// their promise and what would fix it (radar), what happened on an earlier day (replay), and
// how many riders tomorrow needs (shift plan).
import { ACTIVE } from '../../shared/status.js';
import { dayKey } from '../../shared/format.js';
import { lateChance, riskLevel } from '../../shared/risk.js';
import { chooseRider } from '../domain/plan.js';

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

/** Hour and weekday of an instant in a time zone, plus the local date. */
export function localParts(ms, tz) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: tz, weekday: 'short', hour: 'numeric', minute: 'numeric', hourCycle: 'h23' }).formatToParts(ms).map((x) => [x.type, x.value]));
  return { hour: Number(p.hour), minute: Number(p.minute), weekday: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(p.weekday), day: dayKey(ms, tz) };
}

// ---------------------------------------------------------------- radar

/**
 * Every open order with its chance of being late, most at risk first. An order that is not
 * collected yet and looks risky also gets a `rescue`: the rider who would bring it soonest,
 * if that beats the current plan by at least a minute and makes nobody else late.
 */
export function radar({ shop, orders, riders, dist, now }) {
  const ordersByRider = new Map(riders.map((r) => [r.id, orders.filter((o) => o.riderId === r.id && ACTIVE.has(o.status))]));
  const pick = (order, among) => chooseRider({ order, riders: among, ordersByRider, shop, dist, now, batchSize: shop.batchSize, handlingSec: shop.handlingSec }).ranking.filter((x) => !x.skipped);
  const out = [];
  for (const o of orders) {
    let etaAt = o.etaAt;
    let guess = false;
    if (!etaAt && o.status === 'new') {
      etaAt = pick(o, riders)[0]?.etaAt ?? null;
      guess = true;
    }
    if (!etaAt || o.status === 'arrived') continue;
    const chance = lateChance({ etaAt, promisedAt: o.promisedAt, now });
    const item = { id: o.id, number: o.number, customerName: o.customerName, status: o.status, riderId: o.riderId, etaAt, promisedAt: o.promisedAt, chance, level: riskLevel(chance), guess, rescue: null };
    if (o.status === 'assigned' && item.level !== 'ok') {
      const best = pick(o, riders.filter((r) => r.id !== o.riderId))
        .filter((x) => !x.penaltySec && x.etaAt < etaAt - MIN)
        .sort((a, b) => a.etaAt - b.etaAt)[0];
      if (best) item.rescue = { riderId: best.riderId, name: best.name, etaAt: best.etaAt, savesMin: Math.round((etaAt - best.etaAt) / MIN), chance: lateChance({ etaAt: best.etaAt, promisedAt: o.promisedAt, now }) };
    }
    out.push(item);
  }
  return out.sort((a, b) => b.chance - a.chance);
}

// ---------------------------------------------------------------- replay

/**
 * Rebuilds one day from its delivery records. Between two recorded moments (collected here,
 * handed over there) a rider is drawn along the road route at a steady pace; those stretches
 * are an estimate, the ends of them are what was recorded.
 */
export async function replayDay({ shop, riders, orders, day, route }) {
  const tz = shop.timezone;
  const mine = orders.filter((o) => dayKey(o.createdAt, tz) === day);
  const legs = [];
  const home = { lat: shop.lat, lng: shop.lng };
  const add = async (riderId, a, b, t0, t1, loaded) => {
    if (t1 <= t0) return;
    const r = await route([a, b]).catch(() => null);
    legs.push({ riderId, from: Math.round(t0), to: Math.round(t1), loaded, points: (r?.points ?? [a, b]).map((p) => (Array.isArray(p) ? p : [p.lat, p.lng])) });
  };
  for (const r of riders) {
    const trips = mine.filter((o) => o.riderId === r.id && o.pickedUpAt && (o.status === 'delivered' || o.status === 'failed') && o.closedAt).sort((a, b) => a.closedAt - b.closedAt);
    let at = home;
    let free = null; // when the rider finished their last drop
    for (const [i, o] of trips.entries()) {
      const fromShop = free === null || o.pickedUpAt > free;
      if (fromShop) {
        await add(r.id, home, o, o.pickedUpAt, o.closedAt, true);
      } else await add(r.id, at, o, free, o.closedAt, true);
      at = { lat: o.lat, lng: o.lng };
      free = o.closedAt;
      const next = trips[i + 1];
      if (!next || next.pickedUpAt > free) {
        const r2 = await route([at, home]).catch(() => null);
        const ride = ((r2?.distanceM ?? 2000) / 5.5) * 1000;
        await add(r.id, at, home, free, Math.min(free + ride, next?.pickedUpAt ?? Infinity), false);
      }
    }
  }
  const view = mine
    .map((o) => ({ id: o.id, number: o.number, customerName: o.customerName, lat: o.lat, lng: o.lng, riderId: o.riderId, createdAt: o.createdAt, promisedAt: o.promisedAt, pickedUpAt: o.pickedUpAt, closedAt: o.closedAt, status: o.status, late: Boolean(o.deliveredLate), reason: o.failReason ?? o.cancelReason ?? null }))
    .sort((a, b) => a.createdAt - b.createdAt);
  const times = [...view.map((o) => o.createdAt), ...view.map((o) => o.closedAt ?? o.createdAt), ...legs.map((l) => l.to)];
  return { day, from: times.length ? Math.min(...times) : null, to: times.length ? Math.max(...times) : null, legs, orders: view, riders: riders.map((r) => ({ id: r.id, name: r.name, vehicle: r.vehicle, colorIndex: r.colorIndex })) };
}

/** Local dates in the window that have at least one finished order, newest first. */
export function replayDays(orders, tz) {
  const n = new Map();
  for (const o of orders) if (o.closedAt) n.set(dayKey(o.createdAt, tz), (n.get(dayKey(o.createdAt, tz)) ?? 0) + 1);
  return [...n].map(([day, count]) => ({ day, count })).sort((a, b) => (a.day < b.day ? 1 : -1));
}

// ---------------------------------------------------------------- shift plan

/**
 * Orders to expect in each hour of the coming days, and the riders that takes. Same-weekday
 * history counts six times as much as other days of the same kind (weekday or weekend).
 */
export function shiftPlan({ shop, orders, now, days = 7, targetLoad = 0.75 }) {
  const tz = shop.timezone;
  const today = dayKey(now, tz);
  const perDay = new Map();
  let busyMin = 0;
  let trips = 0;
  for (const o of orders) {
    if (o.status === 'cancelled') continue;
    const p = localParts(o.createdAt, tz);
    if (p.day === today) continue; // today is not over
    if (!perDay.has(p.day)) perDay.set(p.day, { weekday: p.weekday, hours: Array(24).fill(0) });
    perDay.get(p.day).hours[p.hour]++;
    if (o.status === 'delivered' && o.pickedUpAt) {
      // Out and back: the ride to the door took this long, the way home about as long.
      busyMin += Math.min(90, ((o.deliveredAt - o.pickedUpAt) / MIN) * 2);
      trips++;
    }
  }
  const history = [...perDay.values()];
  // Riders carry several parcels per trip, so one parcel costs less than a full round trip.
  const minPerOrder = trips ? Math.max(6, busyMin / trips / Math.min(2, shop.batchSize)) : 20;
  const weekend = (w) => w === 0 || w === 6;
  const out = [];
  for (let d = 1; d <= days; d++) {
    const at = localParts(now + d * DAY, tz);
    let weight = 0;
    const sum = Array(24).fill(0);
    for (const h of history) {
      const w = h.weekday === at.weekday ? 6 : weekend(h.weekday) === weekend(at.weekday) ? 1 : 0;
      weight += w;
      h.hours.forEach((n, i) => (sum[i] += n * w));
    }
    const hours = sum.map((n, hour) => {
      const expected = weight ? n / weight : 0;
      return { hour, orders: Math.round(expected * 10) / 10, riders: expected < 0.2 ? 0 : Math.max(1, Math.ceil((expected * minPerOrder) / (60 * targetLoad))) };
    });
    out.push({ day: at.day, weekday: at.weekday, orders: Math.round(sum.reduce((a, b) => a + b, 0) / (weight || 1)), hours, riderHours: hours.reduce((a, h) => a + h.riders, 0) });
  }
  return { basedOnDays: history.length, minPerOrder: Math.round(minPerOrder * 10) / 10, days: out };
}
