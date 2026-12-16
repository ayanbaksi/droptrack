// Live location: validate fixes, keep a trail, update the rider's rolling speed, apply
// geofences (auto "on the way" when leaving the shop, auto "arrived" at the door), recompute
// ETAs and lateness, and announce the update so the socket layer can fan it out.
//
// Privacy: a fix is only accepted while the rider is on shift *and* has an active order.
// Otherwise it is refused, not stored, and the rider app is told to stop sharing.
import { ACTIVE, ON_BOARD } from '../../shared/status.js';
import { bearing, haversine } from '../../shared/geo.js';
import { dayKey } from '../../shared/format.js';
import { filterFixes } from '../domain/location.js';
import { updateSpeed, stopArrivals, isLate } from '../domain/eta.js';
import { inside, outside, ARRIVE_RADIUS_M, SHOP_RADIUS_M, NEARBY_RADIUS_M } from '../domain/geofence.js';
import { buildPlan } from '../domain/plan.js';
import { round5 } from './views.js';
import { notFound } from './errors.js';

const NEARBY_SEC = 180;

export function createTracking(ctx) {
  const { store, clock, bus } = ctx;
  const chains = new Map();
  const live = new Map(); // riderId -> { plan, route, firstLeg, at }

  // One update at a time per rider, so fixes are applied in order.
  const serial = (id, fn) => {
    const run = (chains.get(id) ?? Promise.resolve()).then(fn, fn);
    chains.set(id, run.catch(() => {}));
    return run;
  };

  async function ingest(riderId, points) {
    return serial(riderId, async () => {
      const rider = await store.getRider(riderId);
      if (!rider || !rider.active) notFound('rider_not_found');
      const list = Array.isArray(points) ? points.slice(0, 500) : [];
      const refuse = (reason) => ({ accepted: 0, rejected: list.map((p) => ({ at: p?.at ?? null, reason })), sharing: false });
      if (rider.status === 'offline') return refuse('off_shift');
      const orders = await store.listRiderOrders(riderId, { statuses: [...ACTIVE] });
      if (!orders.length) return refuse('no_active_order');

      const now = clock.now();
      const prev = rider.lastFixAt != null && rider.lat != null ? { lat: rider.lat, lng: rider.lng, at: rider.lastFixAt, accuracy: rider.accuracy } : null;
      const { accepted, rejected } = filterFixes(list, { prev, now });
      if (!accepted.length) return { accepted: 0, rejected, sharing: true };

      const shop = await store.getShop(rider.shopId);
      await store.addTrail(riderId, accepted);
      let speed = rider.speedMps;
      let moved = 0;
      let last = prev;
      let heading = rider.heading;
      const target = orders.find((o) => o.status === 'on_the_way' || o.status === 'arrived') ?? shop;
      for (const fix of accepted) {
        if (last) {
          const d = haversine(last, fix);
          // Ignore jitter smaller than the fix's own accuracy (a parked phone "walks" otherwise).
          const meaningful = d > Math.min(30, Math.max(5, fix.accuracy ?? 10));
          if (meaningful) {
            moved += d;
            heading = fix.heading ?? bearing(last, fix);
          }
          const dwelling = inside(fix, shop, SHOP_RADIUS_M) || inside(fix, target, ARRIVE_RADIUS_M * 1.5);
          speed = updateSpeed(speed, { meters: meaningful ? d : 0, seconds: (fix.at - last.at) / 1000, dwelling });
        }
        last = fix;
      }
      if (moved > 0) await store.addRiderDistance(riderId, dayKey(now, shop.timezone), moved);
      const fix = accepted.at(-1);
      await store.updateRider(riderId, { lat: fix.lat, lng: fix.lng, accuracy: fix.accuracy, heading: heading ?? null, lastFixAt: fix.at, speedMps: speed });

      await applyGeofences(riderId, fix);
      await recompute(riderId);
      bus.emit('location', riderId);
      return { accepted: accepted.length, rejected, sharing: true };
    });
  }

  /** Auto statuses from position: arrived at the door, and on the way once the rider leaves the shop. */
  async function applyGeofences(riderId, fix) {
    const orders = await store.listRiderOrders(riderId, { statuses: [...ACTIVE] });
    for (const o of orders) {
      if (o.status === 'on_the_way' && inside(fix, o, ARRIVE_RADIUS_M)) {
        await ctx.orders.transition(o.id, 'arrived', { actor: 'system', note: 'Geofence: within 50 m', position: fix });
      }
    }
    await advance(riderId, fix);
  }

  /**
   * If the rider has parcels on board and isn't heading to any of them yet, the first in
   * sequence becomes "on the way" as soon as the rider is away from the shop.
   */
  async function advance(riderId, fix = null) {
    const rider = await store.getRider(riderId);
    if (!rider) return;
    const shop = await store.getShop(rider.shopId);
    const orders = await store.listRiderOrders(riderId, { statuses: [...ACTIVE] });
    if (orders.some((o) => o.status === 'on_the_way' || o.status === 'arrived')) return;
    const next = orders.filter((o) => o.status === 'picked_up').sort((a, b) => (a.stopSeq ?? 99) - (b.stopSeq ?? 99))[0];
    if (!next) return;
    const pos = fix ?? (rider.lat != null ? rider : null);
    if (!pos || !outside(pos, shop, SHOP_RADIUS_M)) return;
    await ctx.orders.transition(next.id, 'on_the_way', { actor: 'system', note: fix ? 'Left the shop' : 'Next stop', replanAfter: false, position: pos });
  }

  /** Recompute a rider's plan, route and every active order's ETA. */
  async function recompute(riderId) {
    const rider = await store.getRider(riderId);
    if (!rider) return null;
    const shop = await store.getShop(rider.shopId);
    const orders = await store.listRiderOrders(riderId, { statuses: [...ACTIVE] });
    if (!orders.length) {
      live.delete(riderId);
      return null;
    }
    const router = ctx.routers.forShop(shop);
    const stops = buildPlan({ shop, orders, dist: router.estimate });
    const position = rider.lat != null ? { lat: rider.lat, lng: rider.lng } : { lat: shop.lat, lng: shop.lng };
    const route = await router.route([position, ...stops]);
    const now = clock.now();
    const atFirstStop = stops[0] && (stops[0].kind === 'pickup' ? inside(position, shop, SHOP_RADIUS_M) : orders.find((o) => o.id === stops[0].orderId)?.status === 'arrived');
    const arrivals = stopArrivals({ now, stops, legs: route.legs.map((l) => l.distanceM), speedMps: rider.speedMps, handlingSec: shop.handlingSec, atFirstStop });
    const byId = new Map(orders.map((o) => [o.id, o]));
    const plan = [];
    for (let i = 0; i < stops.length; i++) {
      const s = stops[i];
      plan.push({ kind: s.kind, orderId: s.orderId ?? null, orderIds: s.orderIds, number: s.orderId ? byId.get(s.orderId).number : null, lat: s.lat, lng: s.lng, etaAt: arrivals[i], status: s.orderId ? byId.get(s.orderId).status : null });
      if (s.kind !== 'drop') continue;
      const o = byId.get(s.orderId);
      const etaAt = o.status === 'arrived' ? now : arrivals[i];
      if (o.etaAt == null || Math.abs(o.etaAt - etaAt) > 10_000) await store.updateOrder(o.id, { etaAt });
      if (isLate(etaAt, o.promisedAt) && !o.late) await ctx.orders.markLate(o, etaAt);
      else if (!isLate(etaAt, o.promisedAt) && o.late) await store.updateOrder(o.id, { late: false });
      if (o.status === 'on_the_way' && !o.nearbyNotified && (haversine(position, o) <= NEARBY_RADIUS_M || etaAt - now <= NEARBY_SEC * 1000) && (await store.updateOrderIf(o.id, { nearbyNotified: false }, { nearbyNotified: true }))) {
        await ctx.notify.order(o.id, { kind: 'nearby', title: 'Your rider is nearby', body: `${rider.name.split(' ')[0]} is about ${Math.max(1, Math.round((etaAt - now) / 60_000))} min away. Keep your code ready.`, url: `/t/${o.trackToken}`, push: true });
      }
    }
    const pts = (route.points ?? []).map((p) => [round5(p.lat), round5(p.lng)]);
    const firstLeg = (route.legs[0]?.points ?? [position, stops[0]]).map((p) => [round5(p.lat), round5(p.lng)]);
    const state = { plan, route: pts, firstLeg, source: route.source, at: now };
    live.set(riderId, state);
    return state;
  }

  return {
    ingest,
    recompute,
    advance,
    /** Last computed plan and route for a rider (null when they have no active orders). */
    state: (riderId) => live.get(riderId) ?? null,
    /** Which orders get this rider's location: the ones on board (privacy rule). */
    async audience(riderId) {
      const orders = await store.listRiderOrders(riderId, { statuses: [...ON_BOARD] });
      return orders;
    },
    prune: (before) => store.pruneTrail(before),
  };
}
