import type { ChunkMetadata, RetrievedChunk } from '@dataassistant/db';
import type { ChatMessage } from '@dataassistant/llm';
import type { ColumnMeta, Engine as EngineKind, Row } from '@dataassistant/shared';

/**
 * Engine abstraction. The pipeline is engine-agnostic: it retrieves schema
 * chunks (shared vector store), then delegates prompt-building, validation,
 * and execution to the engine backing the routed data source. Adding a new
 * store type = implementing this interface, no orchestrator changes.
 */

/** A table (Postgres) or collection (Mongo) discovered during indexing. */
export interface EngineEntity {
  name: string;
  /** Stored as the chunk's JSONB metadata (engine-specific shape). */
  metadata: ChunkMetadata;
  /** Structured text fed to the describer LLM to produce the embedded summary. */
  describeInput: string;
  /** A few example values ("Example values — <column>: [<value>, …]") appended to
   *  the embedded content so the router can match an entity to the source that
   *  actually contains it. Optional. */
  valueHints?: string;
}

export interface EngineExecResult {
  rows: Row[];
  columns: ColumnMeta[];
  rowCount: number;
}

/** Planner's estimate for a query, obtained WITHOUT executing it. */
export interface CostEstimate {
  /** The engine's own cost units (Postgres planner "Total Cost"). */
  totalCost: number;
  /** Estimated rows the query will process/return. */
  planRows: number;
}

export type EngineValidation =
  | {
      ok: true;
      /** The exact query to execute (SQL text, or JSON agg spec for Mongo). */
      query: string;
      /** Pretty form shown in the trace / developer toggle. */
      display: string;
      referenced: string[];
      cappedApplied: boolean;
    }
  | { ok: false; reason: string; code?: 'scope' };

export interface Engine {
  readonly kind: EngineKind;
  /** Label for the query language, e.g. "SQL" or "MongoDB aggregation". */
  readonly queryLabel: string;
  /** What one schema unit is called for this source, e.g. "table" or "collection". */
  readonly entityNoun: string;

  /** Introspect the target into entities to describe + embed (indexing). */
  introspect(): Promise<EngineEntity[]>;

  /** Names queries may reference (validator allowlist). */
  getAllowlist(): Promise<Set<string>>;

  /** Render retrieved chunks into prompt context. */
  formatSchemaContext(chunks: RetrievedChunk[]): string;

  buildGenerationMessages(question: string, schemaContext: string, maxRows: number): ChatMessage[];
  buildCorrectionMessages(
    question: string,
    schemaContext: string,
    previousQuery: string,
    errorMessage: string,
    maxRows: number,
  ): ChatMessage[];

  /** Hard security gate (read-only, allowlisted, row-capped). `deniedColumns`
   *  (governed access scope for non-admin members) rejects restricted columns. */
  validate(
    rawQuery: string,
    allowlist: Set<string>,
    maxRows: number,
    deniedColumns?: Set<string>,
  ): EngineValidation;

  /**
   * Estimate a validated query's cost WITHOUT running it (e.g. Postgres EXPLAIN).
   * Used to reject pathologically expensive queries before they touch the target
   * DB. Returns null if the engine can't estimate (the gate is then skipped).
   */
  estimateCost?(query: string): Promise<CostEstimate | null>;

  /** Execute a validated query against the target (read-only). */
  execute(query: string): Promise<EngineExecResult>;

  /** Drop cached state (e.g. allowlist) after a re-index. */
  invalidate(): void;

  /** Close underlying connections. */
  close(): Promise<void>;
}
