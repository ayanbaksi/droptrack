// Assembles the payloads each screen loads: the dispatcher board, a rider's stop list and a
// customer's tracking view. Used by both the REST API and the socket layer.
import { ACTIVE, TERMINAL } from '../../shared/status.js';
import { orderView, publicView, riderOrderView, riderView } from './views.js';

const HOUR = 3600_000;

export function createPresenter(ctx) {
  const { store, clock } = ctx;

  const shopView = (shop, { full = false } = {}) => ({
    id: shop.id,
    code: shop.code,
    name: shop.name,
    address: shop.address,
    lat: shop.lat,
    lng: shop.lng,
    timezone: shop.timezone,
    mapMode: shop.mapMode,
    isDemo: shop.isDemo,
    ...(full ? { handlingSec: shop.handlingSec, batchSize: shop.batchSize, linkExpiryMin: shop.linkExpiryMin, autoAssign: shop.autoAssign, keyRotatedAt: shop.keyRotatedAt, pinsRotatedAt: shop.pinsRotatedAt, createdAt: shop.createdAt } : {}),
  });

  function riderLive(rider) {
    const state = ctx.tracking.state(rider.id);
    return riderView(rider, { plan: state?.plan ?? null, route: rider.status === 'on_delivery' ? state?.route ?? null : null });
  }

  async function board(shop) {
    const now = clock.now();
    const riders = await store.listRiders(shop.id);
    const active = await store.listOrders(shop.id, { statuses: ['new', ...ACTIVE] });
    const recent = (await store.listOrders(shop.id, { statuses: [...TERMINAL], from: now - 12 * HOUR, limit: 60 })).filter((o) => (o.closedAt ?? 0) > now - 12 * HOUR);
    return {
      now,
      shop: shopView(shop, { full: true }),
      riders: riders.map(riderLive),
      orders: [...active, ...recent].map(orderView),
    };
  }

  async function orderDetail(order) {
    const [events, messages] = await Promise.all([store.listEvents(order.id), store.listMessages(order.id)]);
    const rider = order.riderId ? await store.getRider(order.riderId) : null;
    return { order: orderView(order), events, messages, rider: rider ? riderLive(rider) : null };
  }

  async function riderPlan(rider) {
    const shop = await store.getShop(rider.shopId);
    const orders = await store.listRiderOrders(rider.id, { statuses: [...ACTIVE] });
    const state = ctx.tracking.state(rider.id);
    const etaOf = new Map((state?.plan ?? []).filter((s) => s.orderId).map((s) => [s.orderId, s.etaAt]));
    const now = clock.now();
    const doneToday = (await store.listOrders(shop.id, { statuses: ['delivered'], from: now - 16 * HOUR, limit: 200 })).filter((o) => o.riderId === rider.id);
    const messages = {};
    for (const o of orders) messages[o.id] = await store.listMessages(o.id, 30);
    return {
      now,
      rider: riderView(rider),
      shop: shopView(shop),
      stops: state?.plan ?? [],
      orders: orders.map((o) => ({ ...riderOrderView(o), etaAt: etaOf.get(o.id) ?? o.etaAt, ...(shop.isDemo ? { demoCode: o.handoffCode } : {}) })),
      messages,
      route: state?.route ?? null,
      today: { delivered: doneToday.length, cashCollected: doneToday.filter((o) => o.payment === 'cod').reduce((a, o) => a + o.codAmount, 0) },
      cashToCollect: orders.filter((o) => o.payment === 'cod').reduce((a, o) => a + o.codAmount, 0),
    };
  }

  async function track(order) {
    const shop = await store.getShop(order.shopId);
    const rider = order.riderId ? await store.getRider(order.riderId) : null;
    const state = rider ? ctx.tracking.state(rider.id) : null;
    const [events, messages] = await Promise.all([store.listEvents(order.id), store.listMessages(order.id)]);
    return publicView({ order, shop, rider, events, messages, plan: state?.plan ?? null, route: state?.firstLeg ?? null, now: clock.now() });
  }

  /** The live slice a customer gets on each location update. */
  function trackLocation(order, rider) {
    const state = ctx.tracking.state(rider.id);
    const idx = state?.plan?.findIndex((s) => s.orderId === order.id) ?? -1;
    const stopsBefore = idx > 0 ? state.plan.slice(0, idx).filter((s) => s.kind === 'drop').length : 0;
    return {
      position: rider.lat != null ? { lat: Math.round(rider.lat * 1e5) / 1e5, lng: Math.round(rider.lng * 1e5) / 1e5, heading: rider.heading, accuracy: rider.accuracy, at: rider.lastFixAt } : null,
      etaAt: order.etaAt,
      late: order.late,
      status: order.status,
      stopsBefore,
      path: stopsBefore === 0 ? state?.firstLeg ?? null : null,
    };
  }

  return { shopView, riderLive, board, orderDetail, riderPlan, track, trackLocation };
}
