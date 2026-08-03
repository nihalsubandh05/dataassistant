import type { ColumnMeta, Row } from '@dataassistant/shared';

/**
 * Escape a value for CSV. Also neutralizes spreadsheet formula injection: a cell
 * starting with = + - @ (or a control char) is prefixed with ' so Excel/Sheets
 * treat it as text, not a formula, when the exported file is opened.
 */
function escapeCell(value: unknown): string {
  let s = value === null || value === undefined ? '' : String(value);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function toCsv(columns: ColumnMeta[], rows: Row[]): string {
  const header = columns.map((c) => escapeCell(c.name)).join(',');
  const body = rows.map((r) => columns.map((c) => escapeCell(r[c.name])).join(',')).join('\n');
  return `${header}\n${body}`;
}

/** Trigger a browser download of the result as a CSV file. */
export function downloadCsv(filename: string, columns: ColumnMeta[], rows: Row[]): void {
  const blob = new Blob([toCsv(columns, rows)], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename.endsWith('.csv') ? filename : `${filename}.csv`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}
