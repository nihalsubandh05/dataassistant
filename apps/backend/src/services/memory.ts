import type { Row } from '@dataassistant/shared';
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
  /** Column names of the answer's result (data turns only). */
  columns?: string[];
  /** A capped sample of the result rows, so follow-ups can reference the actual
   *  values ("how is X ranked 4th?") instead of re-querying blindly. */
  rows?: Row[];
}

/** Keep memory small: only the most recent turns, and a few rows each. */
const MAX_TURNS = 6;
const MAX_MEMORY_ROWS = 20;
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
    // Cap the stored rows so memory stays small.
    const trimmed: MemoryTurn = turn.rows
      ? { ...turn, rows: turn.rows.slice(0, MAX_MEMORY_ROWS) }
      : turn;
    await redis.rpush(k, JSON.stringify(trimmed));
    await redis.ltrim(k, -MAX_TURNS, -1);
    await redis.expire(k, TTL_SECONDS);
  } catch (err) {
    logger.warn({ err }, 'memory write failed');
  }
}
