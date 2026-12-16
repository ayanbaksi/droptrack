// Validation of incoming GPS fixes. Anything rejected here is neither stored nor fanned out.
import { haversine, isPoint } from '../../shared/geo.js';

export const LIMITS = {
  maxSpeedMps: 45, // 162 km/h: well above any city scooter, well below a GPS teleport
  maxFutureMs: 30_000, // phone clocks drift; a little future is fine
  maxAgeMs: 6 * 3600_000, // replayed offline points older than this are useless
  maxAccuracyM: 500,
};

/**
 * `fix`: { lat, lng, at, accuracy?, speed?, heading? }; `prev`: the last accepted fix.
 * Returns { ok: true } or { ok: false, reason }.
 */
export function validateFix(fix, { prev = null, now, limits = LIMITS } = {}) {
  if (!fix || !isPoint(fix) || !Number.isFinite(fix.at)) return { ok: false, reason: 'invalid' };
  if (fix.accuracy != null && (!Number.isFinite(fix.accuracy) || fix.accuracy < 0)) return { ok: false, reason: 'invalid' };
  if (fix.accuracy > limits.maxAccuracyM) return { ok: false, reason: 'inaccurate' };
  if (fix.at > now + limits.maxFutureMs) return { ok: false, reason: 'future' };
  if (fix.at < now - limits.maxAgeMs) return { ok: false, reason: 'too_old' };
  if (prev) {
    if (fix.at === prev.at) return { ok: false, reason: 'duplicate' };
    if (fix.at < prev.at) return { ok: false, reason: 'out_of_order' };
    const dt = (fix.at - prev.at) / 1000;
    // Give the two accuracy circles the benefit of the doubt before calling it a jump.
    const slack = Math.min(prev.accuracy ?? 0, 100) + Math.min(fix.accuracy ?? 0, 100);
    const d = Math.max(0, haversine(prev, fix) - slack);
    if (d / dt > limits.maxSpeedMps) return { ok: false, reason: 'impossible_speed' };
  }
  return { ok: true };
}

/** Sort a batch (offline replay can arrive shuffled), then validate each against the last accepted. */
export function filterFixes(points, { prev = null, now, limits = LIMITS } = {}) {
  const sorted = [...points].filter((p) => p && Number.isFinite(p?.at)).sort((a, b) => a.at - b.at);
  const accepted = [];
  const rejected = [];
  let last = prev;
  for (const p of sorted) {
    const fix = { lat: +p.lat, lng: +p.lng, at: +p.at, accuracy: p.accuracy == null ? null : +p.accuracy, speed: p.speed == null ? null : +p.speed, heading: p.heading == null ? null : +p.heading };
    const r = validateFix(fix, { prev: last, now, limits });
    if (r.ok) {
      accepted.push(fix);
      last = fix;
    } else rejected.push({ at: p.at, reason: r.reason });
  }
  for (const p of points) if (!p || !Number.isFinite(p?.at)) rejected.push({ at: null, reason: 'invalid' });
  return { accepted, rejected };
}
