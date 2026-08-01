/** Row types for the app database and the introspected target schema. */

/** Connector id backing a source (e.g. "postgres", "mongodb", "sqlite", …). Open-ended. */
export type Engine = string;

/** What a non-admin member is allowed to query within a source. Enforced at the
 *  SQL-validation layer, before execution. */
export interface AccessScope {
  /** Allowed tables/collections; empty/absent means all tables are allowed. */
  tables?: string[];
  /** Column names members may NOT query (name-based, fail-closed). */
  deniedColumns?: string[];
  /** Row-level security rules: for a member, rows of `table` are filtered to
   *  `column` = the value of the member's `attribute` (e.g. region). Enforced by
   *  rewriting the query; a member missing the attribute is denied (fail-closed). */
  rowRules?: RowRule[];
}

/** One row-level security rule tying a table's column to a user attribute. */
export interface RowRule {
  table: string;
  column: string;
  attribute: string;
}

export interface DataSourceRow {
  id: string;
  name: string;
  /** Organization that owns this source (tenant isolation). */
  orgId: string | null;
  /** Connector id backing this source. */
  engine: Engine;
  /** Currency symbol for money values in this source (e.g. "₹" or "$"). */
  currency: string;
  /** One-line domain description (generated at index time) for LLM routing. */
  description: string | null;
  /** Admin-authored notes about this source — extra context the LLM uses when
   *  routing and generating queries. Never overwritten by indexing. */
  instructions: string | null;
  /** Governed access scope for non-admin members (null = full access). */
  accessScope: AccessScope | null;
  /** Who can see/query this source: 'everyone' (default) or 'admins' only. */
  visibility: SourceVisibility;
  /** Read-only connection URL/URI to the target database. */
  connectionUrl: string;
  lastIndexedAt: Date | null;
}

export type SourceVisibility = 'everyone' | 'admins';

export interface ColumnInfo {
  name: string;
  /** Postgres data type, e.g. "integer", "numeric(10,2)", "text". */
  dataType: string;
  nullable: boolean;
  isPrimaryKey: boolean;
  /** COMMENT ON COLUMN text, if any. */
  description: string | null;
}

export interface ForeignKeyInfo {
  column: string;
  refTable: string;
  refColumn: string;
}

/** Full introspected description of one table in the target DB. */
export interface TableSchema {
  table: string;
  /** COMMENT ON TABLE text, if any. */
  description: string | null;
  columns: ColumnInfo[];
  foreignKeys: ForeignKeyInfo[];
  /** Planner estimate (never a live COUNT — cheap and avoids scanning data). */
  approxRowCount: number | null;
}

/**
 * Postgres-shaped chunk metadata. Stored as generic JSON so each engine can use
 * its own shape (Mongo stores inferred fields instead of columns/FKs).
 * Only schema shape is stored — never business data.
 */
export interface SchemaChunkMetadata {
  columns: ColumnInfo[];
  foreignKeys: ForeignKeyInfo[];
  approxRowCount: number | null;
}

/** Engine-agnostic metadata bag persisted with each chunk. */
export type ChunkMetadata = Record<string, unknown>;

export interface SchemaChunkInput {
  /** Table (Postgres) or collection (Mongo) name. */
  tableName: string;
  /** The natural-language description that gets embedded. */
  content: string;
  metadata: ChunkMetadata;
  embedding: number[];
}

export interface RetrievedChunk {
  tableName: string;
  content: string;
  metadata: ChunkMetadata;
  /** Cosine distance to the query embedding (lower = more relevant). */
  distance: number;
}
