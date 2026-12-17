// Shop analytics over the last N days, in the shop's time zone: deliveries per day (by rider),
// on-time rate, average order-to-door time, distance travelled, ratings and a per-rider
// table. Also the CSV export.
import { dayKey, fmtDayTime } from '../../shared/format.js';

const DAY = 86400_000;

export function daysBack(now, days, tz) {
  // Walk back by calendar day in the shop's zone. Stepping by a fixed 24 h instead would
  // skip or repeat a local day across a DST change (a 23 h or 25 h day): the repeat then
  // collapses under de-duplication and the window silently loses a day, dropping its orders.
  const [y, m, d] = dayKey(now, tz).split('-').map(Number);
  const out = [];
  for (let i = days - 1; i >= 0; i--) {
    const dt = new Date(Date.UTC(y, m - 1, d - i));
    out.push(`${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(dt.getUTCDate()).padStart(2, '0')}`);
  }
  return out;
}

export async function shopAnalytics({ store, shop, now, days = 30 }) {
  const tz = shop.timezone;
  const dayList = daysBack(now, days, tz);
  const from = now - days * DAY - DAY;
  const orders = (await store.listOrders(shop.id, { from, limit: 100_000 })).filter((o) => dayList.includes(dayKey(o.createdAt, tz)));
  const riders = await store.listRiders(shop.id, { includeInactive: true });
  const riderDays = await store.listRiderDays(shop.id, dayList[0], dayList.at(-1));

  const blank = () => ({ delivered: 0, onTime: 0, late: 0, failed: 0, cancelled: 0, minutes: 0, distanceM: 0, ratingSum: 0, ratings: 0, byRider: {} });
  const perDay = new Map(dayList.map((d) => [d, blank()]));
  const perRider = new Map(riders.map((r) => [r.id, { ...blank(), id: r.id, name: r.name, colorIndex: r.colorIndex, active: r.active }]));
  const total = blank();
  for (const o of orders) {
    const d = perDay.get(dayKey(o.createdAt, tz));
    const r = o.riderId ? perRider.get(o.riderId) : null;
    for (const bucket of [d, r, total].filter(Boolean)) {
      if (o.status === 'delivered') {
        bucket.delivered++;
        bucket[o.deliveredLate ? 'late' : 'onTime']++;
        bucket.minutes += (o.deliveredAt - o.createdAt) / 60_000;
      }
      if (o.status === 'failed') bucket.failed++;
      if (o.status === 'cancelled') bucket.cancelled++;
      if (o.rating != null) {
        bucket.ratingSum += o.rating;
        bucket.ratings++;
      }
    }
    if (o.status === 'delivered' && o.riderId) d.byRider[o.riderId] = (d.byRider[o.riderId] ?? 0) + 1;
  }
  for (const rd of riderDays) {
    perDay.get(rd.day) && (perDay.get(rd.day).distanceM += rd.distanceM);
    const r = perRider.get(rd.riderId);
    if (r) r.distanceM += rd.distanceM;
    total.distanceM += rd.distanceM;
  }
  const summarize = (b) => ({
    delivered: b.delivered,
    onTime: b.onTime,
    late: b.late,
    failed: b.failed,
    cancelled: b.cancelled,
    onTimePct: b.delivered ? Math.round((b.onTime / b.delivered) * 1000) / 10 : null,
    avgDeliveryMin: b.delivered ? Math.round((b.minutes / b.delivered) * 10) / 10 : null,
    distanceKm: Math.round(b.distanceM / 100) / 10,
    avgRating: b.ratings ? Math.round((b.ratingSum / b.ratings) * 100) / 100 : null,
    ratings: b.ratings,
  });
  return {
    shop: { id: shop.id, name: shop.name, timezone: tz },
    days,
    from: dayList[0],
    to: dayList.at(-1),
    totals: summarize(total),
    daily: dayList.map((day) => ({ day, ...summarize(perDay.get(day)), byRider: perDay.get(day).byRider })),
    riders: [...perRider.values()].filter((r) => r.active || r.delivered).map((r) => ({ id: r.id, name: r.name, colorIndex: r.colorIndex, ...summarize(r) })).sort((a, b) => b.delivered - a.delivered),
  };
}

/** A CSV cell: quoted, quotes doubled, and a leading = + - @ neutralised (formula injection). */
export function csvCell(v) {
  if (v === null || v === undefined) return '';
  let s = String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r']/.test(s) || s !== String(v) ? `"${s.replace(/"/g, '""')}"` : s;
}

export async function ordersCsv({ store, shop, now, days = 30 }) {
  const riders = new Map((await store.listRiders(shop.id, { includeInactive: true })).map((r) => [r.id, r.name]));
  const orders = (await store.listOrders(shop.id, { from: now - days * DAY, limit: 100_000 })).reverse();
  const tz = shop.timezone;
  const head = ['order', 'created', 'promised', 'delivered', 'status', 'on_time', 'minutes', 'rider', 'customer', 'address', 'priority', 'payment', 'cod_inr', 'distance_km', 'rating', 'reason'];
  const rows = orders.map((o) => [
    o.number,
    fmtDayTime(o.createdAt, tz),
    fmtDayTime(o.promisedAt, tz),
    o.deliveredAt ? fmtDayTime(o.deliveredAt, tz) : '',
    o.status,
    o.status === 'delivered' ? (o.deliveredLate ? 'no' : 'yes') : '',
    o.deliveredAt ? Math.round((o.deliveredAt - o.createdAt) / 60_000) : '',
    o.riderId ? riders.get(o.riderId) ?? '' : '',
    o.customerName,
    o.address,
    o.priority,
    o.payment,
    o.payment === 'cod' ? Math.round(o.codAmount / 100) : '',
    o.distanceM ? (o.distanceM / 1000).toFixed(2) : '',
    o.rating ?? '',
    o.failReason ?? o.cancelReason ?? '',
  ]);
  return [head, ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n';
}
