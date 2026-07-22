import type pg from 'pg';
import type { ColumnInfo, ForeignKeyInfo, TableSchema } from './types.js';

/**
 * Introspect the `public` schema of a target database into structured
 * TableSchema records. Reads only catalog metadata (table/column names, types,
 * comments, keys, planner row estimates) — never the business data itself.
 * Runs fine under the read-only role.
 */
export async function introspectSchema(targetPool: pg.Pool): Promise<TableSchema[]> {
  const [tables, columns, primaryKeys, foreignKeys] = await Promise.all([
    targetPool.query<{ table_name: string; description: string | null; approx_rows: string }>(
      `SELECT c.relname AS table_name,
              obj_description(c.oid) AS description,
              c.reltuples::bigint AS approx_rows
         FROM pg_class c
         JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relkind = 'r'
        ORDER BY c.relname`,
    ),
    targetPool.query<{
      table_name: string;
      column_name: string;
      data_type: string;
      nullable: boolean;
      description: string | null;
    }>(
      `SELECT c.relname AS table_name,
              a.attname AS column_name,
              format_type(a.atttypid, a.atttypmod) AS data_type,
              NOT a.attnotnull AS nullable,
              col_description(a.attrelid, a.attnum) AS description
         FROM pg_attribute a
         JOIN pg_class c ON c.oid = a.attrelid
         JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relkind = 'r'
          AND a.attnum > 0 AND NOT a.attisdropped
        ORDER BY c.relname, a.attnum`,
    ),
    targetPool.query<{ table_name: string; column_name: string }>(
      `SELECT c.relname AS table_name, a.attname AS column_name
         FROM pg_index i
         JOIN pg_class c ON c.oid = i.indrelid
         JOIN pg_namespace n ON n.oid = c.relnamespace
         JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum = ANY (i.indkey)
        WHERE i.indisprimary AND n.nspname = 'public'`,
    ),
    targetPool.query<{
      table_name: string;
      column_name: string;
      ref_table: string;
      ref_column: string;
    }>(
      `SELECT con.conrelid::regclass::text AS table_name,
              att.attname AS column_name,
              con.confrelid::regclass::text AS ref_table,
              ratt.attname AS ref_column
         FROM pg_constraint con
         JOIN pg_namespace n ON n.oid = con.connamespace
         JOIN unnest(con.conkey)  WITH ORDINALITY AS ck(attnum, ord)  ON true
         JOIN unnest(con.confkey) WITH ORDINALITY AS cfk(attnum, ord) ON cfk.ord = ck.ord
         JOIN pg_attribute att  ON att.attrelid  = con.conrelid  AND att.attnum  = ck.attnum
         JOIN pg_attribute ratt ON ratt.attrelid = con.confrelid AND ratt.attnum = cfk.attnum
        WHERE con.contype = 'f' AND n.nspname = 'public'`,
    ),
  ]);

  const pkByTable = new Map<string, Set<string>>();
  for (const pk of primaryKeys.rows) {
    if (!pkByTable.has(pk.table_name)) pkByTable.set(pk.table_name, new Set());
    pkByTable.get(pk.table_name)!.add(pk.column_name);
  }

  const columnsByTable = new Map<string, ColumnInfo[]>();
  for (const col of columns.rows) {
    const list = columnsByTable.get(col.table_name) ?? [];
    list.push({
      name: col.column_name,
      dataType: col.data_type,
      nullable: col.nullable,
      isPrimaryKey: pkByTable.get(col.table_name)?.has(col.column_name) ?? false,
      description: col.description,
    });
    columnsByTable.set(col.table_name, list);
  }

  const fksByTable = new Map<string, ForeignKeyInfo[]>();
  for (const fk of foreignKeys.rows) {
    const list = fksByTable.get(fk.table_name) ?? [];
    // regclass may qualify as "public.x"; strip the schema for readability.
    list.push({
      column: fk.column_name,
      refTable: fk.ref_table.replace(/^public\./, ''),
      refColumn: fk.ref_column,
    });
    fksByTable.set(fk.table_name, list);
  }

  return tables.rows.map((t) => ({
    table: t.table_name,
    description: t.description,
    columns: columnsByTable.get(t.table_name) ?? [],
    foreignKeys: fksByTable.get(t.table_name) ?? [],
    approxRowCount: t.approx_rows ? Number(t.approx_rows) : null,
  }));
}

/** The set of table names in a source — used by the validator's allowlist. */
export async function listTableNames(targetPool: pg.Pool): Promise<string[]> {
  const { rows } = await targetPool.query<{ table_name: string }>(
    `SELECT c.relname AS table_name
       FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relkind IN ('r', 'v', 'm')
      ORDER BY c.relname`,
  );
  return rows.map((r) => r.table_name);
}
