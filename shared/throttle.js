// Decides which GPS fixes from watchPosition are worth sending: one every `intervalMs`
// while standing still or crawling, or sooner once the rider has moved `distanceM`, but
// never more often than `floorMs`. Also drops fixes too inaccurate to be useful.
import { haversine } from './geo.js';

export function createLocationThrottle({ intervalMs = 5000, distanceM = 25, floorMs = 1000, maxAccuracyM = 150 } = {}) {
  let last = null;
  return {
    /** `fix`: { lat, lng, accuracy, at }. Returns true if it should be sent (and remembers it). */
    accept(fix) {
      if (fix.accuracy != null && fix.accuracy > maxAccuracyM) return false;
      if (last) {
        const dt = fix.at - last.at;
        if (dt < floorMs) return false;
        if (dt < intervalMs && haversine(last, fix) < distanceM) return false;
      }
      last = fix;
      return true;
    },
    reset() {
      last = null;
    },
  };
}
