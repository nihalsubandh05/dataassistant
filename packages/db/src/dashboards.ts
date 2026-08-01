import type pg from 'pg';

// ---------------------------------------------------------------------------
//  Dashboards — a saved grid of tiles, each an at-a-glance answer that
//  refreshes itself. A tile is a saved mini-conversation: it keeps a frozen
//  query (re-run to refresh) plus a chat thread to refine it.
// ---------------------------------------------------------------------------

export type DashboardVisibility = 'private' | 'org';
export type TileWidth = 'sm' | 'md' | 'lg' | 'xl';
export type TilePresentation = 'number' | 'table' | 'chart' | 'text';

export interface DashboardRow {
  id: number;
  orgId: number;
  ownerUserId: number | null;
  ownerEmail: string | null;
  title: string;
  visibility: DashboardVisibility;
  position: number;
  createdAt: string;
  updatedAt: string;
  /** Populated by listDashboards for the index view. */
  tileCount?: number;
}

export interface TileRow {
  id: number;
  dashboardId: number;
  title: string;
  question: string;
  sourceId: string;
  engine: string;
  /** The frozen query (SQL / Mongo pipeline text) re-run to refresh the tile. */
  query: string;
  presentation: string;
  vegaSpec: string | null;
  /** Snapshot of the result's column metadata, for rendering without a re-run. */
  columns: unknown;
  position: number;
  width: TileWidth;
  createdAt: string;
  updatedAt: string;
}

export interface TileMessageRow {
  id: number;
  tileId: number;
  role: 'user' | 'assistant';
  content: string;
  createdAt: string;
}

interface DashboardDbRow {
  id: string;
  org_id: string;
  owner_user_id: string | null;
  owner_email: string | null;
  title: string;
  visibility: DashboardVisibility;
  position: number;
  created_at: string;
  updated_at: string;
  tile_count?: string;
}

interface TileDbRow {
  id: string;
  dashboard_id: string;
  title: string;
  question: string;
  source_id: string;
  engine: string;
  query: string;
  presentation: string;
  vega_spec: string | null;
  columns: unknown;
  position: number;
  width: TileWidth;
  created_at: string;
  updated_at: string;
}

interface TileMessageDbRow {
  id: string;
  tile_id: string;
  role: 'user' | 'assistant';
  content: string;
  created_at: string;
}

/** pg returns TIMESTAMPTZ as a Date; normalize to an ISO string. */
function toIso(v: unknown): string {
  return v instanceof Date ? v.toISOString() : String(v);
}

function mapDashboard(r: DashboardDbRow): DashboardRow {
  return {
    id: Number(r.id),
    orgId: Number(r.org_id),
    ownerUserId: r.owner_user_id != null ? Number(r.owner_user_id) : null,
    ownerEmail: r.owner_email,
    title: r.title,
    visibility: r.visibility,
    position: r.position,
    createdAt: toIso(r.created_at),
    updatedAt: toIso(r.updated_at),
    ...(r.tile_count !== undefined ? { tileCount: Number(r.tile_count) } : {}),
  };
}

function mapTile(r: TileDbRow): TileRow {
  return {
    id: Number(r.id),
    dashboardId: Number(r.dashboard_id),
    title: r.title,
    question: r.question,
    sourceId: r.source_id,
    engine: r.engine,
    query: r.query,
    presentation: r.presentation,
    vegaSpec: r.vega_spec,
    columns: r.columns,
    position: r.position,
    width: r.width,
    createdAt: toIso(r.created_at),
    updatedAt: toIso(r.updated_at),
  };
}

const DASH_COLS =
  'id, org_id, owner_user_id, owner_email, title, visibility, position, created_at, updated_at';
const TILE_COLS =
  'id, dashboard_id, title, question, source_id, engine, query, presentation, vega_spec, columns, position, width, created_at, updated_at';

// ------------------------------------------------------------ dashboards CRUD

/** Dashboards visible to a user in their org: their own, plus org-shared ones. */
export async function listDashboards(pool: pg.Pool, orgId: number, userId: number): Promise<DashboardRow[]> {
  const { rows } = await pool.query<DashboardDbRow>(
    `SELECT ${DASH_COLS.split(', ').map((c) => `d.${c}`).join(', ')},
            (SELECT count(*) FROM dashboard_tiles t WHERE t.dashboard_id = d.id) AS tile_count
       FROM dashboards d
      WHERE d.org_id = $1 AND (d.visibility = 'org' OR d.owner_user_id = $2)
      ORDER BY d.position, d.updated_at DESC`,
    [orgId, userId],
  );
  return rows.map(mapDashboard);
}

export async function getDashboard(pool: pg.Pool, id: number): Promise<DashboardRow | null> {
  const { rows } = await pool.query<DashboardDbRow>(`SELECT ${DASH_COLS} FROM dashboards WHERE id = $1`, [id]);
  return rows[0] ? mapDashboard(rows[0]) : null;
}

export async function createDashboard(
  pool: pg.Pool,
  input: { orgId: number; ownerUserId: number | null; ownerEmail: string | null; title: string; visibility?: DashboardVisibility },
): Promise<DashboardRow> {
  const { rows } = await pool.query<DashboardDbRow>(
    `INSERT INTO dashboards (org_id, owner_user_id, owner_email, title, visibility)
     VALUES ($1, $2, $3, $4, $5)
     RETURNING ${DASH_COLS}`,
    [input.orgId, input.ownerUserId, input.ownerEmail, input.title.trim() || 'Untitled dashboard', input.visibility ?? 'private'],
  );
  return mapDashboard(rows[0]!);
}

export async function updateDashboard(
  pool: pg.Pool,
  id: number,
  fields: { title?: string | undefined; visibility?: DashboardVisibility | undefined; position?: number | undefined },
): Promise<DashboardRow | null> {
  const sets: string[] = [];
  const vals: unknown[] = [];
  if (fields.title !== undefined) { vals.push(fields.title.trim() || 'Untitled dashboard'); sets.push(`title = $${vals.length}`); }
  if (fields.visibility !== undefined) { vals.push(fields.visibility); sets.push(`visibility = $${vals.length}`); }
  if (fields.position !== undefined) { vals.push(fields.position); sets.push(`position = $${vals.length}`); }
  if (sets.length === 0) return getDashboard(pool, id);
  vals.push(id);
  const { rows } = await pool.query<DashboardDbRow>(
    `UPDATE dashboards SET ${sets.join(', ')}, updated_at = now() WHERE id = $${vals.length} RETURNING ${DASH_COLS}`,
    vals,
  );
  return rows[0] ? mapDashboard(rows[0]) : null;
}

export async function deleteDashboard(pool: pg.Pool, id: number): Promise<boolean> {
  const { rowCount } = await pool.query('DELETE FROM dashboards WHERE id = $1', [id]);
  return (rowCount ?? 0) > 0;
}

// ------------------------------------------------------------------ tile CRUD

export async function listTiles(pool: pg.Pool, dashboardId: number): Promise<TileRow[]> {
  const { rows } = await pool.query<TileDbRow>(
    `SELECT ${TILE_COLS} FROM dashboard_tiles WHERE dashboard_id = $1 ORDER BY position, id`,
    [dashboardId],
  );
  return rows.map(mapTile);
}

export async function getTile(pool: pg.Pool, id: number): Promise<TileRow | null> {
  const { rows } = await pool.query<TileDbRow>(`SELECT ${TILE_COLS} FROM dashboard_tiles WHERE id = $1`, [id]);
  return rows[0] ? mapTile(rows[0]) : null;
}

export async function createTile(
  pool: pg.Pool,
  input: {
    dashboardId: number;
    title: string;
    question: string;
    sourceId: string;
    engine: string;
    query: string;
    presentation: string;
    vegaSpec?: string | null;
    columns?: unknown;
    width?: TileWidth;
  },
): Promise<TileRow> {
  // Append after the current last tile.
  const { rows } = await pool.query<TileDbRow>(
    `INSERT INTO dashboard_tiles
       (dashboard_id, title, question, source_id, engine, query, presentation, vega_spec, columns, position, width)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9,
             COALESCE((SELECT max(position) + 1 FROM dashboard_tiles WHERE dashboard_id = $1), 0), $10)
     RETURNING ${TILE_COLS}`,
    [
      input.dashboardId,
      input.title.trim() || 'Untitled',
      input.question,
      input.sourceId,
      input.engine,
      input.query,
      input.presentation,
      input.vegaSpec ?? null,
      input.columns != null ? JSON.stringify(input.columns) : null,
      input.width ?? 'md',
    ],
  );
  return mapTile(rows[0]!);
}

export async function updateTile(
  pool: pg.Pool,
  id: number,
  fields: {
    title?: string | undefined;
    question?: string | undefined;
    query?: string | undefined;
    presentation?: string | undefined;
    vegaSpec?: string | null | undefined;
    columns?: unknown;
    position?: number | undefined;
    width?: TileWidth | undefined;
  },
): Promise<TileRow | null> {
  const sets: string[] = [];
  const vals: unknown[] = [];
  const set = (col: string, val: unknown) => { vals.push(val); sets.push(`${col} = $${vals.length}`); };
  if (fields.title !== undefined) set('title', fields.title.trim() || 'Untitled');
  if (fields.question !== undefined) set('question', fields.question);
  if (fields.query !== undefined) set('query', fields.query);
  if (fields.presentation !== undefined) set('presentation', fields.presentation);
  if (fields.vegaSpec !== undefined) set('vega_spec', fields.vegaSpec);
  if (fields.columns !== undefined) set('columns', fields.columns != null ? JSON.stringify(fields.columns) : null);
  if (fields.position !== undefined) set('position', fields.position);
  if (fields.width !== undefined) set('width', fields.width);
  if (sets.length === 0) return getTile(pool, id);
  vals.push(id);
  const { rows } = await pool.query<TileDbRow>(
    `UPDATE dashboard_tiles SET ${sets.join(', ')}, updated_at = now() WHERE id = $${vals.length} RETURNING ${TILE_COLS}`,
    vals,
  );
  return rows[0] ? mapTile(rows[0]) : null;
}

export async function deleteTile(pool: pg.Pool, id: number): Promise<boolean> {
  const { rowCount } = await pool.query('DELETE FROM dashboard_tiles WHERE id = $1', [id]);
  return (rowCount ?? 0) > 0;
}

// ---------------------------------------------------------- tile chat thread

export async function listTileMessages(pool: pg.Pool, tileId: number): Promise<TileMessageRow[]> {
  const { rows } = await pool.query<TileMessageDbRow>(
    `SELECT id, tile_id, role, content, created_at FROM dashboard_tile_messages WHERE tile_id = $1 ORDER BY id`,
    [tileId],
  );
  return rows.map((r) => ({
    id: Number(r.id),
    tileId: Number(r.tile_id),
    role: r.role,
    content: r.content,
    createdAt: toIso(r.created_at),
  }));
}

export async function appendTileMessage(
  pool: pg.Pool,
  tileId: number,
  role: 'user' | 'assistant',
  content: string,
): Promise<void> {
  await pool.query('INSERT INTO dashboard_tile_messages (tile_id, role, content) VALUES ($1, $2, $3)', [
    tileId,
    role,
    content,
  ]);
}
