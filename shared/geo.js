// Small geodesy helpers shared by the server and the browser. Points are { lat, lng } in
// degrees; distances are metres. Haversine is plenty for a delivery radius of a few km.
export const EARTH_RADIUS_M = 6371_008.8;
const rad = (d) => (d * Math.PI) / 180;
const deg = (r) => (r * 180) / Math.PI;

export function isPoint(p) {
  return (
    p != null &&
    typeof p.lat === 'number' &&
    typeof p.lng === 'number' &&
    Number.isFinite(p.lat) &&
    Number.isFinite(p.lng) &&
    p.lat >= -90 &&
    p.lat <= 90 &&
    p.lng >= -180 &&
    p.lng <= 180
  );
}

/** Great-circle distance in metres. */
export function haversine(a, b) {
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Initial bearing from a to b, degrees clockwise from north (0–360). */
export function bearing(a, b) {
  const y = Math.sin(rad(b.lng - a.lng)) * Math.cos(rad(b.lat));
  const x = Math.cos(rad(a.lat)) * Math.sin(rad(b.lat)) - Math.sin(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.cos(rad(b.lng - a.lng));
  return (deg(Math.atan2(y, x)) + 360) % 360;
}

/** Point `m` metres from `p` on bearing `brg` (local flat approximation, fine under ~20 km). */
export function offset(p, m, brg) {
  const dn = m * Math.cos(rad(brg));
  const de = m * Math.sin(rad(brg));
  return { lat: p.lat + deg(dn / EARTH_RADIUS_M), lng: p.lng + deg(de / (EARTH_RADIUS_M * Math.cos(rad(p.lat)))) };
}

/** Linear interpolation between two points (t in 0..1). */
export const lerp = (a, b, t) => ({ lat: a.lat + (b.lat - a.lat) * t, lng: a.lng + (b.lng - a.lng) * t });

/** Total length of a polyline in metres. */
export function pathLength(points) {
  let d = 0;
  for (let i = 1; i < points.length; i++) d += haversine(points[i - 1], points[i]);
  return d;
}

/** The point `dist` metres along a polyline (clamped to its ends), with the bearing there. */
export function along(points, dist) {
  if (!points.length) return null;
  if (dist <= 0 || points.length === 1) return { ...points[0], heading: points.length > 1 ? bearing(points[0], points[1]) : 0, done: points.length === 1 };
  let left = dist;
  for (let i = 1; i < points.length; i++) {
    const seg = haversine(points[i - 1], points[i]);
    if (left <= seg) {
      const p = lerp(points[i - 1], points[i], seg ? left / seg : 0);
      return { ...p, heading: bearing(points[i - 1], points[i]), done: false };
    }
    left -= seg;
  }
  const n = points.length;
  return { ...points[n - 1], heading: bearing(points[n - 2], points[n - 1]), done: true };
}

/** Bounding box of points, as { minLat, maxLat, minLng, maxLng }. */
export function bounds(points) {
  const b = { minLat: Infinity, maxLat: -Infinity, minLng: Infinity, maxLng: -Infinity };
  for (const p of points) {
    b.minLat = Math.min(b.minLat, p.lat);
    b.maxLat = Math.max(b.maxLat, p.lat);
    b.minLng = Math.min(b.minLng, p.lng);
    b.maxLng = Math.max(b.maxLng, p.lng);
  }
  return b;
}
