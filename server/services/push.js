// Web Push with VAPID. Keys come from the environment, or are generated once and kept in the
// store so subscriptions survive restarts. `webPush` is injectable (tests use a fake).
import * as realWebPush from 'web-push';

export function createPushService({ store, clock, webPush = realWebPush.default ?? realWebPush, publicKey, privateKey, subject, logger = console }) {
  let keys = null;
  return {
    async init() {
      if (publicKey && privateKey) keys = { publicKey, privateKey };
      else {
        keys = await store.getSetting('vapid');
        if (!keys) {
          keys = webPush.generateVAPIDKeys();
          await store.setSetting('vapid', keys);
        }
      }
      webPush.setVapidDetails(subject, keys.publicKey, keys.privateKey);
      return keys.publicKey;
    },
    get publicKey() {
      return keys?.publicKey ?? null;
    },
    valid(sub) {
      return Boolean(
        sub &&
          typeof sub.endpoint === 'string' &&
          /^https:\/\//.test(sub.endpoint) &&
          sub.endpoint.length < 1000 &&
          typeof sub.keys?.p256dh === 'string' &&
          typeof sub.keys?.auth === 'string' &&
          sub.keys.p256dh.length < 200 &&
          sub.keys.auth.length < 100,
      );
    },
    subscribe: (scope, targetId, sub) => store.savePushSubscription({ endpoint: sub.endpoint, scope, targetId, keys: { p256dh: sub.keys.p256dh, auth: sub.keys.auth }, createdAt: clock.now() }),
    unsubscribe: (endpoint) => store.deletePushSubscription(endpoint),
    /** Send to every subscription of a shop or an order. Gone subscriptions (404/410) are removed. */
    async send(scope, targetId, payload) {
      const subs = await store.listPushSubscriptions(scope, targetId);
      const result = { sent: 0, removed: 0, failed: 0 };
      const body = JSON.stringify(payload);
      await Promise.all(
        subs.map(async (s) => {
          try {
            await webPush.sendNotification({ endpoint: s.endpoint, keys: s.keys }, body, { TTL: 900, urgency: 'high', topic: payload.tag?.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 32) || undefined });
            result.sent++;
          } catch (err) {
            if (err.statusCode === 404 || err.statusCode === 410) {
              await store.deletePushSubscription(s.endpoint);
              result.removed++;
            } else {
              result.failed++;
              logger.warn?.(`[push] send failed: ${err.statusCode ?? ''} ${err.message}`);
            }
          }
        }),
      );
      return result;
    },
  };
}
