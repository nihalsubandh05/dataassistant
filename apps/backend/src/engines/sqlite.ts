import type { ColumnInfo, DataSourceRow, ForeignKeyInfo, RetrievedChunk } from '@dataassistant/db';
import type { ChatMessage } from '@dataassistant/llm';
import type { ColumnMeta, Row } from '@dataassistant/shared';
import { DatabaseSync } from 'node:sqlite';
import {
  buildCorrectionMessages,
  buildGenerationMessages,
  formatSchemaContext,
} from '../pipeline/prompts.js';
import { validateSql } from '../pipeline/validate.js';
import type { Engine, EngineEntity, EngineExecResult, EngineValidation } from './types.js';

/** Parse a sqlite:// URL (or a bare path) into a filesystem path. */
function sqlitePath(connectionUrl: string): string {
  return connectionUrl.replace(/^sqlite:(\/\/)?/i, '') || ':memory:';
}

function inferColumnsFromRows(rows: Row[]): ColumnMeta[] {
  const order: string[] = [];
  const seen = new Set<string>();
  for (const r of rows) {
    for (const k of Object.keys(r)) {
      if (!seen.has(k)) {
        seen.add(k);
        order.push(k);
      }
    }
  }
  return order.map((name) => {
    const sample = rows.find((r) => r[name] != null)?.[name];
    const type = typeof sample === 'number' ? 'number' : typeof sample === 'boolean' ? 'boolean' : 'string';
    return { name, type };
  });
}

/**
 * SQLite connector. A file-based SQL database opened READ-ONLY. It reuses the
 * shared SQL generation prompt and the SQL validation gate — only introspection
 * and execution are SQLite-specific — which is exactly the point of the
 * connector framework: a new SQL source is a thin driver, not a rewrite.
 */
export class SqliteConnector implements Engine {
  readonly kind = 'sqlite';
  readonly queryLabel = 'SQL';
  readonly entityNoun = 'table';
  private readonly path: string;
  private db: DatabaseSync | null = null;
  private allowlist: Set<string> | null = null;

  constructor(source: DataSourceRow) {
    this.path = sqlitePath(source.connectionUrl);
  }

  private conn(): DatabaseSync {
    if (!this.db) this.db = new DatabaseSync(this.path, { readOnly: true });
    return this.db;
  }

  async introspect(): Promise<EngineEntity[]> {
    const db = this.conn();
    const tables = db
      .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
      .all() as { name: string }[];

    const entities: EngineEntity[] = [];
    for (const { name } of tables) {
      const cols = db.prepare(`PRAGMA table_info("${name}")`).all() as Array<{
        name: string;
        type: string;
        notnull: number;
        pk: number;
      }>;
      const fkRows = db.prepare(`PRAGMA foreign_key_list("${name}")`).all() as Array<{
        from: string;
        table: string;
        to: string;
      }>;
      const columns: ColumnInfo[] = cols.map((c) => ({
        name: c.name,
        dataType: c.type || 'TEXT',
        nullable: c.notnull === 0,
        isPrimaryKey: c.pk > 0,
        description: null,
      }));
      const foreignKeys: ForeignKeyInfo[] = fkRows.map((f) => ({
        column: f.from,
        refTable: f.table,
        refColumn: f.to,
      }));
      const countRow = db.prepare(`SELECT count(*) AS n FROM "${name}"`).get() as { n: number };

      const colLines = columns
        .map((c) => {
          const flags = [c.isPrimaryKey ? 'PK' : '', c.nullable ? '' : 'NOT NULL'].filter(Boolean).join(', ');
          const fk = foreignKeys.find((f) => f.column === c.name);
          const fkStr = fk ? ` references ${fk.refTable}.${fk.refColumn}` : '';
          return `  - ${c.name} ${c.dataType}${flags ? ` [${flags}]` : ''}${fkStr}`;
        })
        .join('\n');

      entities.push({
        name,
        metadata: { columns, foreignKeys, approxRowCount: countRow.n },
        describeInput: `Table "${name}" (~${countRow.n} rows)\nColumns:\n${colLines}`,
      });
    }
    return entities;
  }

  async getAllowlist(): Promise<Set<string>> {
    if (!this.allowlist) {
      const db = this.conn();
      const rows = db
        .prepare("SELECT name FROM sqlite_master WHERE type IN ('table','view') AND name NOT LIKE 'sqlite_%'")
        .all() as { name: string }[];
      this.allowlist = new Set(rows.map((r) => r.name.toLowerCase()));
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
    return { ok: true, query: v.sql, display: v.sql, referenced: v.referencedTables, cappedApplied: v.cappedApplied };
  }

  async execute(query: string): Promise<EngineExecResult> {
    const db = this.conn();
    const rows = db.prepare(query).all() as Row[];
    return { rows, columns: inferColumnsFromRows(rows), rowCount: rows.length };
  }

  invalidate(): void {
    this.allowlist = null;
  }

  async close(): Promise<void> {
    if (this.db) {
      this.db.close();
      this.db = null;
    }
  }
}
