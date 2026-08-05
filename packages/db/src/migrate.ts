import type pg from 'pg';

/**
 * Minimal forward-only migration runner for the app database. Each migration
 * runs once (tracked in `_migrations`) inside a transaction. Deliberately small —
 * no migration framework, but reproducible and version-controlled.
 *
 * The embedding dimension is injected into the vector column DDL so it always
 * matches the configured embedding model. Changing the model/dimension requires
 * recreating the appdb (documented in the README: `npm run infra:reset`).
 */
export async function runMigrations(
  pool: pg.Pool,
  opts: { embeddingDimensions: number },
): Promise<string[]> {
  const dim = opts.embeddingDimensions;
  const migrations: Array<{ id: string; sql: string }> = [
    {
      id: '001_data_sources',
      sql: `
        CREATE TABLE IF NOT EXISTS data_sources (
          id              TEXT PRIMARY KEY,
          name            TEXT NOT NULL,
          dialect         TEXT NOT NULL DEFAULT 'postgres',
          connection_url  TEXT NOT NULL,
          last_indexed_at TIMESTAMPTZ,
          created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
        );`,
    },
    {
      // Multi-engine support: engine backing the source + display currency.
      id: '004_source_engine_currency',
      sql: `
        ALTER TABLE data_sources ADD COLUMN IF NOT EXISTS engine   TEXT NOT NULL DEFAULT 'postgres';
        ALTER TABLE data_sources ADD COLUMN IF NOT EXISTS currency TEXT NOT NULL DEFAULT '$';`,
    },
    {
      // One-line domain description per source, generated at index time and
      // used by the LLM router to pick the right source for a question.
      id: '005_source_description',
      sql: `ALTER TABLE data_sources ADD COLUMN IF NOT EXISTS description TEXT;`,
    },
    {
      // Auth: users provisioned by an admin (email + password login, roles).
      id: '006_users',
      sql: `
        CREATE TABLE IF NOT EXISTS users (
          id            BIGSERIAL PRIMARY KEY,
          email         TEXT NOT NULL UNIQUE,
          password_hash TEXT NOT NULL,
          name          TEXT,
          role          TEXT NOT NULL DEFAULT 'user',
          active        BOOLEAN NOT NULL DEFAULT TRUE,
          created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
        );
        CREATE INDEX IF NOT EXISTS idx_users_email ON users(lower(email));`,
    },
    {
      id: '002_schema_chunks',
      sql: `
        CREATE TABLE IF NOT EXISTS schema_chunks (
          id          BIGSERIAL PRIMARY KEY,
          source_id   TEXT NOT NULL REFERENCES data_sources(id) ON DELETE CASCADE,
          table_name  TEXT NOT NULL,
          content     TEXT NOT NULL,
          metadata    JSONB NOT NULL,
          embedding   vector(${dim}) NOT NULL,
          created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
          UNIQUE (source_id, table_name)
        );
        CREATE INDEX IF NOT EXISTS idx_schema_chunks_source ON schema_chunks(source_id);
        CREATE INDEX IF NOT EXISTS idx_schema_chunks_embedding
          ON schema_chunks USING hnsw (embedding vector_cosine_ops);`,
    },
    {
      id: '003_query_cache',
      sql: `
        CREATE TABLE IF NOT EXISTS query_cache (
          id            BIGSERIAL PRIMARY KEY,
          source_id     TEXT NOT NULL,
          question_hash TEXT NOT NULL,
          question      TEXT NOT NULL,
          result        JSONB NOT NULL,
          created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
          UNIQUE (source_id, question_hash)
        );
        CREATE INDEX IF NOT EXISTS idx_query_cache_lookup
          ON query_cache(source_id, question_hash);`,
    },
    {
      // Multi-tenancy: organizations are the tenant boundary.
      id: '007_organizations',
      sql: `
        CREATE TABLE IF NOT EXISTS organizations (
          id         BIGSERIAL PRIMARY KEY,
          name       TEXT NOT NULL,
          slug       TEXT UNIQUE,
          created_at TIMESTAMPTZ NOT NULL DEFAULT now()
        );`,
    },
    {
      // Membership carries the role (owner | admin | member) per organization.
      id: '008_org_members',
      sql: `
        CREATE TABLE IF NOT EXISTS org_members (
          id         BIGSERIAL PRIMARY KEY,
          org_id     BIGINT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
          user_id    BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          role       TEXT NOT NULL DEFAULT 'member',
          created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
          UNIQUE (org_id, user_id)
        );
        CREATE INDEX IF NOT EXISTS idx_org_members_user ON org_members(user_id);`,
    },
    {
      // Pending invitations (email-based). Accepted -> a user + membership.
      id: '009_invitations',
      sql: `
        CREATE TABLE IF NOT EXISTS invitations (
          id         BIGSERIAL PRIMARY KEY,
          org_id     BIGINT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
          email      TEXT NOT NULL,
          role       TEXT NOT NULL DEFAULT 'member',
          token      TEXT NOT NULL UNIQUE,
          invited_by BIGINT REFERENCES users(id) ON DELETE SET NULL,
          status     TEXT NOT NULL DEFAULT 'pending',
          expires_at TIMESTAMPTZ NOT NULL,
          created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
          UNIQUE (org_id, email)
        );`,
    },
    {
      // Data sources belong to an organization (tenant isolation).
      id: '010_data_sources_org',
      sql: `ALTER TABLE data_sources ADD COLUMN IF NOT EXISTS org_id BIGINT REFERENCES organizations(id);`,
    },
    {
      // Backfill: put any pre-existing users + sources into a Default org so the
      // single-tenant install keeps working after the multi-tenant upgrade.
      id: '011_backfill_default_org',
      sql: `
        INSERT INTO organizations (name, slug)
          SELECT 'Default', 'default'
          WHERE NOT EXISTS (SELECT 1 FROM organizations);
        UPDATE data_sources
          SET org_id = (SELECT id FROM organizations ORDER BY id LIMIT 1)
          WHERE org_id IS NULL;
        INSERT INTO org_members (org_id, user_id, role)
          SELECT (SELECT id FROM organizations ORDER BY id LIMIT 1), u.id,
                 CASE WHEN u.role = 'admin' THEN 'owner' ELSE 'member' END
          FROM users u
          WHERE NOT EXISTS (SELECT 1 FROM org_members m WHERE m.user_id = u.id);`,
    },
    {
      // Admin-authored notes about a source (extra context for routing + SQL
      // generation). Distinct from the auto-generated `description`.
      id: '012_data_sources_instructions',
      sql: `ALTER TABLE data_sources ADD COLUMN IF NOT EXISTS instructions TEXT;`,
    },
    {
      // Persistent chat history: conversations + their messages, per user+org.
      id: '013_conversations',
      sql: `
        CREATE TABLE IF NOT EXISTS conversations (
          id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          org_id     BIGINT REFERENCES organizations(id) ON DELETE CASCADE,
          user_id    BIGINT REFERENCES users(id) ON DELETE CASCADE,
          title      TEXT NOT NULL DEFAULT 'New chat',
          created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
          updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
        );
        CREATE INDEX IF NOT EXISTS conversations_owner_idx
          ON conversations (org_id, user_id, updated_at DESC);

        CREATE TABLE IF NOT EXISTS conversation_messages (
          id              BIGSERIAL PRIMARY KEY,
          conversation_id UUID NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
          question        TEXT NOT NULL,
          result          JSONB,
          created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
        );
        CREATE INDEX IF NOT EXISTS conversation_messages_conv_idx
          ON conversation_messages (conversation_id, id);`,
    },
    {
      // Append-only audit log: every question, the query it produced, and the
      // decision (answered / blocked / error). The governance/trust artifact.
      // user_email is denormalized so the record survives user deletion.
      id: '014_audit_log',
      sql: `
        CREATE TABLE IF NOT EXISTS audit_log (
          id              BIGSERIAL PRIMARY KEY,
          org_id          BIGINT REFERENCES organizations(id) ON DELETE CASCADE,
          user_id         BIGINT REFERENCES users(id) ON DELETE SET NULL,
          user_email      TEXT,
          conversation_id UUID,
          source_id       TEXT,
          source_name     TEXT,
          engine          TEXT,
          question        TEXT NOT NULL,
          generated_query TEXT,
          decision        TEXT NOT NULL,
          detail          TEXT,
          row_count       INTEGER,
          cost_usd        DOUBLE PRECISION,
          latency_ms      INTEGER,
          created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
        );
        CREATE INDEX IF NOT EXISTS audit_log_org_idx ON audit_log (org_id, created_at DESC);`,
    },
    {
      // Governed access scope per source: which tables/columns non-admin members
      // may query. Enforced at the SQL-validation layer, before execution.
      id: '015_data_sources_access_scope',
      sql: `ALTER TABLE data_sources ADD COLUMN IF NOT EXISTS access_scope JSONB;`,
    },
    {
      // Accuracy tests: an admin-confirmed question + its correct result, re-run
      // to catch regressions. The eval set grows from real usage ("mark correct").
      id: '016_eval_cases',
      sql: `
        CREATE TABLE IF NOT EXISTS eval_cases (
          id               BIGSERIAL PRIMARY KEY,
          org_id           BIGINT REFERENCES organizations(id) ON DELETE CASCADE,
          source_id        TEXT,
          source_name      TEXT,
          question         TEXT NOT NULL,
          expected         JSONB NOT NULL,
          last_status      TEXT NOT NULL DEFAULT 'pending',
          last_note        TEXT,
          last_run_at      TIMESTAMPTZ,
          created_by_email TEXT,
          created_at       TIMESTAMPTZ NOT NULL DEFAULT now()
        );
        CREATE INDEX IF NOT EXISTS eval_cases_org_idx ON eval_cases (org_id, created_at DESC);`,
    },
    {
      // Document Q&A: passages extracted from an uploaded document (PDF/text),
      // each embedded so a question can retrieve the relevant text. This is the
      // unstructured counterpart to schema_chunks — answered by retrieval over
      // the text, never a generated query.
      id: '017_document_chunks',
      sql: `
        CREATE TABLE IF NOT EXISTS document_chunks (
          id          BIGSERIAL PRIMARY KEY,
          source_id   TEXT NOT NULL REFERENCES data_sources(id) ON DELETE CASCADE,
          ordinal     INT NOT NULL,
          content     TEXT NOT NULL,
          page        INT,
          embedding   vector(${dim}) NOT NULL,
          created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
          UNIQUE (source_id, ordinal)
        );
        CREATE INDEX IF NOT EXISTS idx_document_chunks_source ON document_chunks(source_id);
        CREATE INDEX IF NOT EXISTS idx_document_chunks_embedding
          ON document_chunks USING hnsw (embedding vector_cosine_ops);`,
    },
    {
      // Semantic layer: admin-defined metric definitions per source. Injected
      // into query generation as authoritative definitions so the same concept
      // ("revenue") is computed the same way every time — consistent, explainable.
      id: '018_metrics',
      sql: `
        CREATE TABLE IF NOT EXISTS metrics (
          id               BIGSERIAL PRIMARY KEY,
          source_id        TEXT NOT NULL REFERENCES data_sources(id) ON DELETE CASCADE,
          name             TEXT NOT NULL,
          description      TEXT,
          definition       TEXT NOT NULL,
          created_by_email TEXT,
          created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
          UNIQUE (source_id, name)
        );
        CREATE INDEX IF NOT EXISTS idx_metrics_source ON metrics(source_id);`,
    },
    {
      // Dashboards: a saved grid of tiles, each an at-a-glance answer that
      // refreshes itself. A tile is a saved mini-conversation — it keeps its
      // frozen query (re-run cheaply to refresh) plus a chat thread to refine it
      // ("remove that column", "make it a bar chart"). Visibility is per-owner or
      // shared org-wide; every refresh still runs under the viewer's own scope.
      id: '019_dashboards',
      sql: `
        CREATE TABLE IF NOT EXISTS dashboards (
          id            BIGSERIAL PRIMARY KEY,
          org_id        BIGINT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
          owner_user_id BIGINT REFERENCES users(id) ON DELETE SET NULL,
          owner_email   TEXT,
          title         TEXT NOT NULL DEFAULT 'Untitled dashboard',
          visibility    TEXT NOT NULL DEFAULT 'private' CHECK (visibility IN ('private','org')),
          position      INT NOT NULL DEFAULT 0,
          created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
          updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
        );
        CREATE INDEX IF NOT EXISTS idx_dashboards_org ON dashboards (org_id, visibility);

        CREATE TABLE IF NOT EXISTS dashboard_tiles (
          id            BIGSERIAL PRIMARY KEY,
          dashboard_id  BIGINT NOT NULL REFERENCES dashboards(id) ON DELETE CASCADE,
          title         TEXT NOT NULL DEFAULT 'Untitled',
          question      TEXT NOT NULL,
          source_id     TEXT NOT NULL REFERENCES data_sources(id) ON DELETE CASCADE,
          engine        TEXT NOT NULL,
          query         TEXT NOT NULL,
          presentation  TEXT NOT NULL DEFAULT 'table',
          vega_spec     TEXT,
          columns       JSONB,
          position      INT NOT NULL DEFAULT 0,
          width         TEXT NOT NULL DEFAULT 'md' CHECK (width IN ('sm','md','lg','xl')),
          created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
          updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
        );
        CREATE INDEX IF NOT EXISTS idx_tiles_dashboard ON dashboard_tiles (dashboard_id, position);

        CREATE TABLE IF NOT EXISTS dashboard_tile_messages (
          id         BIGSERIAL PRIMARY KEY,
          tile_id    BIGINT NOT NULL REFERENCES dashboard_tiles(id) ON DELETE CASCADE,
          role       TEXT NOT NULL CHECK (role IN ('user','assistant')),
          content    TEXT NOT NULL,
          created_at TIMESTAMPTZ NOT NULL DEFAULT now()
        );
        CREATE INDEX IF NOT EXISTS idx_tile_messages_tile ON dashboard_tile_messages (tile_id, id);`,
    },
    {
      // Per-source visibility: who can even SEE a source. 'everyone' (default) or
      // 'admins' (hidden from non-admin members in listing, routing, and tiles).
      // A governance dial above the existing table/column access scope.
      id: '020_source_visibility',
      sql: `ALTER TABLE data_sources ADD COLUMN IF NOT EXISTS visibility TEXT NOT NULL DEFAULT 'everyone';`,
    },
    {
      // Row-level security: per-user attributes (e.g. {"region":"East"}) that a
      // source's row policy references to filter which rows a member can see.
      id: '021_user_attributes',
      sql: `ALTER TABLE users ADD COLUMN IF NOT EXISTS attributes JSONB NOT NULL DEFAULT '{}'::jsonb;`,
    },
    {
      // Per-org SSO: each customer configures their own OIDC identity provider
      // (Okta / Azure AD / Google Workspace / any OIDC). Email/password stays the
      // default; SSO is opt-in per org. `domain` routes a work email to its org's
      // IdP at login. The client secret is stored server-side, never returned.
      id: '022_org_sso',
      sql: `
        CREATE TABLE IF NOT EXISTS org_sso (
          org_id        BIGINT PRIMARY KEY REFERENCES organizations(id) ON DELETE CASCADE,
          enabled       BOOLEAN NOT NULL DEFAULT false,
          enforced      BOOLEAN NOT NULL DEFAULT false,
          domain        TEXT,
          issuer        TEXT,
          client_id     TEXT,
          client_secret TEXT,
          default_role  TEXT NOT NULL DEFAULT 'member',
          created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
          updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
        );
        CREATE UNIQUE INDEX IF NOT EXISTS idx_org_sso_domain
          ON org_sso (lower(domain)) WHERE domain IS NOT NULL AND enabled;`,
    },
    {
      // Bring-your-own LLM: a per-org chat model override (any OpenAI-compatible
      // endpoint — vLLM, Ollama, LiteLLM, Azure, a private model). Embeddings stay
      // instance-level because the pgvector column dimension is fixed at migrate
      // time. Unset/disabled → the org uses the instance default model.
      id: '023_org_llm',
      sql: `
        CREATE TABLE IF NOT EXISTS org_llm (
          org_id     BIGINT PRIMARY KEY REFERENCES organizations(id) ON DELETE CASCADE,
          enabled    BOOLEAN NOT NULL DEFAULT false,
          base_url   TEXT,
          api_key    TEXT,
          chat_model TEXT,
          created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
          updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
        );`,
    },
    {
      // Email verification for self-serve signup. Defaults TRUE so all existing,
      // invited, SSO, and admin-seeded users are already considered verified —
      // only the public signup path creates unverified users, gated at login.
      id: '024_email_verified',
      sql: `ALTER TABLE users ADD COLUMN IF NOT EXISTS email_verified BOOLEAN NOT NULL DEFAULT true;`,
    },
    {
      // Per-org daily caps on the expensive (LLM) ask path — a cost backstop above
      // the per-IP rate limit. NULL = use the instance default from config; a value
      // overrides it for this org (0 = unlimited).
      id: '025_org_usage_limits',
      sql: `
        ALTER TABLE organizations ADD COLUMN IF NOT EXISTS daily_question_limit  INTEGER;
        ALTER TABLE organizations ADD COLUMN IF NOT EXISTS daily_cost_limit_usd  DOUBLE PRECISION;`,
    },
    {
      // Proactive engine: a schedule delivers a dashboard as an email digest on a
      // cadence. `next_run_at` is precomputed (tz-aware) so the runner can find due
      // rows with a cheap indexed query. The friendly cadence (frequency/hour/…) is
      // stored so the UI can render it; the cron is derived from it when scheduling.
      id: '026_schedules',
      sql: `
        CREATE TABLE IF NOT EXISTS schedules (
          id            BIGSERIAL PRIMARY KEY,
          org_id        BIGINT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
          owner_user_id BIGINT REFERENCES users(id) ON DELETE CASCADE,
          owner_email   TEXT,
          name          TEXT NOT NULL DEFAULT 'Scheduled report',
          dashboard_id  BIGINT NOT NULL REFERENCES dashboards(id) ON DELETE CASCADE,
          frequency     TEXT NOT NULL DEFAULT 'daily' CHECK (frequency IN ('daily','weekdays','weekly')),
          hour          INT NOT NULL DEFAULT 8  CHECK (hour   BETWEEN 0 AND 23),
          minute        INT NOT NULL DEFAULT 0  CHECK (minute BETWEEN 0 AND 59),
          weekday       INT CHECK (weekday BETWEEN 0 AND 6),
          timezone      TEXT NOT NULL DEFAULT 'UTC',
          recipients    JSONB NOT NULL DEFAULT '[]'::jsonb,
          enabled       BOOLEAN NOT NULL DEFAULT true,
          last_run_at   TIMESTAMPTZ,
          last_status   TEXT,
          next_run_at   TIMESTAMPTZ,
          created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
          updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
        );
        CREATE INDEX IF NOT EXISTS schedules_org_idx ON schedules (org_id);
        CREATE INDEX IF NOT EXISTS schedules_due_idx ON schedules (next_run_at) WHERE enabled;`,
    },
    {
      // Currency should never be ASSUMED. It was defaulting to '$', which forced a
      // (usually wrong) symbol onto every source's answers. Default to empty so an
      // unset source carries no currency, and reset the sources that only have '$'
      // because of the old default. An explicitly-set currency (e.g. '₹', '€') is
      // left untouched.
      id: '027_currency_no_default',
      sql: `
        ALTER TABLE data_sources ALTER COLUMN currency SET DEFAULT '';
        UPDATE data_sources SET currency = '' WHERE currency = '$';`,
    },
  ];

  const client = await pool.connect();
  const applied: string[] = [];
  try {
    // pgvector must exist before any migration that declares a `vector` column.
    // Doing it here (idempotent) makes the schema self-contained — a self-hosted
    // stack needs no init seed file. On a managed Postgres the
    // app role must be allowed to create it, or run `CREATE EXTENSION vector` once.
    await client.query('CREATE EXTENSION IF NOT EXISTS vector');

    await client.query(`
      CREATE TABLE IF NOT EXISTS _migrations (
        id         TEXT PRIMARY KEY,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
      );`);

    for (const migration of migrations) {
      const { rowCount } = await client.query('SELECT 1 FROM _migrations WHERE id = $1', [
        migration.id,
      ]);
      if (rowCount && rowCount > 0) continue;

      await client.query('BEGIN');
      try {
        await client.query(migration.sql);
        await client.query('INSERT INTO _migrations (id) VALUES ($1)', [migration.id]);
        await client.query('COMMIT');
        applied.push(migration.id);
      } catch (err) {
        await client.query('ROLLBACK');
        throw err;
      }
    }
  } finally {
    client.release();
  }
  return applied;
}
