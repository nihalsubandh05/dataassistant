import { logger } from '../logger.js';
import { redis } from './redis.js';

/**
 * Redis-backed caches. Two namespaces:
 *   qc:*   query cache — a full pipeline result for a (source, question)
 *   llm:*  LLM response cache — a completion for an identical prompt
 *
 * All operations are best-effort: a Redis hiccup never fails a request.
 */

// ---------------------------------------------------------------------------
//  Query cache (skip the whole pipeline for a repeated question)
// ---------------------------------------------------------------------------

export async function getCachedResult(sourceKey: string, hash: string): Promise<unknown | null> {
  if (!redis) return null;
  try {
    const value = await redis.get(`qc:${sourceKey}:${hash}`);
    return value ? (JSON.parse(value) as unknown) : null;
  } catch (err) {
    logger.warn({ err }, 'query cache read failed');
    return null;
  }
}

export async function setCachedResult(
  sourceKey: string,
  hash: string,
  value: unknown,
  ttlSeconds: number,
): Promise<void> {
  if (!redis) return;
  try {
    await redis.set(`qc:${sourceKey}:${hash}`, JSON.stringify(value), 'EX', ttlSeconds);
  } catch (err) {
    logger.warn({ err }, 'query cache write failed');
  }
}

// ---------------------------------------------------------------------------
//  Generic JSON cache (used by the LLM response cache)
// ---------------------------------------------------------------------------

export async function cacheGetJson(key: string): Promise<unknown | null> {
  if (!redis) return null;
  try {
    const value = await redis.get(key);
    return value ? (JSON.parse(value) as unknown) : null;
  } catch {
    return null;
  }
}

export async function cacheSetJson(key: string, value: unknown, ttlSeconds: number): Promise<void> {
  if (!redis) return;
  try {
    await redis.set(key, JSON.stringify(value), 'EX', ttlSeconds);
  } catch {
    /* best-effort */
  }
}
