import type pg from 'pg';
import type { UserRole } from './users.js';

/**
 * A per-org SSO (OIDC) configuration. Each customer org points at its own
 * identity provider; `domain` routes a work email to this org at login. The
 * client secret lives here server-side and is never returned to clients.
 */
export interface OrgSsoRow {
  orgId: string;
  enabled: boolean;
  enforced: boolean;
  domain: string | null;
  issuer: string | null;
  clientId: string | null;
  clientSecret: string | null;
  defaultRole: UserRole;
  createdAt: string;
  updatedAt: string;
}

interface OrgSsoDbRow {
  org_id: string;
  enabled: boolean;
  enforced: boolean;
  domain: string | null;
  issuer: string | null;
  client_id: string | null;
  client_secret: string | null;
  default_role: string;
  created_at: Date;
  updated_at: Date;
}

const asRole = (r: string): UserRole => (r === 'owner' ? 'owner' : r === 'admin' ? 'admin' : 'member');

function map(r: OrgSsoDbRow): OrgSsoRow {
  return {
    orgId: r.org_id,
    enabled: r.enabled,
    enforced: r.enforced,
    domain: r.domain,
    issuer: r.issuer,
    clientId: r.client_id,
    clientSecret: r.client_secret,
    defaultRole: asRole(r.default_role),
    createdAt: r.created_at.toISOString(),
    updatedAt: r.updated_at.toISOString(),
  };
}

const COLS =
  'org_id::text, enabled, enforced, domain, issuer, client_id, client_secret, default_role, created_at, updated_at';

export async function getOrgSso(pool: pg.Pool, orgId: string): Promise<OrgSsoRow | null> {
  const { rows } = await pool.query<OrgSsoDbRow>(`SELECT ${COLS} FROM org_sso WHERE org_id = $1::bigint`, [orgId]);
  return rows[0] ? map(rows[0]) : null;
}

/** Find the enabled SSO config that owns an email domain — the login router. */
export async function getOrgSsoByDomain(pool: pg.Pool, domain: string): Promise<OrgSsoRow | null> {
  const { rows } = await pool.query<OrgSsoDbRow>(
    `SELECT ${COLS} FROM org_sso WHERE enabled AND lower(domain) = lower($1)`,
    [domain],
  );
  return rows[0] ? map(rows[0]) : null;
}

/**
 * Create or update an org's SSO config. Only provided fields change. Passing
 * clientSecret === undefined keeps the stored secret (so the UI never has to
 * echo it back); passing null or '' clears it.
 */
export async function upsertOrgSso(
  pool: pg.Pool,
  orgId: string,
  fields: {
    enabled?: boolean;
    enforced?: boolean;
    domain?: string | null;
    issuer?: string | null;
    clientId?: string | null;
    clientSecret?: string | null;
    defaultRole?: UserRole;
  },
): Promise<OrgSsoRow> {
  const cols: string[] = ['org_id'];
  const vals: unknown[] = [orgId];
  const set = (col: string, val: unknown) => {
    cols.push(col);
    vals.push(val);
  };
  if (fields.enabled !== undefined) set('enabled', fields.enabled);
  if (fields.enforced !== undefined) set('enforced', fields.enforced);
  if (fields.domain !== undefined) set('domain', fields.domain);
  if (fields.issuer !== undefined) set('issuer', fields.issuer);
  if (fields.clientId !== undefined) set('client_id', fields.clientId);
  if (fields.clientSecret !== undefined) set('client_secret', fields.clientSecret);
  if (fields.defaultRole !== undefined) set('default_role', fields.defaultRole);

  const placeholders = vals.map((_, i) => (i === 0 ? '$1::bigint' : `$${i + 1}`));
  // ON CONFLICT: update exactly the columns provided (never the untouched secret).
  const updates = cols.slice(1).map((c) => `${c} = EXCLUDED.${c}`);
  updates.push('updated_at = now()');
  const { rows } = await pool.query<OrgSsoDbRow>(
    `INSERT INTO org_sso (${cols.join(', ')}) VALUES (${placeholders.join(', ')})
     ON CONFLICT (org_id) DO UPDATE SET ${updates.join(', ')}
     RETURNING ${COLS}`,
    vals,
  );
  return map(rows[0]!);
}

export async function deleteOrgSso(pool: pg.Pool, orgId: string): Promise<void> {
  await pool.query('DELETE FROM org_sso WHERE org_id = $1::bigint', [orgId]);
}
