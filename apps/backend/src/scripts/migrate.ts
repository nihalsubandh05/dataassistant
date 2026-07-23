import { runMigrations, upsertDataSource } from '@ttsr/db';
import { config } from '../config.js';
import { logger } from '../logger.js';
import { getOrCreateDefaultOrgId, seedAdminIfNeeded } from '../services/auth.js';
import { appPool, sources } from '../services/sources.js';

/**
 * Migrate the app database and register the initial target data source from env.
 * Idempotent — safe to run repeatedly.
 */
async function main(): Promise<void> {
  logger.info('running app-database migrations...');
  const applied = await runMigrations(appPool, {
    embeddingDimensions: config.openai.embeddingDimensions,
  });
  logger.info({ applied: applied.length ? applied : 'none (up to date)' }, 'migrations complete');

  // The default organization owns any seed sources.
  const orgId = await getOrCreateDefaultOrgId();

  // Optionally register the demo Postgres source (only if configured). A clean
  // install skips this — users add their own sources through the UI.
  if (config.db.targetUrl) {
    await upsertDataSource(appPool, {
      id: config.db.initialSourceId,
      name: config.db.initialSourceName,
      orgId,
      engine: 'postgres',
      currency: config.db.initialSourceCurrency,
      connectionUrl: config.db.targetUrl,
    });
    logger.info({ id: config.db.initialSourceId, engine: 'postgres' }, 'registered Postgres source');
  } else {
    logger.info('TARGET_DATABASE_URL not set — clean install (no demo sources seeded)');
  }

  // Register the MongoDB (product catalog) source if configured.
  if (config.db.mongoUrl) {
    await upsertDataSource(appPool, {
      id: config.db.mongoSourceId,
      name: config.db.mongoSourceName,
      orgId,
      engine: 'mongodb',
      currency: config.db.mongoSourceCurrency,
      connectionUrl: config.db.mongoUrl,
    });
    logger.info({ id: config.db.mongoSourceId, engine: 'mongodb' }, 'registered MongoDB source');
  } else {
    logger.info('MONGO_DATABASE_URL not set — skipping MongoDB source registration');
  }

  // Bootstrap the first admin (from ADMIN_EMAIL / ADMIN_PASSWORD) if configured.
  await seedAdminIfNeeded();

  logger.info('run `npm run index` to embed the schemas of all registered sources');
  await sources.shutdown();
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    logger.error({ err }, 'migrate failed');
    process.exit(1);
  });
