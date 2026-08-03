import type pg from 'pg';
import { toVectorLiteral } from './vector.js';

/** One embedded passage of an uploaded document. */
export interface DocumentChunkInput {
  ordinal: number;
  content: string;
  page: number | null;
  embedding: number[];
}

/** A passage returned by a similarity search, with its distance to the query. */
export interface DocumentPassage {
  ordinal: number;
  content: string;
  page: number | null;
  distance: number;
}

/**
 * Replace all passages for a document source (used on (re)index). Deletes the
 * old set and inserts the new one in a single transaction.
 */
export async function replaceDocumentChunks(
  pool: pg.Pool,
  sourceId: string,
  chunks: DocumentChunkInput[],
): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('DELETE FROM document_chunks WHERE source_id = $1', [sourceId]);
    for (const chunk of chunks) {
      await client.query(
        `INSERT INTO document_chunks (source_id, ordinal, content, page, embedding)
         VALUES ($1, $2, $3, $4, $5::vector)`,
        [sourceId, chunk.ordinal, chunk.content, chunk.page, toVectorLiteral(chunk.embedding)],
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

interface PassageDbRow {
  ordinal: number;
  content: string;
  page: number | null;
  distance: number;
}

/**
 * Cosine-similarity search over a document's passages. Returns the top-k most
 * relevant passages for a question embedding — the retrieval step of document
 * Q&A (the text handed to the model as context).
 */
export async function searchDocumentChunks(
  pool: pg.Pool,
  sourceId: string,
  queryEmbedding: number[],
  topK: number,
): Promise<DocumentPassage[]> {
  const literal = toVectorLiteral(queryEmbedding);
  const { rows } = await pool.query<PassageDbRow>(
    `SELECT ordinal, content, page,
            (embedding <=> $2::vector) AS distance
       FROM document_chunks
      WHERE source_id = $1
      ORDER BY embedding <=> $2::vector
      LIMIT $3`,
    [sourceId, literal, topK],
  );
  return rows.map((r) => ({
    ordinal: r.ordinal,
    content: r.content,
    page: r.page,
    distance: Number(r.distance),
  }));
}

/** A retrieved chunk from ANY source in an org — schema table or document passage. */
export interface OrgChunkCandidate {
  sourceId: string;
  sourceName: string;
  engine: string;
  kind: 'schema' | 'document';
  /** Table name (schema) or "passage N" (document). */
  label: string;
  content: string;
  distance: number;
}

/**
 * Retrieve-first routing: cosine-search the question against EVERY chunk in an
 * org — schema tables (schema_chunks) and document passages (document_chunks) —
 * and return the nearest candidates across all sources. This is the evidence the
 * unified router reasons over (which source, grounded in real content).
 */
export async function searchOrgChunks(
  pool: pg.Pool,
  orgId: string,
  queryEmbedding: number[],
  topK: number,
): Promise<OrgChunkCandidate[]> {
  const literal = toVectorLiteral(queryEmbedding);
  const { rows } = await pool.query<{
    source_id: string;
    source_name: string;
    engine: string;
    kind: string;
    label: string;
    content: string;
    distance: number;
  }>(
    `SELECT source_id, source_name, engine, kind, label, content, distance FROM (
       SELECT sc.source_id, ds.name AS source_name, ds.engine, 'schema' AS kind,
              sc.table_name AS label, sc.content, (sc.embedding <=> $2::vector) AS distance
         FROM schema_chunks sc JOIN data_sources ds ON ds.id = sc.source_id
        WHERE ds.org_id = $1::bigint
       UNION ALL
       SELECT dc.source_id, ds.name AS source_name, ds.engine, 'document' AS kind,
              ('passage ' || dc.ordinal) AS label, dc.content, (dc.embedding <=> $2::vector) AS distance
         FROM document_chunks dc JOIN data_sources ds ON ds.id = dc.source_id
        WHERE ds.org_id = $1::bigint
     ) u
     ORDER BY distance
     LIMIT $3`,
    [orgId, literal, topK],
  );
  return rows.map((r) => ({
    sourceId: r.source_id,
    sourceName: r.source_name,
    engine: r.engine,
    kind: r.kind === 'document' ? 'document' : 'schema',
    label: r.label,
    content: r.content,
    distance: Number(r.distance),
  }));
}

/** How many passages a document source currently has indexed. */
export async function countDocumentChunks(pool: pg.Pool, sourceId: string): Promise<number> {
  const { rows } = await pool.query<{ count: string }>(
    'SELECT count(*)::int AS count FROM document_chunks WHERE source_id = $1',
    [sourceId],
  );
  return Number(rows[0]?.count ?? 0);
}
