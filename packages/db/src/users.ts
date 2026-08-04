import type pg from 'pg';

/** Role a user holds within an organization. */
export type UserRole = 'owner' | 'admin' | 'member';

/** Full user row incl. password hash — for verification only, never sent out. */
export interface UserRow {
  id: string;
  email: string;
  name: string | null;
  role: UserRole;
  active: boolean;
  emailVerified: boolean;
  passwordHash: string;
}

/** Per-user attributes referenced by row-level security policies (e.g. region). */
export type UserAttributes = Record<string, string>;

/** Safe user projection returned to clients. */
export interface PublicUser {
  id: string;
  email: string;
  name: string | null;
  role: UserRole;
  active: boolean;
  attributes: UserAttributes;
  createdAt: string;
}

interface UserDbRow {
  id: string;
  email: string;
  name: string | null;
  role: string;
  active: boolean;
  email_verified: boolean;
  password_hash: string;
  attributes: UserAttributes | null;
  created_at: Date;
}

const asRole = (r: string): UserRole => (r === 'owner' ? 'owner' : r === 'admin' ? 'admin' : 'member');

function toRow(r: UserDbRow): UserRow {
  return {
    id: r.id,
    email: r.email,
    name: r.name,
    role: asRole(r.role),
    active: r.active,
    emailVerified: r.email_verified,
    passwordHash: r.password_hash,
  };
}

function toPublic(r: UserDbRow): PublicUser {
  return {
    id: r.id,
    email: r.email,
    name: r.name,
    role: asRole(r.role),
    active: r.active,
    attributes: r.attributes ?? {},
    createdAt: r.created_at.toISOString(),
  };
}

export async function createUser(
  pool: pg.Pool,
  input: {
    email: string;
    passwordHash: string;
    name?: string | null;
    role?: UserRole;
    emailVerified?: boolean;
  },
): Promise<PublicUser> {
  const { rows } = await pool.query<UserDbRow>(
    `INSERT INTO users (email, password_hash, name, role, email_verified)
     VALUES (lower($1), $2, $3, $4, $5)
     RETURNING id::text, email, name, role, active, email_verified, password_hash, attributes, created_at`,
    [input.email, input.passwordHash, input.name ?? null, input.role ?? 'member', input.emailVerified ?? true],
  );
  return toPublic(rows[0]!);
}

/** Mark a user's email verified (activates a self-serve signup). */
export async function markEmailVerified(pool: pg.Pool, userId: string): Promise<void> {
  await pool.query('UPDATE users SET email_verified = true WHERE id = $1::bigint', [userId]);
}

export async function getUserByEmail(pool: pg.Pool, email: string): Promise<UserRow | null> {
  const { rows } = await pool.query<UserDbRow>(
    `SELECT id::text, email, name, role, active, email_verified, password_hash, created_at
       FROM users WHERE lower(email) = lower($1)`,
    [email],
  );
  return rows[0] ? toRow(rows[0]) : null;
}

export async function getUserById(pool: pg.Pool, id: string): Promise<UserRow | null> {
  const { rows } = await pool.query<UserDbRow>(
    `SELECT id::text, email, name, role, active, email_verified, password_hash, created_at
       FROM users WHERE id = $1::bigint`,
    [id],
  );
  return rows[0] ? toRow(rows[0]) : null;
}

export async function listUsers(pool: pg.Pool): Promise<PublicUser[]> {
  const { rows } = await pool.query<UserDbRow>(
    `SELECT id::text, email, name, role, active, password_hash, attributes, created_at
       FROM users ORDER BY created_at`,
  );
  return rows.map(toPublic);
}

export async function countUsers(pool: pg.Pool): Promise<number> {
  const { rows } = await pool.query<{ count: number }>('SELECT count(*)::int AS count FROM users');
  return rows[0]?.count ?? 0;
}

/** A user's row-security attributes (e.g. {"region":"East"}). Empty if none. */
export async function getUserAttributes(pool: pg.Pool, userId: string): Promise<UserAttributes> {
  const { rows } = await pool.query<{ attributes: UserAttributes | null }>(
    'SELECT attributes FROM users WHERE id = $1::bigint',
    [userId],
  );
  return rows[0]?.attributes ?? {};
}

/** Replace a user's attributes (admin-managed). Values are coerced to strings. */
export async function setUserAttributes(
  pool: pg.Pool,
  userId: string,
  attributes: UserAttributes,
): Promise<UserAttributes> {
  const clean: UserAttributes = {};
  for (const [k, v] of Object.entries(attributes)) {
    const key = k.trim();
    if (key) clean[key] = String(v);
  }
  const { rows } = await pool.query<{ attributes: UserAttributes | null }>(
    'UPDATE users SET attributes = $2::jsonb WHERE id = $1::bigint RETURNING attributes',
    [userId, JSON.stringify(clean)],
  );
  return rows[0]?.attributes ?? {};
}
