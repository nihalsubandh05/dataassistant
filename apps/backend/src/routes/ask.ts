import { appendAudit, appendMessage, createConversation, getConversation, getUserAttributes } from '@dataassistant/db';
import { AskRequestSchema, type StreamEvent } from '@dataassistant/shared';
import { Router } from 'express';
import { logger } from '../logger.js';
import { activeOrgId } from '../middleware/auth.js';
import { runPipeline } from '../pipeline/orchestrator.js';
import { PipelineError } from '../pipeline/types.js';
import { getQuotaStatus } from '../services/quota.js';
import { appPool } from '../services/sources.js';

export const askRouter = Router();

/** A readable conversation title from the first question. */
function titleFrom(question: string): string {
  const t = question.trim().replace(/\s+/g, ' ');
  return t.length > 80 ? `${t.slice(0, 80)}…` : t;
}

/**
 * POST /api/ask — submit a question, stream the pipeline as Server-Sent Events.
 * Each SSE `data:` line is a JSON StreamEvent (see @dataassistant/shared). The stream
 * ends after the terminal `result` (success) or `error` event.
 */
askRouter.post('/ask', async (req, res) => {
  const parsed = AskRequestSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid request', details: parsed.error.flatten() });
    return;
  }
  const { question, sourceId, conversationId } = parsed.data;

  // Server-Sent Events response.
  res.status(200);
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no'); // disable proxy buffering
  res.flushHeaders();

  let clientGone = false;
  req.on('close', () => {
    clientGone = true;
  });

  const emit = (event: StreamEvent): void => {
    if (clientGone) return;
    res.write(`data: ${JSON.stringify(event)}\n\n`);
  };

  const orgId = await activeOrgId(req);
  const uid = req.auth?.sub ?? null;
  const userEmail = req.auth?.email ?? null;
  const startedAt = Date.now();

  // Daily cost backstop: if this org has hit its cap, block before the (expensive)
  // pipeline runs. Recorded as a 'blocked' audit decision, like a governance stop.
  const quota = await getQuotaStatus(orgId);
  if (!quota.ok) {
    emit({ type: 'error', message: quota.message ?? 'Daily usage limit reached.', stage: 'validation' });
    void appendAudit(appPool, {
      orgId,
      userId: uid,
      userEmail,
      question,
      decision: 'blocked',
      detail: 'daily quota exceeded',
      latencyMs: Date.now() - startedAt,
    }).catch((err) => logger.warn({ err }, 'audit write failed'));
    if (!clientGone) res.end();
    return;
  }

  // Resolve (or create) the conversation this message belongs to. The
  // conversation id doubles as the memory session key, so follow-ups resolve
  // within the same chat. Persistence is skipped when there's no user (auth off).
  let convId: string | undefined;
  if (uid) {
    try {
      const existing = conversationId ? await getConversation(appPool, conversationId, orgId, uid) : null;
      const conv = existing ?? (await createConversation(appPool, orgId, uid, titleFrom(question)));
      convId = conv.id;
      emit({ type: 'conversation', conversationId: conv.id, title: conv.title });
    } catch (err) {
      logger.warn({ err }, 'could not resolve conversation — continuing without history');
    }
  }

  // Immutable audit record for every question, whatever the outcome.
  const audit = (fields: Parameters<typeof appendAudit>[1]): void => {
    void appendAudit(appPool, fields).catch((err) => logger.warn({ err }, 'audit write failed'));
  };

  try {
    const restricted = req.auth?.role === 'member';
    const userAttributes = restricted && uid ? await getUserAttributes(appPool, uid) : {};
    const result = await runPipeline({
      question,
      emit,
      orgId,
      // Non-admin members are subject to each source's governed access scope.
      restricted,
      userAttributes,
      ...(sourceId ? { forcedSourceId: sourceId } : {}),
      ...(convId ? { sessionId: convId } : {}),
    });
    // Persist the completed turn (best-effort — never fail the response for it).
    if (convId) {
      await appendMessage(appPool, convId, question, result).catch((err) =>
        logger.warn({ err }, 'failed to persist conversation message'),
      );
    }
    audit({
      orgId,
      userId: uid,
      userEmail,
      conversationId: convId ?? null,
      sourceId: result.sourceId || null,
      sourceName: result.sourceName || null,
      engine: result.engine || null,
      question,
      generatedQuery: result.kind === 'chat' ? null : result.sql,
      decision: result.kind === 'chat' ? 'chat' : 'answered',
      rowCount: result.kind === 'chat' ? null : result.rowCount,
      costUsd: result.usage?.estimatedCostUsd ?? null,
      latencyMs: Date.now() - startedAt,
    });
  } catch (err) {
    // The pipeline already emitted a structured `error` event to the client.
    logger.error({ err }, 'ask request failed');
    // A validation/cost-gate rejection is a BLOCKED decision (a governance
    // signal); anything else is an error. Either way, it's audited.
    const blocked = err instanceof PipelineError && err.stage === 'validation';
    audit({
      orgId,
      userId: uid,
      userEmail,
      conversationId: convId ?? null,
      question,
      decision: blocked ? 'blocked' : 'error',
      detail: err instanceof Error ? err.message : 'Unknown error',
      latencyMs: Date.now() - startedAt,
    });
  } finally {
    if (!clientGone) res.end();
  }
});
