// Seeds the demo town: Sunrise Bakery, four riders with fixed PINs, 30 days of delivery
// history (orders, timelines, ratings, distance per rider per day) and a few deliveries from
// earlier today. Everything is fictional and generated from a seed.
import { demoTown, addressPoint } from '../../shared/demotown.js';
import { mulberry32 } from '../../shared/rng.js';
import { dayKey } from '../../shared/format.js';
import { newHandoffCode, newId, newTrackToken } from '../domain/secrets.js';
import { RIDERS, FIRST, LAST, BASKETS, NOTES, RATING_COMMENTS, FAIL_REASONS } from './data.js';

export const DEMO_SHOP_CODE = 'BAKERY';
export const DEMO_DISPATCHER_KEY = 'demo-dispatch-key';
const MIN = 60_000;
const DAY = 86400_000;

export function customerName(rng) {
  return `${rng.pick(FIRST)} ${rng.pick(LAST)}`;
}

/** Start of the local day (in `tz`) containing `ms`. */
export function localMidnight(ms, tz) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: 'numeric', minute: 'numeric', second: 'numeric', hourCycle: 'h23' }).formatToParts(ms).map((x) => [x.type, Number(x.value)]));
  return ms - ((p.hour * 60 + p.minute) * 60 + p.second) * 1000 - (ms % 1000);
}

export async function seedDemo(ctx, { seed = 11 } = {}) {
  const { store, clock, accounts, routers } = ctx;
  const existing = await store.getShopByCode(DEMO_SHOP_CODE);
  if (existing) return { shop: existing, seeded: false };
  const town = demoTown();
  const rng = mulberry32(seed);
  const now = clock.now();

  const { shop } = await accounts.createShop(
    { name: town.shop.name, address: town.shop.address, lat: town.shop.lat, lng: town.shop.lng, handlingSec: 45, batchSize: 3, linkExpiryMin: 120, autoAssign: true, timezone: 'Asia/Kolkata' },
    { code: DEMO_SHOP_CODE, dispatcherKey: DEMO_DISPATCHER_KEY, mapMode: 'demo', isDemo: true },
  );
  const riders = [];
  for (const r of RIDERS) riders.push((await accounts.createRider(shop, r, { pin: r.pin, simulated: true })).rider);
  for (const [i, r] of riders.entries()) await store.updateRider(r.id, { createdAt: now - 40 * DAY + i * 1000 });

  // ---- 30 days of history, plus earlier today. Built in memory and written in bulk (a few
  // statements instead of thousands of round trips, which matters on a hosted database).
  const history = [];
  const events = [];
  const distances = [];
  const tz = shop.timezone;
  const dist = routers.demo.estimate;
  for (let d = 30; d >= 0; d--) {
    const base = localMidnight(now - d * DAY, tz);
    const weekday = new Date(base + 12 * 3600_000).getUTCDay();
    const weekend = weekday === 0 || weekday === 6;
    const count = Math.round((weekend ? 86 : 62) + rng.range(-8, 9) + (30 - d) * 0.5);
    const perRiderKm = new Map();
    // Orders between 08:00 and 21:30 local, busier around lunch and evening.
    const hours = Array.from({ length: count }, () => (rng.chance(0.35) ? rng.range(12, 14.5) : rng.chance(0.5) ? rng.range(17.5, 21) : rng.range(8, 21.5))).sort((a, b) => a - b);
    const busyUntil = new Map(); // so each order goes to the rider who is free first
    for (const hour of hours) {
      const createdAt = Math.round(base + hour * 3600_000);
      if (createdAt > now - 25 * MIN) continue;
      const drop = addressPoint(town, rng);
      const [items, price] = rng.pick(BASKETS);
      const rider = riders.slice(0, d % 9 === 4 ? 3 : 4).sort((a, b) => (busyUntil.get(a.id) ?? 0) - (busyUntil.get(b.id) ?? 0))[0];
      const meters = dist(shop, drop);
      const ride = meters / (rng.range(4.6, 6.4) * 60); // minutes
      const wait = rng.range(3, 16) + (rng.chance(0.15) ? rng.range(8, 20) : 0);
      const total = Math.round(wait + 3 + ride + rng.range(1, 3));
      const promise = Math.round((Math.ceil((ride + 22) / 5) * 5));
      const roll = rng();
      const status = roll < 0.022 ? 'failed' : roll < 0.04 ? 'cancelled' : 'delivered';
      const deliveredAt = createdAt + total * MIN;
      if (status !== 'cancelled') busyUntil.set(rider.id, deliveredAt);
      const order = {
        id: newId('ord'),
        shopId: shop.id,
        number: null, // numbered in bulk below, in creation order
        customerName: customerName(rng),
        address: `${drop.address}, Demo town`,
        lat: drop.lat,
        lng: drop.lng,
        items,
        notes: rng.pick(NOTES),
        payment: rng.chance(0.45) ? 'cod' : 'prepaid',
        codAmount: 0,
        priority: rng.chance(0.12) ? 'urgent' : 'normal',
        promisedAt: createdAt + promise * MIN,
        status,
        riderId: status === 'cancelled' ? null : rider.id,
        trackToken: newTrackToken(),
        handoffCode: newHandoffCode(),
        createdAt,
        assignedAt: createdAt + Math.round(wait * 0.4 * MIN),
        pickedUpAt: status === 'cancelled' ? null : createdAt + Math.round(wait * MIN),
        updatedAt: deliveredAt,
      };
      order.codAmount = order.payment === 'cod' ? price * 100 : 0;
      if (status === 'delivered') {
        Object.assign(order, { deliveredAt, closedAt: deliveredAt, deliveredLate: deliveredAt > order.promisedAt, distanceM: Math.round(meters), hasPhoto: false });
        if (rng.chance(0.62)) {
          const late = order.deliveredLate;
          const stars = late ? rng.pick([3, 4, 4, 5, 2]) : rng.pick([5, 5, 5, 4, 4, 5, 3]);
          Object.assign(order, { rating: stars, ratingComment: rng.pick(RATING_COMMENTS), ratedAt: deliveredAt + rng.range(5, 90) * MIN });
        }
        perRiderKm.set(rider.id, (perRiderKm.get(rider.id) ?? 0) + meters * rng.range(1.7, 2.1));
      } else if (status === 'failed') {
        Object.assign(order, { closedAt: deliveredAt, failReason: rng.pick(FAIL_REASONS) });
        perRiderKm.set(rider.id, (perRiderKm.get(rider.id) ?? 0) + meters * 2);
      } else Object.assign(order, { closedAt: createdAt + rng.range(2, 9) * MIN, cancelReason: 'Customer cancelled on the phone', assignedAt: null });
      history.push(order);
      const steps = [['new', createdAt, 'dispatcher']];
      if (order.riderId) steps.push(['assigned', order.assignedAt, 'system']);
      if (order.pickedUpAt) steps.push(['picked_up', order.pickedUpAt, 'rider'], ['on_the_way', order.pickedUpAt + 2 * MIN, 'system']);
      if (status === 'delivered') steps.push(['arrived', deliveredAt - 2 * MIN, 'system'], ['delivered', deliveredAt, 'rider']);
      if (status === 'failed') steps.push(['arrived', deliveredAt - 6 * MIN, 'system'], ['failed', deliveredAt, 'rider']);
      if (status === 'cancelled') steps.push(['cancelled', order.closedAt, 'dispatcher']);
      for (const [st, at, actor] of steps) events.push({ orderId: order.id, type: 'status', status: st, actor, note: st === 'failed' ? order.failReason : st === 'cancelled' ? order.cancelReason : null, at });
      if (order.rating) events.push({ orderId: order.id, type: 'rating', actor: 'customer', note: `${order.rating}/5${order.ratingComment ? `: ${order.ratingComment}` : ''}`, at: order.ratedAt });
    }
    for (const [riderId, m] of perRiderKm) distances.push({ riderId, day: dayKey(base + 12 * 3600_000, tz), meters: Math.round(m) });
  }
  const first = await store.nextOrderNumber(shop.id, history.length);
  history.forEach((o, i) => (o.number = first + i));
  await store.createOrders(history);
  await store.addEvents(events);
  await store.addRiderDistances(distances);
  return { shop, riders, seeded: true };
}
