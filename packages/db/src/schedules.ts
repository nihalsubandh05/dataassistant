import type pg from 'pg';

export type ScheduleFrequency = 'daily' | 'weekdays' | 'weekly';

export interface Schedule {
  id: string;
  orgId: string;
  ownerUserId: string | null;
  ownerEmail: string | null;
  name: string;
  dashboardId: string;
  frequency: ScheduleFrequency;
  hour: number;
  minute: number;
  weekday: number | null;
  timezone: string;
  recipients: string[];
  enabled: boolean;
  lastRunAt: string | null;
  lastStatus: string | null;
  nextRunAt: string | null;
  createdAt: string;
}

/** A due schedule joined with the info the runner needs to render + deliver. */
export interface DueSchedule extends Schedule {
  dashboardTitle: string;
}

interface Row {
  id: string;
  org_id: string;
  owner_user_id: string | null;
  owner_email: string | null;
  name: string;
  dashboard_id: string;
  frequency: string;
  hour: number;
  minute: number;
  weekday: number | null;
  timezone: string;
  recipients: string[] | null;
  enabled: boolean;
  last_run_at: Date | null;
  last_status: string | null;
  next_run_at: Date | null;
  created_at: Date;
}

const asFreq = (f: string): ScheduleFrequency =>
  f === 'weekly' || f === 'weekdays' ? f : 'daily';

function map(r: Row): Schedule {
  return {
    id: r.id,
    orgId: r.org_id,
    ownerUserId: r.owner_user_id,
    ownerEmail: r.owner_email,
    name: r.name,
    dashboardId: r.dashboard_id,
    frequency: asFreq(r.frequency),
    hour: r.hour,
    minute: r.minute,
    weekday: r.weekday,
    timezone: r.timezone,
    recipients: r.recipients ?? [],
    enabled: r.enabled,
    lastRunAt: r.last_run_at ? r.last_run_at.toISOString() : null,
    lastStatus: r.last_status,
    nextRunAt: r.next_run_at ? r.next_run_at.toISOString() : null,
    createdAt: r.created_at.toISOString(),
  };
}

const COLS = `id::text, org_id::text, owner_user_id::text, owner_email, name,
  dashboard_id::text, frequency, hour, minute, weekday, timezone, recipients,
  enabled, last_run_at, last_status, next_run_at, created_at`;

export interface CreateScheduleInput {
  orgId: string;
  ownerUserId: string | null;
  ownerEmail: string | null;
  name: string;
  dashboardId: string;
  frequency: ScheduleFrequency;
  hour: number;
  minute: number;
  weekday: number | null;
  timezone: string;
  recipients: string[];
  nextRunAt: Date;
}

export async function createSchedule(pool: pg.Pool, input: CreateScheduleInput): Promise<Schedule> {
  const { rows } = await pool.query<Row>(
    `INSERT INTO schedules
       (org_id, owner_user_id, owner_email, name, dashboard_id, frequency, hour,
        minute, weekday, timezone, recipients, next_run_at)
     VALUES ($1::bigint, $2::bigint, $3, $4, $5::bigint, $6, $7, $8, $9, $10, $11::jsonb, $12)
     RETURNING ${COLS}`,
    [
      input.orgId,
      input.ownerUserId,
      input.ownerEmail,
      input.name,
      input.dashboardId,
      input.frequency,
      input.hour,
      input.minute,
      input.weekday,
      input.timezone,
      JSON.stringify(input.recipients),
      input.nextRunAt,
    ],
  );
  return map(rows[0]!);
}

/** Schedules for an org (admin view) or a single owner (personal view). */
export async function listSchedules(
  pool: pg.Pool,
  orgId: string,
  ownerUserId?: string,
): Promise<Schedule[]> {
  const { rows } = ownerUserId
    ? await pool.query<Row>(
        `SELECT ${COLS} FROM schedules WHERE org_id = $1::bigint AND owner_user_id = $2::bigint ORDER BY created_at DESC`,
        [orgId, ownerUserId],
      )
    : await pool.query<Row>(
        `SELECT ${COLS} FROM schedules WHERE org_id = $1::bigint ORDER BY created_at DESC`,
        [orgId],
      );
  return rows.map(map);
}

export async function getSchedule(pool: pg.Pool, id: string, orgId: string): Promise<Schedule | null> {
  const { rows } = await pool.query<Row>(
    `SELECT ${COLS} FROM schedules WHERE id = $1::bigint AND org_id = $2::bigint`,
    [id, orgId],
  );
  return rows[0] ? map(rows[0]) : null;
}

export interface UpdateScheduleFields {
  name?: string;
  frequency?: ScheduleFrequency;
  hour?: number;
  minute?: number;
  weekday?: number | null;
  timezone?: string;
  recipients?: string[];
  enabled?: boolean;
  nextRunAt?: Date | null;
}

export async function updateSchedule(
  pool: pg.Pool,
  id: string,
  orgId: string,
  fields: UpdateScheduleFields,
): Promise<Schedule | null> {
  const sets: string[] = [];
  const vals: unknown[] = [id, orgId];
  const add = (col: string, val: unknown, cast = '') => {
    vals.push(val);
    sets.push(`${col} = $${vals.length}${cast}`);
  };
  if (fields.name !== undefined) add('name', fields.name);
  if (fields.frequency !== undefined) add('frequency', fields.frequency);
  if (fields.hour !== undefined) add('hour', fields.hour);
  if (fields.minute !== undefined) add('minute', fields.minute);
  if (fields.weekday !== undefined) add('weekday', fields.weekday);
  if (fields.timezone !== undefined) add('timezone', fields.timezone);
  if (fields.recipients !== undefined) add('recipients', JSON.stringify(fields.recipients), '::jsonb');
  if (fields.enabled !== undefined) add('enabled', fields.enabled);
  if (fields.nextRunAt !== undefined) add('next_run_at', fields.nextRunAt);
  if (sets.length === 0) return getSchedule(pool, id, orgId);
  sets.push('updated_at = now()');
  const { rows } = await pool.query<Row>(
    `UPDATE schedules SET ${sets.join(', ')} WHERE id = $1::bigint AND org_id = $2::bigint RETURNING ${COLS}`,
    vals,
  );
  return rows[0] ? map(rows[0]) : null;
}

export async function deleteSchedule(pool: pg.Pool, id: string, orgId: string): Promise<boolean> {
  const { rowCount } = await pool.query(
    `DELETE FROM schedules WHERE id = $1::bigint AND org_id = $2::bigint`,
    [id, orgId],
  );
  return (rowCount ?? 0) > 0;
}

/** All enabled schedules due now — for the system runner (across all orgs). */
export async function listDueSchedules(pool: pg.Pool, now: Date, limit = 50): Promise<DueSchedule[]> {
  const { rows } = await pool.query<Row & { dashboard_title: string }>(
    `SELECT ${COLS}, d.title AS dashboard_title
       FROM schedules s JOIN dashboards d ON d.id = s.dashboard_id
      WHERE s.enabled AND s.next_run_at IS NOT NULL AND s.next_run_at <= $1
      ORDER BY s.next_run_at
      LIMIT $2`,
    [now, limit],
  );
  return rows.map((r) => ({ ...map(r), dashboardTitle: r.dashboard_title }));
}

/** Record the outcome of a run and set the next fire time. */
export async function markScheduleRun(
  pool: pg.Pool,
  id: string,
  opts: { status: string; ranAt: Date; nextRunAt: Date | null },
): Promise<void> {
  await pool.query(
    `UPDATE schedules SET last_run_at = $2, last_status = $3, next_run_at = $4, updated_at = now()
      WHERE id = $1::bigint`,
    [id, opts.ranAt, opts.status, opts.nextRunAt],
  );
}
