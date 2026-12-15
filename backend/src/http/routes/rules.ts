import { Router } from 'express';
import { z } from 'zod';
import { ruleDraftSchema, ruleInputSchema } from '../../rules/schema.js';
import { createRule, deleteRule, getRule, listRules, previewRule, reorderRules, setRuleEnabled, updateRule } from '../../services/rules.js';
import { requireRole } from '../middleware/session.js';
import { parse, parseId } from '../validate.js';

/** Approval rules: Admins only. */
export const rulesRouter = Router();
rulesRouter.use(requireRole('admin'));

rulesRouter.get('/', async (req, res) => {
  res.json({ items: await listRules(req.ctx) });
});

rulesRouter.post('/', async (req, res) => {
  res.status(201).json(await createRule(req.ctx, parse(ruleInputSchema, req.body)));
});

rulesRouter.post('/reorder', async (req, res) => {
  const { ids } = parse(z.object({ ids: z.array(z.number().int().positive()).max(500) }), req.body);
  res.json({ items: await reorderRules(req.ctx, ids) });
});

rulesRouter.post('/preview', async (req, res) => {
  res.json(await previewRule(req.ctx, parse(ruleDraftSchema, req.body)));
});

rulesRouter.get('/:id', async (req, res) => {
  res.json(await getRule(req.ctx, parseId(req.params.id)));
});

rulesRouter.put('/:id', async (req, res) => {
  res.json(await updateRule(req.ctx, parseId(req.params.id), parse(ruleInputSchema, req.body)));
});

rulesRouter.patch('/:id', async (req, res) => {
  const { enabled } = parse(z.object({ enabled: z.boolean() }), req.body);
  res.json(await setRuleEnabled(req.ctx, parseId(req.params.id), enabled));
});

rulesRouter.delete('/:id', async (req, res) => {
  await deleteRule(req.ctx, parseId(req.params.id));
  res.status(204).end();
});
