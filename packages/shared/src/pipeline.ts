import { z } from 'zod';

/**
 * The ordered stages of the RAG → SQL pipeline. The frontend renders these as
 * a progress indicator ("routing → generating SQL → running → done"), and the
 * backend emits a Langfuse span per stage.
 */
export const PIPELINE_STAGES = [
  'routing', // pick the relevant data source(s)
  'retrieval', // embed question, similarity-search schema chunks
  'generation', // LLM writes SQL from question + retrieved schema
  'validation', // hard security gate: read-only SELECT, allowlisted tables, LIMIT
  'execution', // run validated SQL against the target DB (read-only, timeout)
  'correction', // (optional) feed execution error back to the LLM to fix the SQL
  'narration', // LLM narrates the raw rows into a plain-English summary
] as const;

export const PipelineStageSchema = z.enum(PIPELINE_STAGES);
export type PipelineStage = z.infer<typeof PipelineStageSchema>;

/** Inferred logical type of a result column, used to pick chart axes/formatting. */
export const ColumnTypeSchema = z.enum(['number', 'string', 'date', 'boolean']);
export type ColumnType = z.infer<typeof ColumnTypeSchema>;

export const ColumnMetaSchema = z.object({
  name: z.string(),
  type: ColumnTypeSchema,
});
export type ColumnMeta = z.infer<typeof ColumnMetaSchema>;

/** A single result row. Values are JSON-serialisable primitives. */
export const RowSchema = z.record(z.string(), z.unknown());
export type Row = Record<string, unknown>;

/**
 * A chart recommendation derived from the *shape* of the result (never from the
 * LLM's opinion about the data). `none` means "just show the table".
 */
export const ChartTypeSchema = z.enum(['bar', 'line', 'area', 'pie', 'none']);
export type ChartType = z.infer<typeof ChartTypeSchema>;

export const ChartSpecSchema = z.object({
  type: ChartTypeSchema,
  /** Column used for the category / x-axis. */
  xKey: z.string().nullable(),
  /** One or more numeric columns to plot. */
  yKeys: z.array(z.string()),
  /** Short human-readable reason the chart type was chosen (for transparency). */
  reason: z.string(),
});
export type ChartSpec = z.infer<typeof ChartSpecSchema>;

/** Per-stage latency in milliseconds, keyed by stage name. */
export const TimingsSchema = z.record(z.string(), z.number());
export type Timings = z.infer<typeof TimingsSchema>;

/** Token/cost accounting rolled up across all LLM calls in a request. */
export const UsageSchema = z.object({
  promptTokens: z.number(),
  completionTokens: z.number(),
  totalTokens: z.number(),
  estimatedCostUsd: z.number(),
});
export type Usage = z.infer<typeof UsageSchema>;

/**
 * The complete, final answer to a question. This is what the UI renders and
 * what the eval harness scores. Numbers live in `rows` — the LLM only writes
 * `summary`.
 */
export const QueryResultSchema = z.object({
  question: z.string(),
  /** 'data' answered by querying a source; 'chat' answered conversationally. */
  kind: z.enum(['data', 'chat']).default('data'),
  /** How the answer should be shown: a 'table' of rows, a 'text' explanation,
   *  or a 'chart' (visualization). */
  presentation: z.enum(['table', 'text', 'chart']).default('table'),
  /** A file the user asked to download the result as (else 'none'). */
  download: z.enum(['none', 'csv', 'excel']).default('none'),
  sourceId: z.string(),
  sourceName: z.string(),
  /** Query engine that answered ('postgres' | 'mongodb'). */
  engine: z.string(),
  /** Currency symbol for money values in this source (e.g. "₹"). */
  currency: z.string(),
  /**
   * The generated query, verbatim. SQL for Postgres; a JSON aggregation spec
   * for MongoDB. Kept for the trace + the hidden developer toggle — the chat UI
   * does not show this to end users.
   */
  sql: z.string(),
  columns: z.array(ColumnMetaSchema),
  rows: z.array(RowSchema),
  rowCount: z.number(),
  /** Plain-English narration of the rows (no invented numbers). */
  summary: z.string(),
  chart: ChartSpecSchema.nullable(),
  /** An LLM-generated Vega-Lite spec (JSON string, WITHOUT data — the rows are
   *  injected at render time). Enables any chart type (scatter, histogram, …).
   *  Null when no chart was produced; the `chart` heuristic above is the fallback. */
  vegaSpec: z.string().nullable().optional(),
  /** Whether the user explicitly asked for a chart (drives default chart display). */
  chartRequested: z.boolean(),
  /** True if served from the query cache (LLM skipped). */
  cached: z.boolean(),
  /** How many SQL generation attempts it took (1 = no self-correction). */
  attempts: z.number(),
  timings: TimingsSchema,
  usage: UsageSchema.nullable(),
  /** Langfuse trace linkage for the observability story. */
  traceId: z.string().nullable(),
  traceUrl: z.string().nullable(),
});
export type QueryResult = z.infer<typeof QueryResultSchema>;
