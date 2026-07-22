import type { ColumnMeta, Row } from '@ttsr/shared';
import type { Plan, PlanMeasure } from './plan.js';

/**
 * App-side combination of per-source step results: an inner join on a shared key
 * (folded across any number of steps), an optional group-by aggregation, then
 * order + limit. All numeric work happens here on real data — the LLM never
 * computes the combined figures.
 */

export interface StepResult {
  rows: Row[];
  columns: ColumnMeta[];
}

function keyStr(value: unknown): string {
  return value == null ? '' : String(value);
}

function toNum(value: unknown): number | null {
  if (typeof value === 'number') return value;
  if (typeof value === 'string' && value.trim() !== '' && !Number.isNaN(Number(value))) {
    return Number(value);
  }
  return null;
}

/** Inner-join step results on joinKey, folding left-to-right across N steps. */
export function joinSteps(steps: StepResult[], joinKey: string): Row[] {
  if (steps.length === 0) return [];
  let acc: Row[] = steps[0]!.rows.map((r) => ({ ...r }));

  for (let i = 1; i < steps.length; i++) {
    const lookup = new Map<string, Row>();
    for (const row of steps[i]!.rows) {
      const k = keyStr(row[joinKey]);
      if (k !== '' && !lookup.has(k)) lookup.set(k, row);
    }
    const merged: Row[] = [];
    for (const row of acc) {
      const other = lookup.get(keyStr(row[joinKey]));
      if (other) merged.push({ ...row, ...other });
    }
    acc = merged;
  }
  return acc;
}

/**
 * Resolve a measure's source column. If the planned column isn't present in the
 * joined rows (planner named it inconsistently), fall back to the first numeric
 * column that isn't a grouping dimension — so we never silently aggregate zero.
 */
function resolveMeasureColumn(rows: Row[], column: string, groupBy: string[]): string {
  if (rows.length === 0) return column;
  const sample = rows[0]!;
  if (column in sample) return column;
  const numeric = Object.keys(sample).find(
    (k) => !groupBy.includes(k) && toNum(sample[k]) !== null,
  );
  return numeric ?? column;
}

/** Group joined rows by dimensions and compute aggregate measures. */
export function aggregate(rows: Row[], groupBy: string[], measures: PlanMeasure[]): Row[] {
  const resolved = measures.map((m) => ({ ...m, column: resolveMeasureColumn(rows, m.column, groupBy) }));
  const groups = new Map<string, { key: Row; rows: Row[] }>();
  for (const row of rows) {
    const k = JSON.stringify(groupBy.map((g) => row[g] ?? null));
    let grp = groups.get(k);
    if (!grp) {
      const keyObj: Row = {};
      for (const g of groupBy) keyObj[g] = row[g] ?? null;
      grp = { key: keyObj, rows: [] };
      groups.set(k, grp);
    }
    grp.rows.push(row);
  }

  const out: Row[] = [];
  for (const { key, rows: groupRows } of groups.values()) {
    const rec: Row = { ...key };
    for (const m of resolved) {
      const nums = groupRows.map((r) => toNum(r[m.column])).filter((n): n is number => n !== null);
      let val: number;
      switch (m.op) {
        case 'count':
          val = groupRows.length;
          break;
        case 'sum':
          val = nums.reduce((a, b) => a + b, 0);
          break;
        case 'avg':
          val = nums.length ? nums.reduce((a, b) => a + b, 0) / nums.length : 0;
          break;
        case 'min':
          val = nums.length ? Math.min(...nums) : 0;
          break;
        case 'max':
          val = nums.length ? Math.max(...nums) : 0;
          break;
      }
      rec[m.as] = Math.round(val * 100) / 100;
    }
    out.push(rec);
  }
  return out;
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

/** Combine step results per the plan: join → (aggregate) → order → limit. */
export function combineFederated(steps: StepResult[], plan: Plan): { rows: Row[]; columns: ColumnMeta[] } {
  const joinKey = plan.joinKey ?? 'sku';
  let rows = joinSteps(steps, joinKey);

  if ((plan.groupBy && plan.groupBy.length) || (plan.measures && plan.measures.length)) {
    rows = aggregate(rows, plan.groupBy ?? [], plan.measures ?? []);
  }

  if (plan.orderBy) {
    const { column, descending } = plan.orderBy;
    rows = [...rows].sort((a, b) => {
      const an = toNum(a[column]);
      const bn = toNum(b[column]);
      const cmp =
        an !== null && bn !== null
          ? an - bn
          : String(a[column] ?? '').localeCompare(String(b[column] ?? ''));
      return descending ? -cmp : cmp;
    });
  }
  if (plan.limit) rows = rows.slice(0, plan.limit);

  return { rows, columns: inferColumnsFromRows(rows) };
}
