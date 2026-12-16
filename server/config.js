// Reads the environment once. See the README for what each variable does.
const flag = (v) => v === '1' || v === 'true';
const num = (v, fallback) => (v !== undefined && v !== '' && Number.isFinite(Number(v)) ? Number(v) : fallback);

export const OSM_TILE_URL = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';
export const OSM_ATTRIBUTION = '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors';

export function readConfig(env = process.env) {
  return {
    port: num(env.PORT, 3000),
    databaseFile: env.DATABASE_FILE || 'data/droptrack.db',
    databaseFileSet: Boolean(env.DATABASE_FILE),
    // PostgreSQL connection string; when set it replaces SQLite. Never logged.
    databaseUrl: env.DATABASE_URL || null,
    demo: flag(env.DEMO),
    demoSpeed: Math.min(20, Math.max(0.5, num(env.DEMO_SPEED, 3))),
    demoSeed: num(env.DEMO_SEED, 11),
    osrmUrl: env.OSRM_URL || null,
    roadFactor: Math.min(3, Math.max(1, num(env.ROAD_FACTOR, 1.3))),
    tileUrl: env.TILE_URL || null,
    tileAttribution: env.TILE_ATTRIBUTION || null,
    vapidPublicKey: env.VAPID_PUBLIC_KEY || undefined,
    vapidPrivateKey: env.VAPID_PRIVATE_KEY || undefined,
    vapidSubject: env.VAPID_SUBJECT || 'mailto:droptrack@example.com',
    trustProxy: flag(env.TRUST_PROXY),
    trailDays: Math.max(1, num(env.TRAIL_DAYS, 7)),
  };
}
