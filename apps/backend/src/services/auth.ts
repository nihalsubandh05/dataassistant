import { addMember, createOrganization, createUser, getUserByEmail, type UserRole } from '@dataassistant/db';
import bcrypt from 'bcryptjs';
import jwt, { type SignOptions } from 'jsonwebtoken';
import { config } from '../config.js';
import { logger } from '../logger.js';
import { appPool } from './sources.js';

/** Session payload: the user AND their active organization + role in it. */
export interface AuthTokenPayload {
  sub: string; // userId
  email: string;
  orgId: string;
  role: UserRole;
}

export function hashPassword(password: string): Promise<string> {
  return bcrypt.hash(password, 10);
}

export function verifyPassword(password: string, hash: string): Promise<boolean> {
  return bcrypt.compare(password, hash);
}

export function signToken(payload: {
  userId: string;
  email: string;
  orgId: string;
  role: UserRole;
}): string {
  return jwt.sign(
    { sub: payload.userId, email: payload.email, orgId: payload.orgId, role: payload.role },
    config.auth.jwtSecret,
    { expiresIn: '7d' },
  );
}

export function verifyToken(token: string): AuthTokenPayload | null {
  try {
    return jwt.verify(token, config.auth.jwtSecret) as AuthTokenPayload;
  } catch {
    return null;
  }
}

/** Sign a short-lived, signed blob (e.g. the SSO round-trip state cookie). */
export function signShortLived(
  payload: Record<string, unknown>,
  expiresIn: SignOptions['expiresIn'] = '10m',
): string {
  return jwt.sign(payload, config.auth.jwtSecret, { expiresIn });
}
export function verifyShortLived<T>(token: string): T | null {
  try {
    return jwt.verify(token, config.auth.jwtSecret) as T;
  } catch {
    return null;
  }
}

/** The first organization (used by scripts / admin bootstrap), created if absent. */
export async function getOrCreateDefaultOrgId(): Promise<string> {
  const { rows } = await appPool.query<{ id: string }>(
    'SELECT id::text FROM organizations ORDER BY id LIMIT 1',
  );
  if (rows[0]) return rows[0].id;
  const org = await createOrganization(appPool, { name: 'Default', slug: 'default' });
  return org.id;
}

/**
 * Bootstrap the first admin from env (self-hosted). Creates a Default org and an
 * owner membership so the admin can log in and invite others.
 */
export async function seedAdminIfNeeded(): Promise<void> {
  if (!config.auth.adminEmail || !config.auth.adminPassword) return;
  const existing = await getUserByEmail(appPool, config.auth.adminEmail);
  const orgId = await getOrCreateDefaultOrgId();
  if (existing) {
    await addMember(appPool, { orgId, userId: existing.id, role: 'owner' });
    return;
  }
  const passwordHash = await hashPassword(config.auth.adminPassword);
  const user = await createUser(appPool, {
    email: config.auth.adminEmail,
    passwordHash,
    name: 'Admin',
    role: 'owner',
  });
  await addMember(appPool, { orgId, userId: user.id, role: 'owner' });
  logger.info({ email: config.auth.adminEmail, orgId }, 'seeded initial admin + organization');
}
