/**
 * Golden-question eval harness (multi-engine).
 *
 * For each question it asks the running backend (the full RAG pipeline), then
 * computes a known-correct reference and compares result SETS — order-insensitive,
 * numeric-tolerant, ignoring column names/order. References come in three flavours:
 *   - referenceSql       → run against Postgres (sales)
 *   - referenceMongo     → run an aggregation against MongoDB (catalog)
 *   - referenceFederated → join Postgres + Mongo in JS (independent of the app)
 *
 * Prereqs: docker up, migrate, index, and the backend running with a real key.
 *   npm run eval
 */
import { createTargetPool, type Pool } from '@dataassistant/db';
import type { QueryResult, StreamEvent } from '@dataassistant/shared';
import { config as loadEnv } from 'dotenv';
import { MongoClient } from 'mongodb';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
loadEnv({ path: path.resolve(here, '../.env') });

const API_BASE = process.env.EVAL_API_BASE ?? 'http://localhost:4000';
const TARGET_URL = process.env.TARGET_DATABASE_URL;
const MONGO_URL = process.env.MONGO_DATABASE_URL;

type Row = Record<string, unknown>;

interface ReferenceFederated {
  sql: string;
  mongoCollection: string;
  joinKey: string;
  dimension: string;
  measureColumn: string;
  as: string;
  descending?: boolean;
  limit?: number;
}
interface GoldenQuestion {
  id: string;
  question: string;
  sourceId?: string;
  referenceSql?: string;
  referenceMongo?: { collection: string; pipeline: object[] };
  referenceFederated?: ReferenceFederated;
}

function norm(value: unknown): string {
  if (value === null || value === undefined) return 'NULL';
  if (typeof value === 'number') return (Math.round(value * 100) / 100).toString();
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  const n = Number(value);
  if (!Number.isNaN(n) && String(value).trim() !== '') return (Math.round(n * 100) / 100).toString();
  return String(value).trim();
}
function canonical(rows: Row[]): string {
  return rows.map((r) => JSON.stringify(Object.values(r).map(norm).sort())).sort().join('|');
}

async function ask(question: string, sourceId?: string): Promise<QueryResult> {
  const res = await fetch(`${API_BASE}/api/ask`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ question, ...(sourceId ? { sourceId } : {}) }),
  });
  if (!res.ok || !res.body) throw new Error(`ask failed: HTTP ${res.status}`);
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let result: QueryResult | null = null;
  let errored: string | null = null;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let idx = buffer.indexOf('\n\n');
    while (idx !== -1) {
      const line = buffer.slice(0, idx).split('\n').find((l) => l.startsWith('data:'));
      buffer = buffer.slice(idx + 2);
      if (line) {
        const event = JSON.parse(line.slice(5).trim()) as StreamEvent;
        if (event.type === 'result') result = event.result;
        if (event.type === 'error') errored = event.message;
      }
      idx = buffer.indexOf('\n\n');
    }
  }
  if (errored) throw new Error(errored);
  if (!result) throw new Error('no result event received');
  return result;
}

/** Compute the reference rows for a question, independent of the app. */
async function referenceRows(q: GoldenQuestion, pg: Pool, mongoDb: import('mongodb').Db): Promise<Row[]> {
  if (q.referenceSql) {
    return (await pg.query(q.referenceSql)).rows as Row[];
  }
  if (q.referenceMongo) {
    return (await mongoDb
      .collection(q.referenceMongo.collection)
      .aggregate(q.referenceMongo.pipeline)
      .toArray()) as Row[];
  }
  if (q.referenceFederated) {
    const f = q.referenceFederated;
    const sqlRows = (await pg.query(f.sql)).rows as Row[]; // e.g. {sku, revenue}
    const dimByKey = new Map<string, string>();
    const docs = await mongoDb
      .collection(f.mongoCollection)
      .find({}, { projection: { [f.joinKey]: 1, [f.dimension]: 1, _id: 0 } })
      .toArray();
    for (const d of docs) dimByKey.set(String(d[f.joinKey]), String(d[f.dimension]));

    const totals = new Map<string, number>();
    for (const row of sqlRows) {
      const dim = dimByKey.get(String(row[f.joinKey]));
      if (dim === undefined) continue; // inner join
      totals.set(dim, (totals.get(dim) ?? 0) + Number(row[f.measureColumn] ?? 0));
    }
    let combined = [...totals.entries()].map(([dim, total]) => ({
      [f.dimension]: dim,
      [f.as]: Math.round(total * 100) / 100,
    }));
    combined.sort((a, b) => (Number(b[f.as]) - Number(a[f.as])) * (f.descending === false ? -1 : 1));
    if (f.limit) combined = combined.slice(0, f.limit);
    return combined;
  }
  throw new Error(`golden "${q.id}" has no reference`);
}

async function main(): Promise<void> {
  if (!TARGET_URL || !MONGO_URL) {
    console.error('TARGET_DATABASE_URL and MONGO_DATABASE_URL must be set (check .env).');
    process.exit(1);
  }
  try {
    const h = await fetch(`${API_BASE}/api/health`);
    if (!h.ok) throw new Error(String(h.status));
  } catch {
    console.error(`Backend not reachable at ${API_BASE}. Start it with \`npm run dev:backend\`.`);
    process.exit(1);
  }

  const golden = JSON.parse(await readFile(path.resolve(here, 'golden.json'), 'utf8')) as {
    questions: GoldenQuestion[];
  };
  const pg = createTargetPool(TARGET_URL, { statementTimeoutMs: 15000 });
  const mongoClient = new MongoClient(MONGO_URL);
  await mongoClient.connect();
  const mongoDb = mongoClient.db(MONGO_URL.match(/\/([^/?]+)(\?|$)/)?.[1] ?? 'catalog');

  const results: Array<{ id: string; pass: boolean; note: string; attempts: number }> = [];
  for (const q of golden.questions) {
    process.stdout.write(`• ${q.id} … `);
    try {
      const [answer, reference] = await Promise.all([
        ask(q.question, q.sourceId),
        referenceRows(q, pg, mongoDb),
      ]);
      const pass = canonical(answer.rows as Row[]) === canonical(reference);
      results.push({
        id: q.id,
        pass,
        attempts: answer.attempts,
        note: pass ? 'match' : `mismatch (got ${answer.rowCount} rows vs ref ${reference.length})`,
      });
      console.log(pass ? '✓ PASS' : '✗ FAIL');
    } catch (err) {
      results.push({ id: q.id, pass: false, attempts: 0, note: `error: ${(err as Error).message}` });
      console.log('✗ ERROR');
    }
  }

  await pg.end();
  await mongoClient.close();

  const passed = results.filter((r) => r.pass).length;
  const total = results.length;
  console.log('\n──────────────────────────────────────────────');
  console.table(results.map((r) => ({ id: r.id, result: r.pass ? 'PASS' : 'FAIL', note: r.note })));
  console.log(`\nAccuracy: ${passed}/${total} (${((passed / total) * 100).toFixed(0)}%)`);

  const outDir = path.resolve(here, 'results');
  await mkdir(outDir, { recursive: true });
  const outFile = path.join(outDir, `eval-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
  await writeFile(outFile, JSON.stringify({ passed, total, accuracy: passed / total, results }, null, 2));
  console.log(`Report written to ${path.relative(process.cwd(), outFile)}`);
  process.exit(passed === total ? 0 : 1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
