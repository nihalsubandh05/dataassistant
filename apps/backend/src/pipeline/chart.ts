import type { ChartSpec, ColumnMeta, ColumnType, Row } from '@dataassistant/shared';

/**
 * Postgres type OID -> logical column type. Using OIDs (from the result field
 * metadata) is more reliable than sniffing values. Anything unknown is treated
 * as a string.
 */
const OID_TO_TYPE: Record<number, ColumnType> = {
  20: 'number', // int8
  21: 'number', // int2
  23: 'number', // int4
  700: 'number', // float4
  701: 'number', // float8
  1700: 'number', // numeric
  16: 'boolean', // bool
  1082: 'date', // date
  1114: 'date', // timestamp
  1184: 'date', // timestamptz
};

export interface ResultField {
  name: string;
  dataTypeID: number;
}

export function inferColumns(fields: ResultField[]): ColumnMeta[] {
  return fields.map((f) => ({ name: f.name, type: OID_TO_TYPE[f.dataTypeID] ?? 'string' }));
}

// Words that signal the user actually wants a visualization. Charts are only
// shown by default when the question asks — otherwise the UI offers an opt-in.
const CHART_INTENT =
  /\b(chart|charts|graph|plot|plotted|visuali[sz]e|visuali[sz]ation|bar chart|pie chart|line chart|histogram|trend|trends|over time|breakdown|distribution|by month|by category|by region)\b/i;

export function wantsChart(question: string): boolean {
  return CHART_INTENT.test(question);
}

/** Heuristic: does a column name look like an identifier rather than a measure? */
function looksLikeId(name: string): boolean {
  return /(^|_)id$/i.test(name) || name.toLowerCase() === 'id';
}

/**
 * Suggest a chart from the SHAPE of the result — never from the data's meaning.
 * Returns null (table only) when nothing charts well.
 *
 *  - date x-axis                         -> line (time series)
 *  - single category + single measure    -> pie for a small set, else bar
 *  - category x-axis + measures          -> bar
 *  - otherwise                           -> none
 */
export function suggestChart(columns: ColumnMeta[], rows: Row[]): ChartSpec | null {
  if (rows.length < 2 || columns.length < 2) {
    return { type: 'none', xKey: null, yKeys: [], reason: 'Too few rows or columns to chart.' };
  }

  const numeric = columns.filter((c) => c.type === 'number' && !looksLikeId(c.name));
  const dateCol = columns.find((c) => c.type === 'date');
  const stringCol = columns.find((c) => c.type === 'string');

  if (numeric.length === 0) {
    return { type: 'none', xKey: null, yKeys: [], reason: 'No numeric measure to plot.' };
  }

  const yKeys = numeric.map((c) => c.name);

  // Time series -> line chart.
  if (dateCol) {
    return {
      type: 'line',
      xKey: dateCol.name,
      yKeys,
      reason: `Time series over "${dateCol.name}".`,
    };
  }

  // Categorical breakdown.
  if (stringCol) {
    // A small single-measure breakdown reads well as a pie (share of total).
    if (yKeys.length === 1 && rows.length >= 2 && rows.length <= 6) {
      return {
        type: 'pie',
        xKey: stringCol.name,
        yKeys,
        reason: `Small breakdown of "${yKeys[0]}" by "${stringCol.name}".`,
      };
    }
    return {
      type: 'bar',
      xKey: stringCol.name,
      yKeys,
      reason: `Comparison of ${yKeys.length > 1 ? 'measures' : `"${yKeys[0]}"`} across "${stringCol.name}".`,
    };
  }

  return {
    type: 'none',
    xKey: null,
    yKeys,
    reason: 'No categorical or date axis to chart against.',
  };
}
