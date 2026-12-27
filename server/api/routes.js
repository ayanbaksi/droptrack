// The REST API. Three kinds of caller:
//   dispatcher  X-Dispatcher-Key header (or Authorization: Bearer dk_...)
//   rider       X-Rider-Token header (or Authorization: Bearer rt_...), from shop code + PIN
//   customer    the unguessable token in their tracking link, no login
import express from 'express';
import { createRateLimiter } from '../domain/ratelimit.js';
import { shopAnalytics, ordersCsv } from '../services/analytics.js';
import { radar, replayDay, replayDays, shiftPlan } from '../services/ops.js';
import { orderView, linkExpired, linkExpiresAt } from '../services/views.js';
import { AppError, fail, notFound } from '../services/errors.js';
import { ACTIVE } from '../../shared/status.js';
import { demoTown } from '../../shared/demotown.js';
import { OSM_ATTRIBUTION } from '../config.js';

const bearer = (req, prefix) => {
  const h = req.get('authorization') ?? '';
  return h.startsWith(`Bearer ${prefix}`) ? h.slice(7) : null;
};

export function apiRouter(ctx, { limits = {} } = {}) {
  const { store, clock, accounts, orders, chat, push, present, config } = ctx;
  const r = express.Router();
  const createLimiter = createRateLimiter({ windowMs: 3600_000, max: limits.createShop ?? 10, now: clock.now });

  const dispatcher = async (req, res, next) => {
    const shop = await accounts.authDispatcher(req.get('x-dispatcher-key') ?? bearer(req, 'dk_'));
    if (!shop) return res.status(401).json({ error: 'invalid_dispatcher_key' });
    req.shop = shop;
    next();
  };
  const rider = async (req, res, next) => {
    const auth = await accounts.authRider(req.get('x-rider-token') ?? bearer(req, 'rt_'));
    if (!auth) return res.status(401).json({ error: 'invalid_rider_token' });
    req.rider = auth.rider;
    req.shop = auth.shop;
    next();
  };
  const tracked = async (req, res, next) => {
    const order = await store.getOrderByToken(String(req.params.token));
    if (!order) return res.status(404).json({ error: 'link_not_found' });
    const shop = await store.getShop(order.shopId);
    if (linkExpired(order, shop, clock.now())) return res.status(410).json({ error: 'link_expired', shopName: shop.name, number: order.number, status: order.status, expiredAt: linkExpiresAt(order, shop) });
    req.order = order;
    req.shop = shop;
    next();
  };
  // The public demo shop's credentials are printed on the landing page, so nobody may rotate
  // them (or switch its riders off) and lock everyone else out.
  const notDemo = (req, res, next) => (req.shop.isDemo ? res.status(403).json({ error: 'demo_locked' }) : next());
  const riderOrder = async (req) => {
    const o = await store.getOrder(req.params.id);
    if (!o || o.riderId !== req.rider.id) notFound('order_not_found');
    return o;
  };

  // ------------------------------------------------------------------ public
  r.get('/health', (req, res) => res.json({ ok: true, time: clock.now(), demo: Boolean(config.demo) }));
  r.get('/config', async (req, res) => {
    const demo = config.demo ? await store.getSetting('demo_credentials') : null;
    res.json({
      demo: Boolean(config.demo),
      demoSpeed: config.demo ? config.demoSpeed : null,
      demoCredentials: demo,
      tileUrl: config.tileUrl ?? null,
      tileAttribution: config.tileAttribution ?? (config.tileUrl ? null : OSM_ATTRIBUTION),
      router: config.osrmUrl ? 'osrm' : 'straight-line',
      vapidPublicKey: push.publicKey,
    });
  });
  r.get('/demo-town', (req, res) => {
    res.set('cache-control', 'public, max-age=86400');
    res.json(demoTown());
  });
  // Demo only: a tracking link of a parcel that is out with a rider right now, so the landing
  // page can open a live customer view. Off (404) unless the server runs with DEMO=1.
  r.get('/demo/live-order', async (req, res) => {
    if (!config.demo) notFound('not_found');
    const creds = await store.getSetting('demo_credentials');
    const shop = creds ? await store.getShopByCode(creds.shopCode) : null;
    if (!shop) notFound('not_found');
    const rank = { on_the_way: 0, arrived: 1, picked_up: 2, assigned: 3 };
    const open = (await store.listOrders(shop.id, { statuses: Object.keys(rank) })).sort((a, b) => rank[a.status] - rank[b.status] || a.createdAt - b.createdAt);
    if (!open.length) notFound('no_live_order');
    res.json({ token: open[0].trackToken, number: open[0].number, status: open[0].status });
  });
  r.post('/shops', async (req, res) => {
    const lim = createLimiter.hit(req.ip);
    if (!lim.ok) fail(429, 'rate_limited');
    const { shop, dispatcherKey } = await accounts.createShop(req.body ?? {});
    res.status(201).json({ shop: present.shopView(shop, { full: true }), dispatcherKey });
  });

  // ------------------------------------------------------------------ dispatcher
  r.get('/shop', dispatcher, (req, res) => res.json({ shop: present.shopView(req.shop, { full: true }) }));
  r.patch('/shop', dispatcher, async (req, res) => res.json({ shop: present.shopView(await accounts.updateSettings(req.shop, req.body ?? {}), { full: true }) }));
  r.post('/shop/rotate-key', dispatcher, notDemo, async (req, res) => res.json({ dispatcherKey: await accounts.rotateDispatcherKey(req.shop) }));
  r.get('/board', dispatcher, async (req, res) => res.json(await present.board(req.shop)));

  r.get('/riders', dispatcher, async (req, res) => res.json({ riders: (await store.listRiders(req.shop.id)).map(present.riderLive) }));
  r.post('/riders', dispatcher, async (req, res) => {
    const { rider: created, pin } = await accounts.createRider(req.shop, req.body ?? {});
    res.status(201).json({ rider: present.riderLive(created), pin });
  });
  r.patch('/riders/:id', dispatcher, (req, res, next) => (req.body?.active === false ? notDemo(req, res, next) : next()), async (req, res) => res.json({ rider: present.riderLive(await accounts.updateRider(req.shop, req.params.id, req.body ?? {})) }));
  r.post('/riders/:id/rotate-pin', dispatcher, notDemo, async (req, res) => res.json({ pin: await accounts.rotatePin(req.shop, req.params.id) }));
  r.post('/riders/rotate-pins', dispatcher, notDemo, async (req, res) => res.json({ pins: await accounts.rotateAllPins(req.shop) }));
  r.get('/riders/:id/trail', dispatcher, async (req, res) => {
    const rd = await accounts.getRiderForShop(req.shop, req.params.id);
    res.json({ trail: await store.listTrail(rd.id, clock.now() - 2 * 3600_000) });
  });

  r.get('/orders', dispatcher, async (req, res) => {
    const days = Math.min(90, Math.max(1, Number(req.query.days) || 1));
    const statuses = req.query.status ? String(req.query.status).split(',') : undefined;
    res.json({ orders: (await store.listOrders(req.shop.id, { statuses, from: clock.now() - days * 86400_000, limit: 1000 })).map(orderView) });
  });
  r.post('/orders', dispatcher, async (req, res) => res.status(201).json({ order: orderView(await orders.create(req.shop, req.body ?? {})) }));
  r.get('/orders/:id', dispatcher, async (req, res) => res.json(await present.orderDetail(await orders.getForShop(req.shop, req.params.id))));
  r.patch('/orders/:id', dispatcher, async (req, res) => res.json({ order: orderView(await orders.edit(req.shop, req.params.id, req.body ?? {})) }));
  r.post('/orders/auto-assign', dispatcher, async (req, res) => res.json({ results: await orders.autoAssign(req.shop, { orderIds: req.body?.orderIds }) }));
  r.post('/orders/:id/assign', dispatcher, async (req, res) => res.json({ order: orderView(await orders.assign(req.shop, req.params.id, req.body?.riderId ?? null, { force: Boolean(req.body?.force) })) }));
  r.post('/orders/:id/status', dispatcher, async (req, res) => {
    await orders.getForShop(req.shop, req.params.id);
    res.json({ order: orderView(await orders.transition(req.params.id, req.body?.status, { actor: 'dispatcher', reason: req.body?.reason })) });
  });
  r.post('/orders/:id/override-delivery', dispatcher, async (req, res) => res.json({ order: orderView(await orders.overrideDelivery(req.shop, req.params.id, req.body?.reason)) }));
  r.post('/orders/:id/duplicate', dispatcher, async (req, res) => res.status(201).json({ order: orderView(await orders.duplicate(req.shop, req.params.id)) }));
  r.post('/orders/:id/messages', dispatcher, async (req, res) => res.status(201).json({ message: await chat.send(await orders.getForShop(req.shop, req.params.id), 'shop', req.body?.body) }));
  r.get('/orders/:id/photo', dispatcher, async (req, res) => {
    const o = await orders.getForShop(req.shop, req.params.id);
    const photo = await store.getPhoto(o.id);
    if (!photo) notFound('no_photo');
    res.type(photo.mime).set('cache-control', 'private, max-age=3600').send(photo.data);
  });

  r.get('/analytics', dispatcher, async (req, res) => res.json(await shopAnalytics({ store, shop: req.shop, now: clock.now(), days: Math.min(90, Math.max(7, Number(req.query.days) || 30)) })));
  r.get('/analytics/orders.csv', dispatcher, async (req, res) => {
    const days = Math.min(90, Math.max(1, Number(req.query.days) || 30));
    res.type('text/csv').attachment(`droptrack-${req.shop.code.toLowerCase()}-${days}d.csv`).send(await ordersCsv({ store, shop: req.shop, now: clock.now(), days }));
  });

  // ------------------------------------------------------------------ radar, replay, shift plan
  const router = (shop) => (shop.mapMode === 'demo' ? ctx.routers.demo : ctx.routers.real);
  r.get('/radar', dispatcher, async (req, res) => {
    const now = clock.now();
    const [open, riders] = await Promise.all([store.listOrders(req.shop.id, { statuses: ['new', ...ACTIVE] }), store.listRiders(req.shop.id)]);
    res.json({ now, items: radar({ shop: req.shop, orders: open, riders, dist: router(req.shop).estimate, now }) });
  });
  r.get('/replay', dispatcher, async (req, res) => {
    const now = clock.now();
    const recent = await store.listOrders(req.shop.id, { from: now - 31 * 86400_000, limit: 100_000 });
    const days = replayDays(recent, req.shop.timezone);
    const day = days.some((d) => d.day === req.query.day) ? req.query.day : (days[1] ?? days[0])?.day;
    // Road geometry only from the built-in street graph: a real shop's replay would mean
    // hundreds of calls to a routing service, so it draws straight lines instead.
    const route = req.shop.mapMode === 'demo' ? (p) => ctx.routers.demo.route(p) : async (p) => ({ points: p });
    const riders = await store.listRiders(req.shop.id, { includeInactive: true });
    res.json({ days, ...(day ? await replayDay({ shop: req.shop, riders, orders: recent, day, route }) : { day: null, legs: [], orders: [], riders: [] }) });
  });
  r.get('/shift-plan', dispatcher, async (req, res) => {
    const now = clock.now();
    res.json(shiftPlan({ shop: req.shop, now, orders: await store.listOrders(req.shop.id, { from: now - 57 * 86400_000, limit: 100_000 }) }));
  });

  r.post('/push/shop', dispatcher, async (req, res) => {
    if (!push.valid(req.body?.subscription)) fail(400, 'invalid_subscription');
    await push.subscribe('shop', req.shop.id, req.body.subscription);
    res.status(201).json({ ok: true });
  });
  r.delete('/push', async (req, res) => {
    if (typeof req.body?.endpoint === 'string') await push.unsubscribe(req.body.endpoint);
    res.json({ ok: true });
  });

  // ------------------------------------------------------------------ rider
  r.post('/rider/login', async (req, res) => {
    const { token, rider: rd, shop } = await accounts.riderLogin(req.body?.shopCode, req.body?.pin, req.ip);
    res.json({ token, rider: present.riderLive(rd), shop: present.shopView(shop) });
  });
  r.post('/rider/logout', rider, async (req, res) => {
    await accounts.logout(req.get('x-rider-token') ?? bearer(req, 'rt_'));
    res.json({ ok: true });
  });
  r.get('/rider/me', rider, async (req, res) => res.json(await present.riderPlan(req.rider)));
  r.post('/rider/shift', rider, async (req, res) => {
    await accounts.setShift(req.rider, Boolean(req.body?.online));
    res.json(await present.riderPlan(await store.getRider(req.rider.id)));
  });
  r.post('/rider/location', rider, async (req, res) => res.json(await ctx.tracking.ingest(req.rider.id, req.body?.points)));
  r.post('/rider/orders/:id/status', rider, async (req, res) => {
    const o = await riderOrder(req);
    if (req.body?.status === 'picked_up' && req.body?.all) {
      for (const x of await store.listRiderOrders(req.rider.id, { statuses: ['assigned'] })) await orders.transition(x.id, 'picked_up', { actor: 'rider', riderId: req.rider.id });
    } else await orders.transition(o.id, req.body?.status, { actor: 'rider', riderId: req.rider.id, reason: req.body?.reason });
    res.json(await present.riderPlan(await store.getRider(req.rider.id)));
  });
  r.post('/rider/orders/:id/deliver', rider, async (req, res) => {
    const o = await riderOrder(req);
    await orders.deliver(req.rider.id, o.id, { code: req.body?.code, photo: req.body?.photo });
    res.json(await present.riderPlan(await store.getRider(req.rider.id)));
  });
  r.post('/rider/orders/:id/messages', rider, async (req, res) => res.status(201).json({ message: await chat.send(await riderOrder(req), 'rider', req.body?.body) }));

  // ------------------------------------------------------------------ customer
  r.get('/track/:token', tracked, async (req, res) => res.json(await present.track(req.order)));
  r.post('/track/:token/messages', tracked, async (req, res) => res.status(201).json({ message: await chat.send(req.order, 'customer', req.body?.body) }));
  r.post('/track/:token/rating', tracked, async (req, res) => {
    await orders.rate(req.order, req.body?.stars, req.body?.comment);
    res.json(await present.track(await store.getOrder(req.order.id)));
  });
  r.post('/track/:token/push', tracked, async (req, res) => {
    if (!push.valid(req.body?.subscription)) fail(400, 'invalid_subscription');
    await push.subscribe('order', req.order.id, req.body.subscription);
    res.status(201).json({ ok: true });
  });
  r.get('/track/:token/photo', tracked, async (req, res) => {
    const photo = await store.getPhoto(req.order.id);
    if (!photo) notFound('no_photo');
    res.type(photo.mime).set('cache-control', 'private, max-age=3600').send(photo.data);
  });

  r.use((req, res) => res.status(404).json({ error: 'not_found' }));
  // eslint-disable-next-line no-unused-vars
  r.use((err, req, res, next) => {
    if (err instanceof AppError) return res.status(err.status).json({ error: err.code, ...err.extra });
    if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'invalid_json' });
    if (err.type === 'entity.too.large') return res.status(413).json({ error: 'too_large' });
    ctx.logger.error?.(err);
    res.status(500).json({ error: 'server_error' });
  });
  return r;
}
