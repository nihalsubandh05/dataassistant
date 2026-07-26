import {
  createTargetPool,
  introspectSchema,
  listTableNames,
  type ColumnInfo,
  type DataSourceRow,
  type Pool,
  type RetrievedChunk,
  type TableSchema,
} from '@ttsr/db';
import type { ChatMessage } from '@ttsr/llm';
import { config } from '../config.js';
import { logger } from '../logger.js';
import { inferColumns } from '../pipeline/chart.js';
import { executeSql } from '../pipeline/execute.js';
import {
  buildCorrectionMessages,
  buildGenerationMessages,
  formatSchemaContext,
} from '../pipeline/prompts.js';
import { validateSql } from '../pipeline/validate.js';
import type { CostEstimate, Engine, EngineEntity, EngineExecResult, EngineValidation } from './types.js';

/** Render a table's structure into text the describer LLM can summarise. */
function structuredTable(table: TableSchema): string {
  const fkByColumn = new Map(table.foreignKeys.map((fk) => [fk.column, fk]));
  const columns = table.columns
    .map((c) => {
      const flags: string[] = [];
      if (c.isPrimaryKey) flags.push('PK');
      if (!c.nullable) flags.push('NOT NULL');
      const fk = fkByColumn.get(c.name);
      const fkStr = fk ? ` references ${fk.refTable}.${fk.refColumn}` : '';
      const cmt = c.description ? ` -- ${c.description}` : '';
      const flagStr = flags.length ? ` [${flags.join(', ')}]` : '';
      return `  - ${c.name} ${c.dataType}${flagStr}${fkStr}${cmt}`;
    })
    .join('\n');
  const rowNote = table.approxRowCount != null ? ` (~${table.approxRowCount} rows)` : '';
  const comment = table.description ? `Comment: ${table.description}\n` : '';
  return `Table "${table.table}"${rowNote}\n${comment}Columns:\n${columns}`;
}

/** Postgres implementation: SQL generation + AST validation + pg execution. */
export class PostgresEngine implements Engine {
  readonly kind = 'postgres' as const;
  readonly queryLabel = 'SQL';
  readonly entityNoun = 'table';
  private readonly pool: Pool;
  private allowlist: Set<string> | null = null;

  constructor(source: DataSourceRow) {
    this.pool = createTargetPool(source.connectionUrl, {
      statementTimeoutMs: config.pipeline.statementTimeoutMs,
    });
    this.pool.on('error', (err) => logger.error({ err, source: source.id }, 'pg target pool error'));
  }

  async introspect(): Promise<EngineEntity[]> {
    const tables = await introspectSchema(this.pool);
    const entities: EngineEntity[] = [];
    for (const t of tables) {
      const hint = await this.sampleValues(t.table, t.columns);
      entities.push({
        name: t.table,
        metadata: { columns: t.columns, foreignKeys: t.foreignKeys, approxRowCount: t.approxRowCount },
        describeInput: hint ? `${structuredTable(t)}\n${hint}` : structuredTable(t),
        ...(hint ? { valueHints: hint } : {}),
      });
    }
    return entities;
  }

  /**
   * A few example values from identifying text columns — so the router can tell
   * which source actually CONTAINS an entity (e.g. brand "Peter England" vs a
   * product "Max Classic 70"), not just which sounds topically similar. Bounded
   * scan; skipped entirely when ROUTING_VALUE_SAMPLING is off.
   */
  private async sampleValues(table: string, columns: ColumnInfo[]): Promise<string> {
    if (!config.pipeline.valueSampling) return '';
    const textCols = columns
      .filter((c) => /char|text|citext|name/i.test(c.dataType) && !c.isPrimaryKey)
      .slice(0, 4);
    const hints: string[] = [];
    for (const col of textCols) {
      try {
        const r = await this.pool.query<{ v: unknown }>(
          `SELECT "${col.name}" AS v FROM "${table}" WHERE "${col.name}" IS NOT NULL LIMIT 80`,
        );
        const seen = new Set<string>();
        for (const row of r.rows) {
          const v = String(row.v).trim();
          if (v && v.length <= 40) seen.add(v);
          if (seen.size >= 5) break;
        }
        if (seen.size > 0) hints.push(`${col.name}: [${[...seen].join(', ')}]`);
      } catch {
        /* skip a column we can't sample */
      }
    }
    return hints.length > 0 ? `Example values — ${hints.join('; ')}` : '';
  }

  async getAllowlist(): Promise<Set<string>> {
    if (!this.allowlist) {
      const names = await listTableNames(this.pool);
      this.allowlist = new Set(names.map((n) => n.toLowerCase()));
    }
    return this.allowlist;
  }

  formatSchemaContext(chunks: RetrievedChunk[]): string {
    return formatSchemaContext(chunks);
  }

  buildGenerationMessages(question: string, ctx: string, maxRows: number): ChatMessage[] {
    return buildGenerationMessages(question, ctx, maxRows);
  }

  buildCorrectionMessages(
    question: string,
    ctx: string,
    previousQuery: string,
    errorMessage: string,
    maxRows: number,
  ): ChatMessage[] {
    return buildCorrectionMessages(question, ctx, previousQuery, errorMessage, maxRows);
  }

  validate(
    rawQuery: string,
    allowlist: Set<string>,
    maxRows: number,
    deniedColumns?: Set<string>,
  ): EngineValidation {
    const v = validateSql(rawQuery, allowlist, maxRows, deniedColumns);
    if (!v.ok) return v.code ? { ok: false, reason: v.reason, code: v.code } : { ok: false, reason: v.reason };
    return {
      ok: true,
      query: v.sql,
      display: v.sql,
      referenced: v.referencedTables,
      cappedApplied: v.cappedApplied,
    };
  }

  async estimateCost(query: string): Promise<CostEstimate | null> {
    try {
      // EXPLAIN (no ANALYZE) asks the planner for an estimate without running
      // the query — cheap, and safe under the read-only role + statement_timeout.
      const r = await this.pool.query(`EXPLAIN (FORMAT JSON) ${query}`);
      const plan = (r.rows[0] as { 'QUERY PLAN'?: Array<{ Plan?: Record<string, unknown> }> })?.[
        'QUERY PLAN'
      ]?.[0]?.Plan;
      if (!plan) return null;
      const totalCost = Number(plan['Total Cost'] ?? 0);
      const planRows = Number(plan['Plan Rows'] ?? 0);
      if (!Number.isFinite(totalCost)) return null;
      return { totalCost, planRows };
    } catch {
      // If EXPLAIN itself fails, don't block execution — other gates still apply.
      return null;
    }
  }

  async execute(query: string): Promise<EngineExecResult> {
    const r = await executeSql(this.pool, query);
    return { rows: r.rows, columns: inferColumns(r.fields), rowCount: r.rowCount };
  }

  invalidate(): void {
    this.allowlist = null;
  }

  async close(): Promise<void> {
    await this.pool.end();
  }
}
