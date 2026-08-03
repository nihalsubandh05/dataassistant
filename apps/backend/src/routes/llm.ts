import { getOrgLlm, upsertOrgLlm } from '@dataassistant/db';
import { LangChainProvider } from '@dataassistant/llm';
import {
  LlmConfigSchema,
  LlmTestResultSchema,
  UpdateLlmConfigRequestSchema,
} from '@dataassistant/shared';
import { Router } from 'express';
import { config } from '../config.js';
import { activeOrgId, requireAdmin } from '../middleware/auth.js';
import { appPool } from '../services/sources.js';

export const llmRouter = Router();

function toApi(orgLlm: Awaited<ReturnType<typeof getOrgLlm>>) {
  return LlmConfigSchema.parse({
    enabled: orgLlm?.enabled ?? false,
    baseUrl: orgLlm?.baseUrl ?? null,
    chatModel: orgLlm?.chatModel ?? null,
    hasKey: Boolean(orgLlm?.apiKey),
    instanceModel: config.openai.chatModel,
  });
}

/** GET /api/llm/config — the org's chat-model override (admin; no API key). */
llmRouter.get('/llm/config', requireAdmin, async (req, res, next) => {
  try {
    res.json(toApi(await getOrgLlm(appPool, await activeOrgId(req))));
  } catch (err) {
    next(err);
  }
});

/** PUT /api/llm/config — set the org's chat-model override (admin). */
llmRouter.put('/llm/config', requireAdmin, async (req, res, next) => {
  try {
    const parsed = UpdateLlmConfigRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid request', details: parsed.error.flatten() });
      return;
    }
    const d = parsed.data;
    const orgId = await activeOrgId(req);
    const current = await getOrgLlm(appPool, orgId);

    const fields: Parameters<typeof upsertOrgLlm>[2] = {};
    if (d.enabled !== undefined) fields.enabled = d.enabled;
    if (d.baseUrl !== undefined) fields.baseUrl = d.baseUrl.trim().replace(/\/+$/, '') || null;
    if (d.chatModel !== undefined) fields.chatModel = d.chatModel.trim() || null;
    if (d.apiKey !== undefined) fields.apiKey = d.apiKey === '' ? null : d.apiKey;

    if (fields.enabled === true) {
      const chatModel = fields.chatModel ?? current?.chatModel;
      const hasKey = fields.apiKey !== undefined ? Boolean(fields.apiKey) : Boolean(current?.apiKey);
      if (!chatModel || !hasKey) {
        res.status(400).json({ error: 'To enable a custom model, set the model name and an API key.' });
        return;
      }
    }
    res.json(toApi(await upsertOrgLlm(appPool, orgId, fields)));
  } catch (err) {
    next(err);
  }
});

/** POST /api/llm/test — verify connectivity to the configured/provided model. */
llmRouter.post('/llm/test', requireAdmin, async (req, res, next) => {
  try {
    const parsed = UpdateLlmConfigRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid request' });
      return;
    }
    const orgId = await activeOrgId(req);
    const current = await getOrgLlm(appPool, orgId);
    const apiKey = parsed.data.apiKey || current?.apiKey || '';
    const chatModel = (parsed.data.chatModel ?? current?.chatModel ?? '').trim();
    const baseURL = (parsed.data.baseUrl ?? current?.baseUrl ?? '').trim().replace(/\/+$/, '');
    if (!chatModel || !apiKey) {
      res.json(LlmTestResultSchema.parse({ ok: false, error: 'Model name and API key are required to test.' }));
      return;
    }
    const provider = new LangChainProvider({
      apiKey,
      chatModel,
      // Chat-only test; embeddings config is required by the type but unused here.
      embeddingModel: config.openai.embeddingModel,
      embeddingDimensions: config.openai.embeddingDimensions,
      ...(baseURL ? { baseURL } : {}),
    });
    try {
      const r = await provider.chat({
        messages: [{ role: 'user', content: 'Reply with just the word: OK' }],
        temperature: 0,
      });
      res.json(LlmTestResultSchema.parse({ ok: true, model: chatModel, reply: r.text.slice(0, 120) }));
    } catch (err) {
      res.json(LlmTestResultSchema.parse({ ok: false, model: chatModel, error: (err as Error).message.slice(0, 300) }));
    }
  } catch (err) {
    next(err);
  }
});
