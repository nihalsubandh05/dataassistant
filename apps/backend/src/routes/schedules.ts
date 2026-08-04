import {
  createSchedule,
  deleteSchedule,
  getDashboard,
  getSchedule,
  listSchedules,
  updateSchedule,
  type Schedule as DbSchedule,
  type UpdateScheduleFields,
} from '@dataassistant/db';
import { CreateScheduleRequestSchema, UpdateScheduleRequestSchema } from '@dataassistant/shared';
import { Router } from 'express';
import { config } from '../config.js';
import { logger } from '../logger.js';
import { activeOrgId } from '../middleware/auth.js';
import { computeNextRun, type Cadence } from '../services/schedule.js';
import { runDueSchedules } from '../services/scheduleRunner.js';
import { appPool } from '../services/sources.js';

export const schedulesRouter = Router();

const toApi = (s: DbSchedule) => ({
  id: s.id,
  name: s.name,
  dashboardId: s.dashboardId,
  frequency: s.frequency,
  hour: s.hour,
  minute: s.minute,
  weekday: s.weekday,
  timezone: s.timezone,
  recipients: s.recipients,
  enabled: s.enabled,
  ownerEmail: s.ownerEmail,
  lastRunAt: s.lastRunAt,
  lastStatus: s.lastStatus,
  nextRunAt: s.nextRunAt,
});

const isAdmin = (req: Parameters<typeof activeOrgId>[0]): boolean =>
  req.auth?.role === 'owner' || req.auth?.role === 'admin';

/** GET /api/schedules — admins see the org's; members see their own. */
schedulesRouter.get('/schedules', async (req, res, next) => {
  try {
    const orgId = await activeOrgId(req);
    const list = isAdmin(req)
      ? await listSchedules(appPool, orgId)
      : await listSchedules(appPool, orgId, req.auth?.sub);
    res.json({ schedules: list.map(toApi) });
  } catch (err) {
    next(err);
  }
});

/** POST /api/schedules — schedule a dashboard for delivery. */
schedulesRouter.post('/schedules', async (req, res, next) => {
  try {
    const parsed = CreateScheduleRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid request', details: parsed.error.flatten() });
      return;
    }
    const orgId = await activeOrgId(req);
    const d = await getDashboard(appPool, Number(parsed.data.dashboardId));
    if (!d || String(d.orgId) !== orgId) {
      res.status(404).json({ error: 'Dashboard not found' });
      return;
    }
    const p = parsed.data;
    const cadence: Cadence = {
      frequency: p.frequency,
      hour: p.hour,
      minute: p.minute,
      weekday: p.weekday ?? null,
      timezone: p.timezone,
    };
    const created = await createSchedule(appPool, {
      orgId,
      ownerUserId: req.auth?.sub ?? null,
      ownerEmail: req.auth?.email ?? null,
      name: p.name || `Report — ${d.title}`,
      dashboardId: p.dashboardId,
      frequency: p.frequency,
      hour: p.hour,
      minute: p.minute,
      weekday: p.weekday ?? null,
      timezone: p.timezone,
      recipients: p.recipients,
      nextRunAt: computeNextRun(cadence),
    });
    res.status(201).json(toApi(created));
  } catch (err) {
    next(err);
  }
});

/** PATCH /api/schedules/:id — edit cadence / recipients / enabled (owner or admin). */
schedulesRouter.patch('/schedules/:id', async (req, res, next) => {
  try {
    const parsed = UpdateScheduleRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid request', details: parsed.error.flatten() });
      return;
    }
    const orgId = await activeOrgId(req);
    const existing = await getSchedule(appPool, req.params.id ?? '', orgId);
    if (!existing) {
      res.status(404).json({ error: 'Schedule not found' });
      return;
    }
    if (existing.ownerUserId !== req.auth?.sub && !isAdmin(req)) {
      res.status(403).json({ error: 'You can only change your own schedules.' });
      return;
    }
    const p = parsed.data;
    // Recompute the next fire time from the merged cadence (cheap, always correct).
    const cadence: Cadence = {
      frequency: p.frequency ?? existing.frequency,
      hour: p.hour ?? existing.hour,
      minute: p.minute ?? existing.minute,
      weekday: p.weekday !== undefined ? p.weekday : existing.weekday,
      timezone: p.timezone ?? existing.timezone,
    };
    // Build the update explicitly (exactOptionalPropertyTypes: never pass undefined).
    const fields: UpdateScheduleFields = { nextRunAt: computeNextRun(cadence) };
    if (p.name !== undefined) fields.name = p.name;
    if (p.frequency !== undefined) fields.frequency = p.frequency;
    if (p.hour !== undefined) fields.hour = p.hour;
    if (p.minute !== undefined) fields.minute = p.minute;
    if (p.weekday !== undefined) fields.weekday = p.weekday;
    if (p.timezone !== undefined) fields.timezone = p.timezone;
    if (p.recipients !== undefined) fields.recipients = p.recipients;
    if (p.enabled !== undefined) fields.enabled = p.enabled;
    const updated = await updateSchedule(appPool, req.params.id ?? '', orgId, fields);
    res.json(toApi(updated!));
  } catch (err) {
    next(err);
  }
});

/** DELETE /api/schedules/:id — owner or admin. */
schedulesRouter.delete('/schedules/:id', async (req, res, next) => {
  try {
    const orgId = await activeOrgId(req);
    const existing = await getSchedule(appPool, req.params.id ?? '', orgId);
    if (!existing) {
      res.status(404).json({ error: 'Schedule not found' });
      return;
    }
    if (existing.ownerUserId !== req.auth?.sub && !isAdmin(req)) {
      res.status(403).json({ error: 'You can only delete your own schedules.' });
      return;
    }
    await deleteSchedule(appPool, req.params.id ?? '', orgId);
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

/**
 * POST /api/internal/schedules/run — deliver all due schedules. NOT a user route:
 * it's called by Cloud Scheduler (managed) and guarded by a bearer secret, so it
 * deliberately sits outside the session-auth guards. Disabled (404) if no secret.
 */
schedulesRouter.post('/internal/schedules/run', async (req, res, next) => {
  try {
    const secret = config.scheduler.secret;
    if (!secret) {
      res.status(404).json({ error: 'Scheduler endpoint is not enabled.' });
      return;
    }
    if (req.headers.authorization !== `Bearer ${secret}`) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }
    const result = await runDueSchedules();
    res.json(result);
  } catch (err) {
    logger.error({ err }, 'schedule run endpoint failed');
    next(err);
  }
});
