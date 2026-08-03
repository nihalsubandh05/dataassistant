import ExcelJS from 'exceljs';
import express, { Router } from 'express';

export const exportRouter = Router();

interface ExportBody {
  filename?: string;
  columns?: string[];
  rows?: Array<Record<string, unknown>>;
}

/**
 * POST /api/export/xlsx — turn a result (columns + rows) into a downloadable
 * Excel file. The client already holds the result, so it posts it back rather
 * than re-running the query. Uses a larger body limit than the default.
 */
exportRouter.post('/export/xlsx', express.json({ limit: '8mb' }), async (req, res, next) => {
  try {
    const { filename, columns, rows } = req.body as ExportBody;
    if (!Array.isArray(columns) || !Array.isArray(rows)) {
      res.status(400).json({ error: 'columns and rows are required' });
      return;
    }
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('Results');
    ws.columns = columns.map((c) => ({ header: c, key: c, width: Math.min(48, Math.max(12, c.length + 2)) }));
    ws.getRow(1).font = { bold: true };
    for (const row of rows) ws.addRow(columns.map((c) => row[c] ?? null));

    const buffer = await wb.xlsx.writeBuffer();
    const safe = (filename || 'results').replace(/[^\w.-]/g, '_').replace(/\.xlsx$/i, '');
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${safe}.xlsx"`);
    res.send(Buffer.from(buffer));
  } catch (err) {
    next(err);
  }
});
