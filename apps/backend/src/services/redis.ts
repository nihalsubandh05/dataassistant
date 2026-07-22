import Redis from 'ioredis';
import { config } from '../config.js';
import { logger } from '../logger.js';

/**
 * Shared Redis connection (ioredis). Backs the query cache, the rate limiter,
 * and the LLM response cache. If REDIS_URL is unset, `redis` is null and every
 * Redis-backed feature degrades gracefully (no cache, in-memory rate limit).
 */
export const redis: Redis | null = config.redis.url
  ? new Redis(config.redis.url, { maxRetriesPerRequest: 3, enableReadyCheck: true })
  : null;

if (redis) {
  redis.on('error', (err: Error) => logger.warn({ err: err.message }, 'redis error'));
  redis.once('ready', () => logger.info({ url: config.redis.url }, 'redis connected'));
} else {
  logger.info('REDIS_URL not set — Redis features disabled (caching + distributed rate-limit off)');
}

export async function redisShutdown(): Promise<void> {
  if (redis) await redis.quit().catch(() => {});
}
