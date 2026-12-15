import { Router } from 'express';
import { z } from 'zod';
import { currencySchema, timezoneSchema } from '../../lib/validation.js';
import { getOrg, serializeOrg, updateOrg } from '../../services/orgs.js';
import { requireRole } from '../middleware/session.js';
import { parse } from '../validate.js';

export const orgRouter = Router();

orgRouter.get('/', async (req, res) => {
  res.json(serializeOrg(await getOrg(req.ctx.orgId)));
});

orgRouter.patch('/', requireRole('admin'), async (req, res) => {
  const body = parse(
    z.object({
      name: z.string().trim().min(1).max(200).optional(),
      timezone: timezoneSchema.optional(),
      currency: currencySchema.optional(),
      ackBusinessDays: z.number().int().min(1).max(30).optional(),
    }),
    req.body,
  );
  res.json(serializeOrg(await updateOrg(req.ctx, body)));
});
