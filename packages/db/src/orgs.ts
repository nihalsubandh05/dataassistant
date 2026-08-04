import type pg from 'pg';
import type { UserRole } from './users.js';

export interface Organization {
  id: string;
  name: string;
  slug: string | null;
  createdAt: string;
}

export interface Membership {
  orgId: string;
  orgName: string;
  role: UserRole;
}

export interface OrgMember {
  userId: string;
  email: string;
  name: string | null;
  role: UserRole;
  attributes: Record<string, string>;
  createdAt: string;
}

export interface Invitation {
  id: string;
  orgId: string;
  email: string;
  role: UserRole;
  token: string;
  status: string;
  expiresAt: string;
  createdAt: string;
}

const asRole = (r: string): UserRole => (r === 'admin' || r === 'owner' ? (r as UserRole) : 'member');

// ---------------------------------------------------------------------------
//  Organizations
// ---------------------------------------------------------------------------

export async function createOrganization(
  pool: pg.Pool,
  input: { name: string; slug?: string | null },
): Promise<Organization> {
  const { rows } = await pool.query<{ id: string; name: string; slug: string | null; created_at: Date }>(
    `INSERT INTO organizations (name, slug) VALUES ($1, $2)
     RETURNING id::text, name, slug, created_at`,
    [input.name, input.slug ?? null],
  );
  const r = rows[0]!;
  return { id: r.id, name: r.name, slug: r.slug, createdAt: r.created_at.toISOString() };
}

export async function getOrganization(pool: pg.Pool, id: string): Promise<Organization | null> {
  const { rows } = await pool.query<{ id: string; name: string; slug: string | null; created_at: Date }>(
    `SELECT id::text, name, slug, created_at FROM organizations WHERE id = $1::bigint`,
    [id],
  );
  const r = rows[0];
  return r ? { id: r.id, name: r.name, slug: r.slug, createdAt: r.created_at.toISOString() } : null;
}

// ---------------------------------------------------------------------------
//  Memberships
// ---------------------------------------------------------------------------

export async function addMember(
  pool: pg.Pool,
  input: { orgId: string; userId: string; role: UserRole },
): Promise<void> {
  await pool.query(
    `INSERT INTO org_members (org_id, user_id, role)
     VALUES ($1::bigint, $2::bigint, $3)
     ON CONFLICT (org_id, user_id) DO UPDATE SET role = EXCLUDED.role`,
    [input.orgId, input.userId, input.role],
  );
}

export async function getMembership(
  pool: pg.Pool,
  orgId: string,
  userId: string,
): Promise<{ role: UserRole } | null> {
  const { rows } = await pool.query<{ role: string }>(
    `SELECT role FROM org_members WHERE org_id = $1::bigint AND user_id = $2::bigint`,
    [orgId, userId],
  );
  return rows[0] ? { role: asRole(rows[0].role) } : null;
}

/** All orgs a user belongs to (for login / org switching). */
export async function listMembershipsForUser(pool: pg.Pool, userId: string): Promise<Membership[]> {
  const { rows } = await pool.query<{ org_id: string; org_name: string; role: string }>(
    `SELECT o.id::text AS org_id, o.name AS org_name, m.role
       FROM org_members m JOIN organizations o ON o.id = m.org_id
      WHERE m.user_id = $1::bigint
      ORDER BY m.created_at`,
    [userId],
  );
  return rows.map((r) => ({ orgId: r.org_id, orgName: r.org_name, role: asRole(r.role) }));
}

/** Change a member's role within an org. Returns the new role, or null if the
 *  user isn't a member of that org. */
export async function updateMemberRole(
  pool: pg.Pool,
  orgId: string,
  userId: string,
  role: UserRole,
): Promise<{ role: UserRole } | null> {
  const { rows } = await pool.query<{ role: string }>(
    `UPDATE org_members SET role = $3
      WHERE org_id = $1::bigint AND user_id = $2::bigint
      RETURNING role`,
    [orgId, userId, role],
  );
  return rows[0] ? { role: asRole(rows[0].role) } : null;
}

/** Remove a member from an org. Returns true if a membership was deleted. */
export async function removeMember(pool: pg.Pool, orgId: string, userId: string): Promise<boolean> {
  const { rowCount } = await pool.query(
    `DELETE FROM org_members WHERE org_id = $1::bigint AND user_id = $2::bigint`,
    [orgId, userId],
  );
  return (rowCount ?? 0) > 0;
}

/** How many owners the org has — used to protect against removing the last one. */
export async function countOwners(pool: pg.Pool, orgId: string): Promise<number> {
  const { rows } = await pool.query<{ count: number }>(
    `SELECT count(*)::int AS count FROM org_members WHERE org_id = $1::bigint AND role = 'owner'`,
    [orgId],
  );
  return rows[0]?.count ?? 0;
}

/** Members of an org (for the Members admin screen). */
export async function listMembers(pool: pg.Pool, orgId: string): Promise<OrgMember[]> {
  const { rows } = await pool.query<{
    user_id: string;
    email: string;
    name: string | null;
    role: string;
    attributes: Record<string, string> | null;
    created_at: Date;
  }>(
    `SELECT u.id::text AS user_id, u.email, u.name, m.role, u.attributes, m.created_at
       FROM org_members m JOIN users u ON u.id = m.user_id
      WHERE m.org_id = $1::bigint
      ORDER BY m.created_at`,
    [orgId],
  );
  return rows.map((r) => ({
    userId: r.user_id,
    email: r.email,
    name: r.name,
    role: asRole(r.role),
    attributes: r.attributes ?? {},
    createdAt: r.created_at.toISOString(),
  }));
}

// ---------------------------------------------------------------------------
//  Invitations
// ---------------------------------------------------------------------------

interface InvitationDbRow {
  id: string;
  org_id: string;
  email: string;
  role: string;
  token: string;
  status: string;
  expires_at: Date;
  created_at: Date;
}
function mapInvite(r: InvitationDbRow): Invitation {
  return {
    id: r.id,
    orgId: r.org_id,
    email: r.email,
    role: asRole(r.role),
    token: r.token,
    status: r.status,
    expiresAt: r.expires_at.toISOString(),
    createdAt: r.created_at.toISOString(),
  };
}

export async function createInvitation(
  pool: pg.Pool,
  input: { orgId: string; email: string; role: UserRole; token: string; invitedBy: string; expiresAt: Date },
): Promise<Invitation> {
  const { rows } = await pool.query<InvitationDbRow>(
    `INSERT INTO invitations (org_id, email, role, token, invited_by, expires_at)
     VALUES ($1::bigint, lower($2), $3, $4, $5::bigint, $6)
     ON CONFLICT (org_id, email) DO UPDATE
       SET role = EXCLUDED.role, token = EXCLUDED.token, invited_by = EXCLUDED.invited_by,
           expires_at = EXCLUDED.expires_at, status = 'pending', created_at = now()
     RETURNING id::text, org_id::text, email, role, token, status, expires_at, created_at`,
    [input.orgId, input.email, input.role, input.token, input.invitedBy, input.expiresAt],
  );
  return mapInvite(rows[0]!);
}

export async function getInvitationByToken(pool: pg.Pool, token: string): Promise<Invitation | null> {
  const { rows } = await pool.query<InvitationDbRow>(
    `SELECT id::text, org_id::text, email, role, token, status, expires_at, created_at
       FROM invitations WHERE token = $1`,
    [token],
  );
  return rows[0] ? mapInvite(rows[0]) : null;
}

export async function markInvitationAccepted(pool: pg.Pool, id: string): Promise<void> {
  await pool.query(`UPDATE invitations SET status = 'accepted' WHERE id = $1::bigint`, [id]);
}

export async function listPendingInvitations(pool: pg.Pool, orgId: string): Promise<Invitation[]> {
  const { rows } = await pool.query<InvitationDbRow>(
    `SELECT id::text, org_id::text, email, role, token, status, expires_at, created_at
       FROM invitations WHERE org_id = $1::bigint AND status = 'pending' ORDER BY created_at`,
    [orgId],
  );
  return rows.map(mapInvite);
}
