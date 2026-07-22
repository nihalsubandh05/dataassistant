import { Router } from 'express';
import { config } from '../config.js';
import { observability } from '../observability/langfuse.js';
import { redis } from '../services/redis.js';

export const healthRouter = Router();

healthRouter.get('/health', async (_req, res) => {
  let redisStatus = 'disabled';
  if (redis) {
    try {
      redisStatus = (await redis.ping()) === 'PONG' ? 'connected' : 'error';
    } catch {
      redisStatus = 'error';
    }
  }
  res.json({
    status: 'ok',
    tracing: observability.enabled ? 'langfuse' : 'disabled',
    llmProvider: config.openai.provider,
    redis: redisStatus,
    rerank: config.pipeline.rerankEnabled ? 'enabled' : 'disabled',
  });
});
