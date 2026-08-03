import {
  createEvalCase,
  deleteEvalCase,
  listEvalCases,
  setEvalResult,
  type EvalCase as DbEvalCase,
} from '@dataassistant/db';
import { CreateEvalRequestSchema, EvalsResponseSchema, type EvalCase } from '@dataassistant/shared';
import express, { Router } from 'express';
import { resultsMatch } from '../eval/compare.js';
import { logger } from '../logger.js';
import { activeOrgId, requireAdmin } from '../middleware/auth.js';
import { runPipeline } from '../pipeline/orchestrator.js';
import { appPool } from '../services/sources.js';

export const evalsRouter = Router();

/** DB case → API shape (the confirmed rows aren't returned to the list view). */
function toApi(c: DbEvalCase): EvalCase {
  return {
    id: c.id,
    sourceId: c.sourceId,
    sourceName: c.sourceName,
    question: c.question,
    expectedRowCount: c.expected.rows.length,
    lastStatus: c.lastStatus,
    lastNote: c.lastNote,
    lastRunAt: c.lastRunAt,
    createdByEmail: c.createdByEmail,
    createdAt: c.createdAt,
  };
}

/** POST /api/evals — confirm an answer as a golden accuracy test. */
evalsRouter.post('/evals', requireAdmin, express.json({ limit: '8mb' }), async (req, res, next) => {
  try {
    const parsed = CreateEvalRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid request', details: parsed.error.flatten() });
      return;
    }
    const created = await createEvalCase(appPool, {
      orgId: await activeOrgId(req),
      sourceId: parsed.data.sourceId ?? null,
      sourceName: parsed.data.sourceName ?? null,
      question: parsed.data.question,
      expected: { columns: parsed.data.columns, rows: parsed.data.rows },
      createdByEmail: req.auth?.email ?? null,
    });
    res.status(201).json({ case: toApi(created) });
  } catch (err) {
    next(err);
  }
});

/** GET /api/evals — the org's accuracy tests. */
evalsRouter.get('/evals', requireAdmin, async (req, res, next) => {
  try {
    const cases = await listEvalCases(appPool, await activeOrgId(req));
    res.json(EvalsResponseSchema.parse({ cases: cases.map(toApi) }));
  } catch (err) {
    next(err);
  }
});

/** DELETE /api/evals/:id */
evalsRouter.delete('/evals/:id', requireAdmin, async (req, res, next) => {
  try {
    const removed = await deleteEvalCase(appPool, req.params.id ?? '', await activeOrgId(req));
    if (!removed) {
      res.status(404).json({ error: 'Test not found' });
      return;
    }
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

/** POST /api/evals/run — re-run every test against the live pipeline and score it. */
evalsRouter.post('/evals/run', requireAdmin, async (req, res, next) => {
  try {
    const orgId = await activeOrgId(req);
    const cases = await listEvalCases(appPool, orgId);
    const noop = (): void => {};
    // Sequential — bounded work, and it avoids hammering the target DB/LLM.
    for (const c of cases) {
      try {
        const result = await runPipeline({
          question: c.question,
          orgId,
          emit: noop,
          restricted: false,
          bypassCache: true,
          ...(c.sourceId ? { forcedSourceId: c.sourceId } : {}),
        });
        const pass = resultsMatch(result.rows, c.expected.rows);
        const note = pass
          ? null
          : result.rowCount !== c.expected.rows.length
            ? `expected ${c.expected.rows.length} row(s), got ${result.rowCount}`
            : `values differ from the confirmed answer (${result.rowCount} row(s))`;
        await setEvalResult(appPool, c.id, pass ? 'pass' : 'fail', note);
      } catch (err) {
        await setEvalResult(appPool, c.id, 'error', (err as Error).message.slice(0, 300));
      }
    }
    const updated = await listEvalCases(appPool, orgId);
    const passed = updated.filter((c) => c.lastStatus === 'pass').length;
    logger.info({ passed, total: updated.length }, 'accuracy run complete');
    res.json({ passed, total: updated.length, cases: updated.map(toApi) });
  } catch (err) {
    next(err);
  }
});
