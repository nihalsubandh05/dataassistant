import { appendMessage, createConversation, getConversation } from '@ttsr/db';
import { AskRequestSchema, type StreamEvent } from '@ttsr/shared';
import { Router } from 'express';
import { logger } from '../logger.js';
import { activeOrgId } from '../middleware/auth.js';
import { runPipeline } from '../pipeline/orchestrator.js';
import { appPool } from '../services/sources.js';

export const askRouter = Router();

/** A readable conversation title from the first question. */
function titleFrom(question: string): string {
  const t = question.trim().replace(/\s+/g, ' ');
  return t.length > 80 ? `${t.slice(0, 80)}…` : t;
}

/**
 * POST /api/ask — submit a question, stream the pipeline as Server-Sent Events.
 * Each SSE `data:` line is a JSON StreamEvent (see @ttsr/shared). The stream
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

  try {
    const result = await runPipeline({
      question,
      emit,
      orgId,
      ...(sourceId ? { forcedSourceId: sourceId } : {}),
      ...(convId ? { sessionId: convId } : {}),
    });
    // Persist the completed turn (best-effort — never fail the response for it).
    if (convId) {
      await appendMessage(appPool, convId, question, result).catch((err) =>
        logger.warn({ err }, 'failed to persist conversation message'),
      );
    }
  } catch (err) {
    // The pipeline already emitted a structured `error` event to the client.
    logger.error({ err }, 'ask request failed');
  } finally {
    if (!clientGone) res.end();
  }
});
