import { Router } from 'express';
import { z } from 'zod';
import { createApiKey, listApiKeys, revokeApiKey } from '../../services/apiKeys.js';
import { requireRole } from '../middleware/session.js';
import { parse, parseId } from '../validate.js';

/** API keys for partner systems: Admins only. */
export const apiKeysRouter = Router();
apiKeysRouter.use(requireRole('admin'));

apiKeysRouter.get('/', async (req, res) => {
  res.json({ items: await listApiKeys(req.ctx) });
});

apiKeysRouter.post('/', async (req, res) => {
  const body = parse(z.object({ name: z.string().trim().min(1, 'Name the key.').max(100), access: z.enum(['read', 'read_write']) }), req.body);
  res.status(201).json(await createApiKey(req.ctx, body));
});

apiKeysRouter.post('/:id/revoke', async (req, res) => {
  res.json(await revokeApiKey(req.ctx, parseId(req.params.id)));
});
