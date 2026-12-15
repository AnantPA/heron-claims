import { Router } from 'express';
import { z } from 'zod';
import { login, logout } from '../../services/auth.js';
import { clearSessionCookie, SESSION_COOKIE, setSessionCookie } from '../middleware/session.js';
import { parse } from '../validate.js';

export const authRouter = Router();

authRouter.post('/login', async (req, res) => {
  const body = parse(z.object({ email: z.string().min(1).max(254), password: z.string().min(1).max(200) }), req.body);
  const { token, user, expiresAt } = await login(body.email, body.password, req.ip ?? 'unknown');
  setSessionCookie(res, token, expiresAt);
  res.json({ user });
});

authRouter.post('/logout', async (req, res) => {
  const token = req.cookies?.[SESSION_COOKIE];
  if (token) await logout(token);
  clearSessionCookie(res);
  res.status(204).end();
});
