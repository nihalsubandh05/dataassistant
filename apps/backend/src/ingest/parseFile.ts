import ExcelJS from 'exceljs';

/** A single tabular sheet parsed from an uploaded file. Cells are raw strings. */
export interface ParsedTable {
  /** Suggested name (sheet name for Excel, file stem for CSV). */
  name: string;
  header: string[];
  rows: string[][];
}

export interface ParsedFile {
  tables: ParsedTable[];
}

export class UnsupportedFileError extends Error {}

/** RFC4180-ish delimited parser: handles quoted fields, "" escapes, CR/LF. */
function parseDelimited(text: string, delim: string): string[][] {
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1); // strip BOM
  const rows: string[][] = [];
  let field = '';
  let row: string[] = [];
  let inQuotes = false;
  let i = 0;
  while (i < text.length) {
    const c = text[i]!;
    if (inQuotes) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 2;
          continue;
        }
        inQuotes = false;
        i++;
        continue;
      }
      field += c;
      i++;
      continue;
    }
    if (c === '"') {
      inQuotes = true;
      i++;
    } else if (c === delim) {
      row.push(field);
      field = '';
      i++;
    } else if (c === '\r') {
      i++;
    } else if (c === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
      i++;
    } else {
      field += c;
      i++;
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

function toTable(name: string, matrix: string[][]): ParsedTable | null {
  // Drop fully-empty rows.
  const nonEmpty = matrix.filter((r) => r.some((c) => c.trim() !== ''));
  if (nonEmpty.length === 0) return null;
  const header = nonEmpty[0]!.map((h) => h.trim());
  const width = header.length;
  const rows = nonEmpty.slice(1).map((r) => {
    const cells = r.slice(0, width);
    while (cells.length < width) cells.push('');
    return cells;
  });
  return { name, header, rows };
}

/** Convert an exceljs cell value to a plain string. */
function cellToString(value: unknown): string {
  if (value == null) return '';
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  if (typeof value === 'object') {
    const v = value as Record<string, unknown>;
    if ('text' in v) return String(v.text ?? '');
    if ('result' in v) return v.result == null ? '' : String(v.result);
    if ('richText' in v && Array.isArray(v.richText)) {
      return v.richText.map((t) => (t as { text?: string }).text ?? '').join('');
    }
    if ('error' in v) return '';
    if ('hyperlink' in v) return String(v.hyperlink ?? '');
    return '';
  }
  return String(value);
}

async function parseXlsx(buffer: Buffer): Promise<ParsedFile> {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buffer as unknown as ArrayBuffer);
  const tables: ParsedTable[] = [];
  for (const ws of wb.worksheets) {
    const width = Math.max(ws.columnCount, ws.actualColumnCount, 0);
    const matrix: string[][] = [];
    ws.eachRow({ includeEmpty: false }, (row) => {
      const cells: string[] = [];
      for (let c = 1; c <= width; c++) cells.push(cellToString(row.getCell(c).value));
      matrix.push(cells);
    });
    const table = toTable(ws.name || `sheet_${tables.length + 1}`, matrix);
    if (table) tables.push(table);
  }
  return { tables };
}

/**
 * Parse an uploaded file into one or more tables. Supports CSV/TSV (native) and
 * Excel .xlsx (each worksheet becomes a table). Returns raw string cells; type
 * inference happens when the SQLite database is built.
 */
export async function parseUploadedFile(filename: string, buffer: Buffer): Promise<ParsedFile> {
  const ext = filename.toLowerCase().split('.').pop() ?? '';
  const stem = filename.replace(/\.[^.]+$/, '') || 'data';
  if (ext === 'xlsx') {
    return parseXlsx(buffer);
  }
  if (ext === 'xls') {
    throw new UnsupportedFileError('Legacy .xls files are not supported — save as .xlsx or .csv.');
  }
  if (ext === 'txt') {
    // Plain text: don't assume a table. Each non-empty line is a row of a
    // single "content" column, so freeform text is still queryable.
    const lines = buffer
      .toString('utf8')
      .split(/\r?\n/)
      .filter((l) => l.trim() !== '');
    if (lines.length === 0) return { tables: [] };
    return { tables: [{ name: stem, header: ['content'], rows: lines.map((l) => [l]) }] };
  }
  if (ext === 'csv' || ext === 'tsv') {
    const delim = ext === 'tsv' ? '\t' : ',';
    const table = toTable(stem, parseDelimited(buffer.toString('utf8'), delim));
    return { tables: table ? [table] : [] };
  }
  // Known formats we intend to support but haven't parsed yet — say so clearly.
  const comingSoon: Record<string, string> = {
    pdf: 'PDF',
    parquet: 'Parquet',
    json: 'JSON',
    gsheet: 'Google Sheets',
  };
  if (comingSoon[ext]) {
    throw new UnsupportedFileError(
      `${comingSoon[ext]} files aren't supported yet — coming soon. For now, upload a CSV, TSV, or Excel (.xlsx) file.`,
    );
  }
  throw new UnsupportedFileError(`Unsupported file type ".${ext}". Upload a .csv, .tsv, or .xlsx file.`);
}
