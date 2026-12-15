import type { NextFunction, Request, Response } from 'express';
import { AppError, forbidden } from '../../lib/errors.js';
import { authenticateApiKey } from '../../services/apiKeys.js';

/** Reads `Authorization: Bearer hk_…` (or `X-API-Key: hk_…`) and sets `req.ctx` for the key's organisation. */
export async function requireApiKey(req: Request, _res: Response, next: NextFunction) {
  const header = req.get('authorization');
  const raw = header?.match(/^Bearer\s+(\S+)$/i)?.[1] ?? req.get('x-api-key');
  if (!raw) throw new AppError(401, 'missing_api_key', 'Send your API key as "Authorization: Bearer <key>".');
  const now = new Date();
  const apiKey = await authenticateApiKey(raw.trim(), now);
  if (!apiKey) throw new AppError(401, 'invalid_api_key', 'This API key is not valid or has been revoked.');
  req.ctx = { orgId: apiKey.orgId, actor: { kind: 'api_key', apiKey }, now };
  next();
}

/** Writes need a read-write key. */
export function requireWriteAccess(req: Request, _res: Response, next: NextFunction) {
  if (req.ctx.actor.kind !== 'api_key' || req.ctx.actor.apiKey.access !== 'read_write') {
    throw forbidden('This API key is read-only.', 'read_only_key');
  }
  next();
}
