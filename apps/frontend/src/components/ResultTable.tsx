import type { ColumnMeta, Row } from '@dataassistant/shared';
import { formatValue } from '../format.js';

const MAX_ROWS = 200;

export function ResultTable({ columns, rows }: { columns: ColumnMeta[]; rows: Row[] }) {
  if (columns.length === 0) return null;
  const visible = rows.slice(0, MAX_ROWS);

  return (
    <div className="table-wrap">
      <table className="result-table">
        <thead>
          <tr>
            {columns.map((c) => (
              <th key={c.name} className={c.type === 'number' ? 'num' : ''}>
                {c.name}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {visible.map((row, i) => (
            <tr key={i}>
              {columns.map((c) => (
                <td key={c.name} className={c.type === 'number' ? 'num' : ''}>
                  {formatValue(row[c.name])}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      {rows.length > MAX_ROWS && (
        <p className="table-note">
          Showing first {MAX_ROWS} of {rows.length} rows.
        </p>
      )}
    </div>
  );
}
