import { countSchemaChunks, listDataSources } from '@ttsr/db';
import { ListSourcesResponseSchema, ReindexParamsSchema, ReindexResponseSchema } from '@ttsr/shared';
import { Router } from 'express';
import { indexSource } from '../indexing/indexer.js';
import { appPool, sources } from '../services/sources.js';

export const sourcesRouter = Router();

/** GET /api/sources — list registered data sources with index status. */
sourcesRouter.get('/sources', async (_req, res, next) => {
  try {
    const rows = await listDataSources(appPool);
    const withCounts = await Promise.all(
      rows.map(async (s) => ({
        id: s.id,
        name: s.name,
        engine: s.engine,
        currency: s.currency,
        indexedChunks: await countSchemaChunks(appPool, s.id),
        lastIndexedAt: s.lastIndexedAt ? s.lastIndexedAt.toISOString() : null,
      })),
    );
    res.json(ListSourcesResponseSchema.parse({ sources: withCounts }));
  } catch (err) {
    next(err);
  }
});

/** POST /api/sources/:id/reindex — re-introspect + re-embed a source's schema. */
sourcesRouter.post('/sources/:id/reindex', async (req, res, next) => {
  try {
    const { id } = ReindexParamsSchema.parse(req.params);
    const source = await sources.requireSource(id);
    const result = await indexSource(source);
    res.json(
      ReindexResponseSchema.parse({
        sourceId: result.sourceId,
        indexedChunks: result.indexedChunks,
        tookMs: result.tookMs,
      }),
    );
  } catch (err) {
    next(err);
  }
});
