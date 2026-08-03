import type pg from 'pg';
import type { Row } from '@dataassistant/shared';

export type EvalStatus = 'pending' | 'pass' | 'fail' | 'error';

export interface EvalExpected {
  columns: string[];
  rows: Row[];
}

export interface EvalCase {
  id: string;
  sourceId: string | null;
  sourceName: string | null;
  question: string;
  expected: EvalExpected;
  lastStatus: EvalStatus;
  lastNote: string | null;
  lastRunAt: string | null;
  createdByEmail: string | null;
  createdAt: string;
}

interface EvalRow {
  id: string;
  source_id: string | null;
  source_name: string | null;
  question: string;
  expected: EvalExpected;
  last_status: string;
  last_note: string | null;
  last_run_at: unknown;
  created_by_email: string | null;
  created_at: unknown;
}

const iso = (v: unknown): string | null =>
  v == null ? null : v instanceof Date ? v.toISOString() : new Date(String(v)).toISOString();

function mapCase(r: EvalRow): EvalCase {
  return {
    id: r.id,
    sourceId: r.source_id,
    sourceName: r.source_name,
    question: r.question,
    expected: r.expected,
    lastStatus: r.last_status as EvalStatus,
    lastNote: r.last_note,
    lastRunAt: iso(r.last_run_at),
    createdByEmail: r.created_by_email,
    createdAt: iso(r.created_at) ?? new Date().toISOString(),
  };
}

const SELECT = `SELECT id::text, source_id, source_name, question, expected, last_status, last_note,
                       last_run_at, created_by_email, created_at FROM eval_cases`;

export async function createEvalCase(
  pool: pg.Pool,
  input: {
    orgId: string;
    sourceId: string | null;
    sourceName: string | null;
    question: string;
    expected: EvalExpected;
    createdByEmail: string | null;
  },
): Promise<EvalCase> {
  const { rows } = await pool.query<EvalRow>(
    `INSERT INTO eval_cases (org_id, source_id, source_name, question, expected, created_by_email)
     VALUES ($1::bigint, $2, $3, $4, $5::jsonb, $6)
     RETURNING id::text, source_id, source_name, question, expected, last_status, last_note,
               last_run_at, created_by_email, created_at`,
    [
      input.orgId,
      input.sourceId,
      input.sourceName,
      input.question,
      JSON.stringify(input.expected),
      input.createdByEmail,
    ],
  );
  return mapCase(rows[0]!);
}

export async function listEvalCases(pool: pg.Pool, orgId: string): Promise<EvalCase[]> {
  const { rows } = await pool.query<EvalRow>(`${SELECT} WHERE org_id = $1::bigint ORDER BY created_at DESC`, [
    orgId,
  ]);
  return rows.map(mapCase);
}

export async function deleteEvalCase(pool: pg.Pool, id: string, orgId: string): Promise<boolean> {
  const { rowCount } = await pool.query('DELETE FROM eval_cases WHERE id = $1::bigint AND org_id = $2::bigint', [
    id,
    orgId,
  ]);
  return (rowCount ?? 0) > 0;
}

export async function setEvalResult(
  pool: pg.Pool,
  id: string,
  status: EvalStatus,
  note: string | null,
): Promise<void> {
  await pool.query('UPDATE eval_cases SET last_status = $2, last_note = $3, last_run_at = now() WHERE id = $1::bigint', [
    id,
    status,
    note,
  ]);
}
