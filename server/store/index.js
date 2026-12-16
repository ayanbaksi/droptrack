// Picks the store from the environment, in one place: PostgreSQL when DATABASE_URL is set,
// SQLite otherwise. Never log the URL: it carries the database password.
import { createSqliteStore } from './sqlite.js';

export async function openStore(config, { logger = console } = {}) {
  if (config.databaseUrl) {
    const { createPostgresStore } = await import('./postgres.js');
    const store = await createPostgresStore(config.databaseUrl, { logger });
    logger.log('Storage: PostgreSQL');
    return store;
  }
  // The demo starts fresh on every boot unless DATABASE_FILE is set explicitly.
  const file = config.demo && !config.databaseFileSet ? ':memory:' : config.databaseFile;
  const store = createSqliteStore(file);
  logger.log(`Storage: SQLite (${file === ':memory:' ? 'in memory' : file})`);
  return store;
}
