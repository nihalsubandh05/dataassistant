import type { NextFunction, Request, Response } from 'express';
import { config } from '../config.js';
import { verifyToken, type AuthTokenPayload } from '../services/auth.js';

declare module 'express-serve-static-core' {
  interface Request {
    user?: AuthTokenPayload;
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
  req.user = payload;
  next();
}

/** Require an authenticated admin. */
export function requireAdmin(req: Request, res: Response, next: NextFunction): void {
  requireAuth(req, res, () => {
    if (config.auth.enabled && req.user?.role !== 'admin') {
      res.status(403).json({ error: 'Admin access required' });
      return;
    }
    next();
  });
}
