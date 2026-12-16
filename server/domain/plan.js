// A rider's plan: the stops they still have to make, in order, and auto-assignment on top
// of it.
//
// Plan rules:
//   1. An order the rider has `arrived` at comes first (they're standing there).
//   2. Orders already on board follow, in the order fixed when they were batched (`stopSeq`),
//      so a rider's list doesn't reshuffle under their thumb mid-route.
//   3. Orders assigned but not yet collected need a pickup at the shop, then their drops,
//      ordered from the shop by nearest neighbour + 2-opt (see batching.js).
import { ON_BOARD } from '../../shared/status.js';
import { orderStops } from './batching.js';
import { effectiveSpeed, stopArrivals } from './eta.js';

const stopOf = (o) => ({ kind: 'drop', orderIds: [o.id], orderId: o.id, lat: o.lat, lng: o.lng, priority: o.priority });

export function buildPlan({ shop, orders, dist }) {
  const bySeq = (a, b) => (a.stopSeq ?? 9999) - (b.stopSeq ?? 9999) || a.createdAt - b.createdAt;
  const arrived = orders.filter((o) => o.status === 'arrived').sort(bySeq);
  const onBoard = orders.filter((o) => ON_BOARD.has(o.status) && o.status !== 'arrived').sort(bySeq);
  const pending = orders.filter((o) => o.status === 'assigned');
  const stops = [...arrived, ...onBoard].map(stopOf);
  if (pending.length) {
    stops.push({ kind: 'pickup', orderIds: pending.map((o) => o.id), lat: shop.lat, lng: shop.lng });
    stops.push(...orderStops(shop, pending.map(stopOf), dist));
  }
  return stops;
}

/** Sequence numbers to store on each order (1-based position among the rider's drops). */
export function sequenceOf(stops) {
  const seq = new Map();
  let n = 0;
  for (const s of stops) if (s.kind === 'drop') seq.set(s.orderId, ++n);
  return seq;
}

/** Estimated seconds to finish a plan from `position`, and the arrival time at each stop. */
export function timePlan({ position, stops, dist, speedMps, handlingSec, now = 0 }) {
  const legs = [];
  let prev = position;
  for (const s of stops) {
    legs.push(dist(prev, s));
    prev = s;
  }
  const arrivals = stopArrivals({ now, stops, legs, speedMps, handlingSec });
  const total = stops.length ? (arrivals.at(-1) - now) / 1000 + handlingSec : 0;
  return { legs, arrivals, seconds: total, meters: legs.reduce((a, b) => a + b, 0) };
}

/**
 * Auto-assign: pick the rider for whom taking `order` adds the least time to their plan
 * (getting to the shop, finishing what they already carry, plus the new drop). A rider
 * who is out on a batch must finish it and come back, so riders at or near the shop win,
 * and a rider about to leave with a drop in the same direction wins over an idle rider
 * across town; that is how batches form. Riders offline or at the batch limit are skipped.
 * Making another order late costs a 10-minute penalty per order.
 *
 * Returns { riderId, ranking } where ranking lists every rider with the reason or cost.
 */
export function chooseRider({ order, riders, ordersByRider, shop, dist, now = 0, batchSize = 3, handlingSec = 120 }) {
  const ranking = [];
  for (const r of riders) {
    if (!r.active) continue;
    if (r.status === 'offline') {
      ranking.push({ riderId: r.id, name: r.name, skipped: 'offline' });
      continue;
    }
    const current = ordersByRider.get(r.id) ?? [];
    if (current.length >= batchSize) {
      ranking.push({ riderId: r.id, name: r.name, skipped: 'batch_full' });
      continue;
    }
    const position = r.lat != null && r.lng != null ? { lat: r.lat, lng: r.lng } : { lat: shop.lat, lng: shop.lng };
    const speedMps = effectiveSpeed(r.speedMps);
    const before = timePlan({ position, stops: buildPlan({ shop, orders: current, dist }), dist, speedMps, handlingSec, now });
    const afterStops = buildPlan({ shop, orders: [...current, { ...order, status: 'assigned', stopSeq: null }], dist });
    const after = timePlan({ position, stops: afterStops, dist, speedMps, handlingSec, now });
    const idx = afterStops.findIndex((s) => s.orderId === order.id);
    const etaAt = after.arrivals[idx];
    let penalty = 0;
    for (const o of current) {
      const bi = buildPlan({ shop, orders: current, dist }).findIndex((s) => s.orderId === o.id);
      const ai = afterStops.findIndex((s) => s.orderId === o.id);
      const wasLate = bi >= 0 && before.arrivals[bi] > o.promisedAt;
      const nowLate = ai >= 0 && after.arrivals[ai] > o.promisedAt;
      if (nowLate && !wasLate) penalty += 600;
    }
    const added = after.seconds - before.seconds;
    ranking.push({ riderId: r.id, name: r.name, addedSec: Math.round(added), penaltySec: penalty, cost: Math.round(added + penalty), etaAt, batch: current.length });
  }
  const ok = ranking.filter((x) => !x.skipped).sort((a, b) => a.cost - b.cost || a.batch - b.batch || a.etaAt - b.etaAt || (a.riderId < b.riderId ? -1 : 1));
  return { riderId: ok[0]?.riderId ?? null, ranking: [...ok, ...ranking.filter((x) => x.skipped)] };
}
