import {
  countSchemaChunks,
  deleteDataSource,
  getDataSource,
  listDataSources,
  updateDataSource,
  upsertDataSource,
  type DataSourceRow,
} from '@ttsr/db';
import {
  CreateSourceRequestSchema,
  ListSourcesResponseSchema,
  ReindexParamsSchema,
  ReindexResponseSchema,
  UpdateSourceRequestSchema,
} from '@ttsr/shared';
import { Router } from 'express';
import { randomUUID } from 'node:crypto';
import { dropEngine, getConnectorPlugin } from '../engines/index.js';
import { indexSource } from '../indexing/indexer.js';
import { activeOrgId, requireAdmin } from '../middleware/auth.js';
import { appPool, sources } from '../services/sources.js';

export const sourcesRouter = Router();

function connectionUrlFor(connectorId: string, config: Record<string, string>): string {
  const plugin = getConnectorPlugin(connectorId);
  return plugin?.buildConnectionString ? plugin.buildConnectionString(config) : (config.connectionUrl ?? '');
}

/** POST /api/sources/test — verify a connection without saving it. */
sourcesRouter.post('/sources/test', requireAdmin, async (req, res, next) => {
  try {
    const parsed = CreateSourceRequestSchema.safeParse({ name: 'test', ...req.body });
    if (!parsed.success) {
      res.status(400).json({ ok: false, error: 'Invalid request' });
      return;
    }
    const plugin = getConnectorPlugin(parsed.data.connectorId);
    if (!plugin?.create) {
      res.json({ ok: false, error: 'This connector is not available yet.' });
      return;
    }
    const temp: DataSourceRow = {
      id: '__test__',
      name: parsed.data.name,
      orgId: await activeOrgId(req),
      engine: plugin.id,
      currency: parsed.data.currency ?? '$',
      description: null,
      instructions: null,
      connectionUrl: connectionUrlFor(plugin.id, parsed.data.config),
      lastIndexedAt: null,
    };
    const engine = plugin.create(temp);
    try {
      const entities = await engine.introspect();
      res.json({ ok: true, entities: entities.map((e) => e.name) });
    } catch (err) {
      res.json({ ok: false, error: (err as Error).message });
    } finally {
      await engine.close();
    }
  } catch (err) {
    next(err);
  }
});

/** POST /api/sources — create a data source from the catalog, then index it. */
sourcesRouter.post('/sources', requireAdmin, async (req, res, next) => {
  try {
    const parsed = CreateSourceRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid request', details: parsed.error.flatten() });
      return;
    }
    const plugin = getConnectorPlugin(parsed.data.connectorId);
    if (!plugin?.create) {
      res.status(400).json({ error: 'This connector is not available yet.' });
      return;
    }
    const orgId = await activeOrgId(req);
    const currency = parsed.data.currency ?? '$';
    const instructions = parsed.data.instructions?.trim() || null;
    const id = `${plugin.id}_${randomUUID().slice(0, 8)}`;
    await upsertDataSource(appPool, {
      id,
      name: parsed.data.name,
      orgId,
      engine: plugin.id,
      currency,
      connectionUrl: connectionUrlFor(plugin.id, parsed.data.config),
      instructions,
    });
    const source = await getDataSource(appPool, id, orgId);
    try {
      const result = await indexSource(source!);
      res.status(201).json({
        source: {
          id,
          name: parsed.data.name,
          engine: plugin.id,
          currency,
          instructions,
          indexedChunks: result.indexedChunks,
          lastIndexedAt: new Date().toISOString(),
        },
      });
    } catch (err) {
      // Roll back a source we couldn't connect to / index.
      await deleteDataSource(appPool, id, orgId);
      dropEngine(id);
      res.status(400).json({ error: `Could not connect or index: ${(err as Error).message}` });
    }
  } catch (err) {
    next(err);
  }
});

/** DELETE /api/sources/:id — remove a source (chunks cascade). */
sourcesRouter.delete('/sources/:id', requireAdmin, async (req, res, next) => {
  try {
    const id = req.params.id ?? '';
    const removed = await deleteDataSource(appPool, id, await activeOrgId(req));
    dropEngine(id);
    if (!removed) {
      res.status(404).json({ error: 'Data source not found' });
      return;
    }
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

/** PATCH /api/sources/:id — edit admin fields (name, currency, description/notes). */
sourcesRouter.patch('/sources/:id', requireAdmin, async (req, res, next) => {
  try {
    const parsed = UpdateSourceRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid request', details: parsed.error.flatten() });
      return;
    }
    const id = req.params.id ?? '';
    const fields: { name?: string; currency?: string; instructions?: string | null } = {};
    if (parsed.data.name !== undefined) fields.name = parsed.data.name;
    if (parsed.data.currency !== undefined) fields.currency = parsed.data.currency;
    if (parsed.data.instructions !== undefined) fields.instructions = parsed.data.instructions.trim() || null;
    const updated = await updateDataSource(appPool, id, await activeOrgId(req), fields);
    if (!updated) {
      res.status(404).json({ error: 'Data source not found' });
      return;
    }
    res.json({
      source: {
        id: updated.id,
        name: updated.name,
        engine: updated.engine,
        currency: updated.currency,
        instructions: updated.instructions,
        indexedChunks: await countSchemaChunks(appPool, updated.id),
        lastIndexedAt: updated.lastIndexedAt ? updated.lastIndexedAt.toISOString() : null,
      },
    });
  } catch (err) {
    next(err);
  }
});

/** GET /api/sources — list the current org's data sources with index status. */
sourcesRouter.get('/sources', async (req, res, next) => {
  try {
    const rows = await listDataSources(appPool, await activeOrgId(req));
    const withCounts = await Promise.all(
      rows.map(async (s) => ({
        id: s.id,
        name: s.name,
        engine: s.engine,
        currency: s.currency,
        instructions: s.instructions,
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
    const source = await sources.requireSource(id, await activeOrgId(req));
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
