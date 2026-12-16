// Formatting shared by the server (CSV, push text) and the client.
const inr = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 0 });

/** Amounts are stored in paise. */
export const fmtMoney = (paise) => inr.format(Math.round((paise ?? 0) / 100));

export function fmtDuration(seconds) {
  if (seconds == null || !Number.isFinite(seconds)) return '–';
  const s = Math.max(0, Math.round(seconds));
  if (s < 60) return `${s}s`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min`;
  return `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')} min`;
}

export const fmtKm = (m) => (m == null ? '–' : m < 1000 ? `${Math.round(m)} m` : `${(m / 1000).toFixed(m < 10_000 ? 1 : 0)} km`);

const timeFmts = new Map();
const fmt = (tz, opts) => {
  const k = tz + JSON.stringify(opts);
  if (!timeFmts.has(k)) timeFmts.set(k, new Intl.DateTimeFormat('en-IN', { timeZone: tz, ...opts }));
  return timeFmts.get(k);
};
export const fmtTime = (ms, tz = 'Asia/Kolkata') => (ms == null ? '–' : fmt(tz, { hour: 'numeric', minute: '2-digit', hour12: true }).format(ms).toLowerCase());
export const fmtDay = (ms, tz = 'Asia/Kolkata') => fmt(tz, { day: 'numeric', month: 'short' }).format(ms);
export const fmtDayTime = (ms, tz = 'Asia/Kolkata') => `${fmtDay(ms, tz)}, ${fmtTime(ms, tz)}`;

/** 'YYYY-MM-DD' of an instant in a time zone. */
export function dayKey(ms, tz = 'Asia/Kolkata') {
  const p = Object.fromEntries(fmt(tz, { year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(ms).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}`;
}

/** "in 7 min", "2 min ago", "now". */
export function fmtRelative(ms, now) {
  const d = Math.round((ms - now) / 60_000);
  if (d === 0) return 'now';
  return d > 0 ? `in ${d} min` : `${-d} min ago`;
}
