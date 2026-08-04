import type { DashboardDetail, DashboardSummary, Row, Schedule, Tile, TileData, TileMessage, TileWidth, User } from '@dataassistant/shared';
import { useEffect, useRef, useState } from 'react';
import {
  addTile,
  createDashboard,
  createSchedule,
  deleteDashboard,
  deleteScheduleById,
  deleteTile,
  getDashboard,
  getTileMessages,
  listDashboards,
  listSchedules,
  runTile,
  tileChat,
  updateDashboard,
  updateSchedule,
  updateTile,
} from '../api.js';
import { ResultTable } from './ResultTable.js';
import { VegaChart } from './VegaChart.js';

interface Props {
  dashboardId: number | null;
  user: User | null;
  onNavigate: (to: string) => void;
}

export function Dashboards({ dashboardId, user, onNavigate }: Props) {
  if (dashboardId != null) {
    return <DashboardDetailView key={dashboardId} id={dashboardId} user={user} onNavigate={onNavigate} />;
  }
  return <DashboardList onNavigate={onNavigate} />;
}

// ------------------------------------------------------------------ list view

function DashboardList({ onNavigate }: { onNavigate: (to: string) => void }) {
  const [dashboards, setDashboards] = useState<DashboardSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [creating, setCreating] = useState(false);
  const [title, setTitle] = useState('');

  const load = () => {
    setLoading(true);
    listDashboards()
      .then(setDashboards)
      .catch((e) => setError((e as Error).message))
      .finally(() => setLoading(false));
  };
  useEffect(load, []);

  const create = async () => {
    if (!title.trim()) return;
    try {
      const d = await createDashboard({ title: title.trim() });
      setTitle('');
      setCreating(false);
      onNavigate(`/dashboards/${d.id}`);
    } catch (e) {
      setError((e as Error).message);
    }
  };

  return (
    <div className="dash">
      <div className="dash__head">
        <div>
          <h2>Dashboards</h2>
          <p className="muted">Saved answers that refresh themselves. Pin from a chat, or build one here.</p>
        </div>
        {!creating && (
          <button type="button" className="btn-primary" onClick={() => setCreating(true)}>
            ＋ New dashboard
          </button>
        )}
      </div>

      {creating && (
        <div className="dash__create">
          <input
            type="text"
            autoFocus
            value={title}
            placeholder="Dashboard name (e.g. Company overview)"
            onChange={(e) => setTitle(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && create()}
          />
          <button type="button" className="btn-primary" onClick={create} disabled={!title.trim()}>
            Create
          </button>
          <button type="button" className="btn-ghost" onClick={() => { setCreating(false); setTitle(''); }}>
            Cancel
          </button>
        </div>
      )}

      {error && <div className="settings-error">{error}</div>}

      {loading ? (
        <p className="muted">Loading…</p>
      ) : dashboards.length === 0 ? (
        <p className="muted">No dashboards yet. Create one, or click “Pin to dashboard” on any chat answer.</p>
      ) : (
        <div className="dash-cards">
          {dashboards.map((d) => (
            <button key={d.id} type="button" className="dash-card" onClick={() => onNavigate(`/dashboards/${d.id}`)}>
              <span className="dash-card__title">{d.title}</span>
              <span className="dash-card__meta">
                {d.tileCount} {d.tileCount === 1 ? 'tile' : 'tiles'}
                {d.visibility === 'org' && <span className="tag tag--beta">Shared</span>}
                {!d.isOwner && d.ownerEmail && <span className="muted"> · {d.ownerEmail}</span>}
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- detail view

const WIDTHS: TileWidth[] = ['sm', 'md', 'lg', 'xl'];
const SPANS: Record<TileWidth, number> = { sm: 3, md: 6, lg: 8, xl: 12 };
const GRID_GAP = 16;

/** Snap a desired column span to the nearest supported tile width. */
function widthForSpan(span: number): TileWidth {
  let best: TileWidth = 'md';
  let bestDist = Infinity;
  for (const w of WIDTHS) {
    const dist = Math.abs(SPANS[w] - span);
    if (dist < bestDist) { bestDist = dist; best = w; }
  }
  return best;
}

function DashboardDetailView({
  id,
  user,
  onNavigate,
}: {
  id: number;
  user: User | null;
  onNavigate: (to: string) => void;
}) {
  const [dashboard, setDashboard] = useState<DashboardDetail | null>(null);
  const [tiles, setTiles] = useState<Tile[]>([]);
  const [error, setError] = useState('');
  const [adding, setAdding] = useState(false);
  const [scheduling, setScheduling] = useState(false);
  const [question, setQuestion] = useState('');
  const [busy, setBusy] = useState(false);
  const [dragIndex, setDragIndex] = useState<number | null>(null);
  const gridRef = useRef<HTMLDivElement>(null);
  const isAdmin = user?.role === 'admin' || user?.role === 'owner';

  const load = () => {
    getDashboard(id)
      .then((d) => { setDashboard(d); setTiles(d.tiles); })
      .catch((e) => setError((e as Error).message));
  };
  useEffect(load, [id]);

  const add = async () => {
    if (!question.trim()) return;
    setBusy(true);
    setError('');
    try {
      await addTile(id, { question: question.trim() });
      setQuestion('');
      setAdding(false);
      load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const removeTile = async (tileId: number) => {
    setTiles((ts) => ts.filter((t) => t.id !== tileId));
    await deleteTile(id, tileId).catch((e) => setError((e as Error).message));
  };

  const patchTile = (updated: Tile) => setTiles((ts) => ts.map((t) => (t.id === updated.id ? updated : t)));

  const resizeTile = async (tileId: number, width: TileWidth) => {
    setTiles((ts) => ts.map((t) => (t.id === tileId ? { ...t, width } : t)));
    updateTile(id, tileId, { width }).catch((e) => setError((e as Error).message));
  };

  const reorder = (from: number, to: number) => {
    if (from === to) return;
    const next = [...tiles];
    const [moved] = next.splice(from, 1);
    next.splice(to, 0, moved!);
    setTiles(next);
    // Persist new positions (only where they changed).
    next.forEach((t, i) => {
      if (t.position !== i) updateTile(id, t.id, { position: i }).catch(() => {});
    });
  };

  const share = async (visibility: 'private' | 'org') => {
    try {
      await updateDashboard(id, { visibility });
      load();
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const removeDashboard = async () => {
    if (!window.confirm('Delete this dashboard and all its tiles?')) return;
    await deleteDashboard(id).catch((e) => setError((e as Error).message));
    onNavigate('/dashboards');
  };

  if (!dashboard) {
    return (
      <div className="dash">
        <button type="button" className="dash__back" onClick={() => onNavigate('/dashboards')}>← Dashboards</button>
        {error ? <div className="settings-error">{error}</div> : <p className="muted">Loading…</p>}
      </div>
    );
  }

  const canEdit = dashboard.isOwner || isAdmin;

  return (
    <div className="dash">
      <button type="button" className="dash__back" onClick={() => onNavigate('/dashboards')}>
        ← Dashboards
      </button>
      <div className="dash__head">
        <div className="dash__titles">
          <h2>{dashboard.title}</h2>
          <p className="muted">
            {dashboard.visibility === 'org' ? 'Shared company-wide' : 'Private to you'}
            {!dashboard.isOwner && dashboard.ownerEmail ? ` · by ${dashboard.ownerEmail}` : ''}
          </p>
        </div>
        {canEdit && (
          <div className="dash__actions">
            {isAdmin &&
              (dashboard.visibility === 'org' ? (
                <button type="button" className="btn-ghost" onClick={() => share('private')}>Make private</button>
              ) : (
                <button type="button" className="btn-ghost" onClick={() => share('org')}>Share company-wide</button>
              ))}
            {!adding && (
              <button type="button" className="btn-primary" onClick={() => setAdding(true)}>＋ Add tile</button>
            )}
            <button type="button" className="btn-ghost" onClick={() => setScheduling((s) => !s)}>
              {scheduling ? 'Close schedule' : '⧖ Schedule'}
            </button>
            <button type="button" className="btn-ghost btn-ghost--danger" onClick={removeDashboard}>Delete</button>
          </div>
        )}
      </div>

      {scheduling && canEdit && (
        <SchedulePanel dashboardId={id} defaultEmail={user?.email ?? ''} />
      )}

      {adding && (
        <div className="dash__create">
          <input
            type="text"
            autoFocus
            value={question}
            placeholder="Ask a question — e.g. total revenue this month"
            onChange={(e) => setQuestion(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && add()}
            disabled={busy}
          />
          <button type="button" className="btn-primary" onClick={add} disabled={busy || !question.trim()}>
            {busy ? 'Adding…' : 'Add'}
          </button>
          <button type="button" className="btn-ghost" onClick={() => { setAdding(false); setQuestion(''); }} disabled={busy}>
            Cancel
          </button>
        </div>
      )}

      {error && <div className="settings-error">{error}</div>}

      {tiles.length === 0 ? (
        <p className="muted">No tiles yet. {canEdit ? 'Add one above, or pin an answer from chat.' : ''}</p>
      ) : (
        <div className="tile-grid" ref={gridRef}>
          {tiles.map((t, i) => (
            <TileCard
              key={t.id}
              dashboardId={id}
              tile={t}
              canEdit={canEdit}
              gridRef={gridRef}
              isDragging={dragIndex === i}
              onRemove={() => removeTile(t.id)}
              onChanged={patchTile}
              onResize={(w) => resizeTile(t.id, w)}
              onDragStart={() => setDragIndex(i)}
              onDragEnd={() => setDragIndex(null)}
              onDropOver={() => { if (dragIndex !== null) reorder(dragIndex, i); setDragIndex(null); }}
            />
          ))}
        </div>
      )}
    </div>
  );
}

// ------------------------------------------------------------------ tile card

/** Format a KPI value: abbreviate millions/billions, keep smaller values exact. */
function formatKpi(v: unknown): { text: string; title: string } {
  if (typeof v !== 'number') return { text: v == null ? '—' : String(v), title: v == null ? '' : String(v) };
  const full = v.toLocaleString(undefined, { maximumFractionDigits: 2 });
  const abs = Math.abs(v);
  let text = full;
  if (abs >= 1e9) text = `${(v / 1e9).toFixed(2).replace(/\.?0+$/, '')}B`;
  else if (abs >= 1e6) text = `${(v / 1e6).toFixed(2).replace(/\.?0+$/, '')}M`;
  return { text, title: full };
}

function TileCard({
  dashboardId,
  tile: initialTile,
  canEdit,
  gridRef,
  isDragging,
  onRemove,
  onChanged,
  onResize,
  onDragStart,
  onDragEnd,
  onDropOver,
}: {
  dashboardId: number;
  tile: Tile;
  canEdit: boolean;
  gridRef: React.RefObject<HTMLDivElement>;
  isDragging: boolean;
  onRemove: () => void;
  onChanged: (t: Tile) => void;
  onResize: (w: TileWidth) => void;
  onDragStart: () => void;
  onDragEnd: () => void;
  onDropOver: () => void;
}) {
  const [tile, setTile] = useState<Tile>(initialTile);
  const [data, setData] = useState<TileData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [chatOpen, setChatOpen] = useState(false);
  const [previewWidth, setPreviewWidth] = useState<TileWidth | null>(null);
  const cardRef = useRef<HTMLDivElement>(null);

  useEffect(() => setTile(initialTile), [initialTile]);

  const refresh = () => {
    setLoading(true);
    setError('');
    runTile(dashboardId, tile.id)
      .then(setData)
      .catch((e) => setError((e as Error).message))
      .finally(() => setLoading(false));
  };
  useEffect(refresh, [tile.id]);

  // Drag the corner handle to resize: map the pointer to a column span, snapped.
  const onResizePointerDown = (e: React.PointerEvent) => {
    e.preventDefault();
    e.stopPropagation();
    (e.target as HTMLElement).setPointerCapture(e.pointerId);
    const grid = gridRef.current;
    const card = cardRef.current;
    if (!grid || !card) return;
    const gridWidth = grid.getBoundingClientRect().width;
    const colWidth = (gridWidth - 11 * GRID_GAP) / 12;
    const cardLeft = card.getBoundingClientRect().left;

    const move = (ev: PointerEvent) => {
      const span = Math.round((ev.clientX - cardLeft + GRID_GAP) / (colWidth + GRID_GAP));
      setPreviewWidth(widthForSpan(Math.max(2, Math.min(12, span))));
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      setPreviewWidth((w) => {
        if (w && w !== tile.width) onResize(w);
        return null;
      });
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  const width = previewWidth ?? tile.width;
  const rows = data?.rows ?? [];

  return (
    <div
      ref={cardRef}
      className={`tile tile--${width}${isDragging ? ' tile--dragging' : ''}${previewWidth ? ' tile--resizing' : ''}`}
      onDragOver={(e) => { if (canEdit) e.preventDefault(); }}
      onDrop={(e) => { if (canEdit) { e.preventDefault(); onDropOver(); } }}
    >
      <div className="tile__head">
        {canEdit && (
          <span
            className="tile__grip"
            title="Drag to reorder"
            draggable
            onDragStart={onDragStart}
            onDragEnd={onDragEnd}
          >
            ⠿
          </span>
        )}
        <span className="tile__title" title={tile.title}>{tile.title}</span>
        <div className="tile__tools">
          <button type="button" className="tile__btn" title="Refresh" onClick={refresh}>↻</button>
          {canEdit && (
            <button type="button" className={`tile__btn ${chatOpen ? 'is-on' : ''}`} title="Edit with chat" onClick={() => setChatOpen((v) => !v)}>
              ✎
            </button>
          )}
          {canEdit && (
            <button type="button" className="tile__btn tile__btn--danger" title="Remove tile" onClick={onRemove}>✕</button>
          )}
        </div>
      </div>

      <div className="tile__body">
        {loading ? (
          <p className="muted">Loading…</p>
        ) : error ? (
          <p className="tile__error">{error}</p>
        ) : rows.length === 0 ? (
          <p className="muted">No data.</p>
        ) : tile.presentation === 'number' ? (
          (() => {
            const kpi = formatKpi(Object.values(rows[0]!)[0]);
            return (
              <div className="kpi">
                <span className="kpi__value" title={kpi.title}>{kpi.text}</span>
                <span className="kpi__label">{(tile.columns?.[0]?.name ?? '').replace(/_/g, ' ')}</span>
              </div>
            );
          })()
        ) : tile.presentation === 'chart' && tile.vegaSpec ? (
          <VegaChart spec={tile.vegaSpec} rows={rows as Row[]} />
        ) : (
          <ResultTable columns={tile.columns ?? data?.columns ?? []} rows={rows as Row[]} />
        )}
      </div>

      {chatOpen && canEdit && (
        <TileChat
          dashboardId={dashboardId}
          tileId={tile.id}
          onChanged={(t, d) => {
            setTile(t);
            onChanged(t);
            if (d) setData(d);
          }}
        />
      )}

      {canEdit && (
        <span
          className="tile__resize"
          title="Drag to resize"
          onPointerDown={onResizePointerDown}
        />
      )}
    </div>
  );
}

// ------------------------------------------------------------- per-tile chat

function TileChat({
  dashboardId,
  tileId,
  onChanged,
}: {
  dashboardId: number;
  tileId: number;
  onChanged: (tile: Tile, data: TileData | null) => void;
}) {
  const [messages, setMessages] = useState<TileMessage[]>([]);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const bottomRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    getTileMessages(dashboardId, tileId)
      .then(setMessages)
      .catch(() => {});
  }, [dashboardId, tileId]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ block: 'nearest' });
  }, [messages]);

  const send = async () => {
    const text = input.trim();
    if (!text || busy) return;
    setBusy(true);
    setError('');
    setInput('');
    setMessages((m) => [...m, { id: Date.now(), role: 'user', content: text, createdAt: '' }]);
    try {
      const res = await tileChat(dashboardId, tileId, text);
      setMessages((m) => [...m, { id: Date.now() + 1, role: 'assistant', content: res.reply, createdAt: '' }]);
      onChanged(res.tile, res.data);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="tile-chat">
      <div className="tile-chat__log">
        {messages.length === 0 && (
          <p className="muted tile-chat__hint">
            Refine this tile: “remove the category column”, “make it a bar chart”, “only the top 3”.
          </p>
        )}
        {messages.map((m) => (
          <div key={m.id} className={`tile-chat__msg tile-chat__msg--${m.role}`}>{m.content}</div>
        ))}
        {busy && <div className="tile-chat__msg tile-chat__msg--assistant muted">Working…</div>}
        <div ref={bottomRef} />
      </div>
      {error && <div className="tile-chat__error">{error}</div>}
      <div className="tile-chat__composer">
        <input
          type="text"
          value={input}
          placeholder="Tell me what to change…"
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && send()}
          disabled={busy}
        />
        <button type="button" className="btn-primary" onClick={send} disabled={busy || !input.trim()}>
          Send
        </button>
      </div>
    </div>
  );
}

// -------------------------------------------------------------------- schedule

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

function cadenceText(s: Schedule): string {
  const t = `${String(s.hour).padStart(2, '0')}:${String(s.minute).padStart(2, '0')}`;
  if (s.frequency === 'daily') return `Daily at ${t}`;
  if (s.frequency === 'weekdays') return `Weekdays at ${t}`;
  return `Weekly on ${WEEKDAYS[s.weekday ?? 1]} at ${t}`;
}

/** Schedule this dashboard as a recurring email digest, and manage existing ones. */
function SchedulePanel({ dashboardId, defaultEmail }: { dashboardId: number; defaultEmail: string }) {
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  const [schedules, setSchedules] = useState<Schedule[]>([]);
  const [frequency, setFrequency] = useState<Schedule['frequency']>('daily');
  const [weekday, setWeekday] = useState(1);
  const [time, setTime] = useState('08:00');
  const [recipients, setRecipients] = useState(defaultEmail);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const mine = schedules.filter((s) => s.dashboardId === String(dashboardId));

  const refresh = () => {
    listSchedules()
      .then(setSchedules)
      .catch((e) => setError((e as Error).message));
  };
  useEffect(refresh, []);

  const create = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      const [h, m] = time.split(':').map((n) => parseInt(n, 10));
      await createSchedule({
        dashboardId: String(dashboardId),
        frequency,
        hour: h ?? 8,
        minute: m ?? 0,
        weekday: frequency === 'weekly' ? weekday : null,
        timezone: tz,
        recipients: recipients.split(',').map((r) => r.trim()).filter(Boolean),
      });
      refresh();
    } catch (e2) {
      setError((e2 as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const toggle = async (s: Schedule) => {
    await updateSchedule(s.id, { enabled: !s.enabled }).catch((e) => setError((e as Error).message));
    refresh();
  };
  const remove = async (s: Schedule) => {
    if (!confirm('Delete this schedule?')) return;
    await deleteScheduleById(s.id).catch((e) => setError((e as Error).message));
    refresh();
  };

  return (
    <div className="schedule-panel">
      <form className="schedule-form" onSubmit={create}>
        <h3>Email this dashboard on a schedule</h3>
        <div className="schedule-form__row">
          <label>
            How often
            <select value={frequency} onChange={(e) => setFrequency(e.target.value as Schedule['frequency'])}>
              <option value="daily">Every day</option>
              <option value="weekdays">Weekdays</option>
              <option value="weekly">Weekly</option>
            </select>
          </label>
          {frequency === 'weekly' && (
            <label>
              On
              <select value={weekday} onChange={(e) => setWeekday(Number(e.target.value))}>
                {WEEKDAYS.map((d, i) => (
                  <option key={d} value={i}>{d}</option>
                ))}
              </select>
            </label>
          )}
          <label>
            At
            <input type="time" value={time} onChange={(e) => setTime(e.target.value)} />
          </label>
        </div>
        <label>
          Send to <span className="field__optional">— comma-separated emails</span>
          <input value={recipients} onChange={(e) => setRecipients(e.target.value)} placeholder="you@company.com, team@company.com" />
        </label>
        <p className="field__help">Times are in your timezone ({tz}). Delivery uses the workspace email provider.</p>
        <button type="submit" className="btn-primary" disabled={busy}>{busy ? 'Saving…' : 'Schedule it'}</button>
        {error && <div className="settings-error">{error}</div>}
      </form>

      {mine.length > 0 && (
        <ul className="schedule-list">
          {mine.map((s) => (
            <li key={s.id} className={`schedule-list__item ${s.enabled ? '' : 'is-off'}`}>
              <div>
                <div className="schedule-list__cadence">{cadenceText(s)} · {s.timezone}</div>
                <div className="muted">
                  {s.recipients.join(', ') || s.ownerEmail || '—'}
                  {s.nextRunAt ? ` · next ${new Date(s.nextRunAt).toLocaleString()}` : ''}
                  {s.lastStatus && s.lastStatus !== 'ok' ? ` · last: ${s.lastStatus}` : ''}
                </div>
              </div>
              <div className="schedule-list__actions">
                <button type="button" className="btn-ghost btn-ghost--sm" onClick={() => toggle(s)}>
                  {s.enabled ? 'Pause' : 'Resume'}
                </button>
                <button type="button" className="btn-ghost btn-ghost--sm btn-ghost--danger" onClick={() => remove(s)}>
                  Delete
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
