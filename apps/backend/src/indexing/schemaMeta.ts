/**
 * Schema-chunk metadata is engine-specific: SQL engines store
 * `{ columns, foreignKeys, approxRowCount }`, while MongoDB stores
 * `{ fields: [{ path, types }], approxCount }`. This module normalizes both
 * into one shape so the detail view and the change-detection fingerprint work
 * uniformly across connectors.
 */

export interface NormalizedColumn {
  name: string;
  dataType: string;
  nullable: boolean;
  isPrimaryKey: boolean;
  /** "table.column" for a SQL foreign key, else null. */
  references: string | null;
}

export interface NormalizedSchema {
  columns: NormalizedColumn[];
  approxRowCount: number | null;
}

interface SqlMeta {
  columns?: Array<{ name: string; dataType: string; nullable: boolean; isPrimaryKey: boolean }>;
  foreignKeys?: Array<{ column: string; refTable: string; refColumn: string }>;
  approxRowCount?: number | null;
}
interface MongoMeta {
  fields?: Array<{ path: string; types?: string[] }>;
  approxCount?: number | null;
}

export function normalizeSchemaMetadata(metadata: unknown): NormalizedSchema {
  const m = (metadata ?? {}) as SqlMeta & MongoMeta;

  // MongoDB shape.
  if (Array.isArray(m.fields)) {
    return {
      columns: m.fields.map((f) => ({
        name: f.path,
        dataType: (f.types ?? []).join(' | ') || 'mixed',
        nullable: true,
        isPrimaryKey: f.path === '_id',
        references: null,
      })),
      approxRowCount: m.approxCount ?? null,
    };
  }

  // SQL shape.
  const fkByColumn = new Map((m.foreignKeys ?? []).map((f) => [f.column, `${f.refTable}.${f.refColumn}`]));
  return {
    columns: (m.columns ?? []).map((c) => ({
      name: c.name,
      dataType: c.dataType,
      nullable: c.nullable,
      isPrimaryKey: c.isPrimaryKey,
      references: fkByColumn.get(c.name) ?? null,
    })),
    approxRowCount: m.approxRowCount ?? null,
  };
}

/**
 * Structural fingerprint of an entity — its normalized columns (name, type,
 * nullability, PK, FK target). Excludes row counts and generated text, so it
 * changes only when the *schema* changes. Used to skip re-embedding unchanged
 * tables on re-index.
 */
export function fingerprintMetadata(metadata: unknown): string {
  const { columns } = normalizeSchemaMetadata(metadata);
  const parts = columns
    .map((c) => `${c.name}:${c.dataType}:${c.nullable ? 1 : 0}:${c.isPrimaryKey ? 1 : 0}:${c.references ?? ''}`)
    .sort();
  return JSON.stringify(parts);
}
