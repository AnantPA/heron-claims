import { Router } from 'express';
import { requireUser } from '../middleware/session.js';
import { apiKeysRouter } from './apiKeys.js';
import { auditRouter } from './audit.js';
import { authRouter } from './auth.js';
import { claimsRouter } from './claims.js';
import { exportsRouter } from './exports.js';
import { meRouter } from './me.js';
import { orgRouter } from './org.js';
import { policiesRouter } from './policies.js';
import { reportsRouter } from './reports.js';
import { rulesRouter } from './rules.js';
import { usersRouter } from './users.js';
import { webhooksRouter } from './webhooks.js';

/** The web app's API (session cookie). */
export const apiRouter = Router();

apiRouter.use('/auth', authRouter);
apiRouter.use(requireUser);
apiRouter.use('/me', meRouter);
apiRouter.use('/users', usersRouter);
apiRouter.use('/org', orgRouter);
apiRouter.use('/audit', auditRouter);
apiRouter.use('/policies', policiesRouter);
apiRouter.use('/claims', claimsRouter);
apiRouter.use('/rules', rulesRouter);
apiRouter.use('/api-keys', apiKeysRouter);
apiRouter.use('/webhooks', webhooksRouter);
apiRouter.use('/reports', reportsRouter);
apiRouter.use('/exports', exportsRouter);
