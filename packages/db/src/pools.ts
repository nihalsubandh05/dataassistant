import pg from 'pg';

const { Pool } = pg;

/**
 * pg returns NUMERIC as a string by default (to avoid precision loss) and
 * BIGINT/INT8 as a string too. For an analytics UI we want JS numbers so the
 * frontend can chart them. We parse NUMERIC and INT8 to Number here; this is
 * safe for typical values (well within Number.MAX_SAFE_INTEGER) and the raw
 * rows still originate from the DB, not the LLM.
 */
pg.types.setTypeParser(1700 /* numeric */, (v) => (v === null ? null : Number(v)));
pg.types.setTypeParser(20 /* int8 */, (v) => (v === null ? null : Number(v)));

/** The application's own database (pgvector: registry, embeddings, users). */
export function createAppPool(connectionString: string): pg.Pool {
  return new Pool({
    connectionString,
    max: 10,
    application_name: 'dataassistant-app',
  });
}

export interface TargetPoolOptions {
  /** Postgres statement_timeout applied to every query (ms). */
  statementTimeoutMs: number;
  /** Max concurrent connections to the target (caps load from many queries). */
  max?: number;
  /** Fail a query fast if no connection is free within this window (ms). */
  connectionTimeoutMs?: number;
}

/**
 * A pool for a target (read-only) database. Two independent safety layers:
 *  1. `statement_timeout` caps runaway queries.
 *  2. `default_transaction_read_only=on` forces the session read-only, on top
 *     of the read-only role the connection string already uses.
 */
export function createTargetPool(
  connectionString: string,
  opts: TargetPoolOptions,
): pg.Pool {
  return new Pool({
    connectionString,
    // Cap concurrent load on the target: at most `max` queries run at once;
    // further ones queue and fail fast if none frees up in time.
    max: opts.max ?? 5,
    connectionTimeoutMillis: opts.connectionTimeoutMs ?? 10_000,
    application_name: 'dataassistant-target-ro',
    statement_timeout: opts.statementTimeoutMs,
    options: '-c default_transaction_read_only=on',
  });
}

export type { Pool, PoolClient } from 'pg';
