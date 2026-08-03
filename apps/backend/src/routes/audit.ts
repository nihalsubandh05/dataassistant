import { auditStats, listAudit, type AuditEntry } from '@dataassistant/db';
import { AuditResponseSchema, UsageStatsSchema } from '@dataassistant/shared';
import { Router } from 'express';
import { activeOrgId, requireAdmin } from '../middleware/auth.js';
import { appPool } from '../services/sources.js';

export const auditRouter = Router();

/** GET /api/audit — the org's immutable question/query audit trail (admins). */
auditRouter.get('/audit', requireAdmin, async (req, res, next) => {
  try {
    const entries = await listAudit(appPool, await activeOrgId(req), 200);
    res.json(AuditResponseSchema.parse({ entries }));
  } catch (err) {
    next(err);
  }
});

/** GET /api/audit/stats?days=30 — aggregate usage analytics (admins). */
auditRouter.get('/audit/stats', requireAdmin, async (req, res, next) => {
  try {
    const days = Math.min(365, Math.max(1, Number(req.query.days) || 30));
    const stats = await auditStats(appPool, await activeOrgId(req), days);
    res.json(UsageStatsSchema.parse(stats));
  } catch (err) {
    next(err);
  }
});

/** One CSV field: quote and escape per RFC 4180. */
function csvField(v: unknown): string {
  if (v == null) return '';
  const s = String(v);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

const CSV_COLUMNS: Array<[string, (e: AuditEntry) => unknown]> = [
  ['time', (e) => e.createdAt],
  ['user', (e) => e.userEmail],
  ['decision', (e) => e.decision],
  ['source', (e) => e.sourceName],
  ['engine', (e) => e.engine],
  ['question', (e) => e.question],
  ['generated_query', (e) => e.generatedQuery],
  ['rows', (e) => e.rowCount],
  ['cost_usd', (e) => e.costUsd],
  ['latency_ms', (e) => e.latencyMs],
  ['detail', (e) => e.detail],
];

/** GET /api/audit/export.csv — download the audit trail as CSV (admins). */
auditRouter.get('/audit/export.csv', requireAdmin, async (req, res, next) => {
  try {
    const entries = await listAudit(appPool, await activeOrgId(req), 10000);
    const header = CSV_COLUMNS.map(([name]) => name).join(',');
    const lines = entries.map((e) => CSV_COLUMNS.map(([, get]) => csvField(get(e))).join(','));
    const csv = [header, ...lines].join('\r\n');
    const date = new Date().toISOString().slice(0, 10);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="audit-log-${date}.csv"`);
    res.send(csv);
  } catch (err) {
    next(err);
  }
});
