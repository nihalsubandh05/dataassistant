import { DatabaseSync } from 'node:sqlite';
import type { ParsedFile, ParsedTable } from './parseFile.js';

export interface BuiltTable {
  name: string;
  columns: number;
  rows: number;
}

// Hard caps so a hostile or pathological file can't exhaust memory/disk. These
// bound the work regardless of what the (untrusted) file claims to contain.
const MAX_TABLES = 50;
const MAX_COLUMNS = 512;
const MAX_CELL_LEN = 65_535;

/** Turn an arbitrary header/sheet name into a safe SQL identifier. */
function ident(raw: string, fallback: string, used: Set<string>): string {
  let s = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, '_')
    .replace(/^_+|_+$/g, '');
  if (!s) s = fallback;
  if (/^[0-9]/.test(s)) s = `c_${s}`;
  let name = s;
  let n = 2;
  while (used.has(name)) name = `${s}_${n++}`;
  used.add(name);
  return name;
}

const INT_RE = /^-?\d{1,15}$/;
const FLOAT_RE = /^-?(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?$/;

type ColType = 'INTEGER' | 'REAL' | 'TEXT';

/** Infer a column's SQLite type from all of its (non-empty) cell values. */
function inferType(values: string[]): ColType {
  let sawValue = false;
  let allInt = true;
  let allNum = true;
  for (const v of values) {
    const t = v.trim();
    if (t === '') continue;
    sawValue = true;
    if (!INT_RE.test(t)) allInt = false;
    if (!FLOAT_RE.test(t)) allNum = false;
    if (!allNum) break;
  }
  if (!sawValue) return 'TEXT';
  if (allInt) return 'INTEGER';
  if (allNum) return 'REAL';
  return 'TEXT';
}

function coerce(value: string, type: ColType): string | number | null {
  const t = value.trim();
  if (t === '') return null;
  if (type === 'INTEGER') {
    const n = Number.parseInt(t, 10);
    return Number.isFinite(n) ? n : null;
  }
  if (type === 'REAL') {
    const n = Number.parseFloat(t);
    return Number.isFinite(n) ? n : null;
  }
  // Cap absurdly long text cells (defends against a single giant field).
  return value.length > MAX_CELL_LEN ? value.slice(0, MAX_CELL_LEN) : value;
}

function buildTable(
  db: DatabaseSync,
  table: ParsedTable,
  tableNames: Set<string>,
  maxRows: number,
): BuiltTable {
  const name = ident(table.name, 'data', tableNames);
  const colUsed = new Set<string>();
  // Cap width: ignore columns beyond the limit (guards against a header row
  // that declares an absurd number of columns).
  const header = table.header.slice(0, MAX_COLUMNS);
  const cols = header.map((h, i) => ident(h, `column_${i + 1}`, colUsed));
  const types = cols.map((_, i) => inferType(table.rows.map((r) => r[i] ?? '')));

  const colDefs = cols.map((c, i) => `"${c}" ${types[i]}`).join(', ');
  db.exec(`CREATE TABLE "${name}" (${colDefs})`);

  const placeholders = cols.map(() => '?').join(', ');
  const stmt = db.prepare(`INSERT INTO "${name}" VALUES (${placeholders})`);
  const limit = Math.min(table.rows.length, maxRows);
  db.exec('BEGIN');
  for (let r = 0; r < limit; r++) {
    const row = table.rows[r]!;
    stmt.run(...cols.map((_, i) => coerce(row[i] ?? '', types[i]!)));
  }
  db.exec('COMMIT');

  return { name, columns: cols.length, rows: limit };
}

/**
 * Write a parsed file (one or more tables) into a SQLite database at `path`.
 * Column types are inferred from the data. Returns a per-table summary.
 * The resulting file is queried read-only by the SQLite connector.
 */
export function buildSqliteDatabase(path: string, parsed: ParsedFile, maxRows: number): BuiltTable[] {
  const db = new DatabaseSync(path);
  try {
    const tableNames = new Set<string>();
    return parsed.tables
      .filter((t) => t.header.length > 0)
      .slice(0, MAX_TABLES)
      .map((t) => buildTable(db, t, tableNames, maxRows));
  } finally {
    db.close();
  }
}
