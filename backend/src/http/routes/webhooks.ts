import { Router } from 'express';
import { z } from 'zod';
import { WEBHOOK_EVENT_TYPES, type WebhookEventType } from '../../db/types.js';
import { createWebhook, deleteWebhook, listDeliveries, listWebhooks, resendDelivery, updateWebhook } from '../../services/webhooks.js';
import { requireRole } from '../middleware/session.js';
import { parse, parseId } from '../validate.js';

/** Webhooks and their delivery log: Admins only. */
export const webhooksRouter = Router();
webhooksRouter.use(requireRole('admin'));

const url = z
  .string()
  .trim()
  .max(2000)
  .refine((v) => {
    try {
      const u = new URL(v);
      return u.protocol === 'http:' || u.protocol === 'https:';
    } catch {
      return false;
    }
  }, 'Enter a full http:// or https:// URL.');
const events = z
  .array(z.enum(WEBHOOK_EVENT_TYPES as [WebhookEventType, ...WebhookEventType[]]))
  .min(1, 'Choose at least one event.')
  .transform((list) => WEBHOOK_EVENT_TYPES.filter((e) => list.includes(e)));

webhooksRouter.get('/', async (req, res) => {
  res.json({ items: await listWebhooks(req.ctx) });
});

webhooksRouter.post('/', async (req, res) => {
  const body = parse(z.object({ url, events, enabled: z.boolean().optional() }), req.body);
  res.status(201).json(await createWebhook(req.ctx, body));
});

webhooksRouter.patch('/:id', async (req, res) => {
  const body = parse(z.object({ url: url.optional(), events: events.optional(), enabled: z.boolean().optional() }), req.body);
  res.json(await updateWebhook(req.ctx, parseId(req.params.id), body));
});

webhooksRouter.delete('/:id', async (req, res) => {
  await deleteWebhook(req.ctx, parseId(req.params.id));
  res.status(204).end();
});

webhooksRouter.get('/:id/deliveries', async (req, res) => {
  const q = parse(
    z.object({ page: z.coerce.number().int().min(1).default(1), pageSize: z.coerce.number().int().min(1).max(100).default(25) }),
    req.query,
  );
  res.json(await listDeliveries(req.ctx, parseId(req.params.id), q));
});

webhooksRouter.post('/:id/deliveries/:deliveryId/resend', async (req, res) => {
  res.json(await resendDelivery(req.ctx, parseId(req.params.id), parseId(req.params.deliveryId)));
});
