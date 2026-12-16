// The order lifecycle: create, assign (by hand or automatically), move through statuses,
// hand over with the customer's code, rate. Every status change is written to the order's
// timeline and announced on the bus; the socket layer fans it out to the right rooms.
import { ACTIVE, NEEDS_REASON, TERMINAL, checkTransition, STATUS_LABEL } from '../../shared/status.js';
import { isPoint, haversine } from '../../shared/geo.js';
import { fmtTime } from '../../shared/format.js';
import { buildPlan, chooseRider, sequenceOf } from '../domain/plan.js';
import { checkHandoff, newHandoffCode, newId, newTrackToken, MAX_HANDOFF_ATTEMPTS } from '../domain/secrets.js';
import { AppError, fail, notFound } from './errors.js';

const MAX_RADIUS_M = 40_000;
const str = (v, max, field, { required = false } = {}) => {
  if (v === undefined || v === null) {
    if (required) fail(400, 'invalid_field', { field });
    return undefined;
  }
  const s = String(v).trim();
  if ((required && !s) || s.length > max) fail(400, 'invalid_field', { field });
  return s;
};

export function createOrders(ctx) {
  const { store, clock, bus } = ctx;
  const routerFor = (shop) => ctx.routers.forShop(shop);

  async function getForShop(shop, id) {
    const o = await store.getOrder(id);
    if (!o || o.shopId !== shop.id) notFound('order_not_found');
    return o;
  }

  function validate(shop, input, { partial = false } = {}) {
    const out = {};
    const customerName = str(input.customerName, 80, 'customerName', { required: !partial });
    if (customerName !== undefined) out.customerName = customerName;
    const address = str(input.address, 200, 'address', { required: !partial });
    if (address !== undefined) out.address = address;
    if (input.lat !== undefined || input.lng !== undefined || !partial) {
      const p = { lat: Number(input.lat), lng: Number(input.lng) };
      if (!isPoint(p)) fail(400, 'invalid_field', { field: 'location' });
      if (haversine(p, shop) > MAX_RADIUS_M) fail(400, 'too_far', { field: 'location' });
      out.lat = p.lat;
      out.lng = p.lng;
    }
    const items = str(input.items, 500, 'items');
    if (items !== undefined) out.items = items;
    const notes = str(input.notes, 300, 'notes');
    if (notes !== undefined) out.notes = notes;
    if (input.payment !== undefined || !partial) {
      const payment = input.payment ?? 'prepaid';
      if (!['cod', 'prepaid'].includes(payment)) fail(400, 'invalid_field', { field: 'payment' });
      out.payment = payment;
    }
    if (input.codAmount !== undefined) {
      const amt = Math.round(Number(input.codAmount));
      if (!Number.isFinite(amt) || amt < 0 || amt > 100_000_000) fail(400, 'invalid_field', { field: 'codAmount' });
      out.codAmount = amt;
    }
    if (out.payment === 'prepaid') out.codAmount = 0;
    if (input.priority !== undefined || !partial) {
      const priority = input.priority ?? 'normal';
      if (!['normal', 'urgent'].includes(priority)) fail(400, 'invalid_field', { field: 'priority' });
      out.priority = priority;
    }
    if (input.promisedAt !== undefined || input.promisedInMin !== undefined || !partial) {
      const at = input.promisedAt !== undefined ? Number(input.promisedAt) : clock.now() + Number(input.promisedInMin ?? 45) * 60_000;
      if (!Number.isFinite(at) || at <= clock.now() - 60_000 || at > clock.now() + 7 * 86400_000) fail(400, 'invalid_field', { field: 'promisedAt' });
      out.promisedAt = Math.round(at);
    }
    return out;
  }

  async function addEvent(order, type, { status = null, actor = 'system', note = null, lat = null, lng = null, at = clock.now() } = {}) {
    return store.addEvent({ orderId: order.id, type, status, actor, note, lat, lng, at });
  }

  const emit = (order) => bus.emit('order', order);

  async function create(shop, input, { actor = 'dispatcher', at } = {}) {
    const fields = validate(shop, input);
    const now = at ?? clock.now();
    const order = await store.createOrder({
      id: newId('ord'),
      shopId: shop.id,
      number: await store.nextOrderNumber(shop.id),
      ...fields,
      status: 'new',
      trackToken: newTrackToken(),
      handoffCode: newHandoffCode(),
      createdAt: now,
      updatedAt: now,
    });
    await addEvent(order, 'status', { status: 'new', actor, at: now });
    emit(order);
    if (shop.autoAssign) {
      const [res] = await autoAssign(shop, { orderIds: [order.id], actor: 'system' });
      if (res?.riderId) return store.getOrder(order.id);
    }
    return order;
  }

  async function edit(shop, id, patch) {
    const order = await getForShop(shop, id);
    if (!['new', 'assigned'].includes(order.status)) fail(409, 'order_locked');
    const fields = validate(shop, patch, { partial: true });
    const updated = await store.updateOrder(id, { ...fields, updatedAt: clock.now() });
    await addEvent(updated, 'note', { actor: 'dispatcher', note: 'Order details edited' });
    if (updated.riderId) await replan(updated.riderId);
    emit(await store.getOrder(id));
    return store.getOrder(id);
  }

  /**
   * Move an order to `to`. `actor` is dispatcher | rider | system | customer. A rider may only
   * move their own orders. Failed and cancelled need a reason.
   */
  async function transition(orderId, to, { actor, reason, note, riderId, position, replanAfter = true } = {}) {
    // Compare-and-set on (status, rider): if another request moved the order between our read
    // and our write, nothing is written and the rules are checked again on the fresh order.
    let order;
    let updated = null;
    let now;
    let why;
    for (let attempt = 0; !updated; attempt++) {
      if (attempt >= 5) fail(409, 'order_changed');
      order = await store.getOrder(orderId);
      if (!order) notFound('order_not_found');
      if (actor === 'rider' && order.riderId !== riderId) fail(403, 'not_your_order');
      const err = checkTransition(order.status, to, actor);
      if (err) fail(409, err, { from: order.status, to });
      why = reason == null ? '' : String(reason).trim().slice(0, 200);
      if (NEEDS_REASON.has(to) && !why) fail(400, 'reason_required');
      now = clock.now();
      const patch = { status: to, updatedAt: now };
      if (to === 'new') Object.assign(patch, { riderId: null, stopSeq: null, assignedAt: null, etaAt: null, late: false });
      if (to === 'assigned' && !order.assignedAt) patch.assignedAt = now;
      if (to === 'picked_up' && !order.pickedUpAt) patch.pickedUpAt = now;
      if (TERMINAL.has(to)) Object.assign(patch, { closedAt: now, etaAt: null });
      if (to === 'delivered') Object.assign(patch, { deliveredAt: now, deliveredLate: now > order.promisedAt, late: false });
      if (to === 'failed') patch.failReason = why;
      if (to === 'cancelled') patch.cancelReason = why;
      if (to === 'delivered' && order.pickedUpAt) {
        // Distance attributed to the delivery: the route from the shop, as planned.
        const shop = await store.getShop(order.shopId);
        patch.distanceM = Math.round(routerFor(shop).estimate(shop, order));
      }
      updated = await store.updateOrderIf(orderId, { status: order.status, riderId: order.riderId }, patch);
    }
    await addEvent(updated, 'status', { status: to, actor, note: why || note || null, lat: position?.lat ?? null, lng: position?.lng ?? null, at: now });
    emit(updated);
    if (replanAfter && order.riderId) await replan(order.riderId);
    await afterTransition(updated, order.status);
    return store.getOrder(orderId);
  }

  async function afterTransition(order, from) {
    const shop = await store.getShop(order.shopId);
    const n = `#${order.number}`;
    if (order.status === 'delivered') {
      await ctx.notify.order(order.id, { kind: 'delivered', title: `${shop.name}: delivered`, body: `Order ${n} was delivered. Thanks! Tap to rate it.`, url: `/t/${order.trackToken}`, push: true });
      await ctx.notify.shop(shop.id, { kind: 'delivered', title: `${n} delivered`, body: `${order.customerName}${order.deliveredLate ? ', late' : ', on time'}`, orderId: order.id, push: false });
    }
    if (order.status === 'failed') {
      await ctx.notify.shop(shop.id, { kind: 'failed', title: `${n} failed`, body: `${order.customerName}: ${order.failReason}`, orderId: order.id, url: `/board/orders/${order.id}`, push: true, tone: 'bad' });
      await ctx.notify.order(order.id, { kind: 'failed', title: `${shop.name}: delivery failed`, body: `We couldn't deliver order ${n}. The shop will be in touch.`, url: `/t/${order.trackToken}`, push: false });
    }
    if (order.status === 'cancelled') await ctx.notify.order(order.id, { kind: 'cancelled', title: `${shop.name}: order cancelled`, body: `Order ${n} was cancelled.`, push: false });
    if (order.status === 'picked_up' && from === 'assigned') await ctx.notify.order(order.id, { kind: 'picked_up', title: `${shop.name}: on its way soon`, body: `Your order ${n} has left the shop with the rider.`, push: false });
  }

  async function riderActiveOrders(riderId) {
    return store.listRiderOrders(riderId, { statuses: [...ACTIVE] });
  }

  /**
   * Re-plan a rider after anything that changes their stops: store each order's stop
   * sequence, update the rider's status (on delivery or not, and so whether their location
   * is shared), then recompute ETAs.
   */
  async function replan(riderId) {
    if (!(await store.getRider(riderId))) return null;
    // A parcel on board with nothing under way: the next one in sequence is now "on the way".
    await ctx.tracking.advance(riderId);
    const rider = await store.getRider(riderId);
    const shop = await store.getShop(rider.shopId);
    const orders = await riderActiveOrders(riderId);
    const stops = buildPlan({ shop, orders, dist: routerFor(shop).estimate });
    const seq = sequenceOf(stops);
    for (const o of orders) if (o.stopSeq !== seq.get(o.id)) await store.updateOrder(o.id, { stopSeq: seq.get(o.id) });
    const busy = orders.length > 0;
    let next = rider.status;
    if (busy && rider.status !== 'offline') next = 'on_delivery';
    else if (rider.status === 'on_delivery') next = 'online';
    const patch = {};
    if (next !== rider.status) patch.status = next;
    // Not on a delivery: forget where they are. Location is only shared while delivering.
    if (!busy && rider.lat != null) Object.assign(patch, { lat: null, lng: null, heading: null, accuracy: null, lastFixAt: null });
    const updated = Object.keys(patch).length ? await store.updateRider(riderId, patch) : rider;
    await ctx.tracking.recompute(riderId);
    bus.emit('rider', await store.getRider(riderId));
    bus.emit('plan', riderId);
    return updated;
  }

  /**
   * Assign (or reassign) an order. The load check and the write happen in one store
   * transaction that also checks the order hasn't changed since it was read, so parallel
   * assignments can neither give one order to two riders nor overfill a rider's batch.
   * With `onlyIfNew` (auto-assign) an order someone else assigned meanwhile is skipped: null.
   */
  async function assign(shop, orderId, riderId, { actor = 'dispatcher', force = false, onlyIfNew = false } = {}) {
    let order;
    let updated = null;
    let rider;
    let now;
    for (let attempt = 0; !updated; attempt++) {
      if (attempt >= 5) fail(409, 'order_changed');
      order = await getForShop(shop, orderId);
      if (onlyIfNew && (order.status !== 'new' || order.riderId)) return null;
      if (riderId == null) {
        if (order.status !== 'assigned') fail(409, 'invalid_transition', { from: order.status, to: 'new' });
        return transition(orderId, 'new', { actor, note: 'Unassigned' });
      }
      if (!['new', 'assigned'].includes(order.status)) fail(409, 'already_picked_up');
      rider = await store.getRider(riderId);
      if (!rider || rider.shopId !== shop.id || !rider.active) notFound('rider_not_found');
      if (rider.status === 'offline' && !force) fail(409, 'rider_offline');
      if (order.riderId === riderId) return order;
      const err = checkTransition(order.status, 'assigned', actor);
      if (err) fail(409, err, { from: order.status, to: 'assigned' });
      now = clock.now();
      const res = await store.assignOrder(orderId, riderId, {
        expect: { status: order.status, riderId: order.riderId },
        patch: { status: 'assigned', stopSeq: null, updatedAt: now, ...(order.assignedAt ? {} : { assignedAt: now }) },
        maxLoad: force ? null : shop.batchSize,
        loadStatuses: [...ACTIVE],
      });
      if (res.error === 'batch_full') fail(409, 'batch_full', { batchSize: shop.batchSize });
      updated = res.order ?? null;
    }
    await addEvent(updated, 'status', { status: 'assigned', actor, note: `Assigned to ${rider.name}${actor === 'system' ? ' (auto)' : ''}`, at: now });
    emit(updated);
    await afterTransition(updated, order.status);
    const prev = order.riderId;
    if (prev) await replan(prev);
    await replan(riderId);
    await ctx.notify.rider(riderId, { kind: 'assigned', title: `New order #${order.number}`, body: `${order.address}`, orderId, push: false });
    return store.getOrder(updated.id);
  }

  /** Auto-assign each unassigned order (urgent and oldest first) to the cheapest rider. */
  async function autoAssign(shop, { orderIds, actor = 'dispatcher' } = {}) {
    let open = (await store.listOrders(shop.id, { statuses: ['new'] })).sort((a, b) => (a.priority === 'urgent' ? 0 : 1) - (b.priority === 'urgent' ? 0 : 1) || a.createdAt - b.createdAt);
    if (orderIds) open = open.filter((o) => orderIds.includes(o.id));
    const riders = await store.listRiders(shop.id);
    const ordersByRider = new Map();
    for (const r of riders) ordersByRider.set(r.id, await riderActiveOrders(r.id));
    const results = [];
    for (const order of open) {
      const { riderId, ranking } = chooseRider({ order, riders, ordersByRider, shop, dist: routerFor(shop).estimate, now: clock.now(), batchSize: shop.batchSize, handlingSec: shop.handlingSec });
      let got = null;
      if (riderId) {
        try {
          got = await assign(shop, order.id, riderId, { actor: actor === 'dispatcher' ? 'dispatcher' : 'system', onlyIfNew: true });
        } catch (err) {
          // Another assignment filled this rider (or they went off shift) since we looked.
          if (!(err instanceof AppError) || err.status !== 409) throw err;
        }
        ordersByRider.set(riderId, await riderActiveOrders(riderId));
        const r = riders.find((x) => x.id === riderId);
        if (r && got) r.status = 'on_delivery';
      }
      results.push({ orderId: order.id, number: order.number, riderId: got ? riderId : null, ranking });
    }
    return results;
  }

  /** The rider hands over the parcel: checks the customer's code (with an attempt limit). */
  async function deliver(riderId, orderId, { code, photo } = {}) {
    const order = await store.getOrder(orderId);
    if (!order) notFound('order_not_found');
    if (order.riderId !== riderId) fail(403, 'not_your_order');
    if (!['on_the_way', 'arrived'].includes(order.status)) fail(409, 'invalid_transition', { from: order.status, to: 'delivered' });
    // Checked and counted with the order locked, so parallel guesses each use up an attempt.
    const checked = await store.recordHandoffAttempt(orderId, (o) => checkHandoff(o, code, MAX_HANDOFF_ATTEMPTS), clock.now());
    if (!checked) notFound('order_not_found');
    const res = checked.result;
    if (!res.ok) {
      const wasLocked = checked.order.handoffLocked;
      await addEvent(order, res.locked ? 'handoff_locked' : 'handoff_failed', { actor: 'rider', note: res.locked ? 'Too many wrong codes' : `Wrong code (${res.attemptsLeft} left)` });
      if (res.locked && !wasLocked) {
        await ctx.notify.shop(order.shopId, { kind: 'handoff_locked', title: `#${order.number}: handoff locked`, body: 'Too many wrong codes. Confirm with the customer, then mark it delivered from the board.', orderId, push: true, tone: 'bad' });
      }
      emit(await store.getOrder(orderId));
      throw new AppError(res.locked ? 423 : 422, res.error, res.locked ? {} : { attemptsLeft: res.attemptsLeft });
    }
    if (photo) await savePhoto(order, photo);
    if (order.status === 'on_the_way') await transition(orderId, 'arrived', { actor: 'rider', riderId, replanAfter: false });
    return transition(orderId, 'delivered', { actor: 'rider', riderId, note: photo ? 'Code checked, photo taken' : 'Code checked' });
  }

  async function savePhoto(order, dataUrl) {
    const m = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/.exec(String(dataUrl));
    if (!m) fail(400, 'invalid_photo');
    const data = Buffer.from(m[2], 'base64');
    if (data.length > 600_000) fail(413, 'photo_too_large');
    const magic = { 'image/jpeg': [0xff, 0xd8], 'image/png': [0x89, 0x50], 'image/webp': [0x52, 0x49] }[m[1]];
    if (data[0] !== magic[0] || data[1] !== magic[1]) fail(400, 'invalid_photo');
    await store.savePhoto(order.id, { mime: m[1], data, at: clock.now() });
    await store.updateOrder(order.id, { hasPhoto: true });
  }

  /** The shop confirmed the handover another way (phone call) after a locked or lost code. */
  async function overrideDelivery(shop, orderId, reason) {
    const order = await getForShop(shop, orderId);
    const why = String(reason ?? '').trim().slice(0, 200);
    if (!why) fail(400, 'reason_required');
    if (!['on_the_way', 'arrived', 'picked_up'].includes(order.status)) fail(409, 'invalid_transition', { from: order.status, to: 'delivered' });
    if (order.status === 'picked_up') await transition(orderId, 'on_the_way', { actor: 'dispatcher', replanAfter: false });
    if ((await store.getOrder(orderId)).status === 'on_the_way') await transition(orderId, 'arrived', { actor: 'dispatcher', replanAfter: false });
    return transition(orderId, 'delivered', { actor: 'dispatcher', note: `Confirmed by the shop: ${why}` });
  }

  async function rate(order, stars, comment) {
    if (order.status !== 'delivered') fail(409, 'not_delivered');
    if (order.rating != null) fail(409, 'already_rated');
    const s = Number(stars);
    if (!Number.isInteger(s) || s < 1 || s > 5) fail(400, 'invalid_field', { field: 'stars' });
    const c = comment == null ? null : String(comment).trim().slice(0, 300) || null;
    // Rated once: a second rating sent in parallel finds the rating already set.
    const updated = await store.updateOrderIf(order.id, { status: 'delivered', rating: null }, { rating: s, ratingComment: c, ratedAt: clock.now() });
    if (!updated) fail(409, 'already_rated');
    await addEvent(updated, 'rating', { actor: 'customer', note: `${s}/5${c ? `: ${c}` : ''}` });
    await ctx.notify.shop(order.shopId, { kind: 'rating', title: `#${order.number} rated ${'★'.repeat(s)}`, body: c ?? `${order.customerName} rated the delivery ${s}/5.`, orderId: order.id, push: false });
    emit(updated);
    return updated;
  }

  async function duplicate(shop, orderId) {
    const o = await getForShop(shop, orderId);
    return create(shop, { customerName: o.customerName, address: o.address, lat: o.lat, lng: o.lng, items: o.items, notes: o.notes ? `Retry of #${o.number}. ${o.notes}` : `Retry of #${o.number}`, payment: o.payment, codAmount: o.codAmount, priority: 'urgent', promisedInMin: 40 });
  }

  /** Called by tracking when an ETA crosses the promised time. Announced once per order. */
  async function markLate(order, etaAt) {
    // Announced once: only the call that flips late_notified sends the alerts.
    const first = order.lateNotified ? null : await store.updateOrderIf(order.id, { lateNotified: false }, { late: true, lateNotified: true });
    const updated = first ?? (await store.updateOrder(order.id, { late: true, lateNotified: true }));
    const shop = await store.getShop(order.shopId);
    if (first) {
      const note = `New ETA ${fmtTime(etaAt, shop.timezone)}, promised ${fmtTime(order.promisedAt, shop.timezone)}`;
      await addEvent(order, 'late', { actor: 'system', note });
      await ctx.notify.shop(shop.id, { kind: 'late', title: `#${order.number} running late`, body: `${order.customerName}. ${note}.`, orderId: order.id, url: `/board/orders/${order.id}`, push: true, tone: 'warn' });
      await ctx.notify.order(order.id, { kind: 'late', title: 'Running a little late', body: `Sorry, your order is running late. New ETA ${fmtTime(etaAt, shop.timezone)}.`, push: false });
    }
    return updated;
  }

  return { getForShop, create, edit, transition, assign, autoAssign, deliver, overrideDelivery, rate, duplicate, replan, riderActiveOrders, markLate, addEvent, statusLabel: STATUS_LABEL };
}
