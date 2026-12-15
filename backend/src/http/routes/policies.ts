import { Router } from 'express';
import { z } from 'zod';
import { COVER_TYPES } from '../../db/types.js';
import { isoDateSchema, moneySchema } from '../../lib/validation.js';
import { createPolicy, getPolicy, listPolicies, serializePolicy, updatePolicy } from '../../services/policies.js';
import { requireRole } from '../middleware/session.js';
import { parse, parseId } from '../validate.js';

export const policiesRouter = Router();
// Handlers and Admins keep the policy list. Adjusters may search it, to filter claims by policy.
const canSearch = requireRole('handler', 'admin', 'adjuster');
const canManage = requireRole('handler', 'admin');

const dob = isoDateSchema.refine((d) => d >= '1900-01-01' && d <= new Date().toISOString().slice(0, 10), {
  message: 'Date of birth must be between 1900 and today.',
});
const fields = {
  policyNumber: z.string().trim().min(1).max(50),
  policyholderName: z.string().trim().min(1).max(200),
  dateOfBirth: dob.nullable().optional(),
  coverType: z.enum(COVER_TYPES as [string, ...string[]]),
  excess: moneySchema,
};

policiesRouter.get('/', canSearch, async (req, res) => {
  const q = parse(
    z.object({
      q: z.string().trim().max(100).optional(),
      page: z.coerce.number().int().min(1).default(1),
      pageSize: z.coerce.number().int().min(1).max(100).default(25),
    }),
    req.query,
  );
  res.json(await listPolicies(req.ctx, q));
});

policiesRouter.post('/', canManage, async (req, res) => {
  const body = parse(z.object(fields), req.body);
  const p = await createPolicy(req.ctx, { ...body, coverType: body.coverType as any });
  res.status(201).json(serializePolicy(p, req.ctx.actor));
});

policiesRouter.get('/:id', canManage, async (req, res) => {
  res.json(serializePolicy(await getPolicy(req.ctx.orgId, parseId(req.params.id)), req.ctx.actor));
});

policiesRouter.patch('/:id', canManage, async (req, res) => {
  const body = parse(z.object(fields).partial(), req.body);
  const p = await updatePolicy(req.ctx, parseId(req.params.id), { ...body, coverType: body.coverType as any });
  res.json(serializePolicy(p, req.ctx.actor));
});
