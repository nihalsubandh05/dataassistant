const fullNumber = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 });
const compactNumber = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 });

export function formatValue(value: unknown): string {
  if (value === null || value === undefined) return '—';
  if (typeof value === 'number') return fullNumber.format(value);
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  return String(value);
}

/** Compact tick formatter for chart axes (1,240,000 -> 1.2M). */
export function formatTick(value: unknown): string {
  if (typeof value === 'number') return compactNumber.format(value);
  const s = String(value ?? '');
  return s.length > 14 ? `${s.slice(0, 13)}…` : s;
}

export function formatCost(usd: number): string {
  if (usd === 0) return '$0';
  if (usd < 0.01) return `$${usd.toFixed(4)}`;
  return `$${usd.toFixed(3)}`;
}

export function formatMs(ms: number): string {
  return ms >= 1000 ? `${(ms / 1000).toFixed(1)}s` : `${Math.round(ms)}ms`;
}
