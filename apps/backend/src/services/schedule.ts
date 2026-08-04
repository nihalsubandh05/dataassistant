import cronParser from 'cron-parser';
import type { ScheduleFrequency } from '@dataassistant/db';

// cron-parser v4 is CommonJS — the default import is the module namespace at
// runtime under ESM (a named import fails to resolve).
const { parseExpression } = cronParser;

export interface Cadence {
  frequency: ScheduleFrequency;
  hour: number;
  minute: number;
  weekday: number | null; // 0-6 (Sun-Sat), for 'weekly'
  timezone: string; // IANA, e.g. 'Asia/Kolkata'
}

/** Translate the friendly cadence to a cron expression (minute hour * * dow). */
function toCron(c: Cadence): string {
  const m = c.minute;
  const h = c.hour;
  if (c.frequency === 'weekdays') return `${m} ${h} * * 1-5`;
  if (c.frequency === 'weekly') return `${m} ${h} * * ${c.weekday ?? 1}`;
  return `${m} ${h} * * *`; // daily
}

/**
 * The next time this cadence fires after `from`, honoring the cadence's timezone
 * (DST-correct via cron-parser). Falls back to +1 day if the tz is invalid.
 */
export function computeNextRun(c: Cadence, from: Date = new Date()): Date {
  try {
    return parseExpression(toCron(c), { tz: c.timezone, currentDate: from }).next().toDate();
  } catch {
    return new Date(from.getTime() + 24 * 60 * 60 * 1000);
  }
}

/**
 * Reject if `p` doesn't settle within `ms`. Used to hard-cap how long the report
 * runner waits on any single schedule, so a trigger call always returns promptly.
 */
export function withTimeout<T>(p: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms);
    p.then(
      (v) => { clearTimeout(timer); resolve(v); },
      (e) => { clearTimeout(timer); reject(e); },
    );
  });
}
