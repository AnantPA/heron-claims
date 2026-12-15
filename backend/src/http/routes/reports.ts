import { Router } from 'express';
import { z } from 'zod';
import { isoDateSchema } from '../../lib/validation.js';
import { getReports } from '../../services/reports.js';
import { requireRole } from '../middleware/session.js';
import { parse } from '../validate.js';

/** Reports: Admins only. */
export const reportsRouter = Router();
reportsRouter.use(requireRole('admin'));

reportsRouter.get('/', async (req, res) => {
  const q = parse(
    z
      .object({ from: isoDateSchema.optional(), to: isoDateSchema.optional() })
      .refine((r) => !r.from || !r.to || r.from <= r.to, { message: 'The start date must be on or before the end date.', path: ['to'] }),
    req.query,
  );
  res.json(await getReports(req.ctx, q));
});
