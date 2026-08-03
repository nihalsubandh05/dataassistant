// Standalone end-to-end check of the SQLite connector + the plugin registry.
import type { DataSourceRow } from '@dataassistant/db';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getConnectorPlugin, listConnectorPlugins } from './index.js';

const path = join(tmpdir(), `da-sqlite-test-${Date.now()}.db`);

// 1) create a sample database file
const seed = new DatabaseSync(path);
seed.exec(`
  CREATE TABLE customers (id INTEGER PRIMARY KEY, name TEXT NOT NULL, city TEXT);
  CREATE TABLE orders (id INTEGER PRIMARY KEY, customer_id INTEGER REFERENCES customers(id), amount REAL);
`);
seed.prepare('INSERT INTO customers (name, city) VALUES (?, ?)').run('Aarav', 'Mumbai');
seed.prepare('INSERT INTO customers (name, city) VALUES (?, ?)').run('Diya', 'Delhi');
seed.prepare('INSERT INTO orders (customer_id, amount) VALUES (?, ?)').run(1, 1200.5);
seed.prepare('INSERT INTO orders (customer_id, amount) VALUES (?, ?)').run(1, 800);
seed.prepare('INSERT INTO orders (customer_id, amount) VALUES (?, ?)').run(2, 500);
seed.close();

const source: DataSourceRow = {
  id: 'test-sqlite',
  name: 'Test SQLite',
  orgId: null,
  engine: 'sqlite',
  currency: '$',
  description: null,
  instructions: null,
  accessScope: null,
  visibility: 'everyone',
  connectionUrl: `sqlite:${path}`,
  lastIndexedAt: null,
};

let fail = 0;
const ok = (cond: boolean, label: string) => {
  console.log(`  ${cond ? '✓' : '✗'} ${label}`);
  if (!cond) fail++;
};

// 2) the plugin registry knows about sqlite (and the full catalog)
const plugin = getConnectorPlugin('sqlite')!;
ok(!!plugin?.create, 'sqlite is registered with a runnable factory');
const catalog = listConnectorPlugins();
ok(catalog.length >= 10, `catalog has ${catalog.length} connectors`);
ok(catalog.some((c) => c.status === 'coming-soon'), 'catalog includes coming-soon connectors');

// 3) instantiate the connector and exercise it
const engine = plugin.create!(source);

const entities = await engine.introspect();
ok(entities.length === 2, `introspected 2 tables (${entities.map((e) => e.name).join(', ')})`);
ok(
  (entities.find((e) => e.name === 'orders')!.metadata as any).foreignKeys.length === 1,
  'discovered the orders → customers foreign key',
);

const allow = await engine.getAllowlist();
ok(allow.has('customers') && allow.has('orders'), 'allowlist = {customers, orders}');

// validate + execute a real aggregation
const v = engine.validate(
  'SELECT c.city, sum(o.amount) AS revenue FROM orders o JOIN customers c ON c.id=o.customer_id GROUP BY c.city',
  allow,
  1000,
);
ok(v.ok, 'valid read-only SELECT passes the gate');
if (v.ok) {
  const result = await engine.execute(v.query);
  console.log('    rows:', JSON.stringify(result.rows));
  ok(result.rowCount === 2, 'executed → 2 rows (revenue by city)');
  const mumbai = result.rows.find((r) => r.city === 'Mumbai');
  ok(mumbai?.revenue === 2000.5, `Mumbai revenue = 2000.5 (got ${mumbai?.revenue})`);
}

// the gate still blocks writes on this connector
const bad = engine.validate('DELETE FROM customers', allow, 1000);
ok(!bad.ok, 'DELETE is rejected by the validation gate');

await engine.close();
console.log(`\n${fail === 0 ? 'ALL PASSED' : fail + ' FAILED'}`);
process.exit(fail === 0 ? 0 : 1);
