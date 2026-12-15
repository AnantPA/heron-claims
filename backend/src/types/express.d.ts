import type { Ctx, SessionUser } from '../services/context.js';

declare global {
  namespace Express {
    interface Request {
      /** Set by the session or API-key middleware for authenticated requests. */
      ctx: Ctx;
      /** The signed-in user (session-authenticated routes only). */
      user: SessionUser;
    }
  }
}

export {};
