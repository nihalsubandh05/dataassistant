import { AskRequestSchema, type StreamEvent } from '@ttsr/shared';
import { Router } from 'express';
import { logger } from '../logger.js';
import { activeOrgId } from '../middleware/auth.js';
import { runPipeline } from '../pipeline/orchestrator.js';

export const askRouter = Router();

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
  const { question, sourceId } = parsed.data;

  // Server-Sent Events response.
  res.status(200);
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no'); // disable proxy buffering
  res.flushHeaders();

  const sessionHeader = req.headers['x-session-id'];
  const sessionId = typeof sessionHeader === 'string' ? sessionHeader : undefined;

  let clientGone = false;
  req.on('close', () => {
    clientGone = true;
  });

  const emit = (event: StreamEvent): void => {
    if (clientGone) return;
    res.write(`data: ${JSON.stringify(event)}\n\n`);
  };

  try {
    await runPipeline({
      question,
      emit,
      orgId: await activeOrgId(req),
      ...(sourceId ? { forcedSourceId: sourceId } : {}),
      ...(sessionId ? { sessionId } : {}),
    });
  } catch (err) {
    // The pipeline already emitted a structured `error` event to the client.
    logger.error({ err }, 'ask request failed');
  } finally {
    if (!clientGone) res.end();
  }
});
