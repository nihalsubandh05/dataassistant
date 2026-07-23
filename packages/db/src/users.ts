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
  passwordHash: string;
}

/** Safe user projection returned to clients. */
export interface PublicUser {
  id: string;
  email: string;
  name: string | null;
  role: UserRole;
  active: boolean;
  createdAt: string;
}

interface UserDbRow {
  id: string;
  email: string;
  name: string | null;
  role: string;
  active: boolean;
  password_hash: string;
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
    createdAt: r.created_at.toISOString(),
  };
}

export async function createUser(
  pool: pg.Pool,
  input: { email: string; passwordHash: string; name?: string | null; role?: UserRole },
): Promise<PublicUser> {
  const { rows } = await pool.query<UserDbRow>(
    `INSERT INTO users (email, password_hash, name, role)
     VALUES (lower($1), $2, $3, $4)
     RETURNING id::text, email, name, role, active, password_hash, created_at`,
    [input.email, input.passwordHash, input.name ?? null, input.role ?? 'member'],
  );
  return toPublic(rows[0]!);
}

export async function getUserByEmail(pool: pg.Pool, email: string): Promise<UserRow | null> {
  const { rows } = await pool.query<UserDbRow>(
    `SELECT id::text, email, name, role, active, password_hash, created_at
       FROM users WHERE lower(email) = lower($1)`,
    [email],
  );
  return rows[0] ? toRow(rows[0]) : null;
}

export async function getUserById(pool: pg.Pool, id: string): Promise<UserRow | null> {
  const { rows } = await pool.query<UserDbRow>(
    `SELECT id::text, email, name, role, active, password_hash, created_at
       FROM users WHERE id = $1::bigint`,
    [id],
  );
  return rows[0] ? toRow(rows[0]) : null;
}

export async function listUsers(pool: pg.Pool): Promise<PublicUser[]> {
  const { rows } = await pool.query<UserDbRow>(
    `SELECT id::text, email, name, role, active, password_hash, created_at
       FROM users ORDER BY created_at`,
  );
  return rows.map(toPublic);
}

export async function countUsers(pool: pg.Pool): Promise<number> {
  const { rows } = await pool.query<{ count: number }>('SELECT count(*)::int AS count FROM users');
  return rows[0]?.count ?? 0;
}
