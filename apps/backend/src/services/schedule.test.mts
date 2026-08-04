// Scheduling math + the runner's hard-timeout mechanism. DB-free (schedule.ts
// imports no pool), runs with plain tsx.
import { computeNextRun, withTimeout } from './schedule.js';

let pass = 0;
let fail = 0;
const ok = (cond: boolean, label: string) => {
  if (cond) { pass++; console.log(`  ✓ ${label}`); }
  else { fail++; console.log(`  ✗ ${label}`); }
};

// --- next-run: timezone + cadence correctness ---
const from = new Date('2026-08-04T12:00:00Z'); // Tue noon UTC
ok(
  computeNextRun({ frequency: 'daily', hour: 8, minute: 0, weekday: null, timezone: 'Asia/Kolkata' }, from).toISOString() === '2026-08-05T02:30:00.000Z',
  'daily 08:00 IST resolves to 02:30 UTC next day',
);
ok(
  computeNextRun({ frequency: 'weekly', hour: 7, minute: 30, weekday: 1, timezone: 'UTC' }, from).toISOString() === '2026-08-10T07:30:00.000Z',
  'weekly Monday 07:30 UTC lands on the next Monday',
);
ok(
  computeNextRun({ frequency: 'daily', hour: 8, minute: 0, weekday: null, timezone: 'UTC' }, from).getTime() > from.getTime(),
  'next run is always in the future',
);

// --- withTimeout: the "always exits" guarantee ---
await (async () => {
  // A fast promise resolves normally.
  const quick = await withTimeout(Promise.resolve('done'), 1000, 'quick');
  ok(quick === 'done', 'withTimeout resolves a fast promise');

  // A slow promise rejects at the deadline (does not hang).
  const started = Date.now();
  let rejected = false;
  try {
    await withTimeout(new Promise((r) => setTimeout(r, 5000)), 100, 'slow');
  } catch (e) {
    rejected = true;
    ok(/timed out/.test((e as Error).message), 'withTimeout rejects with a timeout error');
  }
  ok(rejected, 'withTimeout rejects a slow promise');
  ok(Date.now() - started < 1000, 'withTimeout rejects promptly (not after the slow promise)');
})();

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
