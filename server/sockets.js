// Socket.IO: live updates in rooms.
//
//   shop:<id>    dispatchers of one shop: every order and rider change, alerts, chat
//   rider:<id>   a rider's own devices: their plan, chat, notifications
//   order:<id>   customers holding that order's tracking link: status, ETA, and the rider's
//                position only while the order is on board (see tracking.audience)
//
// Nothing is broadcast to everyone. Joining a room needs the same credential as the REST API.
import { AppError } from './services/errors.js';
import { linkExpired } from './services/views.js';
import { orderView } from './services/views.js';

const errOf = (err) => (err instanceof AppError ? { error: err.code, ...err.extra } : { error: 'server_error' });

export function attachSockets(ctx, io) {
  const { store, bus, accounts, orders, tracking, chat, present, clock } = ctx;
  const room = { shop: (id) => `shop:${id}`, rider: (id) => `rider:${id}`, order: (id) => `order:${id}` };

  io.on('connection', (socket) => {
    socket.data.shops = new Set();
    socket.data.riderId = null;
    socket.data.orders = new Map(); // orderId -> token
    const handle = (event, fn) =>
      socket.on(event, async (payload, ack) => {
        const reply = typeof ack === 'function' ? ack : () => {};
        try {
          reply(await fn(payload ?? {}));
        } catch (err) {
          if (!(err instanceof AppError)) ctx.logger.error?.(err);
          reply(errOf(err));
        }
      });

    handle('dispatch:join', async ({ key }) => {
      const shop = await accounts.authDispatcher(key);
      if (!shop) return { error: 'invalid_dispatcher_key' };
      socket.data.shops.add(shop.id);
      socket.join(room.shop(shop.id));
      return { ok: true, board: await present.board(shop) };
    });

    handle('rider:join', async ({ token }) => {
      const auth = await accounts.authRider(token);
      if (!auth) return { error: 'invalid_rider_token' };
      socket.data.riderId = auth.rider.id;
      socket.join(room.rider(auth.rider.id));
      return { ok: true, plan: await present.riderPlan(auth.rider) };
    });

    const requireRider = () => {
      if (!socket.data.riderId) throw new AppError(401, 'not_joined');
      return socket.data.riderId;
    };
    handle('rider:location', async ({ points }) => tracking.ingest(requireRider(), points));
    handle('rider:status', async ({ orderId, status, reason }) => {
      const riderId = requireRider();
      await orders.transition(orderId, status, { actor: 'rider', riderId, reason });
      return { ok: true };
    });

    handle('track:join', async ({ token }) => {
      const order = await store.getOrderByToken(String(token));
      if (!order) return { error: 'link_not_found' };
      const shop = await store.getShop(order.shopId);
      if (linkExpired(order, shop, clock.now())) return { error: 'link_expired' };
      socket.data.orders.set(order.id, token);
      socket.join(room.order(order.id));
      return { ok: true, view: await present.track(order) };
    });

    handle('chat:send', async ({ token, orderId, body }) => {
      if (token) {
        const order = await store.getOrderByToken(String(token));
        if (!order || socket.data.orders.get(order.id) !== token) return { error: 'not_joined' };
        return { ok: true, message: await chat.send(order, 'customer', body) };
      }
      const order = await store.getOrder(String(orderId));
      if (!order) return { error: 'order_not_found' };
      if (socket.data.riderId && order.riderId === socket.data.riderId) return { ok: true, message: await chat.send(order, 'rider', body) };
      if (socket.data.shops.has(order.shopId)) return { ok: true, message: await chat.send(order, 'shop', body) };
      return { error: 'not_allowed' };
    });
  });

  // ------------------------------------------------------------------ fan-out
  const safe = (fn) => (...args) => Promise.resolve(fn(...args)).catch((err) => ctx.logger.error?.(err));

  bus.on(
    'order',
    safe(async (order) => {
      io.to(room.shop(order.shopId)).emit('board:order', orderView(order));
      const fresh = await store.getOrder(order.id);
      io.to(room.order(order.id)).emit('track:update', await present.track(fresh));
    }),
  );
  bus.on(
    'rider',
    safe(async (rider) => {
      io.to(room.shop(rider.shopId)).emit('board:rider', present.riderLive(rider));
    }),
  );
  bus.on(
    'plan',
    safe(async (riderId) => {
      const rider = await store.getRider(riderId);
      if (rider) io.to(room.rider(riderId)).emit('rider:plan', await present.riderPlan(rider));
    }),
  );
  bus.on(
    'location',
    safe(async (riderId) => {
      const rider = await store.getRider(riderId);
      if (!rider) return;
      io.to(room.shop(rider.shopId)).emit('board:rider', present.riderLive(rider));
      // Only customers whose parcel is on board get the rider's position.
      for (const order of await tracking.audience(riderId)) io.to(room.order(order.id)).emit('track:location', present.trackLocation(order, rider));
      io.to(room.rider(riderId)).emit('rider:eta', { stops: tracking.state(riderId)?.plan ?? [] });
    }),
  );
  bus.on(
    'message',
    safe(async ({ order, message }) => {
      const payload = { orderId: order.id, message };
      io.to(room.shop(order.shopId)).emit('chat:message', payload);
      io.to(room.order(order.id)).emit('chat:message', { message });
      if (order.riderId) io.to(room.rider(order.riderId)).emit('chat:message', payload);
    }),
  );
  bus.on('notify', ({ scope, id, payload }) => io.to(room[scope](id)).emit('notify', payload));
  bus.on('shop', (shop) => io.to(room.shop(shop.id)).emit('board:shop', present.shopView(shop, { full: true })));
  bus.on('shop:key-rotated', (shopId) => {
    io.to(room.shop(shopId)).emit('auth:revoked', { reason: 'key_rotated' });
    io.in(room.shop(shopId)).socketsLeave(room.shop(shopId));
  });
  bus.on('rider:signed-out', (riderId) => {
    io.to(room.rider(riderId)).emit('auth:revoked', { reason: 'pin_rotated' });
    io.in(room.rider(riderId)).socketsLeave(room.rider(riderId));
  });
}
