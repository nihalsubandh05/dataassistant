import { logger } from '../logger.js';
import { redis } from './redis.js';

/**
 * Per-session conversation memory (Redis). Stores a short rolling window of
 * prior turns so the pipeline can resolve follow-up questions ("...and for last
 * year?"). Best-effort: if Redis is down, memory is simply empty and each
 * question is treated as standalone.
 */

export interface MemoryTurn {
  question: string;
  summary: string;
  sourceId: string;
}

const MAX_TURNS = 6;
const TTL_SECONDS = 60 * 60 * 2; // 2h

function key(sessionId: string): string {
  return `mem:${sessionId}`;
}

export async function getHistory(sessionId: string | undefined): Promise<MemoryTurn[]> {
  if (!redis || !sessionId) return [];
  try {
    const items = await redis.lrange(key(sessionId), -MAX_TURNS, -1);
    return items.map((s) => JSON.parse(s) as MemoryTurn);
  } catch (err) {
    logger.warn({ err }, 'memory read failed');
    return [];
  }
}

export async function appendTurn(sessionId: string | undefined, turn: MemoryTurn): Promise<void> {
  if (!redis || !sessionId) return;
  try {
    const k = key(sessionId);
    await redis.rpush(k, JSON.stringify(turn));
    await redis.ltrim(k, -MAX_TURNS, -1);
    await redis.expire(k, TTL_SECONDS);
  } catch (err) {
    logger.warn({ err }, 'memory write failed');
  }
}
