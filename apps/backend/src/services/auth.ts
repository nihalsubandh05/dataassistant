import { createUser, getUserByEmail, type UserRole } from '@ttsr/db';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { config } from '../config.js';
import { logger } from '../logger.js';
import { appPool } from './sources.js';

export interface AuthTokenPayload {
  sub: string;
  email: string;
  role: UserRole;
}

export function hashPassword(password: string): Promise<string> {
  return bcrypt.hash(password, 10);
}

export function verifyPassword(password: string, hash: string): Promise<boolean> {
  return bcrypt.compare(password, hash);
}

export function signToken(user: { id: string; email: string; role: UserRole }): string {
  return jwt.sign({ sub: user.id, email: user.email, role: user.role }, config.auth.jwtSecret, {
    expiresIn: '7d',
  });
}

export function verifyToken(token: string): AuthTokenPayload | null {
  try {
    return jwt.verify(token, config.auth.jwtSecret) as AuthTokenPayload;
  } catch {
    return null;
  }
}

/**
 * Bootstrap the first admin from env (ADMIN_EMAIL / ADMIN_PASSWORD) if it does
 * not already exist. That admin then provisions everyone else via the API.
 */
export async function seedAdminIfNeeded(): Promise<void> {
  if (!config.auth.adminEmail || !config.auth.adminPassword) return;
  const existing = await getUserByEmail(appPool, config.auth.adminEmail);
  if (existing) return;
  const passwordHash = await hashPassword(config.auth.adminPassword);
  await createUser(appPool, {
    email: config.auth.adminEmail,
    passwordHash,
    name: 'Admin',
    role: 'admin',
  });
  logger.info({ email: config.auth.adminEmail }, 'seeded initial admin user');
}
