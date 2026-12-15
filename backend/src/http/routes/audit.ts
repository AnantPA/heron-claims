import { Router } from 'express';
import { z } from 'zod';
import { listAudit } from '../../services/audit.js';
import { requireRole } from '../middleware/session.js';
import { parse } from '../validate.js';

export const auditRouter = Router();

auditRouter.get('/', requireRole('admin'), async (req, res) => {
  const q = parse(
    z.object({
      entityType: z.enum(['claim', 'rule', 'api_key', 'payment', 'policy_dob', 'webhook', 'comment']).optional(),
      claimId: z.coerce.number().int().positive().optional(),
      actorUserId: z.coerce.number().int().positive().optional(),
      page: z.coerce.number().int().min(1).default(1),
      pageSize: z.coerce.number().int().min(1).max(200).default(50),
    }),
    req.query,
  );
  res.json(await listAudit(req.ctx, q));
});
