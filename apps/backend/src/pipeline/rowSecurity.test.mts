// Standalone assertions for the row-level-security query rewriter (tsx).
// This is a security boundary: a missed table reference = a data leak, so we
// check every SQL shape (joins, subqueries, CTEs, unions, aggregates).
import { parse } from 'pgsql-ast-parser';
import { applyRowSecurity, RowSecurityError } from './rowSecurity.js';

const RULES = [{ table: 'orders', column: 'region', attribute: 'region' }];
const ATTRS = { region: 'East' };

let pass = 0;
let fail = 0;

/** The rewrite must (a) still parse and (b) filter every `orders` reference. */
function secured(sql: string, expectFilters: number, label: string) {
  let out: string;
  try {
    out = applyRowSecurity(sql, RULES, ATTRS);
  } catch (e) {
    fail++;
    console.log(`  ✗ THREW   ${label} — ${(e as Error).message}`);
    return;
  }
  const filters = (out.match(/region\s*=\s*\(?\s*'East'\s*\)?/gi) || []).length;
  let parses = true;
  try { parse(out); } catch { parses = false; }
  if (filters === expectFilters && parses) {
    pass++;
    console.log(`  ✓ SECURED ${label} (${filters} filter${filters === 1 ? '' : 's'})`);
  } else {
    fail++;
    console.log(`  ✗ LEAK?   ${label} — expected ${expectFilters} filters, got ${filters}, parses=${parses}`);
    console.log(`            ${out.replace(/\s+/g, ' ')}`);
  }
}

function denies(sql: string, attrs: Record<string, string>, label: string) {
  try {
    applyRowSecurity(sql, RULES, attrs);
    fail++;
    console.log(`  ✗ ALLOWED ${label} — should have been denied`);
  } catch (e) {
    if (e instanceof RowSecurityError) { pass++; console.log(`  ✓ DENIED  ${label}`); }
    else { fail++; console.log(`  ✗ WRONG   ${label} — ${(e as Error).message}`); }
  }
}

function unchanged(sql: string, label: string) {
  const out = applyRowSecurity(sql, RULES, ATTRS);
  if (!/region\s*=\s*\(?\s*'East'/i.test(out)) { pass++; console.log(`  ✓ UNTOUCHED ${label}`); }
  else { fail++; console.log(`  ✗ OVER-FILTERED ${label} — ${out.replace(/\s+/g, ' ')}`); }
}

console.log('Row-level security rewriter:');
// Each governed reference to `orders` must be filtered exactly once.
secured('SELECT * FROM orders', 1, 'plain select');
secured('SELECT SUM(amount) FROM orders', 1, 'aggregate (reads only filtered rows)');
secured('SELECT o.id, c.name FROM orders o JOIN customers c ON c.id = o.customer_id', 1, 'join (governed + non-governed)');
secured('SELECT * FROM (SELECT * FROM orders) x', 1, 'subquery in FROM');
secured('SELECT * FROM customers WHERE id IN (SELECT customer_id FROM orders)', 1, 'subquery in WHERE');
secured('WITH x AS (SELECT * FROM orders) SELECT * FROM x', 1, 'CTE');
secured('SELECT id FROM orders UNION SELECT id FROM orders', 2, 'union (both sides)');
secured('SELECT * FROM orders o1 JOIN orders o2 ON o1.id = o2.parent_id', 2, 'self-join (both aliases)');

// No governed table touched → untouched.
unchanged('SELECT * FROM customers', 'non-governed table only');

// Fail-closed: governed table used, but the member has no matching attribute.
denies('SELECT * FROM orders', {}, 'missing attribute → deny');
denies('SELECT * FROM orders', { region: '' }, 'blank attribute → deny');

// Injection safety: a malicious attribute value must be escaped, not executed.
(() => {
  const out = applyRowSecurity('SELECT * FROM orders', RULES, { region: "East'; DROP TABLE users;--" });
  let parses = true;
  try { parse(out); } catch { parses = false; }
  // The dangerous value survives only as an escaped string literal, and it parses
  // as a single statement (no injected DROP).
  const safe = parses && !/drop\s+table/i.test(out.replace(/'[^']*'/g, "''"));
  if (safe) { pass++; console.log('  ✓ ESCAPED injection attempt in attribute value'); }
  else { fail++; console.log(`  ✗ INJECTION ${out}`); }
})();

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
