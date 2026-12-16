// Per-order chat between the customer, the rider and the shop. Rate limited per sender per
// order (a burst limit and an hourly cap) and closed once the tracking link expires.
import { createRateLimiter } from '../domain/ratelimit.js';
import { ACTIVE } from '../../shared/status.js';
import { linkExpired } from './views.js';
import { fail } from './errors.js';

export const CHAT_LIMITS = { burst: { windowMs: 15_000, max: 5 }, hourly: { windowMs: 3600_000, max: 60 }, maxLength: 500 };

export function createChat(ctx, limits = CHAT_LIMITS) {
  const { store, clock, bus } = ctx;
  const burst = createRateLimiter({ ...limits.burst, now: clock.now });
  const hourly = createRateLimiter({ ...limits.hourly, now: clock.now });

  return {
    async send(order, sender, text) {
      const body = String(text ?? '').trim();
      if (!body) fail(400, 'empty_message');
      if (body.length > limits.maxLength) fail(400, 'message_too_long', { max: limits.maxLength });
      const shop = await store.getShop(order.shopId);
      if (linkExpired(order, shop, clock.now())) fail(410, 'chat_closed');
      if (sender === 'rider' && !ACTIVE.has(order.status) && order.status !== 'delivered') fail(409, 'chat_closed');
      const key = `${order.id}:${sender}`;
      const b = burst.hit(key);
      const h = hourly.hit(key);
      if (!b.ok || !h.ok) fail(429, 'rate_limited', { retryAfterMs: Math.max(0, (b.ok ? h.resetAt : b.resetAt) - clock.now()) });
      const message = await store.addMessage({ orderId: order.id, sender, body, at: clock.now() });
      bus.emit('message', { order, message });
      const who = { customer: order.customerName.split(' ')[0], rider: 'Rider', shop: shop.name }[sender];
      if (sender !== 'shop') await ctx.notify.shop(shop.id, { kind: 'chat', title: `#${order.number} · ${who}`, body, orderId: order.id, push: false, quiet: true });
      if (sender !== 'rider' && order.riderId && ACTIVE.has(order.status)) await ctx.notify.rider(order.riderId, { kind: 'chat', title: `#${order.number} · ${who}`, body, orderId: order.id });
      if (sender !== 'customer') await ctx.notify.order(order.id, { kind: 'chat', title: `Message from ${sender === 'rider' ? 'your rider' : shop.name}`, body, push: false });
      return message;
    },
  };
}
