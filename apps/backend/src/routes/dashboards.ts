import {
  appendTileMessage,
  createDashboard,
  createTile,
  deleteDashboard,
  deleteTile,
  getDashboard,
  getDataSource,
  getTile,
  listDashboards,
  listTileMessages,
  listTiles,
  updateDashboard,
  updateTile,
  type DashboardRow,
  type TileMessageRow,
  type TileRow,
} from '@dataassistant/db';
import {
  AddTileRequestSchema,
  CreateDashboardRequestSchema,
  DashboardDetailSchema,
  DashboardsResponseSchema,
  PinTileRequestSchema,
  TileChatRequestSchema,
  UpdateDashboardRequestSchema,
  UpdateTileRequestSchema,
  type ColumnMeta,
  type QueryResult,
  type TilePresentation,
} from '@dataassistant/shared';
import { Router } from 'express';
import { getConversation, getUserAttributes, listMessages } from '@dataassistant/db';
import { condenseQuestion } from '../pipeline/condense.js';
import { runPipeline } from '../pipeline/orchestrator.js';
import { runSavedQuery, SavedQueryError } from '../pipeline/runSaved.js';
import { activeOrgId } from '../middleware/auth.js';
import type { MemoryTurn } from '../services/memory.js';
import { appPool } from '../services/sources.js';

export const dashboardsRouter = Router();

// ----------------------------------------------------------------- helpers

function ctx(req: { auth?: { sub?: string | null; email?: string | null; role?: string } }) {
  return {
    userId: req.auth?.sub ? Number(req.auth.sub) : null,
    email: req.auth?.email ?? null,
    isAdmin: req.auth?.role === 'admin' || req.auth?.role === 'owner',
  };
}

function canView(d: DashboardRow, orgId: number, userId: number | null): boolean {
  return d.orgId === orgId && (d.visibility === 'org' || d.ownerUserId === userId);
}
function canEdit(d: DashboardRow, orgId: number, userId: number | null, isAdmin: boolean): boolean {
  return d.orgId === orgId && (d.ownerUserId === userId || isAdmin);
}

function summaryOf(d: DashboardRow, userId: number | null) {
  return {
    id: d.id,
    title: d.title,
    visibility: d.visibility,
    ownerEmail: d.ownerEmail,
    isOwner: d.ownerUserId === userId,
    tileCount: d.tileCount ?? 0,
    updatedAt: d.updatedAt,
  };
}

function apiTile(t: TileRow) {
  return {
    id: t.id,
    dashboardId: t.dashboardId,
    title: t.title,
    question: t.question,
    sourceId: t.sourceId,
    engine: t.engine,
    presentation: t.presentation as TilePresentation,
    vegaSpec: t.vegaSpec,
    columns: (t.columns as ColumnMeta[] | null) ?? null,
    width: t.width,
    position: t.position,
    createdAt: t.createdAt,
    updatedAt: t.updatedAt,
  };
}

function titleFrom(question: string): string {
  const t = question.trim().replace(/\s+/g, ' ');
  return t.length > 70 ? `${t.slice(0, 67)}…` : t || 'Untitled';
}

/** How a tile should render, derived from the result's shape. */
function presentationFor(r: QueryResult): TilePresentation {
  if (r.vegaSpec) return 'chart';
  if (r.rows.length === 1 && r.columns.length === 1) return 'number';
  return 'table';
}

/** A data answer from a single structured source can be pinned; chat, document,
 *  and multi-source answers have no single re-runnable query. */
function pinnable(r: QueryResult): boolean {
  return r.kind === 'data' && !!r.sql?.trim() && r.engine !== 'multi' && r.engine !== 'documents';
}

/** Pair a tile's chat thread into {question, summary} turns for condensing. */
function threadToHistory(msgs: TileMessageRow[]): MemoryTurn[] {
  const turns: MemoryTurn[] = [];
  for (let i = 0; i < msgs.length; i++) {
    if (msgs[i]!.role === 'user') {
      const next = msgs[i + 1];
      turns.push({
        question: msgs[i]!.content,
        summary: next && next.role === 'assistant' ? next.content : '',
        sourceId: '',
      });
    }
  }
  return turns;
}

// ------------------------------------------------------------- dashboards CRUD

/** GET /api/dashboards — dashboards visible to the user (own + org-shared). */
dashboardsRouter.get('/dashboards', async (req, res, next) => {
  try {
    const orgId = Number(await activeOrgId(req));
    const { userId } = ctx(req);
    const rows = await listDashboards(appPool, orgId, userId ?? -1);
    res.json(DashboardsResponseSchema.parse({ dashboards: rows.map((d) => summaryOf(d, userId)) }));
  } catch (err) {
    next(err);
  }
});

/** POST /api/dashboards — create a dashboard. Sharing org-wide needs admin. */
dashboardsRouter.post('/dashboards', async (req, res, next) => {
  try {
    const parsed = CreateDashboardRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid request', details: parsed.error.flatten() });
      return;
    }
    const orgId = Number(await activeOrgId(req));
    const { userId, email, isAdmin } = ctx(req);
    const visibility = parsed.data.visibility ?? 'private';
    if (visibility === 'org' && !isAdmin) {
      res.status(403).json({ error: 'Only an admin can publish a dashboard company-wide.' });
      return;
    }
    const d = await createDashboard(appPool, {
      orgId,
      ownerUserId: userId,
      ownerEmail: email,
      title: parsed.data.title,
      visibility,
    });
    res.status(201).json({ dashboard: summaryOf(d, userId) });
  } catch (err) {
    next(err);
  }
});

/** GET /api/dashboards/:id — a dashboard with its tiles (metadata only). */
dashboardsRouter.get('/dashboards/:id', async (req, res, next) => {
  try {
    const orgId = Number(await activeOrgId(req));
    const { userId } = ctx(req);
    const d = await getDashboard(appPool, Number(req.params.id));
    if (!d || !canView(d, orgId, userId)) {
      res.status(404).json({ error: 'Dashboard not found' });
      return;
    }
    const tiles = await listTiles(appPool, d.id);
    res.json(
      DashboardDetailSchema.parse({
        ...summaryOf({ ...d, tileCount: tiles.length }, userId),
        tiles: tiles.map(apiTile),
      }),
    );
  } catch (err) {
    next(err);
  }
});

/** PATCH /api/dashboards/:id — rename or change sharing (org-wide needs admin). */
dashboardsRouter.patch('/dashboards/:id', async (req, res, next) => {
  try {
    const parsed = UpdateDashboardRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid request', details: parsed.error.flatten() });
      return;
    }
    const orgId = Number(await activeOrgId(req));
    const { userId, isAdmin } = ctx(req);
    const d = await getDashboard(appPool, Number(req.params.id));
    if (!d || !canView(d, orgId, userId)) {
      res.status(404).json({ error: 'Dashboard not found' });
      return;
    }
    if (!canEdit(d, orgId, userId, isAdmin)) {
      res.status(403).json({ error: 'You can only edit your own dashboards.' });
      return;
    }
    if (parsed.data.visibility === 'org' && !isAdmin) {
      res.status(403).json({ error: 'Only an admin can publish a dashboard company-wide.' });
      return;
    }
    const updated = await updateDashboard(appPool, d.id, parsed.data);
    res.json({ dashboard: summaryOf(updated!, userId) });
  } catch (err) {
    next(err);
  }
});

/** DELETE /api/dashboards/:id — remove a dashboard and its tiles. */
dashboardsRouter.delete('/dashboards/:id', async (req, res, next) => {
  try {
    const orgId = Number(await activeOrgId(req));
    const { userId, isAdmin } = ctx(req);
    const d = await getDashboard(appPool, Number(req.params.id));
    if (!d || !canView(d, orgId, userId)) {
      res.status(404).json({ error: 'Dashboard not found' });
      return;
    }
    if (!canEdit(d, orgId, userId, isAdmin)) {
      res.status(403).json({ error: 'You can only delete your own dashboards.' });
      return;
    }
    await deleteDashboard(appPool, d.id);
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

// -------------------------------------------------------------------- tiles

/** Resolve a dashboard the caller may edit, or send the right error. */
async function requireEditableDashboard(
  req: Parameters<typeof activeOrgId>[0] & { auth?: { sub?: string | null; email?: string | null; role?: string } },
  res: import('express').Response,
): Promise<{ dashboard: DashboardRow; orgId: number } | null> {
  const orgId = Number(await activeOrgId(req));
  const { userId, isAdmin } = ctx(req);
  const d = await getDashboard(appPool, Number(req.params.id));
  if (!d || !canView(d, orgId, userId)) {
    res.status(404).json({ error: 'Dashboard not found' });
    return null;
  }
  if (!canEdit(d, orgId, userId, isAdmin)) {
    res.status(403).json({ error: 'You can only change your own dashboards.' });
    return null;
  }
  return { dashboard: d, orgId };
}

/** Build a tile (and seed its chat thread) from a completed pipeline result. */
async function tileFromResult(
  dashboardId: number,
  question: string,
  result: QueryResult,
  opts: { title?: string | undefined; width?: 'sm' | 'md' | 'lg' | 'xl' | undefined },
): Promise<TileRow> {
  const tile = await createTile(appPool, {
    dashboardId,
    title: opts.title?.trim() || titleFrom(question),
    question,
    sourceId: result.sourceId,
    engine: result.engine,
    query: result.sql,
    presentation: presentationFor(result),
    vegaSpec: result.vegaSpec ?? null,
    columns: result.columns,
    ...(opts.width ? { width: opts.width } : {}),
  });
  await appendTileMessage(appPool, tile.id, 'user', question);
  await appendTileMessage(appPool, tile.id, 'assistant', result.summary || `${result.rowCount} rows.`);
  return tile;
}

/** POST /api/dashboards/:id/tiles — add a tile by typing a question (builder). */
dashboardsRouter.post('/dashboards/:id/tiles', async (req, res, next) => {
  try {
    const parsed = AddTileRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid request', details: parsed.error.flatten() });
      return;
    }
    const guard = await requireEditableDashboard(req, res);
    if (!guard) return;
    const restricted = req.auth?.role === 'member';
    const userAttributes = restricted && req.auth?.sub ? await getUserAttributes(appPool, req.auth.sub) : {};
    const result = await runPipeline({
      question: parsed.data.question,
      orgId: String(guard.orgId),
      restricted,
      userAttributes,
      bypassCache: true,
      emit: () => {},
    });
    if (!pinnable(result)) {
      res.status(400).json({
        error:
          result.kind === 'chat'
            ? "That didn't return data to pin. Ask something a single source can answer with a number, table, or chart."
            : 'Only a data answer from a single source can be pinned. Multi-source and document answers are not supported on dashboards yet.',
      });
      return;
    }
    const tile = await tileFromResult(guard.dashboard.id, parsed.data.question, result, {
      title: parsed.data.title,
      width: parsed.data.width,
    });
    res.status(201).json({
      tile: apiTile(tile),
      data: { columns: result.columns, rows: result.rows, vegaSpec: result.vegaSpec ?? null, narration: result.summary },
    });
  } catch (err) {
    next(err);
  }
});

/** POST /api/dashboards/:id/tiles/pin — pin a stored chat answer as a tile. */
dashboardsRouter.post('/dashboards/:id/tiles/pin', async (req, res, next) => {
  try {
    const parsed = PinTileRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid request', details: parsed.error.flatten() });
      return;
    }
    const guard = await requireEditableDashboard(req, res);
    if (!guard) return;
    const orgId = String(guard.orgId);
    const uid = req.auth?.sub ?? '';
    const conv = await getConversation(appPool, parsed.data.conversationId, orgId, uid);
    if (!conv) {
      res.status(404).json({ error: 'Conversation not found' });
      return;
    }
    const messages = await listMessages(appPool, parsed.data.conversationId);
    const msg = messages[parsed.data.messageIndex];
    if (!msg || !msg.result) {
      res.status(404).json({ error: 'That answer could not be found.' });
      return;
    }
    const result = msg.result as QueryResult;
    if (!pinnable(result)) {
      res.status(400).json({ error: 'Only a data answer from a single source can be pinned to a dashboard.' });
      return;
    }
    const tile = await tileFromResult(guard.dashboard.id, result.question || msg.question, result, {
      title: parsed.data.title,
      width: parsed.data.width,
    });
    res.status(201).json({
      tile: apiTile(tile),
      data: { columns: result.columns, rows: result.rows, vegaSpec: result.vegaSpec ?? null, narration: result.summary },
    });
  } catch (err) {
    next(err);
  }
});

/** PATCH /api/dashboards/:id/tiles/:tileId — rename / resize / reorder a tile. */
dashboardsRouter.patch('/dashboards/:id/tiles/:tileId', async (req, res, next) => {
  try {
    const parsed = UpdateTileRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid request', details: parsed.error.flatten() });
      return;
    }
    const guard = await requireEditableDashboard(req, res);
    if (!guard) return;
    const tile = await getTile(appPool, Number(req.params.tileId));
    if (!tile || tile.dashboardId !== guard.dashboard.id) {
      res.status(404).json({ error: 'Tile not found' });
      return;
    }
    const updated = await updateTile(appPool, tile.id, parsed.data);
    res.json({ tile: apiTile(updated!) });
  } catch (err) {
    next(err);
  }
});

/** DELETE /api/dashboards/:id/tiles/:tileId — remove a tile. */
dashboardsRouter.delete('/dashboards/:id/tiles/:tileId', async (req, res, next) => {
  try {
    const guard = await requireEditableDashboard(req, res);
    if (!guard) return;
    const tile = await getTile(appPool, Number(req.params.tileId));
    if (!tile || tile.dashboardId !== guard.dashboard.id) {
      res.status(404).json({ error: 'Tile not found' });
      return;
    }
    await deleteTile(appPool, tile.id);
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

/** POST /api/dashboards/:id/tiles/:tileId/run — refresh: re-run the frozen query
 *  under the viewer's own access scope (no LLM). */
dashboardsRouter.post('/dashboards/:id/tiles/:tileId/run', async (req, res, next) => {
  try {
    const orgId = Number(await activeOrgId(req));
    const { userId } = ctx(req);
    const d = await getDashboard(appPool, Number(req.params.id));
    if (!d || !canView(d, orgId, userId)) {
      res.status(404).json({ error: 'Dashboard not found' });
      return;
    }
    const tile = await getTile(appPool, Number(req.params.tileId));
    if (!tile || tile.dashboardId !== d.id) {
      res.status(404).json({ error: 'Tile not found' });
      return;
    }
    const source = await getDataSource(appPool, tile.sourceId, String(orgId));
    if (!source) {
      res.status(404).json({ error: 'The data source for this tile no longer exists.' });
      return;
    }
    const restricted = req.auth?.role === 'member';
    if (restricted && source.visibility === 'admins') {
      res.status(403).json({ error: 'You do not have access to this data source.' });
      return;
    }
    const attrs = restricted && req.auth?.sub ? await getUserAttributes(appPool, req.auth.sub) : {};
    try {
      const r = await runSavedQuery(source, tile.query, restricted, attrs);
      res.json({ columns: r.columns, rows: r.rows, vegaSpec: tile.vegaSpec, narration: null });
    } catch (err) {
      if (err instanceof SavedQueryError) {
        res.status(err.denied ? 403 : 400).json({ error: err.message });
        return;
      }
      throw err;
    }
  } catch (err) {
    next(err);
  }
});

/** GET /api/dashboards/:id/tiles/:tileId/messages — the tile's chat thread. */
dashboardsRouter.get('/dashboards/:id/tiles/:tileId/messages', async (req, res, next) => {
  try {
    const orgId = Number(await activeOrgId(req));
    const { userId } = ctx(req);
    const d = await getDashboard(appPool, Number(req.params.id));
    if (!d || !canView(d, orgId, userId)) {
      res.status(404).json({ error: 'Dashboard not found' });
      return;
    }
    const tile = await getTile(appPool, Number(req.params.tileId));
    if (!tile || tile.dashboardId !== d.id) {
      res.status(404).json({ error: 'Tile not found' });
      return;
    }
    const msgs = await listTileMessages(appPool, tile.id);
    res.json({ messages: msgs.map((m) => ({ id: m.id, role: m.role, content: m.content, createdAt: m.createdAt })) });
  } catch (err) {
    next(err);
  }
});

/** POST /api/dashboards/:id/tiles/:tileId/chat — refine a tile conversationally.
 *  Regenerates the query with the tile's thread as context, updates the tile. */
dashboardsRouter.post('/dashboards/:id/tiles/:tileId/chat', async (req, res, next) => {
  try {
    const parsed = TileChatRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid request', details: parsed.error.flatten() });
      return;
    }
    const guard = await requireEditableDashboard(req, res);
    if (!guard) return;
    const tile = await getTile(appPool, Number(req.params.tileId));
    if (!tile || tile.dashboardId !== guard.dashboard.id) {
      res.status(404).json({ error: 'Tile not found' });
      return;
    }

    // Resolve the instruction into a standalone question using the tile's thread.
    const history = threadToHistory(await listTileMessages(appPool, tile.id));
    const condensed = await condenseQuestion(history, parsed.data.message);

    const restricted = req.auth?.role === 'member';
    const userAttributes = restricted && req.auth?.sub ? await getUserAttributes(appPool, req.auth.sub) : {};
    const result = await runPipeline({
      question: condensed.standalone,
      orgId: String(guard.orgId),
      forcedSourceId: tile.sourceId,
      restricted,
      userAttributes,
      bypassCache: true,
      emit: () => {},
    });

    // Record the exchange regardless of outcome.
    await appendTileMessage(appPool, tile.id, 'user', parsed.data.message);

    if (!pinnable(result)) {
      // Couldn't turn it into a runnable query — reply conversationally, leave the tile as-is.
      const reply = result.summary || "I couldn't change the tile that way. Try describing the columns or filter you want.";
      await appendTileMessage(appPool, tile.id, 'assistant', reply);
      res.json({ tile: apiTile(tile), data: null, reply, changed: false });
      return;
    }

    const updated = await updateTile(appPool, tile.id, {
      question: condensed.standalone,
      query: result.sql,
      presentation: presentationFor(result),
      vegaSpec: result.vegaSpec ?? null,
      columns: result.columns,
    });
    await appendTileMessage(appPool, tile.id, 'assistant', result.summary || `${result.rowCount} rows.`);

    res.json({
      tile: apiTile(updated!),
      data: { columns: result.columns, rows: result.rows, vegaSpec: result.vegaSpec ?? null, narration: result.summary },
      reply: result.summary,
      changed: true,
    });
  } catch (err) {
    next(err);
  }
});
