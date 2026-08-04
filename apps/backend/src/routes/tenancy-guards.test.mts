// Isolation guardrail: every data area must sit behind `requireAuth` in server.ts.
//
// Data routes scope queries by `activeOrgId(req)` = the session's org. If an area
// is ever mounted WITHOUT its `requireAuth` guard, unauthenticated requests reach
// the handler with no identity — a cross-tenant leak. `activeOrgId` now throws in
// that case (defense in depth), but this test stops the mistake one layer earlier
// by asserting the guard is present in the source. Runs with plain tsx (no DB).
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const server = readFileSync(resolve(here, '../server.ts'), 'utf8');

// Every area that serves tenant data. Public areas (health, auth) are excluded on
// purpose — auth handles its own per-route guards. Add a new data area here when
// you add its router; the test then insists it has a guard.
const PROTECTED_AREAS = [
  'ask',
  'sources',
  'connectors',
  'conversations',
  'audit',
  'export',
  'evals',
  'dashboards',
  'llm',
  'usage',
  'schedules',
];

let pass = 0;
let fail = 0;

for (const area of PROTECTED_AREAS) {
  // Matches: app.use("/api/<area>", requireAuth)  (single or double quotes)
  const guard = new RegExp(`app\\.use\\(\\s*['"]/api/${area}['"]\\s*,\\s*requireAuth\\s*\\)`);
  if (guard.test(server)) {
    pass++;
    console.log(`  ✓ /api/${area} is behind requireAuth`);
  } else {
    fail++;
    console.log(`  ✗ MISSING requireAuth guard for /api/${area}`);
  }
}

// Sanity: the middleware still fails closed rather than defaulting the org.
const mw = readFileSync(resolve(here, '../middleware/auth.ts'), 'utf8');
if (/config\.auth\.enabled[\s\S]*?throw new Error/.test(mw)) {
  pass++;
  console.log('  ✓ activeOrgId throws when auth is on but identity is absent');
} else {
  fail++;
  console.log('  ✗ activeOrgId no longer fails closed on missing identity');
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
