import { Router } from 'express';
import { z } from 'zod';
import { timezoneSchema } from '../../lib/validation.js';
import { toSessionUser } from '../../services/auth.js';
import { getOrg, serializeOrg } from '../../services/orgs.js';
import { updateMe } from '../../services/users.js';
import { parse } from '../validate.js';

export const meRouter = Router();

meRouter.get('/', async (req, res) => {
  const org = await getOrg(req.user.orgId);
  res.json({ user: req.user, organisation: serializeOrg(org) });
});

meRouter.patch('/', async (req, res) => {
  const body = parse(z.object({ name: z.string().trim().min(1).max(200).optional(), timezone: timezoneSchema.optional() }), req.body);
  const user = await updateMe(req.ctx, body);
  const org = await getOrg(req.user.orgId);
  res.json({ user: toSessionUser(user), organisation: serializeOrg(org) });
});
