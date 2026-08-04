import type { NextFunction, Request, Response } from 'express';
import { config } from '../config.js';
import { getOrCreateDefaultOrgId, verifyToken, type AuthTokenPayload } from '../services/auth.js';

declare module 'express-serve-static-core' {
  interface Request {
    auth?: AuthTokenPayload;
  }
}

/** Require a valid session cookie. No-op when AUTH_ENABLED=false (local dev). */
export function requireAuth(req: Request, res: Response, next: NextFunction): void {
  if (!config.auth.enabled) {
    next();
    return;
  }
  const token = (req.cookies as Record<string, string> | undefined)?.token;
  const payload = token ? verifyToken(token) : null;
  if (!payload) {
    res.status(401).json({ error: 'Not authenticated' });
    return;
  }
  req.auth = payload;
  next();
}

/** Require an owner or admin in the active organization. */
export function requireAdmin(req: Request, res: Response, next: NextFunction): void {
  requireAuth(req, res, () => {
    const role = req.auth?.role;
    if (config.auth.enabled && role !== 'admin' && role !== 'owner') {
      res.status(403).json({ error: 'Admin access required' });
      return;
    }
    next();
  });
}

/** Require the organization owner (for owner-only actions like managing owners). */
export function requireOwner(req: Request, res: Response, next: NextFunction): void {
  requireAuth(req, res, () => {
    if (config.auth.enabled && req.auth?.role !== 'owner') {
      res.status(403).json({ error: 'Owner access required' });
      return;
    }
    next();
  });
}

/**
 * The active org for a request. With auth ON, the session's org is mandatory —
 * we throw rather than silently fall back, so a data route that forgot its
 * `requireAuth` guard fails loudly instead of leaking the Default org's data.
 * The Default org is only ever used when auth is explicitly disabled (local dev).
 */
export async function activeOrgId(req: Request): Promise<string> {
  if (config.auth.enabled) {
    if (!req.auth?.orgId) {
      throw new Error('activeOrgId called without an authenticated session (missing requireAuth guard?)');
    }
    return req.auth.orgId;
  }
  return req.auth?.orgId ?? (await getOrCreateDefaultOrgId());
}
