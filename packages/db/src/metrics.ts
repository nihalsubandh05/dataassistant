import type pg from 'pg';

/** An admin-defined metric: a named, authoritative definition for a concept in a
 *  source (e.g. "revenue"), injected into query generation so it's computed the
 *  same way every time. */
export interface MetricRow {
  id: number;
  sourceId: string;
  name: string;
  description: string | null;
  /** How to compute it — a SQL expression + rules, in the admin's words. */
  definition: string;
  createdByEmail: string | null;
  createdAt: string;
}

interface MetricDbRow {
  id: string;
  source_id: string;
  name: string;
  description: string | null;
  definition: string;
  created_by_email: string | null;
  created_at: string;
}

function mapMetric(r: MetricDbRow): MetricRow {
  return {
    id: Number(r.id),
    sourceId: r.source_id,
    name: r.name,
    description: r.description,
    definition: r.definition,
    createdByEmail: r.created_by_email,
    createdAt: r.created_at,
  };
}

const SELECT = `SELECT id, source_id, name, description, definition, created_by_email, created_at FROM metrics`;

/** Metrics defined for a source, alphabetical. */
export async function listMetrics(pool: pg.Pool, sourceId: string): Promise<MetricRow[]> {
  const { rows } = await pool.query<MetricDbRow>(`${SELECT} WHERE source_id = $1 ORDER BY name`, [sourceId]);
  return rows.map(mapMetric);
}

/** Create or replace a metric (unique per source + name). */
export async function upsertMetric(
  pool: pg.Pool,
  input: { sourceId: string; name: string; description?: string | null; definition: string; createdByEmail?: string | null },
): Promise<MetricRow> {
  const { rows } = await pool.query<MetricDbRow>(
    `INSERT INTO metrics (source_id, name, description, definition, created_by_email)
     VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (source_id, name) DO UPDATE
       SET description = EXCLUDED.description, definition = EXCLUDED.definition
     RETURNING id, source_id, name, description, definition, created_by_email, created_at`,
    [input.sourceId, input.name.trim(), input.description ?? null, input.definition, input.createdByEmail ?? null],
  );
  return mapMetric(rows[0]!);
}

/** Delete a metric by id (scoped to a source). Returns true if one was removed. */
export async function deleteMetric(pool: pg.Pool, sourceId: string, id: number): Promise<boolean> {
  const { rowCount } = await pool.query('DELETE FROM metrics WHERE id = $1 AND source_id = $2', [id, sourceId]);
  return (rowCount ?? 0) > 0;
}
