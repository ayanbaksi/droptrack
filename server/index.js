import { createSqliteStore } from './store/sqlite.js';
import { createApp } from './app.js';
import { readConfig } from './config.js';
import { seedDemo, DEMO_SHOP_CODE, DEMO_DISPATCHER_KEY } from './demo/seed.js';
import { createSimulator } from './demo/simulator.js';
import { RIDERS } from './demo/data.js';

const config = readConfig();
// The demo starts fresh on every boot unless DATABASE_FILE is set explicitly.
const file = config.demo && !process.env.DATABASE_FILE ? ':memory:' : config.databaseFile;
const store = createSqliteStore(file);
const created = createApp({ store, config });
await created.start();

let sim = null;
if (config.demo) {
  const { shop, seeded } = await seedDemo(created.ctx, { seed: config.demoSeed });
  await store.setSetting('demo_credentials', { shopCode: DEMO_SHOP_CODE, dispatcherKey: DEMO_DISPATCHER_KEY, riders: RIDERS.map((r) => ({ name: r.name, pin: r.pin })) });
  sim = createSimulator(created.ctx, { shopId: shop.id, speed: config.demoSpeed, seed: config.demoSeed });
  if (seeded) await sim.warmUp();
  sim.start();
  console.log(`Demo town: ${shop.name} (shop code ${DEMO_SHOP_CODE}), 30 days of history, simulator at ${config.demoSpeed}x.`);
}

created.httpServer.listen(config.port, () => {
  console.log(`DropTrack listening on http://localhost:${config.port}${config.demo ? ' (demo town)' : ''}`);
});

let stopping = false;
const shutdown = async () => {
  if (stopping) return;
  stopping = true;
  sim?.stop();
  await created.close();
  await store.close();
  process.exit(0);
};
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
