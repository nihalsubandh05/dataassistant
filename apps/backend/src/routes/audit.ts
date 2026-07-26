import { listAudit } from '@ttsr/db';
import { AuditResponseSchema } from '@ttsr/shared';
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
