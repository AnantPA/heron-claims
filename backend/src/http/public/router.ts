import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import express, { Router } from 'express';
import swaggerUi from 'swagger-ui-express';
import { z } from 'zod';
import { getDb } from '../../db/db.js';
import { CLAIM_STATES, type ClaimState } from '../../db/types.js';
import { decodeCursor, encodeCursor } from '../../lib/cursor.js';
import { badRequest, notFound } from '../../lib/errors.js';
import { toMinor } from '../../lib/money.js';
import { isoDateSchema } from '../../lib/validation.js';
import { createClaim } from '../../services/claims/create.js';
import { claimWithPolicyNumber } from '../../services/claims/mutate.js';
import { recordPayment } from '../../services/claims/payments.js';
import { toPublicClaim, toPublicPayment } from '../../services/claims/public.js';
import { normalisedMoney } from '../routes/claims.js';
import { requireApiKey, requireWriteAccess } from '../middleware/apiKey.js';
import { publicApiRateLimit } from '../middleware/rateLimit.js';
import { formUpload } from '../middleware/upload.js';
import { parse, parseId } from '../validate.js';

const OPENAPI_PATH = join(import.meta.dirname, 'openapi.yaml');
const openApiYaml = () => readFileSync(OPENAPI_PATH, 'utf8');

/** Swagger UI for the public API, at /public/docs. */
export const publicDocsRouter = Router();
publicDocsRouter.use('/', swaggerUi.serve, swaggerUi.setup(undefined, { swaggerUrl: '/public/v1/openapi.yaml', customSiteTitle: 'Heron Claims public API' }));

/** The partner API, at /public/v1. Authenticated with an API key; rate-limited per key. */
export const publicRouter = Router();

publicRouter.get('/openapi.yaml', (_req, res) => {
  res.type('application/yaml').send(openApiYaml());
});

publicRouter.use(requireApiKey, publicApiRateLimit, express.json({ limit: '100kb' }));

const listQuery = z.object({
  state: z
    .string()
    .transform((v) => v.split(',').map((s) => s.trim()).filter(Boolean))
    .pipe(z.array(z.enum(CLAIM_STATES as [ClaimState, ...ClaimState[]])).min(1))
    .optional(),
  changed_since: z.iso.datetime({ offset: true, message: 'changed_since must be an ISO 8601 date-time, e.g. 2026-10-01T00:00:00Z.' }).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  cursor: z.string().max(200).optional(),
});

/** Claims ordered by last change (oldest first), so a partner can sync with `changed_since` + cursor. */
publicRouter.get('/claims', async (req, res) => {
  const q = parse(listQuery, req.query);
  const cursor = q.cursor ? decodeCursor(q.cursor) : null;
  if (q.cursor && !cursor) throw badRequest('The cursor is not valid. Use next_cursor from a previous page.');
  let query = getDb()
    .selectFrom('claims as c')
    .leftJoin('policies as p', 'p.id', 'c.policy_id')
    .selectAll('c')
    .select('p.policy_number as linked_policy_number')
    .where('c.org_id', '=', req.ctx.orgId);
  if (q.state) query = query.where('c.state', 'in', q.state);
  if (q.changed_since) query = query.where('c.updated_at', '>=', new Date(q.changed_since));
  if (cursor) {
    query = query.where((eb) =>
      eb.or([eb('c.updated_at', '>', cursor.updatedAt), eb.and([eb('c.updated_at', '=', cursor.updatedAt), eb('c.id', '>', cursor.id)])]),
    );
  }
  const rows = await query.orderBy('c.updated_at').orderBy('c.id').limit(q.limit + 1).execute();
  const hasMore = rows.length > q.limit;
  const page = rows.slice(0, q.limit);
  const last = page.at(-1);
  res.json({
    data: page.map((c) => toPublicClaim(c, req.ctx.now)),
    has_more: hasMore,
    next_cursor: hasMore && last ? encodeCursor({ updatedAt: last.updated_at, id: last.id }) : null,
  });
});

publicRouter.get('/claims/:id', async (req, res) => {
  const id = parseId(req.params.id);
  const owned = await getDb().selectFrom('claims').select('id').where('org_id', '=', req.ctx.orgId).where('id', '=', id).executeTakeFirst();
  if (!owned) throw notFound('Claim');
  const [claim, payments] = await Promise.all([
    claimWithPolicyNumber(getDb(), id),
    getDb().selectFrom('payments').selectAll().where('claim_id', '=', id).orderBy('payment_date').orderBy('id').execute(),
  ]);
  res.json({ ...toPublicClaim(claim, req.ctx.now), payments: payments.map(toPublicPayment) });
});

publicRouter.post('/claims', requireWriteAccess, formUpload, async (req, res) => {
  if (!req.file) throw badRequest('Attach the claim form PDF in the "file" field.');
  const body = parse(z.object({ external_reference: z.string().trim().max(100).optional() }), req.body ?? {});
  const created = await createClaim(req.ctx, {
    file: req.file.buffer,
    fileName: req.file.originalname,
    mimeType: req.file.mimetype,
    externalReference: body.external_reference || null,
  });
  res.status(201).json(toPublicClaim(await claimWithPolicyNumber(getDb(), created.id), req.ctx.now));
});

publicRouter.post('/claims/:id/payments', requireWriteAccess, async (req, res) => {
  const body = parse(
    z.object({
      amount: normalisedMoney.refine((v) => toMinor(v) > 0, { message: 'Must be more than zero.' }),
      payment_reference: z.string().trim().min(1, 'payment_reference is required.').max(100),
      date: isoDateSchema.optional(),
    }),
    req.body ?? {},
  );
  const id = parseId(req.params.id);
  const { result: payment } = await recordPayment(req.ctx, id, { amount: body.amount, reference: body.payment_reference, date: body.date });
  const claim = await claimWithPolicyNumber(getDb(), id);
  res.status(201).json({ payment: toPublicPayment(payment), claim: toPublicClaim(claim, req.ctx.now) });
});
