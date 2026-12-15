import { Router } from 'express';
import { z } from 'zod';
import { passwordSchema, timezoneSchema } from '../../lib/validation.js';
import { createUser, listUsers, serializeUser, updateUser, userDirectory } from '../../services/users.js';
import { requireRole } from '../middleware/session.js';
import { parse, parseId } from '../validate.js';

export const usersRouter = Router();
const role = z.enum(['handler', 'adjuster', 'admin']);

usersRouter.get('/directory', async (req, res) => {
  res.json({ items: await userDirectory(req.ctx) });
});

usersRouter.get('/', requireRole('admin'), async (req, res) => {
  res.json({ items: await listUsers(req.ctx) });
});

usersRouter.post('/', requireRole('admin'), async (req, res) => {
  const body = parse(
    z.object({
      email: z.email().max(254),
      name: z.string().trim().min(1).max(200),
      role,
      timezone: timezoneSchema,
      password: passwordSchema,
    }),
    req.body,
  );
  res.status(201).json(serializeUser(await createUser(req.ctx, body)));
});

usersRouter.patch('/:id', requireRole('admin'), async (req, res) => {
  const body = parse(
    z.object({
      name: z.string().trim().min(1).max(200).optional(),
      role: role.optional(),
      timezone: timezoneSchema.optional(),
      active: z.boolean().optional(),
      password: passwordSchema.optional(),
    }),
    req.body,
  );
  res.json(serializeUser(await updateUser(req.ctx, parseId(req.params.id), body)));
});
