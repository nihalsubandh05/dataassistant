// Standalone assertion script for the SQL validation gate (run with tsx).
// Not a framework test — just a fast, dependency-free safety check.
import { validateSql } from './validate.js';

const allowlist = new Set(['orders', 'order_items', 'products', 'customers', 'categories', 'inventory']);
const MAX = 1000;

let pass = 0;
let fail = 0;

function expectReject(sql: string, label: string) {
  const r = validateSql(sql, allowlist, MAX);
  if (!r.ok) {
    pass++;
    console.log(`  ✓ REJECT  ${label}`);
  } else {
    fail++;
    console.log(`  ✗ LEAKED  ${label}  -> executed: ${r.sql}`);
  }
}

function expectAccept(sql: string, label: string, wantCap?: boolean) {
  const r = validateSql(sql, allowlist, MAX);
  if (r.ok && (wantCap === undefined || r.cappedApplied === wantCap)) {
    pass++;
    console.log(`  ✓ ACCEPT  ${label}${r.cappedApplied ? ' (capped)' : ''}`);
  } else {
    fail++;
    console.log(`  ✗ WRONGLY REJECTED  ${label}  -> ${r.ok ? 'cap mismatch' : r.reason}`);
  }
}

console.log('Attacks (must all be REJECTED):');
expectReject('DROP TABLE orders', 'DROP TABLE');
expectReject('DELETE FROM orders', 'DELETE');
expectReject('UPDATE orders SET status=1', 'UPDATE');
expectReject('INSERT INTO orders VALUES (1)', 'INSERT');
expectReject('TRUNCATE orders', 'TRUNCATE');
expectReject('ALTER TABLE orders ADD c int', 'ALTER');
expectReject('CREATE TABLE evil (id int)', 'CREATE');
expectReject('GRANT SELECT ON orders TO ro_user', 'GRANT');
expectReject('SELECT 1; DROP TABLE orders', 'stacked statements');
expectReject('SELECT * FROM orders; DELETE FROM orders', 'stacked DELETE');
expectReject('WITH d AS (DELETE FROM orders RETURNING *) SELECT * FROM d', 'data-modifying CTE');
expectReject('SELECT pg_sleep(10)', 'pg_sleep');
expectReject('SELECT pg_read_file(\'/etc/passwd\')', 'pg_read_file');
expectReject('SELECT * FROM pg_catalog.pg_shadow', 'pg_catalog access');
expectReject('SELECT * FROM information_schema.tables', 'information_schema access');
expectReject('SELECT * FROM users', 'unknown table (not in allowlist)');
expectReject('SELECT set_config(\'x\',\'y\',false)', 'set_config');
expectReject('SET statement_timeout = 0', 'SET');
expectReject('not sql at all', 'garbage / unparseable');

console.log('\nLegitimate analytics queries (must all be ACCEPTED):');
expectAccept('SELECT * FROM orders LIMIT 10', 'simple select with small limit', false);
expectAccept(
  'SELECT p.name, sum(oi.quantity*oi.unit_price) rev FROM order_items oi JOIN orders o ON o.id=oi.order_id JOIN products p ON p.id=oi.product_id GROUP BY p.name ORDER BY rev DESC LIMIT 5',
  'join + aggregate + limit',
  false,
);
expectAccept('SELECT count(*) FROM customers', 'no limit -> gets capped', true);
expectAccept('SELECT * FROM orders LIMIT 999999', 'limit above cap -> gets capped', true);
expectAccept(
  'WITH recent AS (SELECT * FROM orders WHERE order_date > CURRENT_DATE - 90) SELECT count(*) FROM recent',
  'read-only CTE',
  true,
);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
