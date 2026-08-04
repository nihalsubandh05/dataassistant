import type pg from 'pg';

/** Today's ask usage for an org (UTC day), from the audit log. */
export interface OrgUsageToday {
  questions: number;
  costUsd: number;
}

/**
 * Count of billable ask attempts (everything except quota-blocked) and total
 * estimated cost for the current UTC day. Reuses the audit_log — no extra
 * bookkeeping table.
 */
export async function getOrgUsageToday(pool: pg.Pool, orgId: string): Promise<OrgUsageToday> {
  const { rows } = await pool.query<{ questions: string; cost: string }>(
    `SELECT count(*) FILTER (WHERE decision <> 'blocked') AS questions,
            COALESCE(sum(cost_usd), 0)                    AS cost
       FROM audit_log
      WHERE org_id = $1::bigint AND created_at >= date_trunc('day', now())`,
    [orgId],
  );
  const r = rows[0];
  return { questions: Number(r?.questions ?? 0), costUsd: Number(r?.cost ?? 0) };
}

/** Per-org limit overrides. NULL fields mean "use the instance default". */
export interface OrgLimitOverrides {
  dailyQuestions: number | null;
  dailyCostUsd: number | null;
}

export async function getOrgLimitOverrides(pool: pg.Pool, orgId: string): Promise<OrgLimitOverrides> {
  const { rows } = await pool.query<{ daily_question_limit: number | null; daily_cost_limit_usd: number | null }>(
    `SELECT daily_question_limit, daily_cost_limit_usd FROM organizations WHERE id = $1::bigint`,
    [orgId],
  );
  const r = rows[0];
  return {
    dailyQuestions: r?.daily_question_limit ?? null,
    dailyCostUsd: r?.daily_cost_limit_usd ?? null,
  };
}

/** Set (or clear, with null) an org's daily limit overrides. */
export async function setOrgLimits(
  pool: pg.Pool,
  orgId: string,
  limits: OrgLimitOverrides,
): Promise<void> {
  await pool.query(
    `UPDATE organizations
        SET daily_question_limit = $2, daily_cost_limit_usd = $3
      WHERE id = $1::bigint`,
    [orgId, limits.dailyQuestions, limits.dailyCostUsd],
  );
}
