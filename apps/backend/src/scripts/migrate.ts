import { runMigrations } from '@dataassistant/db';
import { config } from '../config.js';
import { logger } from '../logger.js';
import { seedAdminIfNeeded } from '../services/auth.js';
import { appPool, sources } from '../services/sources.js';

/**
 * Migrate the app database and bootstrap the first admin. Idempotent — safe to
 * run repeatedly. Data sources are added by admins through the UI, not here.
 */
async function main(): Promise<void> {
  logger.info('running app-database migrations...');
  const applied = await runMigrations(appPool, {
    embeddingDimensions: config.openai.embeddingDimensions,
  });
  logger.info({ applied: applied.length ? applied : 'none (up to date)' }, 'migrations complete');

  // Bootstrap the first admin (from ADMIN_EMAIL / ADMIN_PASSWORD) if configured.
  await seedAdminIfNeeded();

  await sources.shutdown();
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    logger.error({ err }, 'migrate failed');
    process.exit(1);
  });
