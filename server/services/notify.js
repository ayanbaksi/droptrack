// Notifications: an in-app toast over the socket for whoever is connected, and Web Push for
// the browsers that subscribed (dispatchers for their shop, customers for their order).
export function createNotifier(ctx) {
  const { bus, clock } = ctx;
  const send = async (scope, id, payload) => {
    const n = { ...payload, at: clock.now() };
    bus.emit('notify', { scope, id, payload: n });
    if (payload.push && scope !== 'rider') {
      try {
        await ctx.push.send(scope, id, { title: n.title, body: n.body, url: n.url ?? (scope === 'shop' ? '/board' : '/'), tag: `${n.kind}-${n.orderId ?? id}` });
      } catch (err) {
        ctx.logger.warn?.(`[push] ${err.message}`);
      }
    }
    return n;
  };
  return {
    shop: (shopId, p) => send('shop', shopId, p),
    order: (orderId, p) => send('order', orderId, p),
    rider: (riderId, p) => send('rider', riderId, p),
  };
}
