import type { RequestHandler, Response } from 'express';
import { getConfig } from '../../config.js';
import type { Role } from '../../db/types.js';
import { forbidden, unauthorized } from '../../lib/errors.js';
import { getSessionUser } from '../../services/auth.js';
import { userCtx } from '../../services/context.js';

export const SESSION_COOKIE = 'heron_session';

export function setSessionCookie(res: Response, token: string, expiresAt: Date): void {
  res.cookie(SESSION_COOKIE, token, {
    httpOnly: true,
    // Lax: the browser does not send the cookie on cross-site POST/PUT/PATCH/DELETE (CSRF protection).
    sameSite: 'lax',
    secure: getConfig().cookieSecure,
    path: '/',
    expires: expiresAt,
  });
}

export function clearSessionCookie(res: Response): void {
  res.clearCookie(SESSION_COOKIE, { path: '/' });
}

/** Requires a valid session; sets req.user and req.ctx. */
export const requireUser: RequestHandler = async (req, _res, next) => {
  const token = req.cookies?.[SESSION_COOKIE];
  const user = token ? await getSessionUser(token) : null;
  if (!user) throw unauthorized();
  req.user = user;
  req.ctx = userCtx(user);
  next();
};

export function requireRole(...roles: Role[]): RequestHandler {
  return (req, _res, next) => {
    if (!req.user || !roles.includes(req.user.role)) throw forbidden();
    next();
  };
}
