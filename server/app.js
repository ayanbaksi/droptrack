// Wires the store, services, REST API and Socket.IO together. Everything with a side effect
// (clock, web-push, routers) is injectable so tests can drive it by hand.
import { EventEmitter } from 'node:events';
import { createServer } from 'node:http';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { Server } from 'socket.io';
import { createRouters } from './routing/index.js';
import { createPushService } from './services/push.js';
import { createNotifier } from './services/notify.js';
import { createAccounts } from './services/accounts.js';
import { createOrders } from './services/orders.js';
import { createTracking } from './services/tracking.js';
import { createChat } from './services/chat.js';
import { createPresenter } from './services/present.js';
import { apiRouter } from './api/routes.js';
import { attachSockets } from './sockets.js';

export const realClock = { now: () => Date.now() };
const here = path.dirname(fileURLToPath(import.meta.url));

export function createApp({ store, clock = realClock, config = {}, webPush, routers, logger = console, limits = {} }) {
  const bus = new EventEmitter();
  bus.setMaxListeners(100);
  const ctx = { store, clock, bus, logger, config };
  ctx.routers = routers ?? createRouters({ osrmUrl: config.osrmUrl, roadFactor: config.roadFactor, logger });
  ctx.push = createPushService({ store, clock, webPush, publicKey: config.vapidPublicKey, privateKey: config.vapidPrivateKey, subject: config.vapidSubject ?? 'mailto:droptrack@example.com', logger });
  ctx.notify = createNotifier(ctx);
  ctx.accounts = createAccounts(ctx, limits.login ? { loginLimit: limits.login } : undefined);
  ctx.orders = createOrders(ctx);
  ctx.tracking = createTracking(ctx);
  ctx.chat = createChat(ctx, limits.chat);
  ctx.present = createPresenter(ctx);

  const app = express();
  app.disable('x-powered-by');
  if (config.trustProxy) app.set('trust proxy', 1);
  app.use(express.json({ limit: '1mb' }));
  app.use((req, res, next) => {
    res.set('x-content-type-options', 'nosniff');
    res.set('referrer-policy', 'no-referrer');
    next();
  });
  app.use('/api', apiRouter(ctx, { limits }));

  const dist = config.clientDist ?? path.join(here, '..', 'client', 'dist');
  if (existsSync(dist)) {
    app.use(express.static(dist, { index: false, maxAge: '1h', setHeaders: (res, p) => /\/assets\//.test(p) && res.set('cache-control', 'public, max-age=31536000, immutable') }));
    app.get('/{*path}', (req, res) => res.sendFile(path.join(dist, 'index.html')));
  }

  const httpServer = createServer(app);
  const io = new Server(httpServer, { serveClient: false, maxHttpBufferSize: 1e6, cors: config.corsOrigin ? { origin: config.corsOrigin } : undefined });
  attachSockets(ctx, io);

  let prune = null;
  return {
    app,
    httpServer,
    io,
    ctx,
    async start() {
      await ctx.push.init();
      const days = config.trailDays ?? 7;
      prune = setInterval(() => ctx.tracking.prune(clock.now() - days * 86400_000).catch(() => {}), 3600_000);
      prune.unref();
    },
    async close() {
      clearInterval(prune);
      io.close();
      await new Promise((resolve) => (httpServer.listening ? httpServer.close(() => resolve()) : resolve()));
    },
  };
}
