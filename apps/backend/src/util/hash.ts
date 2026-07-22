import { createHash } from 'node:crypto';

/** Normalise a question so trivial variations hit the same cache entry. */
export function normalizeQuestion(question: string): string {
  return question.trim().toLowerCase().replace(/\s+/g, ' ');
}

/** Stable cache key for a (source, question) pair. */
export function questionHash(sourceId: string, question: string): string {
  return createHash('sha256')
    .update(`${sourceId}\n${normalizeQuestion(question)}`)
    .digest('hex');
}
