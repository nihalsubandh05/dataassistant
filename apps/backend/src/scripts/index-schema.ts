import { listDataSources } from '@dataassistant/db';
import { shutdownEngines } from '../engines/index.js';
import { indexSource } from '../indexing/indexer.js';
import { logger } from '../logger.js';
import { redisShutdown } from '../services/redis.js';
import { appPool, sources } from '../services/sources.js';

/** Index (embed) the schema of every registered data source. */
async function main(): Promise<void> {
  const all = await listDataSources(appPool);
  if (all.length === 0) {
    logger.warn('no data sources registered — run `npm run migrate` first');
    await sources.shutdown();
    return;
  }

  for (const source of all) {
    logger.info({ id: source.id }, 'indexing schema...');
    const result = await indexSource(source);
    logger.info(
      { id: result.sourceId, chunks: result.indexedChunks, tookMs: result.tookMs, costUsd: result.usage.estimatedCostUsd },
      'indexed',
    );
  }

  await shutdownEngines();
  await sources.shutdown();
  await redisShutdown();
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    logger.error({ err }, 'indexing failed');
    process.exit(1);
  });
