// Geofences. Browser GPS is noisy, so a fix counts as inside when its accuracy circle
// (capped, so a 500 m fix can't "arrive" from across town) reaches the target radius.
import { haversine } from '../../shared/geo.js';

export const ARRIVE_RADIUS_M = 50;
export const SHOP_RADIUS_M = 80;
export const NEARBY_RADIUS_M = 400;

export function inside(fix, target, radiusM = ARRIVE_RADIUS_M, maxAccuracyCredit = 25) {
  const credit = Math.min(fix.accuracy ?? 0, maxAccuracyCredit);
  return haversine(fix, target) - credit <= radiusM;
}

/** Leaving uses a wider ring than arriving, so a rider idling at the edge doesn't flap. */
export function outside(fix, target, radiusM = ARRIVE_RADIUS_M, hysteresis = 1.6) {
  return haversine(fix, target) > radiusM * hysteresis;
}
