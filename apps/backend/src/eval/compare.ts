import type { Row } from '@dataassistant/shared';

/**
 * Result-set comparison for accuracy tests — order-insensitive, numeric-tolerant
 * (rounds to 2 decimals), and ignores column names/order. Mirrors the CLI eval
 * harness so "correct" means the same thing everywhere.
 */
function norm(value: unknown): string {
  if (value === null || value === undefined) return 'NULL';
  if (typeof value === 'number') return (Math.round(value * 100) / 100).toString();
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  const n = Number(value);
  if (!Number.isNaN(n) && String(value).trim() !== '') return (Math.round(n * 100) / 100).toString();
  return String(value).trim();
}

function canonical(rows: Row[]): string {
  return rows
    .map((r) => JSON.stringify(Object.values(r).map(norm).sort()))
    .sort()
    .join('|');
}

export function resultsMatch(a: Row[], b: Row[]): boolean {
  return canonical(a) === canonical(b);
}
