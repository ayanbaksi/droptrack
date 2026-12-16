// The demo town simulator. Four riders drive along the demo street graph, sending GPS fixes
// through the same tracking code a phone would use; new orders arrive on a timer and are
// auto-assigned; riders load at the shop, deliver with the customer's code (now and then
// fumbling it once), occasionally get stuck in traffic and run late, and once in a while
// can't reach a customer. Customers chat and leave ratings. DEMO_SPEED scales rider speed
// and the pace of new orders; ETAs follow because they use the measured speed.
import { demoTown, addressPoint } from '../../shared/demotown.js';
import { along, haversine, offset } from '../../shared/geo.js';
import { mulberry32 } from '../../shared/rng.js';
import { ACTIVE } from '../../shared/status.js';
import { RIDERS, BASKETS, NOTES, CUSTOMER_LINES, RIDER_LINES, SHOP_LINES, RATING_COMMENTS, FAIL_REASONS } from './data.js';
import { customerName } from './seed.js';

const BASE_SPEED = 5.8; // m/s, a scooter in town
const MAX_SIM_SPEED = 36; // stays under the location validator's 45 m/s

export function createSimulator(ctx, { shopId, speed = 3, seed = 11, tickMs = 1500, maxOpen = 11 } = {}) {
  const { store, clock, orders, tracking, chat, routers } = ctx;
  const rng = mulberry32(seed + 1);
  const town = demoTown();
  const graph = routers.demo.graph;
  const sims = new Map();
  const flags = new Map();
  const actions = [];
  let made = 0;
  let nextOrderAt = 0;
  let timer = null;
  let running = false;
  const later = (ms, fn) => actions.push({ at: clock.now() + ms, fn });
  const paceOf = (rider) => RIDERS.find((r) => r.name === rider.name)?.pace ?? 1;

  async function shop() {
    return store.getShop(shopId);
  }

  async function newOrder({ tight = false } = {}) {
    const s = await shop();
    const drop = addressPoint(town, rng);
    const [items, price] = rng.pick(BASKETS);
    const v = Math.min(BASE_SPEED * speed, MAX_SIM_SPEED);
    const rideMin = routers.demo.estimate(s, drop) / v / 60;
    made += 1;
    const n = made;
    const isTight = tight || n % 7 === 3;
    const promisedInMin = isTight ? Math.max(1.5, rideMin * 0.75 + 0.5) : rideMin + (s.handlingSec * 2) / 60 + rng.range(5, 12) * (3 / speed);
    const cod = rng.chance(0.45);
    const order = await orders.create(s, {
      customerName: customerName(rng),
      address: `${drop.address}, Demo town`,
      lat: drop.lat,
      lng: drop.lng,
      items,
      notes: rng.pick(NOTES),
      payment: cod ? 'cod' : 'prepaid',
      codAmount: cod ? price * 100 : 0,
      priority: rng.chance(0.12) ? 'urgent' : 'normal',
      promisedInMin,
    });
    flags.set(order.id, { fail: n % 9 === 5, fumble: n % 6 === 2, chat: n % 3 !== 1, chatted: false });
    return order;
  }

  function state(rider) {
    let st = sims.get(rider.id);
    if (!st) {
      st = { pos: { lat: town.shop.lat, lng: town.shop.lng }, heading: 0, path: null, dist: 0, key: null, loadUntil: null, handUntil: null, jamUntil: 0 };
      sims.set(rider.id, st);
    }
    return st;
  }
  function goTo(st, target, key) {
    if (st.key === key && st.path) return;
    const r = graph.route(st.pos, target);
    st.path = r ? r.points : [st.pos, target];
    st.dist = 0;
    st.key = key;
  }
  function move(st, rider, dtSec) {
    const now = clock.now();
    // Rohan hits a jam every so often: that's where late deliveries come from.
    if (paceOf(rider) < 0.95 && now > st.jamUntil + 8 * 60_000 / speed && rng.chance(0.01)) st.jamUntil = now + rng.range(70, 110) * 1000;
    const jam = now < st.jamUntil ? 0.2 : 1;
    const v = Math.min(BASE_SPEED * speed * paceOf(rider) * jam * rng.range(0.85, 1.15), MAX_SIM_SPEED);
    st.dist += v * dtSec;
    const p = along(st.path, st.dist);
    st.pos = { lat: p.lat, lng: p.lng };
    st.heading = p.heading;
    st.v = v;
    return p.done;
  }

  async function tickRider(rider, dtSec) {
    const st = state(rider);
    const now = clock.now();
    const s = await shop();
    const active = await store.listRiderOrders(rider.id, { statuses: [...ACTIVE] });
    if (!active.length) {
      st.loadUntil = null;
      // Head back to the shop; not tracked (no active order, no location sharing).
      if (haversine(st.pos, s) > 15) {
        goTo(st, s, 'shop');
        move(st, rider, dtSec);
      }
      return;
    }
    let plan = tracking.state(rider.id)?.plan;
    if (!plan) plan = (await tracking.recompute(rider.id))?.plan;
    const first = plan?.[0];
    if (!first) return;
    if (first.kind === 'pickup') {
      if (haversine(st.pos, s) <= 25) {
        st.loadUntil ??= now + (rng.range(12, 25) * 1000 * 3) / Math.max(1, speed);
        if (now >= st.loadUntil) {
          st.loadUntil = null;
          for (const o of active.filter((x) => x.status === 'assigned')) await orders.transition(o.id, 'picked_up', { actor: 'rider', riderId: rider.id });
        }
      } else {
        goTo(st, s, 'shop');
        move(st, rider, dtSec);
      }
    } else {
      const o = active.find((x) => x.id === first.orderId);
      if (!o) return;
      if (o.status === 'arrived') {
        st.handUntil ??= now + rng.range(0.5, 1.0) * s.handlingSec * 1000;
        if (now >= st.handUntil) {
          st.handUntil = null;
          await finish(rider, o);
        }
      } else {
        goTo(st, o, o.id);
        move(st, rider, dtSec);
        const f = flags.get(o.id);
        if (f?.chat && !f.chatted && o.status === 'on_the_way') {
          f.chatted = true;
          const line = rng.pick(CUSTOMER_LINES);
          later(4000, () => chat.send(o, 'customer', line));
          later(11_000, () => chat.send(o, 'rider', rng.pick(RIDER_LINES)));
          if (rng.chance(0.3)) later(16_000, () => chat.send(o, 'shop', rng.pick(SHOP_LINES)));
        }
      }
    }
    // A fix from the "phone": a few metres of GPS noise, like the real thing.
    const noisy = offset(st.pos, rng.range(0, 4), rng.range(0, 360));
    await tracking.ingest(rider.id, [{ lat: noisy.lat, lng: noisy.lng, accuracy: Math.round(rng.range(5, 14)), heading: st.heading, speed: st.v ?? 0, at: now }]);
  }

  async function finish(rider, order) {
    const f = flags.get(order.id) ?? {};
    if (f.fail) {
      await orders.transition(order.id, 'failed', { actor: 'rider', riderId: rider.id, reason: rng.pick(FAIL_REASONS) });
      return;
    }
    if (f.fumble) {
      const wrong = String((Number(order.handoffCode) + 4321) % 10_000).padStart(4, '0');
      await orders.deliver(rider.id, order.id, { code: wrong }).catch(() => {});
    }
    await orders.deliver(rider.id, order.id, { code: order.handoffCode });
    if (rng.chance(0.8)) {
      later(rng.range(8, 30) * 1000, async () => {
        const fresh = await store.getOrder(order.id);
        const stars = fresh.deliveredLate ? rng.pick([3, 4, 4, 5]) : rng.pick([5, 5, 4, 5, 4]);
        await orders.rate(fresh, stars, rng.pick(RATING_COMMENTS));
      });
    }
  }

  async function tick() {
    if (running) return;
    running = true;
    try {
      const now = clock.now();
      for (const a of actions.splice(0).sort((x, y) => x.at - y.at)) {
        if (a.at <= now) await a.fn().catch(() => {});
        else actions.push(a);
      }
      const open = (await store.listOrders(shopId, { statuses: ['new', ...ACTIVE] })).length;
      if (now >= nextOrderAt) {
        if (open < maxOpen) await newOrder();
        nextOrderAt = now + (rng.range(28, 60) * 1000 * 3) / speed;
      }
      for (const r of await store.listRiders(shopId)) if (r.simulated) await tickRider(r, tickMs / 1000);
      // Anything left unassigned (all riders busy) gets another go.
      const s = await shop();
      if (s.autoAssign && (await store.listOrders(shopId, { statuses: ['new'] })).length) await orders.autoAssign(s, { actor: 'system' });
    } catch (err) {
      ctx.logger.warn?.(`[demo] ${err.message}`);
    } finally {
      running = false;
    }
  }

  /** Riders on shift, a few orders out, three riders already on the road. */
  async function warmUp() {
    for (const r of await store.listRiders(shopId)) if (r.status === 'offline') await ctx.accounts.setShift(r, true);
    for (let i = 0; i < 7; i++) await newOrder({ tight: i === 1 });
    const riders = (await store.listRiders(shopId)).filter((r) => r.simulated);
    for (const [i, r] of riders.entries()) {
      if (i === riders.length - 1) continue; // one rider is still loading at the shop
      const mine = await store.listRiderOrders(r.id, { statuses: ['assigned'] });
      if (!mine.length) continue;
      for (const o of mine) await orders.transition(o.id, 'picked_up', { actor: 'rider', riderId: r.id });
      const firstDrop = (await store.listRiderOrders(r.id, { statuses: ['picked_up'] }))[0];
      const st = state(r);
      goTo(st, firstDrop, firstDrop.id);
      st.dist = (0.25 + 0.15 * i) * (graph.route(st.pos, firstDrop)?.distanceM ?? 0);
      const p = along(st.path, st.dist);
      st.pos = { lat: p.lat, lng: p.lng };
      st.heading = p.heading;
      await tracking.ingest(r.id, [{ lat: p.lat, lng: p.lng, accuracy: 8, heading: p.heading, at: clock.now() }]);
    }
    nextOrderAt = clock.now() + 20_000;
  }

  return {
    warmUp,
    tick,
    newOrder,
    start() {
      timer = setInterval(tick, tickMs);
      timer.unref?.();
    },
    stop() {
      clearInterval(timer);
    },
  };
}
