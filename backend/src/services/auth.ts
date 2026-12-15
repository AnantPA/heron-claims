import bcrypt from 'bcryptjs';
import { RateLimiterRedis } from 'rate-limiter-flexible';
import { getConfig } from '../config.js';
import { getDb } from '../db/db.js';
import { hashToken, randomToken } from '../lib/crypto.js';
import { AppError, unauthorized } from '../lib/errors.js';
import { getRedis } from '../lib/redis.js';
import type { SessionUser } from './context.js';

const LOGIN_ATTEMPTS = 10;
const LOGIN_WINDOW_SECONDS = 15 * 60;
// Compared against when the email is unknown, so response time does not reveal which emails exist.
const DUMMY_HASH = bcrypt.hashSync('not-a-real-password', 10);

let limiter: RateLimiterRedis | undefined;
function loginLimiter() {
  limiter ??= new RateLimiterRedis({
    storeClient: getRedis(),
    keyPrefix: 'login-fail',
    points: LOGIN_ATTEMPTS,
    duration: LOGIN_WINDOW_SECONDS,
  });
  return limiter;
}

export function hashPassword(password: string): Promise<string> {
  return bcrypt.hash(password, 10);
}

export function toSessionUser(u: { id: number; org_id: number; email: string; name: string; role: SessionUser['role']; timezone: string }): SessionUser {
  return { id: u.id, orgId: u.org_id, email: u.email, name: u.name, role: u.role, timezone: u.timezone };
}

/** Verifies credentials and opens a session. Failed attempts per IP+email are throttled. */
export async function login(email: string, password: string, ip: string): Promise<{ token: string; user: SessionUser; expiresAt: Date }> {
  const normalized = email.trim().toLowerCase();
  const key = `${ip}|${normalized}`;
  const state = await loginLimiter().get(key);
  if (state && state.consumedPoints >= LOGIN_ATTEMPTS) {
    throw new AppError(429, 'too_many_attempts', 'Too many failed sign-in attempts. Try again in a few minutes.', {
      retryAfterSeconds: Math.ceil(state.msBeforeNext / 1000),
    });
  }
  const user = await getDb().selectFrom('users').selectAll().where('email', '=', normalized).executeTakeFirst();
  const ok = await bcrypt.compare(password, user?.password_hash ?? DUMMY_HASH);
  if (!user || !ok || !user.active) {
    await loginLimiter()
      .consume(key)
      .catch(() => undefined);
    throw new AppError(401, 'invalid_credentials', 'Email or password is incorrect.');
  }
  await loginLimiter().delete(key);
  const token = randomToken(32);
  const expiresAt = new Date(Date.now() + getConfig().sessionTtlHours * 3600_000);
  await getDb().insertInto('sessions').values({ token_hash: hashToken(token), user_id: user.id, expires_at: expiresAt }).execute();
  return { token, user: toSessionUser(user), expiresAt };
}

export async function getSessionUser(token: string): Promise<SessionUser | null> {
  const row = await getDb()
    .selectFrom('sessions')
    .innerJoin('users', 'users.id', 'sessions.user_id')
    .select(['users.id', 'users.org_id', 'users.email', 'users.name', 'users.role', 'users.timezone', 'users.active'])
    .where('sessions.token_hash', '=', hashToken(token))
    .where('sessions.expires_at', '>', new Date())
    .executeTakeFirst();
  if (!row || !row.active) return null;
  return toSessionUser(row);
}

export async function logout(token: string): Promise<void> {
  await getDb().deleteFrom('sessions').where('token_hash', '=', hashToken(token)).execute();
}

export function requireSession(user: SessionUser | null): SessionUser {
  if (!user) throw unauthorized();
  return user;
}
