import { setOrgLimits } from '@dataassistant/db';
import { SetOrgLimitsRequestSchema } from '@dataassistant/shared';
import { Router } from 'express';
import { activeOrgId, requireOwner } from '../middleware/auth.js';
import { getQuotaStatus } from '../services/quota.js';
import { appPool } from '../services/sources.js';

export const usageRouter = Router();

/** GET /api/usage — this org's ask usage today vs. its effective daily limits. */
usageRouter.get('/usage', async (req, res, next) => {
  try {
    res.json(await getQuotaStatus(await activeOrgId(req)));
  } catch (err) {
    next(err);
  }
});

/** PATCH /api/usage/limits — owner sets/clears the org's daily limit overrides. */
usageRouter.patch('/usage/limits', requireOwner, async (req, res, next) => {
  try {
    const parsed = SetOrgLimitsRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid request', details: parsed.error.flatten() });
      return;
    }
    const orgId = await activeOrgId(req);
    await setOrgLimits(appPool, orgId, {
      dailyQuestions: parsed.data.dailyQuestions ?? null,
      dailyCostUsd: parsed.data.dailyCostUsd ?? null,
    });
    res.json(await getQuotaStatus(orgId));
  } catch (err) {
    next(err);
  }
});
