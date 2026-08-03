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

/** The active org for a request — the session's org, or the default (auth off). */
export async function activeOrgId(req: Request): Promise<string> {
  return req.auth?.orgId ?? (await getOrCreateDefaultOrgId());
}
