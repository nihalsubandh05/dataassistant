import type { Pool } from '@dataassistant/db';
import type { Row } from '@dataassistant/shared';
import type { ResultField } from './chart.js';

export interface ExecuteResult {
  rows: Row[];
  fields: ResultField[];
  rowCount: number;
}

/**
 * Execute validated SQL against the target (read-only) pool. The pool already
 * enforces a statement_timeout and a read-only session; this function just runs
 * the query and shapes the result. Errors propagate so the self-correction loop
 * can react to them.
 */
export async function executeSql(pool: Pool, sql: string): Promise<ExecuteResult> {
  const result = await pool.query(sql);
  const fields: ResultField[] = result.fields.map((f) => ({
    name: f.name,
    dataTypeID: f.dataTypeID,
  }));
  return {
    rows: result.rows as Row[],
    fields,
    rowCount: result.rowCount ?? result.rows.length,
  };
}
