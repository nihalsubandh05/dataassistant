import type pg from 'pg';

/** How a question was resolved — the audit decision. */
export type AuditDecision = 'answered' | 'chat' | 'blocked' | 'error';

export interface AuditInput {
  orgId: string;
  userId: string | null;
  userEmail: string | null;
  conversationId?: string | null;
  sourceId?: string | null;
  sourceName?: string | null;
  engine?: string | null;
  question: string;
  generatedQuery?: string | null;
  decision: AuditDecision;
  detail?: string | null;
  rowCount?: number | null;
  costUsd?: number | null;
  latencyMs?: number | null;
}

export interface AuditEntry {
  id: string;
  createdAt: string;
  userEmail: string | null;
  question: string;
  sourceName: string | null;
  engine: string | null;
  generatedQuery: string | null;
  decision: AuditDecision;
  detail: string | null;
  rowCount: number | null;
  costUsd: number | null;
  latencyMs: number | null;
}

/** Append an immutable audit record. Best-effort — callers must not fail on error. */
export async function appendAudit(pool: pg.Pool, a: AuditInput): Promise<void> {
  await pool.query(
    `INSERT INTO audit_log
       (org_id, user_id, user_email, conversation_id, source_id, source_name, engine,
        question, generated_query, decision, detail, row_count, cost_usd, latency_ms)
     VALUES ($1::bigint, $2::bigint, $3, $4::uuid, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)`,
    [
      a.orgId,
      a.userId,
      a.userEmail,
      a.conversationId ?? null,
      a.sourceId ?? null,
      a.sourceName ?? null,
      a.engine ?? null,
      a.question,
      a.generatedQuery ?? null,
      a.decision,
      a.detail ?? null,
      a.rowCount ?? null,
      a.costUsd ?? null,
      a.latencyMs ?? null,
    ],
  );
}

interface AuditRow {
  id: string;
  created_at: unknown;
  user_email: string | null;
  question: string;
  source_name: string | null;
  engine: string | null;
  generated_query: string | null;
  decision: string;
  detail: string | null;
  row_count: number | null;
  cost_usd: number | null;
  latency_ms: number | null;
}

/** Recent audit entries for an org, newest first. */
/** Aggregate usage over a recent window for the admin analytics view. */
export interface UsageStats {
  days: number;
  totals: {
    total: number;
    answered: number;
    blocked: number;
    errored: number;
    chat: number;
    costUsd: number;
    avgLatencyMs: number;
  };
  byUser: Array<{ userEmail: string | null; count: number; costUsd: number }>;
  bySource: Array<{ sourceName: string; count: number }>;
  byDay: Array<{ day: string; count: number }>;
}

export async function auditStats(pool: pg.Pool, orgId: string, days = 30): Promise<UsageStats> {
  const window = `now() - ($2 || ' days')::interval`;
  const [totals, byUser, bySource, byDay] = await Promise.all([
    pool.query<{ total: string; answered: string; blocked: string; errored: string; chat: string; cost: string; avg_latency: string }>(
      `SELECT count(*) total,
              count(*) FILTER (WHERE decision = 'answered') answered,
              count(*) FILTER (WHERE decision = 'blocked')  blocked,
              count(*) FILTER (WHERE decision = 'error')    errored,
              count(*) FILTER (WHERE decision = 'chat')     chat,
              COALESCE(sum(cost_usd), 0) cost,
              COALESCE(avg(latency_ms), 0) avg_latency
         FROM audit_log WHERE org_id = $1::bigint AND created_at >= ${window}`,
      [orgId, days],
    ),
    pool.query<{ user_email: string | null; n: string; cost: string }>(
      `SELECT user_email, count(*) n, COALESCE(sum(cost_usd), 0) cost
         FROM audit_log WHERE org_id = $1::bigint AND created_at >= ${window}
        GROUP BY user_email ORDER BY n DESC LIMIT 10`,
      [orgId, days],
    ),
    pool.query<{ source_name: string; n: string }>(
      `SELECT source_name, count(*) n
         FROM audit_log WHERE org_id = $1::bigint AND created_at >= ${window} AND source_name IS NOT NULL
        GROUP BY source_name ORDER BY n DESC LIMIT 10`,
      [orgId, days],
    ),
    pool.query<{ bucket: string; n: string }>(
      `SELECT to_char(date_trunc('day', created_at), 'YYYY-MM-DD') AS bucket, count(*) AS n
         FROM audit_log WHERE org_id = $1::bigint AND created_at >= ${window}
        GROUP BY bucket ORDER BY bucket`,
      [orgId, days],
    ),
  ]);
  const t = totals.rows[0]!;
  return {
    days,
    totals: {
      total: Number(t.total),
      answered: Number(t.answered),
      blocked: Number(t.blocked),
      errored: Number(t.errored),
      chat: Number(t.chat),
      costUsd: Number(t.cost),
      avgLatencyMs: Math.round(Number(t.avg_latency)),
    },
    byUser: byUser.rows.map((r) => ({ userEmail: r.user_email, count: Number(r.n), costUsd: Number(r.cost) })),
    bySource: bySource.rows.map((r) => ({ sourceName: r.source_name, count: Number(r.n) })),
    byDay: byDay.rows.map((r) => ({ day: r.bucket, count: Number(r.n) })),
  };
}

export async function listAudit(pool: pg.Pool, orgId: string, limit = 200): Promise<AuditEntry[]> {
  const { rows } = await pool.query<AuditRow>(
    `SELECT id::text, created_at, user_email, question, source_name, engine, generated_query,
            decision, detail, row_count, cost_usd, latency_ms
       FROM audit_log
      WHERE org_id = $1::bigint
      ORDER BY id DESC
      LIMIT $2`,
    [orgId, limit],
  );
  return rows.map((r) => ({
    id: r.id,
    createdAt: r.created_at instanceof Date ? r.created_at.toISOString() : new Date(String(r.created_at)).toISOString(),
    userEmail: r.user_email,
    question: r.question,
    sourceName: r.source_name,
    engine: r.engine,
    generatedQuery: r.generated_query,
    decision: r.decision as AuditDecision,
    detail: r.detail,
    rowCount: r.row_count,
    costUsd: r.cost_usd,
    latencyMs: r.latency_ms,
  }));
}
