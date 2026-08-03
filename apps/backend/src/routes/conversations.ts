import {
  deleteConversation,
  getConversation,
  listConversations,
  listMessages,
} from '@dataassistant/db';
import { ConversationsResponseSchema, QueryResultSchema } from '@dataassistant/shared';
import { Router, type Request } from 'express';
import { activeOrgId } from '../middleware/auth.js';
import { appPool } from '../services/sources.js';

export const conversationsRouter = Router();

function userId(req: Request): string | null {
  return req.auth?.sub ?? null;
}

/** GET /api/conversations — the current user's saved chats (newest first). */
conversationsRouter.get('/conversations', async (req, res, next) => {
  try {
    const uid = userId(req);
    if (!uid) {
      res.json({ conversations: [] });
      return;
    }
    const list = await listConversations(appPool, await activeOrgId(req), uid);
    res.json(
      ConversationsResponseSchema.parse({
        conversations: list.map((c) => ({ id: c.id, title: c.title, updatedAt: c.updatedAt })),
      }),
    );
  } catch (err) {
    next(err);
  }
});

/** GET /api/conversations/:id — a saved chat with its messages (owner-scoped). */
conversationsRouter.get('/conversations/:id', async (req, res, next) => {
  try {
    const uid = userId(req);
    const id = req.params.id ?? '';
    if (!uid) {
      res.status(404).json({ error: 'Conversation not found' });
      return;
    }
    const conv = await getConversation(appPool, id, await activeOrgId(req), uid);
    if (!conv) {
      res.status(404).json({ error: 'Conversation not found' });
      return;
    }
    const messages = await listMessages(appPool, id);
    res.json({
      id: conv.id,
      title: conv.title,
      // Validate each stored result defensively; drop any that no longer parse.
      messages: messages.map((m) => {
        const parsed = QueryResultSchema.safeParse(m.result);
        return { question: m.question, result: parsed.success ? parsed.data : null };
      }),
    });
  } catch (err) {
    next(err);
  }
});

/** DELETE /api/conversations/:id — remove a saved chat (messages cascade). */
conversationsRouter.delete('/conversations/:id', async (req, res, next) => {
  try {
    const uid = userId(req);
    if (!uid) {
      res.status(404).json({ error: 'Conversation not found' });
      return;
    }
    const removed = await deleteConversation(appPool, req.params.id ?? '', await activeOrgId(req), uid);
    if (!removed) {
      res.status(404).json({ error: 'Conversation not found' });
      return;
    }
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});
