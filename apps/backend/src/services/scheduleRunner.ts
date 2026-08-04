import {
  getDataSource,
  getMembership,
  getUserAttributes,
  listDueSchedules,
  listTiles,
  markScheduleRun,
  type DueSchedule,
} from '@dataassistant/db';
import type { ColumnMeta, Row } from '@dataassistant/shared';
import { logger } from '../logger.js';
import { runSavedQuery, SavedQueryError } from '../pipeline/runSaved.js';
import { computeNextRun, withTimeout, type Cadence } from './schedule.js';
import { email } from './email.js';
import { appPool } from './sources.js';

const cadenceOf = (s: DueSchedule): Cadence => ({
  frequency: s.frequency,
  hour: s.hour,
  minute: s.minute,
  weekday: s.weekday,
  timezone: s.timezone,
});

// --- HTML rendering (inline styles — email clients ignore <style>/external CSS) ---

function escapeHtml(s: unknown): string {
  return String(s ?? '—').replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] ?? c,
  );
}
const fmt = (v: unknown): string =>
  v === null || v === undefined ? '—' : typeof v === 'number' ? v.toLocaleString() : String(v);

function renderResult(presentation: string, columns: ColumnMeta[], rows: Row[]): string {
  if (rows.length === 0) return '<p style="color:#888;margin:0;font-size:13px">No data.</p>';
  if (presentation === 'number') {
    const key = columns[0]?.name;
    const v = key ? rows[0]![key] : Object.values(rows[0]!)[0];
    return `<div style="font-size:26px;font-weight:700">${escapeHtml(fmt(v))}</div>`;
  }
  const cols = columns.slice(0, 8);
  const shown = rows.slice(0, 12);
  const th = cols
    .map((c) => `<th style="text-align:left;padding:6px 10px;border-bottom:2px solid #eee;font-size:12px;color:#555">${escapeHtml(c.name)}</th>`)
    .join('');
  const trs = shown
    .map((r) => `<tr>${cols.map((c) => `<td style="padding:6px 10px;border-bottom:1px solid #f0f0f0;font-size:13px">${escapeHtml(fmt(r[c.name]))}</td>`).join('')}</tr>`)
    .join('');
  const more = rows.length > shown.length
    ? `<p style="color:#888;font-size:12px;margin:6px 0 0">+ ${rows.length - shown.length} more rows</p>`
    : '';
  return `<table style="border-collapse:collapse;width:100%">${th ? `<thead><tr>${th}</tr></thead>` : ''}<tbody>${trs}</tbody></table>${more}`;
}

const tileBlock = (title: string, inner: string): string =>
  `<div style="margin:0 0 18px;padding:16px;border:1px solid #eee;border-radius:10px">
     <div style="font-weight:600;font-size:14px;margin:0 0 10px">${escapeHtml(title)}</div>${inner}</div>`;

function reportHtml(s: DueSchedule, body: string): string {
  const date = new Date().toLocaleDateString('en-US', { weekday: 'long', month: 'short', day: 'numeric' });
  return `<div style="font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;max-width:640px;margin:0 auto;padding:24px;color:#1a1a1a">
    <h1 style="font-size:20px;margin:0 0 4px">${escapeHtml(s.dashboardTitle)}</h1>
    <p style="color:#888;font-size:13px;margin:0 0 20px">${escapeHtml(s.name)} · ${escapeHtml(date)}</p>
    ${body || '<p style="color:#888">This dashboard has no tiles yet.</p>'}
    <p style="color:#aaa;font-size:11px;margin-top:28px">Sent by Data Assistant — a scheduled report for this workspace.</p>
  </div>`;
}

// --- Runner ---

async function renderOne(s: DueSchedule): Promise<void> {
  // Render every tile under the OWNER's access scope (governance holds in email too).
  let restricted = false;
  let attrs: Record<string, string> = {};
  if (s.ownerUserId) {
    const m = await getMembership(appPool, s.orgId, s.ownerUserId);
    restricted = m?.role === 'member';
    if (restricted) attrs = await getUserAttributes(appPool, s.ownerUserId);
  }

  const tiles = await listTiles(appPool, Number(s.dashboardId));
  const blocks: string[] = [];
  for (const t of tiles) {
    try {
      const source = await getDataSource(appPool, t.sourceId, s.orgId);
      if (!source) {
        blocks.push(tileBlock(t.title, '<p style="color:#b91c1c;font-size:13px">Data source removed.</p>'));
        continue;
      }
      if (restricted && source.visibility === 'admins') continue; // hidden from this member
      const r = await runSavedQuery(source, t.query, restricted, attrs);
      blocks.push(tileBlock(t.title, renderResult(t.presentation, r.columns, r.rows)));
    } catch (err) {
      const msg = err instanceof SavedQueryError ? err.message : 'Could not refresh this tile.';
      blocks.push(tileBlock(t.title, `<p style="color:#b91c1c;font-size:13px">${escapeHtml(msg)}</p>`));
    }
  }

  const recipients = s.recipients.length ? s.recipients : s.ownerEmail ? [s.ownerEmail] : [];
  if (recipients.length === 0) throw new Error('no recipients');
  const html = reportHtml(s, blocks.join(''));
  const subject = `${s.name} — ${s.dashboardTitle}`;
  for (const to of recipients) await email.sendReport(to, { subject, html });
}

// Guards against a second trigger starting while a run is still in flight.
let running = false;

export interface RunResult {
  total: number;
  ran: number;
  failed: number;
  deferred: number;
  skipped?: boolean;
}

/**
 * Deliver due schedules (across all orgs). Invoked by the internal trigger
 * endpoint. Deliberately BOUNDED so the call always returns in well under a
 * minute: it stops STARTING new schedules after `budgetMs`, and caps each single
 * schedule at `perScheduleMs`. Anything not reached stays due (next_run_at
 * unchanged) and is picked up on the next trigger. A re-entrant call while one is
 * already running is skipped — no overlap.
 */
export async function runDueSchedules(
  now: Date = new Date(),
  opts: { budgetMs?: number; perScheduleMs?: number } = {},
): Promise<RunResult> {
  if (running) {
    logger.info('schedule run already in progress — skipping this trigger');
    return { total: 0, ran: 0, failed: 0, deferred: 0, skipped: true };
  }
  running = true;
  const startNoLaterThan = Date.now() + (opts.budgetMs ?? 45_000);
  const perScheduleMs = opts.perScheduleMs ?? 12_000;
  try {
    const due = await listDueSchedules(appPool, now);
    let ran = 0;
    let failed = 0;
    let processed = 0;
    for (const s of due) {
      if (Date.now() >= startNoLaterThan) break; // out of time budget — defer the rest
      processed++;
      let status = 'ok';
      try {
        await withTimeout(renderOne(s), perScheduleMs, `schedule ${s.id}`);
        ran++;
      } catch (err) {
        failed++;
        status = `error: ${err instanceof Error ? err.message : 'unknown'}`.slice(0, 200);
        logger.warn({ err, scheduleId: s.id }, 'schedule run failed');
      }
      // Advance to the next fire time regardless of outcome (no backfill of misses).
      await markScheduleRun(appPool, s.id, {
        status,
        ranAt: new Date(),
        nextRunAt: computeNextRun(cadenceOf(s)),
      }).catch((err) => logger.warn({ err, scheduleId: s.id }, 'failed to advance schedule'));
    }
    const deferred = due.length - processed;
    if (due.length) logger.info({ total: due.length, ran, failed, deferred }, 'ran due schedules');
    return { total: due.length, ran, failed, deferred };
  } finally {
    running = false;
  }
}
