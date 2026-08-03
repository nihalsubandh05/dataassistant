import type { DataSourceRow } from '@dataassistant/db';
import type { ColumnMeta, Row } from '@dataassistant/shared';
import { config } from '../config.js';
import { getEngine } from '../engines/index.js';
import { governor, GovernorError } from './governor.js';
import { applyRowSecurity, RowSecurityError } from './rowSecurity.js';

const SQL_ENGINES = new Set(['postgres', 'sqlite']);

export interface SavedQueryResult {
  rows: Row[];
  columns: ColumnMeta[];
  display: string;
}

/**
 * Re-run a previously generated query (a dashboard tile's frozen query) under
 * the viewer's access scope. Reuses the exact same validate → govern → execute
 * path as fresh generation, so a saved query is re-validated on EVERY run
 * (read-only, table allowlist, denied columns) and executed through the per-source
 * governor. A member who lacks access to a column sees a scope error, never the
 * data — governance holds even for a query someone else pinned.
 */
export async function runSavedQuery(
  source: DataSourceRow,
  query: string,
  restricted: boolean,
  userAttributes: Record<string, string> = {},
): Promise<SavedQueryResult> {
  const engine = getEngine(source);

  // Narrow the allowlist / collect denied columns from the source's published
  // scope for a non-admin member — identical to the fresh-generation path.
  let allowlist = await engine.getAllowlist();
  let deniedColumns: Set<string> | undefined;
  if (restricted && source.accessScope) {
    const scope = source.accessScope;
    if (scope.tables && scope.tables.length > 0) {
      const allowed = new Set(scope.tables.map((t) => t.toLowerCase()));
      allowlist = new Set([...allowlist].filter((t) => allowed.has(t)));
    }
    if (scope.deniedColumns && scope.deniedColumns.length > 0) {
      deniedColumns = new Set(scope.deniedColumns.map((c) => c.toLowerCase()));
    }
  }

  const v = engine.validate(query, allowlist, config.pipeline.maxRowLimit, deniedColumns);
  if (!v.ok) throw new SavedQueryError(v.reason, v.code === 'scope');

  // Row-level security: rewrite the frozen query so governed tables are filtered
  // to this viewer's attribute (fail-closed). SQL engines only.
  let executable = v.query;
  if (restricted && source.accessScope?.rowRules?.length && SQL_ENGINES.has(engine.kind)) {
    try {
      executable = applyRowSecurity(v.query, source.accessScope.rowRules, userAttributes);
    } catch (err) {
      if (err instanceof RowSecurityError) throw new SavedQueryError(err.message, true);
      throw err;
    }
  }

  try {
    const r = await governor.run(source.id, () => engine.execute(executable));
    return { rows: r.rows, columns: r.columns, display: v.display };
  } catch (err) {
    if (err instanceof GovernorError) throw new SavedQueryError(err.message, false);
    throw new SavedQueryError((err as Error).message, false);
  }
}

/** A tile refresh failed. `denied` marks an access-scope rejection (403). */
export class SavedQueryError extends Error {
  constructor(message: string, readonly denied: boolean) {
    super(message);
    this.name = 'SavedQueryError';
  }
}
