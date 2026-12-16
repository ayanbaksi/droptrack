// Optional OSRM router (OSRM_URL): a self-hosted server, or a public one within its usage
// policy. Only `route` calls OSRM; `estimate` (used many times by assignment and batching)
// stays on the fallback so the server isn't hammered. Results are cached briefly by
// rounded coordinates, requests time out, and any failure falls back to the estimate.
import { createStraightRouter } from './straight.js';

export function createOsrmRouter({ url, fetch = globalThis.fetch, profile = 'driving', timeoutMs = 4000, cacheMs = 60_000, fallback = createStraightRouter(), now = () => Date.now(), logger = console }) {
  const base = url.replace(/\/+$/, '');
  const cache = new Map();
  let failures = 0;
  const key = (pts) => pts.map((p) => `${p.lng.toFixed(4)},${p.lat.toFixed(4)}`).join(';');

  async function route(waypoints) {
    if (waypoints.length < 2) return { source: 'osrm', distanceM: 0, legs: [], points: waypoints };
    const coords = key(waypoints);
    const hit = cache.get(coords);
    if (hit && hit.at > now() - cacheMs) return hit.value;
    try {
      const res = await fetch(`${base}/route/v1/${profile}/${coords}?overview=full&geometries=geojson&steps=false`, { signal: AbortSignal.timeout(timeoutMs) });
      if (!res.ok) throw new Error(`OSRM HTTP ${res.status}`);
      const body = await res.json();
      if (body.code !== 'Ok' || !body.routes?.length) throw new Error(`OSRM ${body.code ?? 'no route'}`);
      const r = body.routes[0];
      const points = r.geometry.coordinates.map(([lng, lat]) => ({ lat, lng }));
      const value = { source: 'osrm', distanceM: r.distance, durationS: r.duration, legs: r.legs.map((l) => ({ distanceM: l.distance, durationS: l.duration })), points };
      if (cache.size > 2000) cache.clear();
      cache.set(coords, { at: now(), value });
      failures = 0;
      return value;
    } catch (err) {
      if (failures++ % 20 === 0) logger.warn?.(`[osrm] ${err.message}; using ${fallback.name}`);
      return { ...(await fallback.route(waypoints)), fallback: true };
    }
  }
  return { name: 'osrm', estimate: fallback.estimate, route };
}
