import Redis from 'ioredis';
import { config } from '../config.js';
import { logger } from '../logger.js';

/**
 * Shared Redis connection (ioredis). Backs the query cache, the rate limiter,
 * and the LLM response cache. If REDIS_URL is unset, `redis` is null and every
 * Redis-backed feature degrades gracefully (no cache, in-memory rate limit).
 */
export const redis: Redis | null = config.redis.url
  ? new Redis(config.redis.url, {
      // Fail a command after one retry rather than hanging.
      maxRetriesPerRequest: 1,
      enableReadyCheck: true,
      // CRITICAL for resilience: when disconnected, reject commands immediately
      // instead of queueing them. A full offline queue that later rejects en
      // masse is what turns a Redis blip into a process crash. Our callers treat
      // a rejection as "cache miss / no memory" and degrade gracefully.
      enableOfflineQueue: false,
      // Keep reconnecting forever with capped backoff so a recovered Redis is
      // picked up automatically.
      retryStrategy: (times) => Math.min(times * 200, 5000),
    })
  : null;

if (redis) {
  // An 'error' listener is REQUIRED — without one, ioredis errors become
  // uncaught exceptions. We only log; features degrade, the server stays up.
  redis.on('error', (err: Error) => logger.warn({ err: err.message }, 'redis error (degrading gracefully)'));
  redis.on('ready', () => logger.info({ url: config.redis.url }, 'redis connected'));
  redis.on('end', () => logger.warn('redis connection ended — cache/memory off until it reconnects'));
} else {
  logger.info('REDIS_URL not set — Redis features disabled (caching + distributed rate-limit off)');
}

export async function redisShutdown(): Promise<void> {
  if (redis) await redis.quit().catch(() => {});
}
