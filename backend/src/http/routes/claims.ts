import { Router, type Request } from 'express';
import { z } from 'zod';
import { CLAIM_STATES, LOSS_TYPES, type Role } from '../../db/types.js';
import { badRequest, notFound } from '../../lib/errors.js';
import { fromMinor, toMinor } from '../../lib/money.js';
import { getObjectStream } from '../../lib/s3.js';
import { isoDateSchema, moneySchema } from '../../lib/validation.js';
import { claimHistory } from '../../services/audit.js';
import { addComment, mentionableUsers } from '../../services/comments.js';
import { approve, reassign, setSettlementAmount } from '../../services/claims/approvals.js';
import { createClaim } from '../../services/claims/create.js';
import { retryProcessing } from '../../services/claims/extract.js';
import { getClaimDetail, getVisibleClaim, listClaims, listProcessingFailures, SORTS } from '../../services/claims/queries.js';
import { markSettled, recordPayment } from '../../services/claims/payments.js';
import { updateClaimValues } from '../../services/claims/values.js';
import { acknowledge, deny, requestInformation, respond } from '../../services/claims/workflow.js';
import { formUpload } from '../middleware/upload.js';
import { requireRole } from '../middleware/session.js';
import { parse, parseId } from '../validate.js';

export const claimsRouter = Router();

const csv = <T extends z.ZodType<string, string>>(item: T) =>
  z
    .union([z.string(), z.array(z.string())])
    .transform((v) => (Array.isArray(v) ? v : v.split(',')).map((s) => s.trim()).filter(Boolean))
    .pipe(z.array(item));

export const claimFiltersSchema = z.object({
  state: csv(z.enum(CLAIM_STATES as [string, ...string[]])).optional(),
  lossType: csv(z.enum(LOSS_TYPES as [string, ...string[]])).optional(),
  approverId: z.coerce.number().int().positive().optional(),
  policyId: z.coerce.number().int().positive().optional(),
  receivedFrom: isoDateSchema.optional(),
  receivedTo: isoDateSchema.optional(),
  sort: z.enum(Object.keys(SORTS) as [string, ...string[]]).optional(),
  dir: z.enum(['asc', 'desc']).optional(),
});

export function toFilters(q: z.infer<typeof claimFiltersSchema>) {
  return {
    states: q.state as any,
    lossTypes: q.lossType as any,
    approverId: q.approverId,
    policyId: q.policyId,
    receivedFrom: q.receivedFrom,
    receivedTo: q.receivedTo,
    sort: q.sort as any,
    dir: q.dir,
  };
}

export const normalisedMoney = moneySchema.transform((v) => fromMinor(toMinor(v)));

claimsRouter.get('/', async (req, res) => {
  const q = parse(
    claimFiltersSchema.extend({
      page: z.coerce.number().int().min(1).default(1),
      pageSize: z.coerce.number().int().min(1).max(100).default(25),
    }),
    req.query,
  );
  res.json(await listClaims(req.ctx, toFilters(q), q.page, q.pageSize));
});

claimsRouter.post('/', requireRole('handler', 'admin'), formUpload, async (req, res) => {
  if (!req.file) throw badRequest('Attach the claim form PDF in the "file" field.');
  const claim = await createClaim(req.ctx, {
    file: req.file.buffer,
    fileName: req.file.originalname,
    mimeType: req.file.mimetype,
  });
  res.status(201).json(await getClaimDetail(req.ctx, claim.id));
});

claimsRouter.get('/processing-failures', requireRole('admin'), async (req, res) => {
  res.json({ items: await listProcessingFailures(req.ctx) });
});

claimsRouter.get('/:id', async (req, res) => {
  res.json(await getClaimDetail(req.ctx, parseId(req.params.id)));
});

claimsRouter.get('/:id/history', async (req, res) => {
  const claim = await getVisibleClaim(req.ctx, parseId(req.params.id));
  res.json({ items: await claimHistory(req.ctx.orgId, claim.id) });
});

claimsRouter.get('/:id/form', async (req, res) => {
  const claim = await getVisibleClaim(req.ctx, parseId(req.params.id));
  const { stream, contentLength } = await getObjectStream(claim.document_key).catch(() => {
    throw notFound('Claim form');
  });
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `inline; filename="${claim.reference}.pdf"`);
  res.setHeader('Cache-Control', 'private, max-age=300');
  if (contentLength) res.setHeader('Content-Length', String(contentLength));
  stream.on('error', () => res.destroy());
  stream.pipe(res);
});

claimsRouter.patch('/:id', requireRole('handler', 'admin'), async (req, res) => {
  const body = parse(
    z.object({
      version: z.number().int().positive(),
      policyId: z.number().int().positive().nullable().optional(),
      values: z
        .object({
          policyNumber: z.string().trim().max(50).nullable().optional(),
          policyholderName: z.string().trim().max(200).nullable().optional(),
          incidentDate: isoDateSchema.nullable().optional(),
          amountClaimed: normalisedMoney.nullable().optional(),
          lossType: z.enum(LOSS_TYPES as [string, ...string[]]).nullable().optional(),
          description: z.string().trim().max(5000).nullable().optional(),
        })
        .optional(),
    }),
    req.body,
  );
  const id = parseId(req.params.id);
  await updateClaimValues(req.ctx, id, body as any);
  res.json(await getClaimDetail(req.ctx, id));
});

claimsRouter.post('/:id/retry-processing', requireRole('admin'), async (req, res) => {
  const id = parseId(req.params.id);
  await retryProcessing(req.ctx, id);
  res.json(await getClaimDetail(req.ctx, id));
});

// --- Workflow actions. Each carries the claim version the user loaded (stale → 409). ---------------

const version = z.number().int().positive();
const text = (max: number, message: string) => z.string().trim().min(1, message).max(max);
const positiveMoney = normalisedMoney.refine((v) => toMinor(v) > 0, { message: 'Must be more than zero.' });

/** Registers POST /:id/<action>: validate the body, run the action, answer with the fresh detail. */
function action<S extends z.ZodType>(path: string, schema: S, run: (req: Request, id: number, body: z.output<S>) => Promise<unknown>, ...roles: Role[]) {
  const handlers = roles.length ? [requireRole(...roles)] : [];
  claimsRouter.post(`/:id/${path}`, ...handlers, async (req, res) => {
    const id = parseId(req.params.id);
    const body = parse(schema, req.body);
    await run(req, id, body);
    res.json(await getClaimDetail(req.ctx, id));
  });
}

action('acknowledge', z.object({ version }), (req, id, b) => acknowledge(req.ctx, id, b), 'handler', 'admin');
action('settlement-amount', z.object({ version, amount: positiveMoney }), (req, id, b) => setSettlementAmount(req.ctx, id, b));
action('approve', z.object({ version }), (req, id, b) => approve(req.ctx, id, b));
action('deny', z.object({ version, reason: text(2000, 'Give a reason for the denial.') }), (req, id, b) => deny(req.ctx, id, b));
action('request-information', z.object({ version, question: text(5000, 'Write your question.') }), (req, id, b) => requestInformation(req.ctx, id, b));
action('respond', z.object({ version, answer: text(5000, 'Write your answer.') }), (req, id, b) => respond(req.ctx, id, b), 'handler', 'admin');
action(
  'reassign',
  z.object({ version, userIds: z.array(z.number().int().positive()).min(1, 'Choose at least one adjuster.').max(20) }),
  (req, id, b) => reassign(req.ctx, id, b),
  'admin',
);
action(
  'payments',
  z.object({ version, amount: positiveMoney, date: isoDateSchema, reference: text(100, 'Enter the payment reference.') }),
  (req, id, b) => recordPayment(req.ctx, id, b),
  'admin',
);
action('settle', z.object({ version }), (req, id, b) => markSettled(req.ctx, id, b), 'admin');

// --- Comments with @mentions (anyone who can see the claim) ----------------------------------------

claimsRouter.get('/:id/mentionable', async (req, res) => {
  res.json({ items: await mentionableUsers(req.ctx, parseId(req.params.id)) });
});

claimsRouter.post('/:id/comments', async (req, res) => {
  const { body } = parse(z.object({ body: text(5000, 'Write a comment.') }), req.body);
  res.status(201).json(await addComment(req.ctx, parseId(req.params.id), body));
});
