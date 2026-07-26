import { parse, type Statement } from 'pgsql-ast-parser';

/**
 * SQL validation gate — a hard security boundary executed BEFORE any query
 * touches the target database. It is deliberately allowlist-first:
 *
 *   1. Parse the SQL (unparseable => rejected).
 *   2. Exactly one statement.
 *   3. Top-level statement must be SELECT or WITH...SELECT.
 *   4. No forbidden node anywhere in the tree (INSERT/UPDATE/DELETE/DDL/etc.),
 *      which also blocks data-modifying CTEs.
 *   5. No dangerous functions (pg_sleep, file/network access, set_config, ...).
 *   6. Every referenced table (minus CTE names) is in the source's allowlist.
 *   7. A row LIMIT <= maxRowLimit is guaranteed (wrapping the query if needed).
 *
 * This runs in addition to the read-only DB role and statement_timeout — three
 * independent layers.
 */

export type ValidationResult =
  | {
      ok: true;
      /** The SQL to actually execute (may be wrapped to enforce the row cap). */
      sql: string;
      referencedTables: string[];
      /** True if we wrapped the query to apply the LIMIT cap. */
      cappedApplied: boolean;
    }
  | { ok: false; reason: string; code?: 'scope' };

/** Statement/DDL node types that must never appear anywhere in the tree. */
const FORBIDDEN_NODE_TYPES = new Set<string>([
  'insert',
  'update',
  'delete',
  'truncate table',
  'drop table',
  'drop index',
  'drop trigger',
  'drop',
  'alter table',
  'alter',
  'create table',
  'create index',
  'create view',
  'create materialized view',
  'create schema',
  'create extension',
  'create function',
  'refresh materialized view',
  'set',
  'show',
  'begin',
  'commit',
  'rollback',
  'start transaction',
  'copy',
  'grant',
  'revoke',
  'comment',
  'do',
  'prepare',
  'deallocate',
  'declare',
  'fetch',
  'lock',
  'vacuum',
  'analyze',
  'reindex',
  'raise',
  'tablespace',
  // NOTE: 'call' is intentionally NOT here — the parser uses the 'call' node
  // type for ordinary function invocations (count(), sum(), ...). A top-level
  // CALL statement is already rejected by the "must be SELECT/WITH" check, and
  // dangerous functions are handled by FORBIDDEN_FUNCTIONS below.
]);

/** Functions with side effects or filesystem/network reach. */
const FORBIDDEN_FUNCTIONS = new Set<string>([
  'pg_sleep',
  'pg_read_file',
  'pg_read_binary_file',
  'pg_ls_dir',
  'pg_stat_file',
  'lo_import',
  'lo_export',
  'lo_get',
  'lo_put',
  'dblink',
  'dblink_exec',
  'set_config',
  'pg_terminate_backend',
  'pg_cancel_backend',
  'pg_reload_conf',
  'query_to_xml',
]);

/** Strip markdown fences / stray semicolons the LLM sometimes emits. */
export function cleanSql(raw: string): string {
  let sql = raw.trim();
  // Remove ```sql ... ``` fences.
  const fence = sql.match(/^```(?:sql)?\s*([\s\S]*?)\s*```$/i);
  if (fence && fence[1]) sql = fence[1].trim();
  // Drop a single trailing semicolon (multiple statements are rejected anyway).
  sql = sql.replace(/;\s*$/, '').trim();
  return sql;
}

interface WalkResult {
  forbidden: string[];
  tables: Array<{ schema?: string; name: string }>;
  functions: string[];
  /** Every column identifier referenced anywhere (for denied-column checks). */
  columnRefs: string[];
  cteNames: Set<string>;
}

function walk(node: unknown, acc: WalkResult): void {
  if (Array.isArray(node)) {
    for (const item of node) walk(item, acc);
    return;
  }
  if (!node || typeof node !== 'object') return;

  const obj = node as Record<string, unknown>;
  const type = typeof obj.type === 'string' ? obj.type : undefined;

  if (type) {
    if (FORBIDDEN_NODE_TYPES.has(type)) acc.forbidden.push(type);

    if (type === 'table') {
      const name = obj.name;
      if (typeof name === 'string') {
        acc.tables.push({ name });
      } else if (name && typeof name === 'object') {
        const n = name as Record<string, unknown>;
        if (typeof n.name === 'string') {
          acc.tables.push({
            name: n.name,
            ...(typeof n.schema === 'string' ? { schema: n.schema } : {}),
          });
        }
      }
    }

    if (type === 'ref') {
      const name = obj.name;
      if (typeof name === 'string' && name !== '*') acc.columnRefs.push(name.toLowerCase());
    }

    if (type === 'call') {
      const fn = obj.function;
      if (fn && typeof fn === 'object') {
        const fname = (fn as Record<string, unknown>).name;
        if (typeof fname === 'string') acc.functions.push(fname.toLowerCase());
      }
    }

    if (type === 'with' && Array.isArray(obj.bind)) {
      for (const bind of obj.bind) {
        const alias = (bind as Record<string, unknown>)?.alias as Record<string, unknown>;
        if (alias && typeof alias.name === 'string') acc.cteNames.add(alias.name.toLowerCase());
      }
    }
  }

  // Recurse into all child values.
  for (const value of Object.values(obj)) walk(value, acc);
}

/** The top-level SELECT node (handles both `SELECT …` and `WITH … SELECT …`). */
function topLevelSelect(stmt: Statement): Record<string, unknown> | null {
  const select =
    stmt.type === 'select' ? stmt : stmt.type === 'with' ? (stmt.in as unknown) : null;
  return select && typeof select === 'object' ? (select as Record<string, unknown>) : null;
}

/** Read the top-level LIMIT literal, if any (handles SELECT and WITH...SELECT). */
function topLevelLimit(stmt: Statement): number | null {
  const select = topLevelSelect(stmt);
  if (!select) return null;
  const limit = select.limit as Record<string, unknown> | undefined;
  const inner = limit?.limit as Record<string, unknown> | undefined;
  if (inner && inner.type === 'integer' && typeof inner.value === 'number') return inner.value;
  return null;
}

/**
 * Does the RETURNED projection use a star (`SELECT *` or `SELECT t.*`)? We only
 * inspect the top-level output columns — `count(*)` (a star inside a function
 * call) and stars deep inside subqueries are fine; what we forbid is returning
 * whole rows, which is unbounded in width and can leak columns.
 */
function projectsStar(stmt: Statement): boolean {
  const select = topLevelSelect(stmt);
  const columns = select?.columns;
  if (!Array.isArray(columns)) return false;
  return columns.some((col) => {
    const expr = (col as Record<string, unknown>)?.expr as Record<string, unknown> | undefined;
    return expr?.type === 'ref' && expr?.name === '*';
  });
}

export function validateSql(
  rawSql: string,
  allowlist: Set<string>,
  maxRowLimit: number,
  deniedColumns?: Set<string>,
): ValidationResult {
  const sql = cleanSql(rawSql);
  if (!sql) return { ok: false, reason: 'Empty SQL.' };

  let statements: Statement[];
  try {
    statements = parse(sql);
  } catch (err) {
    return { ok: false, reason: `SQL failed to parse: ${(err as Error).message}` };
  }

  if (statements.length !== 1) {
    return { ok: false, reason: 'Only a single SQL statement is allowed.' };
  }
  const stmt = statements[0]!;

  if (stmt.type !== 'select' && stmt.type !== 'with') {
    return { ok: false, reason: `Only read-only SELECT queries are allowed (got "${stmt.type}").` };
  }

  const acc: WalkResult = { forbidden: [], tables: [], functions: [], columnRefs: [], cteNames: new Set() };
  walk(stmt, acc);

  if (acc.forbidden.length > 0) {
    return {
      ok: false,
      reason: `Query contains a forbidden operation: ${[...new Set(acc.forbidden)].join(', ')}.`,
    };
  }

  const badFn = acc.functions.find((f) => FORBIDDEN_FUNCTIONS.has(f));
  if (badFn) {
    return { ok: false, reason: `Query uses a forbidden function: ${badFn}().` };
  }

  // Disallow `SELECT *` — the query must list the specific columns it needs, so
  // results are bounded in width and never return columns the answer didn't ask
  // for. (count(*) and other aggregates are unaffected.)
  if (projectsStar(stmt)) {
    return {
      ok: false,
      reason: 'SELECT * is not allowed — list the specific columns needed instead of returning whole rows.',
    };
  }

  // Governed access scope: reject any reference to a restricted column. Combined
  // with the SELECT * ban (columns must be named), this fails closed.
  if (deniedColumns && deniedColumns.size > 0) {
    const hit = acc.columnRefs.find((c) => deniedColumns.has(c));
    if (hit) {
      return { ok: false, reason: `Access to column "${hit}" is restricted for your role.`, code: 'scope' };
    }
  }

  // Allowlist check: every real table reference must be a known table.
  const referenced = new Set<string>();
  for (const t of acc.tables) {
    const name = t.name.toLowerCase();
    if (acc.cteNames.has(name)) continue; // CTE, not a base table
    if (t.schema && t.schema.toLowerCase() !== 'public') {
      return { ok: false, reason: `Access to schema "${t.schema}" is not allowed.` };
    }
    if (!allowlist.has(name)) {
      return { ok: false, reason: `Table "${t.name}" is not in the allowlist for this data source.` };
    }
    referenced.add(name);
  }

  // Enforce the row cap. Keep the query as-is if it already limits within cap;
  // otherwise wrap it so the cap is guaranteed regardless of the inner query.
  const existingLimit = topLevelLimit(stmt);
  let finalSql = sql;
  let cappedApplied = false;
  if (existingLimit === null || existingLimit > maxRowLimit) {
    finalSql = `SELECT * FROM (\n${sql}\n) AS _capped LIMIT ${maxRowLimit}`;
    cappedApplied = true;
  }

  return {
    ok: true,
    sql: finalSql,
    referencedTables: [...referenced],
    cappedApplied,
  };
}
