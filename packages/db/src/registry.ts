import type pg from 'pg';
import type { AccessScope, DataSourceRow, RetrievedChunk, SchemaChunkInput, SourceVisibility } from './types.js';
import { toVectorLiteral } from './vector.js';

// ---------------------------------------------------------------------------
//  Data-source registry
// ---------------------------------------------------------------------------

interface DataSourceDbRow {
  id: string;
  name: string;
  org_id: string | null;
  engine: string;
  currency: string;
  description: string | null;
  instructions: string | null;
  access_scope: AccessScope | null;
  visibility: string;
  connection_url: string;
  last_indexed_at: Date | null;
}

function mapDataSource(r: DataSourceDbRow): DataSourceRow {
  return {
    id: r.id,
    name: r.name,
    orgId: r.org_id ?? null,
    engine: r.engine,
    currency: r.currency,
    description: r.description ?? null,
    instructions: r.instructions ?? null,
    accessScope: r.access_scope ?? null,
    visibility: (r.visibility === 'admins' ? 'admins' : 'everyone') as SourceVisibility,
    connectionUrl: r.connection_url,
    lastIndexedAt: r.last_indexed_at,
  };
}

const SOURCE_COLS = `id, name, org_id::text AS org_id, engine, currency, description, instructions, access_scope, visibility, connection_url, last_indexed_at`;
const SELECT_SOURCE = `SELECT ${SOURCE_COLS} FROM data_sources`;

/** Store the LLM-router description for a source (set during indexing). */
export async function setSourceDescription(
  pool: pg.Pool,
  id: string,
  description: string,
): Promise<void> {
  await pool.query('UPDATE data_sources SET description = $2 WHERE id = $1', [id, description]);
}

/** Insert or update a registered data source (adding a source is config, not code). */
export async function upsertDataSource(
  pool: pg.Pool,
  input: {
    id: string;
    name: string;
    orgId: string;
    engine: string;
    currency: string;
    connectionUrl: string;
    instructions?: string | null;
  },
): Promise<void> {
  await pool.query(
    `INSERT INTO data_sources (id, name, org_id, engine, currency, connection_url, instructions)
     VALUES ($1, $2, $3::bigint, $4, $5, $6, $7)
     ON CONFLICT (id) DO UPDATE
       SET name = EXCLUDED.name,
           org_id = EXCLUDED.org_id,
           engine = EXCLUDED.engine,
           currency = EXCLUDED.currency,
           connection_url = EXCLUDED.connection_url,
           instructions = EXCLUDED.instructions`,
    [
      input.id,
      input.name,
      input.orgId,
      input.engine,
      input.currency,
      input.connectionUrl,
      input.instructions ?? null,
    ],
  );
}

/** Update admin-editable fields of a source (org-scoped). Returns the updated row. */
export async function updateDataSource(
  pool: pg.Pool,
  id: string,
  orgId: string,
  fields: {
    name?: string;
    currency?: string;
    instructions?: string | null;
    accessScope?: AccessScope | null;
    visibility?: SourceVisibility;
  },
): Promise<DataSourceRow | null> {
  const sets: string[] = [];
  const params: unknown[] = [id, orgId];
  if (fields.name !== undefined) {
    params.push(fields.name);
    sets.push(`name = $${params.length}`);
  }
  if (fields.currency !== undefined) {
    params.push(fields.currency);
    sets.push(`currency = $${params.length}`);
  }
  if (fields.instructions !== undefined) {
    params.push(fields.instructions);
    sets.push(`instructions = $${params.length}`);
  }
  if (fields.accessScope !== undefined) {
    params.push(fields.accessScope === null ? null : JSON.stringify(fields.accessScope));
    sets.push(`access_scope = $${params.length}::jsonb`);
  }
  if (fields.visibility !== undefined) {
    params.push(fields.visibility);
    sets.push(`visibility = $${params.length}`);
  }
  if (sets.length === 0) return getDataSource(pool, id, orgId);
  const { rows } = await pool.query<DataSourceDbRow>(
    `UPDATE data_sources SET ${sets.join(', ')} WHERE id = $1 AND org_id = $2::bigint
     RETURNING ${SOURCE_COLS}`,
    params,
  );
  return rows[0] ? mapDataSource(rows[0]) : null;
}

/** Fetch a source by id; if orgId is given, it must belong to that org (isolation). */
export async function getDataSource(
  pool: pg.Pool,
  id: string,
  orgId?: string,
): Promise<DataSourceRow | null> {
  const where = orgId ? 'WHERE id = $1 AND org_id = $2::bigint' : 'WHERE id = $1';
  const params = orgId ? [id, orgId] : [id];
  const { rows } = await pool.query<DataSourceDbRow>(`${SELECT_SOURCE} ${where}`, params);
  return rows[0] ? mapDataSource(rows[0]) : null;
}

/** List sources; scoped to an org when orgId is provided (else all — for scripts). */
export async function listDataSources(pool: pg.Pool, orgId?: string): Promise<DataSourceRow[]> {
  const where = orgId ? 'WHERE org_id = $1::bigint' : '';
  const params = orgId ? [orgId] : [];
  const { rows } = await pool.query<DataSourceDbRow>(`${SELECT_SOURCE} ${where} ORDER BY id`, params);
  return rows.map(mapDataSource);
}

export async function setLastIndexed(
  pool: pg.Pool,
  id: string,
  when: Date,
): Promise<void> {
  await pool.query('UPDATE data_sources SET last_indexed_at = $2 WHERE id = $1', [id, when]);
}

/** Delete a source (schema chunks cascade). Org-scoped. Returns whether a row was removed. */
export async function deleteDataSource(pool: pg.Pool, id: string, orgId: string): Promise<boolean> {
  const { rowCount } = await pool.query('DELETE FROM data_sources WHERE id = $1 AND org_id = $2::bigint', [
    id,
    orgId,
  ]);
  return (rowCount ?? 0) > 0;
}

// ---------------------------------------------------------------------------
//  Schema chunks (the RAG store — only schema metadata, never business data)
// ---------------------------------------------------------------------------

/** Replace all chunks for a source in one transaction (clean re-index). */
export async function replaceSchemaChunks(
  pool: pg.Pool,
  sourceId: string,
  chunks: SchemaChunkInput[],
): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('DELETE FROM schema_chunks WHERE source_id = $1', [sourceId]);
    for (const chunk of chunks) {
      await client.query(
        `INSERT INTO schema_chunks (source_id, table_name, content, metadata, embedding)
         VALUES ($1, $2, $3, $4::jsonb, $5::vector)`,
        [
          sourceId,
          chunk.tableName,
          chunk.content,
          JSON.stringify(chunk.metadata),
          toVectorLiteral(chunk.embedding),
        ],
      );
    }
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

/** Insert or replace a single table's chunk (incremental re-index). */
export async function upsertSchemaChunk(
  pool: pg.Pool,
  sourceId: string,
  chunk: SchemaChunkInput,
): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('DELETE FROM schema_chunks WHERE source_id = $1 AND table_name = $2', [
      sourceId,
      chunk.tableName,
    ]);
    await client.query(
      `INSERT INTO schema_chunks (source_id, table_name, content, metadata, embedding)
       VALUES ($1, $2, $3, $4::jsonb, $5::vector)`,
      [sourceId, chunk.tableName, chunk.content, JSON.stringify(chunk.metadata), toVectorLiteral(chunk.embedding)],
    );
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

/** Delete chunks for tables no longer present (keepTableNames = current tables). */
export async function pruneSchemaChunks(
  pool: pg.Pool,
  sourceId: string,
  keepTableNames: string[],
): Promise<number> {
  const { rowCount } = await pool.query(
    'DELETE FROM schema_chunks WHERE source_id = $1 AND NOT (table_name = ANY($2))',
    [sourceId, keepTableNames],
  );
  return rowCount ?? 0;
}

/** Full chunk detail (name + description content + metadata) for the admin view. */
export async function getSchemaChunksDetail(
  pool: pg.Pool,
  sourceId: string,
): Promise<Array<{ tableName: string; content: string; metadata: Record<string, unknown> }>> {
  const { rows } = await pool.query<{ table_name: string; content: string; metadata: Record<string, unknown> }>(
    'SELECT table_name, content, metadata FROM schema_chunks WHERE source_id = $1 ORDER BY table_name',
    [sourceId],
  );
  return rows.map((r) => ({ tableName: r.table_name, content: r.content, metadata: r.metadata }));
}

export async function countSchemaChunks(pool: pg.Pool, sourceId: string): Promise<number> {
  const { rows } = await pool.query<{ count: number }>(
    'SELECT count(*)::int AS count FROM schema_chunks WHERE source_id = $1',
    [sourceId],
  );
  return rows[0]?.count ?? 0;
}

/** All chunks (name + metadata) for a source — used to build a planner profile. */
export async function listSchemaChunks(
  pool: pg.Pool,
  sourceId: string,
): Promise<Array<{ tableName: string; metadata: Record<string, unknown> }>> {
  const { rows } = await pool.query<{ table_name: string; metadata: Record<string, unknown> }>(
    'SELECT table_name, metadata FROM schema_chunks WHERE source_id = $1 ORDER BY table_name',
    [sourceId],
  );
  return rows.map((r) => ({ tableName: r.table_name, metadata: r.metadata }));
}

interface ChunkDbRow {
  table_name: string;
  content: string;
  metadata: RetrievedChunk['metadata'];
  distance: number;
}

/**
 * Cosine-similarity search over a source's schema chunks. Returns the top-k
 * most relevant tables for a question embedding. This is the RAG retrieval step.
 */
export async function searchSchemaChunks(
  pool: pg.Pool,
  sourceId: string,
  queryEmbedding: number[],
  topK: number,
): Promise<RetrievedChunk[]> {
  const literal = toVectorLiteral(queryEmbedding);
  const { rows } = await pool.query<ChunkDbRow>(
    `SELECT table_name, content, metadata,
            (embedding <=> $2::vector) AS distance
       FROM schema_chunks
      WHERE source_id = $1
      ORDER BY embedding <=> $2::vector
      LIMIT $3`,
    [sourceId, literal, topK],
  );
  return rows.map((r) => ({
    tableName: r.table_name,
    content: r.content,
    metadata: r.metadata,
    distance: Number(r.distance),
  }));
}

/**
 * Best (smallest) distance between a question and any chunk of a source.
 * Used by the router to score which source a question is about.
 */
export async function bestMatchDistance(
  pool: pg.Pool,
  sourceId: string,
  queryEmbedding: number[],
): Promise<number | null> {
  const literal = toVectorLiteral(queryEmbedding);
  const { rows } = await pool.query<{ distance: number }>(
    `SELECT (embedding <=> $2::vector) AS distance
       FROM schema_chunks
      WHERE source_id = $1
      ORDER BY embedding <=> $2::vector
      LIMIT 1`,
    [sourceId, literal],
  );
  return rows[0] ? Number(rows[0].distance) : null;
}

// ---------------------------------------------------------------------------
//  Query cache (skip the LLM for repeated questions)
// ---------------------------------------------------------------------------

/** Returns the cached result JSON if present and not older than ttlSeconds. */
export async function getCachedResult(
  pool: pg.Pool,
  sourceId: string,
  questionHash: string,
  ttlSeconds: number,
): Promise<unknown | null> {
  const { rows } = await pool.query<{ result: unknown }>(
    `SELECT result FROM query_cache
      WHERE source_id = $1 AND question_hash = $2
        AND created_at > now() - ($3 || ' seconds')::interval`,
    [sourceId, questionHash, String(ttlSeconds)],
  );
  return rows[0] ? rows[0].result : null;
}

export async function setCachedResult(
  pool: pg.Pool,
  sourceId: string,
  questionHash: string,
  question: string,
  result: unknown,
): Promise<void> {
  await pool.query(
    `INSERT INTO query_cache (source_id, question_hash, question, result)
     VALUES ($1, $2, $3, $4::jsonb)
     ON CONFLICT (source_id, question_hash) DO UPDATE
       SET result = EXCLUDED.result, question = EXCLUDED.question, created_at = now()`,
    [sourceId, questionHash, question, JSON.stringify(result)],
  );
}
