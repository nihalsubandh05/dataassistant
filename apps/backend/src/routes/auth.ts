import { createUser, getUserByEmail, listUsers } from '@ttsr/db';
import { CreateUserRequestSchema, LoginRequestSchema } from '@ttsr/shared';
import { Router, type Response } from 'express';
import { config } from '../config.js';
import { requireAdmin, requireAuth } from '../middleware/auth.js';
import { hashPassword, signToken, verifyPassword } from '../services/auth.js';
import { appPool } from '../services/sources.js';

export const authRouter = Router();

function setAuthCookie(res: Response, token: string): void {
  res.cookie('token', token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: config.auth.cookieSecure,
    maxAge: 7 * 24 * 60 * 60 * 1000,
    path: '/',
  });
}

/** POST /api/auth/login — email + password → session cookie. */
authRouter.post('/auth/login', async (req, res, next) => {
  try {
    const parsed = LoginRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid request' });
      return;
    }
    const user = await getUserByEmail(appPool, parsed.data.email);
    const ok = user && user.active && (await verifyPassword(parsed.data.password, user.passwordHash));
    if (!ok || !user) {
      res.status(401).json({ error: 'Invalid email or password' });
      return;
    }
    setAuthCookie(res, signToken(user));
    res.json({ user: { id: user.id, email: user.email, name: user.name, role: user.role, active: user.active } });
  } catch (err) {
    next(err);
  }
});

/** POST /api/auth/logout — clear the session cookie. */
authRouter.post('/auth/logout', (_req, res) => {
  res.clearCookie('token', { path: '/' });
  res.json({ ok: true });
});

/** GET /api/auth/me — current user (or authDisabled flag when auth is off). */
authRouter.get('/auth/me', requireAuth, async (req, res, next) => {
  try {
    if (!config.auth.enabled) {
      res.json({ user: null, authDisabled: true });
      return;
    }
    const user = await getUserByEmail(appPool, req.user!.email);
    if (!user || !user.active) {
      res.status(401).json({ error: 'Not authenticated' });
      return;
    }
    res.json({ user: { id: user.id, email: user.email, name: user.name, role: user.role, active: user.active } });
  } catch (err) {
    next(err);
  }
});

/** GET /api/auth/users — admin: list users. */
authRouter.get('/auth/users', requireAdmin, async (_req, res, next) => {
  try {
    res.json({ users: await listUsers(appPool) });
  } catch (err) {
    next(err);
  }
});

/** POST /api/auth/users — admin: provision a new user. */
authRouter.post('/auth/users', requireAdmin, async (req, res, next) => {
  try {
    const parsed = CreateUserRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid request', details: parsed.error.flatten() });
      return;
    }
    const existing = await getUserByEmail(appPool, parsed.data.email);
    if (existing) {
      res.status(409).json({ error: 'A user with that email already exists' });
      return;
    }
    const passwordHash = await hashPassword(parsed.data.password);
    const user = await createUser(appPool, {
      email: parsed.data.email,
      passwordHash,
      name: parsed.data.name ?? null,
      role: parsed.data.role,
    });
    res.status(201).json({ user });
  } catch (err) {
    next(err);
  }
});
