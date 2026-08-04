import {
  countSchemaChunks,
  deleteDataSource,
  deleteMetric,
  getDataSource,
  getSchemaChunksDetail,
  listDataSources,
  listMetrics,
  updateDataSource,
  upsertDataSource,
  upsertMetric,
  type AccessScope,
  type DataSourceRow,
  type MetricRow,
} from '@dataassistant/db';
import {
  CreateSourceRequestSchema,
  ListSourcesResponseSchema,
  MetricsResponseSchema,
  ReindexParamsSchema,
  ReindexResponseSchema,
  SchemaDetailResponseSchema,
  UpdateSourceRequestSchema,
  UpsertMetricRequestSchema,
} from '@dataassistant/shared';
import express, { Router } from 'express';
import { randomUUID } from 'node:crypto';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { config } from '../config.js';
import { dropEngine, getConnectorPlugin } from '../engines/index.js';
import { buildSqliteDatabase } from '../ingest/buildSqlite.js';
import { parseUploadedFile, UnsupportedFileError } from '../ingest/parseFile.js';
import { chunkText, extractDocumentText, isDocumentFile } from '../ingest/parseDocument.js';
import { indexDocument } from '../indexing/indexDocument.js';
import { indexSource } from '../indexing/indexer.js';
import { normalizeSchemaMetadata } from '../indexing/schemaMeta.js';
import { activeOrgId, requireAdmin } from '../middleware/auth.js';
import { appPool, sources } from '../services/sources.js';

export const sourcesRouter = Router();

function connectionUrlFor(connectorId: string, config: Record<string, string>): string {
  const plugin = getConnectorPlugin(connectorId);
  // Trim stray whitespace from connection fields (a common copy-paste artifact —
  // a trailing space in the host makes the whole URL unusable). Passwords are
  // left untouched in case a space is significant.
  const clean: Record<string, string> = {};
  for (const [k, v] of Object.entries(config)) clean[k] = k === 'password' ? v : v.trim();
  return plugin?.buildConnectionString ? plugin.buildConnectionString(clean) : (clean.connectionUrl ?? '');
}

/** Hide any password in a connection URL so it is safe to show in the UI. */
function maskConnectionUrl(url: string): string {
  if (!url) return '';
  // scheme://user:password@host…  ->  scheme://user:••••@host…  (sqlite:/path is untouched)
  return url.replace(/(:\/\/[^:@/]+:)[^@]*(@)/, '$1••••$2');
}

/** Shape a DataSourceRow into the API response (no secrets, with masked connection). */
function toApiSource(row: DataSourceRow, indexedChunks: number) {
  return {
    id: row.id,
    name: row.name,
    engine: row.engine,
    instructions: row.instructions,
    connectionSummary: maskConnectionUrl(row.connectionUrl),
    accessScope: row.accessScope,
    visibility: row.visibility,
    indexedChunks,
    lastIndexedAt: row.lastIndexedAt ? row.lastIndexedAt.toISOString() : null,
  };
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
      accessScope: null,
      visibility: 'everyone',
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
      res.status(201).json({ source: toApiSource(source!, result.indexedChunks) });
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

/** Absolute path of the file backing an uploaded source (SQLite or document). */
function uploadedFilePath(source: DataSourceRow): string | null {
  let p: string | null = null;
  if (source.engine === 'sqlite') p = source.connectionUrl.replace(/^sqlite:(\/\/)?/i, '');
  else if (source.engine === 'documents') p = source.connectionUrl.replace(/^document:/i, '');
  if (!p) return null;
  const abs = path.resolve(p);
  return abs.startsWith(path.resolve(config.uploads.dir)) ? abs : null;
}

/**
 * POST /api/sources/upload — upload a CSV/TSV/Excel file, convert it to a
 * SQLite database, and register + index it as a data source. Send the file as
 * the raw request body; pass name/filename/instructions as query params.
 * With ?dryRun=1 it only parses and returns a preview (no source is created).
 */
sourcesRouter.post(
  '/sources/upload',
  requireAdmin,
  express.raw({ type: () => true, limit: '30mb' }),
  async (req, res, next) => {
    const q = req.query as Record<string, string | undefined>;
    const filename = (q.filename ?? 'upload.csv').trim();
    const dryRun = q.dryRun === '1' || q.dryRun === 'true';
    let dbPath: string | null = null;
    try {
      const buffer = req.body as Buffer;
      if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
        res.status(400).json({ ok: false, error: 'No file was uploaded.' });
        return;
      }

      // ---- DOCUMENT path (PDF / Markdown): retrieval over text, not a table ----
      if (isDocumentFile(filename)) {
        const { text, pageCount } = await extractDocumentText(filename, buffer);
        const passages = chunkText(text);
        if (passages.length === 0) {
          res.status(400).json({ ok: false, error: 'No readable text found in the document.' });
          return;
        }
        if (dryRun) {
          res.json({ ok: true, document: { pageCount, passages: passages.length, preview: text.slice(0, 400) } });
          return;
        }
        const orgId = await activeOrgId(req);
        const id = `docs_${randomUUID().slice(0, 8)}`;
        const dir = path.join(config.uploads.dir, orgId);
        mkdirSync(dir, { recursive: true });
        const ext = filename.toLowerCase().split('.').pop() || 'pdf';
        const filePath = path.join(dir, `${id}.${ext}`);
        writeFileSync(filePath, buffer);

        const name = (q.name ?? filename.replace(/\.[^.]+$/, '')).trim() || 'Uploaded document';
        const instructions = q.instructions?.trim() || null;
        await upsertDataSource(appPool, {
          id,
          name,
          orgId,
          engine: 'documents',
          currency: '$',
          connectionUrl: `document:${filePath}`,
          instructions,
        });
        const docSource = await getDataSource(appPool, id, orgId);
        try {
          const result = await indexDocument(docSource!, buffer, filename);
          res.status(201).json({ source: toApiSource(docSource!, result.chunks) });
        } catch (err) {
          await deleteDataSource(appPool, id, orgId);
          rmSync(filePath, { force: true });
          res.status(400).json({ error: `Could not index the document: ${(err as Error).message}` });
        }
        return;
      }

      const parsed = await parseUploadedFile(filename, buffer);
      const usable = parsed.tables.filter((t) => t.header.length > 0 && t.rows.length > 0);
      if (usable.length === 0) {
        res.status(400).json({ ok: false, error: 'No rows found — is the first row a header?' });
        return;
      }

      if (dryRun) {
        const preview = buildSqliteDatabase(':memory:', { tables: usable }, config.uploads.maxRows);
        res.json({ ok: true, tables: preview });
        return;
      }

      const orgId = await activeOrgId(req);
      const id = `files_${randomUUID().slice(0, 8)}`;
      const dir = path.join(config.uploads.dir, orgId);
      mkdirSync(dir, { recursive: true });
      dbPath = path.join(dir, `${id}.db`);
      buildSqliteDatabase(dbPath, { tables: usable }, config.uploads.maxRows);

      const name = (q.name ?? filename.replace(/\.[^.]+$/, '')).trim() || 'Uploaded file';
      const instructions = q.instructions?.trim() || null;
      await upsertDataSource(appPool, {
        id,
        name,
        orgId,
        engine: 'sqlite',
        currency: '$',
        connectionUrl: `sqlite:${dbPath}`,
        instructions,
      });
      const source = await getDataSource(appPool, id, orgId);
      try {
        const result = await indexSource(source!);
        res.status(201).json({ source: toApiSource(source!, result.indexedChunks) });
      } catch (err) {
        await deleteDataSource(appPool, id, orgId);
        dropEngine(id);
        if (dbPath) rmSync(dbPath, { force: true });
        res.status(400).json({ error: `Could not index the file: ${(err as Error).message}` });
      }
    } catch (err) {
      if (dbPath) rmSync(dbPath, { force: true });
      if (err instanceof UnsupportedFileError) {
        res.status(400).json({ ok: false, error: err.message });
        return;
      }
      next(err);
    }
  },
);

/** DELETE /api/sources/:id — remove a source (chunks cascade). */
sourcesRouter.delete('/sources/:id', requireAdmin, async (req, res, next) => {
  try {
    const id = req.params.id ?? '';
    const orgId = await activeOrgId(req);
    const existing = await getDataSource(appPool, id, orgId);
    const removed = await deleteDataSource(appPool, id, orgId);
    dropEngine(id);
    // Clean up the on-disk SQLite file for uploaded sources.
    if (existing) {
      const filePath = uploadedFilePath(existing);
      if (filePath) rmSync(filePath, { force: true });
    }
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
    const fields: {
      name?: string;
      currency?: string;
      instructions?: string | null;
      accessScope?: AccessScope | null;
      visibility?: 'everyone' | 'admins';
    } = {};
    if (parsed.data.name !== undefined) fields.name = parsed.data.name;
    if (parsed.data.currency !== undefined) fields.currency = parsed.data.currency;
    if (parsed.data.instructions !== undefined) fields.instructions = parsed.data.instructions.trim() || null;
    if (parsed.data.accessScope !== undefined) fields.accessScope = parsed.data.accessScope as AccessScope | null;
    if (parsed.data.visibility !== undefined) fields.visibility = parsed.data.visibility;
    const updated = await updateDataSource(appPool, id, await activeOrgId(req), fields);
    if (!updated) {
      res.status(404).json({ error: 'Data source not found' });
      return;
    }
    res.json({ source: toApiSource(updated, await countSchemaChunks(appPool, updated.id)) });
  } catch (err) {
    next(err);
  }
});

/** GET /api/sources — list the current org's data sources with index status.
 *  Non-admin members never see 'admins'-only sources. */
sourcesRouter.get('/sources', async (req, res, next) => {
  try {
    const all = await listDataSources(appPool, await activeOrgId(req));
    const rows = req.auth?.role === 'member' ? all.filter((s) => s.visibility !== 'admins') : all;
    const withCounts = await Promise.all(
      rows.map(async (s) => toApiSource(s, await countSchemaChunks(appPool, s.id))),
    );
    res.json(ListSourcesResponseSchema.parse({ sources: withCounts }));
  } catch (err) {
    next(err);
  }
});

/** POST /api/sources/:id/reindex — re-introspect + re-embed a source's schema
 *  (incremental: only changed/new tables are re-embedded). ?force=1 re-embeds all. */
sourcesRouter.post('/sources/:id/reindex', requireAdmin, async (req, res, next) => {
  try {
    const { id } = ReindexParamsSchema.parse(req.params);
    const force = req.query.force === '1' || req.query.force === 'true';
    const source = await sources.requireSource(id, await activeOrgId(req));
    // Documents have no schema to re-introspect — re-index by re-uploading the file.
    if (source.engine === 'documents') {
      res.status(400).json({ error: 'Documents are re-indexed by re-uploading the file, not via schema re-index.' });
      return;
    }
    const result = await indexSource(source, { force });
    res.json(
      ReindexResponseSchema.parse({
        sourceId: result.sourceId,
        indexedChunks: result.indexedChunks,
        added: result.added,
        updated: result.updated,
        unchanged: result.unchanged,
        removed: result.removed,
        tookMs: result.tookMs,
      }),
    );
  } catch (err) {
    next(err);
  }
});

/** Shape a MetricRow into the API response. */
function toApiMetric(row: MetricRow) {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    definition: row.definition,
    createdByEmail: row.createdByEmail,
    createdAt: typeof row.createdAt === 'string' ? row.createdAt : new Date(row.createdAt).toISOString(),
  };
}

/** GET /api/sources/:id/metrics — the metrics defined for this source. */
sourcesRouter.get('/sources/:id/metrics', async (req, res, next) => {
  try {
    const id = req.params.id ?? '';
    const source = await getDataSource(appPool, id, await activeOrgId(req));
    if (!source) {
      res.status(404).json({ error: 'Data source not found' });
      return;
    }
    const metrics = await listMetrics(appPool, id);
    res.json(MetricsResponseSchema.parse({ metrics: metrics.map(toApiMetric) }));
  } catch (err) {
    next(err);
  }
});

/** PUT /api/sources/:id/metrics — create or replace a metric (unique per name). */
sourcesRouter.put('/sources/:id/metrics', requireAdmin, async (req, res, next) => {
  try {
    const parsed = UpsertMetricRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid request', details: parsed.error.flatten() });
      return;
    }
    const id = req.params.id ?? '';
    const source = await getDataSource(appPool, id, await activeOrgId(req));
    if (!source) {
      res.status(404).json({ error: 'Data source not found' });
      return;
    }
    const metric = await upsertMetric(appPool, {
      sourceId: id,
      name: parsed.data.name,
      description: parsed.data.description?.trim() || null,
      definition: parsed.data.definition,
      createdByEmail: req.auth?.email ?? null,
    });
    res.status(201).json({ metric: toApiMetric(metric) });
  } catch (err) {
    next(err);
  }
});

/** DELETE /api/sources/:id/metrics/:metricId — remove a metric. */
sourcesRouter.delete('/sources/:id/metrics/:metricId', requireAdmin, async (req, res, next) => {
  try {
    const id = req.params.id ?? '';
    const metricId = Number(req.params.metricId);
    if (!Number.isInteger(metricId)) {
      res.status(400).json({ error: 'Invalid metric id' });
      return;
    }
    const source = await getDataSource(appPool, id, await activeOrgId(req));
    if (!source) {
      res.status(404).json({ error: 'Data source not found' });
      return;
    }
    const removed = await deleteMetric(appPool, id, metricId);
    if (!removed) {
      res.status(404).json({ error: 'Metric not found' });
      return;
    }
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

/** GET /api/sources/:id/schema — what the assistant has indexed for this source:
 *  the tables/collections, their columns, and the AI-generated descriptions. */
sourcesRouter.get('/sources/:id/schema', async (req, res, next) => {
  try {
    const id = req.params.id ?? '';
    const orgId = await activeOrgId(req);
    const source = await getDataSource(appPool, id, orgId);
    if (!source) {
      res.status(404).json({ error: 'Data source not found' });
      return;
    }
    const chunks = await getSchemaChunksDetail(appPool, id);
    const tables = chunks.map((c) => {
      const norm = normalizeSchemaMetadata(c.metadata);
      return {
        name: c.tableName,
        description: c.content,
        approxRowCount: norm.approxRowCount,
        columns: norm.columns,
      };
    });
    res.json(
      SchemaDetailResponseSchema.parse({
        sourceId: id,
        engine: source.engine,
        sourceDescription: source.description,
        lastIndexedAt: source.lastIndexedAt ? source.lastIndexedAt.toISOString() : null,
        tables,
      }),
    );
  } catch (err) {
    next(err);
  }
});
