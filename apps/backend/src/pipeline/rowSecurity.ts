import type { RowRule } from '@dataassistant/db';
import { astMapper, parse, toSql, type Expr, type From, type SelectStatement } from 'pgsql-ast-parser';

/**
 * A member's query touched a governed table but they lack the attribute the row
 * policy needs — deny rather than run it unfiltered (fail-closed).
 */
export class RowSecurityError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RowSecurityError';
  }
}

/**
 * Enforce row-level security by REWRITING a validated SQL query: every reference
 * to a governed table is replaced with a filtered subquery
 * `(SELECT * FROM t WHERE col = 'value') t`, so the member can only ever see rows
 * matching their attribute — no matter how the query is shaped (joins, subqueries,
 * CTEs, unions). We never trust the model to add the filter; the AST guarantees it.
 *
 * Only for SQL engines (Postgres/SQLite). Returns the SQL unchanged when there are
 * no rules. Throws RowSecurityError if a governed table is used but the member's
 * attribute is missing.
 */
export function applyRowSecurity(sql: string, rules: RowRule[], attributes: Record<string, string>): string {
  if (rules.length === 0) return sql;
  const byTable = new Map<string, RowRule>();
  for (const r of rules) if (r.table && r.column && r.attribute) byTable.set(r.table.toLowerCase(), r);
  if (byTable.size === 0) return sql;

  const statements = parse(sql);
  const mapper = astMapper((map) => ({
    from: (from: From): From | null => {
      if (from.type === 'table') {
        const rule = byTable.get(from.name.name.toLowerCase());
        if (rule) {
          const value = attributes[rule.attribute];
          if (value === undefined || value === '') {
            throw new RowSecurityError(
              `You don't have a "${rule.attribute}" assigned, so you can't view ${rule.table}. Ask an administrator to set it.`,
            );
          }
          // Return the filtered subquery WITHOUT recursing into it — otherwise the
          // inner reference to the same table would be wrapped again forever.
          return buildFilteredFrom(from, rule, value);
        }
      }
      // Everything else: default recursion (into subqueries, CTEs, unions, joins).
      return map.super().from(from) ?? from;
    },
  }));

  const out = statements.map((s) => {
    const mapped = mapper.statement(s);
    if (!mapped) throw new RowSecurityError('Query could not be secured.');
    return toSql.statement(mapped);
  });
  return out.join(';\n');
}

/** Build `(SELECT * FROM <table> WHERE <column> = '<value>') <alias>` for a table. */
function buildFilteredFrom(
  from: Extract<From, { type: 'table' }>,
  rule: RowRule,
  value: string,
): From {
  const alias = from.name.alias ?? from.name.name;
  const predicate: Expr = {
    type: 'binary',
    op: '=',
    left: { type: 'ref', name: rule.column },
    right: { type: 'string', value },
  };
  const inner: SelectStatement = {
    type: 'select',
    columns: [{ expr: { type: 'ref', name: '*' } }],
    from: [
      {
        type: 'table',
        name: from.name.schema ? { name: from.name.name, schema: from.name.schema } : { name: from.name.name },
      },
    ],
    where: predicate,
  };
  return {
    type: 'statement',
    statement: inner,
    alias,
    ...(from.join ? { join: from.join } : {}),
  };
}
