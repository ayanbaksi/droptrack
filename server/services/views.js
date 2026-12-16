// What each audience gets to see. The dispatcher sees everything about their shop; a rider
// sees their own stops (but never the customer's handoff code); a customer sees their own
// order only, and the rider's position only while their order is with the rider.
import { ACTIVE, ON_BOARD, TERMINAL, CUSTOMER_LABEL } from '../../shared/status.js';

export const round5 = (v) => (v == null ? null : Math.round(v * 1e5) / 1e5);
const firstName = (name) => String(name ?? '').trim().split(/\s+/)[0] || 'Your rider';

export function linkExpiresAt(order, shop) {
  if (!TERMINAL.has(order.status)) return null;
  return (order.closedAt ?? order.updatedAt) + shop.linkExpiryMin * 60_000;
}
export const linkExpired = (order, shop, now) => {
  const at = linkExpiresAt(order, shop);
  return at != null && now >= at;
};

export function orderView(o) {
  return {
    id: o.id,
    number: o.number,
    customerName: o.customerName,
    address: o.address,
    lat: o.lat,
    lng: o.lng,
    items: o.items,
    notes: o.notes,
    payment: o.payment,
    codAmount: o.codAmount,
    priority: o.priority,
    promisedAt: o.promisedAt,
    status: o.status,
    riderId: o.riderId,
    stopSeq: o.stopSeq,
    trackToken: o.trackToken,
    handoffCode: o.handoffCode,
    handoffAttempts: o.handoffAttempts,
    handoffLocked: o.handoffLocked,
    etaAt: o.etaAt,
    late: o.late,
    distanceM: o.distanceM,
    createdAt: o.createdAt,
    assignedAt: o.assignedAt,
    pickedUpAt: o.pickedUpAt,
    deliveredAt: o.deliveredAt,
    closedAt: o.closedAt,
    deliveredLate: o.deliveredLate,
    failReason: o.failReason,
    cancelReason: o.cancelReason,
    rating: o.rating,
    ratingComment: o.ratingComment,
    hasPhoto: o.hasPhoto,
    updatedAt: o.updatedAt,
  };
}

/** A rider's view of one of their orders: no handoff code. */
export function riderOrderView(o) {
  const { handoffCode, trackToken, handoffAttempts, ...rest } = orderView(o);
  return { ...rest, handoffAttemptsLeft: Math.max(0, 5 - o.handoffAttempts) };
}

export function riderView(r, { plan = null, route = null } = {}) {
  const sharing = r.status === 'on_delivery';
  return {
    id: r.id,
    name: r.name,
    vehicle: r.vehicle,
    colorIndex: r.colorIndex,
    status: r.status,
    sharing,
    // Position is only shown while the rider is on a delivery (privacy).
    lat: sharing ? round5(r.lat) : null,
    lng: sharing ? round5(r.lng) : null,
    heading: sharing ? r.heading : null,
    accuracy: sharing ? r.accuracy : null,
    lastFixAt: sharing ? r.lastFixAt : null,
    speedMps: r.speedMps,
    shiftStartedAt: r.shiftStartedAt,
    simulated: r.simulated,
    plan,
    route,
  };
}

/** Everything the customer's tracking page shows. */
export function publicView({ order, shop, rider, events, messages, plan, route, now }) {
  const terminal = TERMINAL.has(order.status);
  const onBoard = ON_BOARD.has(order.status);
  const stopIdx = plan ? plan.findIndex((s) => s.orderId === order.id) : -1;
  const stopsBefore = stopIdx > 0 ? plan.slice(0, stopIdx).filter((s) => s.kind === 'drop').length : 0;
  const isNext = onBoard && stopsBefore === 0;
  const showRider = Boolean(rider && onBoard && rider.lat != null);
  return {
    number: order.number,
    status: order.status,
    statusLabel: CUSTOMER_LABEL[order.status],
    shop: { name: shop.name, lat: shop.lat, lng: shop.lng, mapMode: shop.mapMode, timezone: shop.timezone },
    customerName: firstName(order.customerName),
    address: order.address,
    drop: { lat: order.lat, lng: order.lng },
    items: order.items,
    payment: order.payment,
    codAmount: order.codAmount,
    promisedAt: order.promisedAt,
    etaAt: terminal ? null : order.etaAt,
    late: !terminal && order.late,
    deliveredAt: order.deliveredAt,
    deliveredLate: order.deliveredLate,
    failReason: order.status === 'failed' ? order.failReason : null,
    cancelReason: order.status === 'cancelled' ? order.cancelReason : null,
    rider: rider && (ACTIVE.has(order.status) || order.status === 'delivered') ? { name: firstName(rider.name), vehicle: rider.vehicle, colorIndex: rider.colorIndex } : null,
    position: showRider ? { lat: round5(rider.lat), lng: round5(rider.lng), heading: rider.heading, accuracy: rider.accuracy, at: rider.lastFixAt } : null,
    // The road path is drawn only when this drop is the rider's next stop, so a customer
    // never sees where the rider's other customers live.
    path: showRider && isNext && route ? route : null,
    stopsBefore: onBoard ? stopsBefore : null,
    handoffCode: terminal ? null : order.handoffCode,
    timeline: events.filter((e) => e.type === 'status' || e.type === 'late').map((e) => ({ type: e.type, status: e.status, at: e.at, label: e.type === 'late' ? 'Running late' : CUSTOMER_LABEL[e.status] })),
    messages: messages.map((m) => ({ id: m.id, sender: m.sender, body: m.body, at: m.at })),
    rating: order.rating,
    ratingComment: order.ratingComment,
    canRate: order.status === 'delivered' && order.rating == null,
    canChat: !linkExpired(order, shop, now),
    hasPhoto: order.hasPhoto,
    expiresAt: linkExpiresAt(order, shop),
    now,
  };
}
