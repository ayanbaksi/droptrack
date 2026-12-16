// ETAs. A rider's remaining work is a fixed sequence of stops (see plan.js); the ETA of each
// stop is the road distance to it along that sequence divided by the rider's rolling average
// speed, plus a handling allowance for every stop made before it. It is recomputed on every
// accepted location fix.
export const DEFAULT_SPEED_MPS = 5.5; // ~20 km/h: a scooter in town traffic, stops included
export const MIN_SPEED_MPS = 2.5;
export const MAX_SPEED_MPS = 14;
export const SPEED_ALPHA = 0.25;

/**
 * Rolling average speed (an exponentially weighted moving average of observed speeds).
 * Samples while dwelling at a stop, or across long gaps, are ignored so a coffee break or a
 * doorstep wait doesn't drag the average down; handling time already covers stops.
 */
export function updateSpeed(prev, { meters, seconds, dwelling = false }) {
  if (dwelling || !(seconds > 0) || seconds > 120) return prev ?? DEFAULT_SPEED_MPS;
  const v = Math.min(meters / seconds, 30);
  if (v < 0.5) return prev ?? DEFAULT_SPEED_MPS; // standing at a light
  const base = prev ?? DEFAULT_SPEED_MPS;
  return base + SPEED_ALPHA * (v - base);
}

export const effectiveSpeed = (s) => Math.min(MAX_SPEED_MPS, Math.max(MIN_SPEED_MPS, s ?? DEFAULT_SPEED_MPS));

/**
 * `stops`: the remaining stops in order, each { kind: 'pickup' | 'drop', orderIds, done? }.
 * `legs`: road distance in metres to each stop from the previous one (the first from the
 * rider's position). A stop the rider is standing at (`atStop`) has a zero leg and its
 * handling is already under way. Returns arrival times (epoch ms) per stop.
 */
export function stopArrivals({ now, stops, legs, speedMps, handlingSec, atFirstStop = false }) {
  const v = effectiveSpeed(speedMps);
  const out = [];
  let t = now;
  for (let i = 0; i < stops.length; i++) {
    if (i > 0 || !atFirstStop) t += ((legs[i] ?? 0) / v) * 1000;
    out.push(Math.round(t));
    // Time spent at this stop before moving on (handing over, or loading at the shop).
    t += handlingSec * 1000;
  }
  return out;
}

/** An order is running late once its ETA passes the promised time (no grace, by design). */
export const isLate = (etaAt, promisedAt) => etaAt != null && promisedAt != null && etaAt > promisedAt;
