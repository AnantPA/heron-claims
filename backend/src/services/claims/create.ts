import { randomUUID } from 'node:crypto';
import { withTransaction } from '../../db/db.js';
import type { Claim } from '../../db/types.js';
import { AppError } from '../../lib/errors.js';
import { putObject } from '../../lib/s3.js';
import { computeReceipt } from '../../lib/time.js';
import { publishClaimChanged } from '../../realtime/publish.js';
import { recordAudit } from '../audit.js';
import { actorApiKeyId, actorLabel, actorUserId, type Ctx } from '../context.js';
import { enqueueJob } from '../jobs.js';

export const MAX_FORM_BYTES = 10 * 1024 * 1024;
const ACCEPTED_MIME = new Set(['application/pdf', 'application/x-pdf', 'application/octet-stream', 'binary/octet-stream', '']);

/** PDF only: the declared type must not contradict it and the bytes must start like a PDF. */
export function assertPdf(file: Buffer, mimeType?: string): void {
  if (file.length > MAX_FORM_BYTES) throw new AppError(413, 'file_too_large', 'The claim form must be 10 MB or smaller.');
  const head = file.subarray(0, 1024).toString('latin1');
  if ((mimeType !== undefined && !ACCEPTED_MIME.has(mimeType.toLowerCase())) || !head.includes('%PDF-')) {
    throw new AppError(415, 'unsupported_file_type', 'Only PDF claim forms are accepted.');
  }
  if (file.length === 0) throw new AppError(400, 'empty_file', 'The uploaded file is empty.');
}

export function formatReference(n: number): string {
  return `CLM-${String(n).padStart(6, '0')}`;
}

/**
 * Stores the form and creates a Reported claim. The receipt time is now; the received day and
 * acknowledgement deadline use the organisation's timezone and acknowledgement period.
 */
export async function createClaim(
  ctx: Ctx,
  input: { file: Buffer; fileName: string; mimeType?: string; externalReference?: string | null },
): Promise<Claim> {
  assertPdf(input.file, input.mimeType);
  const key = `orgs/${ctx.orgId}/claims/${randomUUID()}.pdf`;
  await putObject(key, input.file, 'application/pdf');
  const claim = await withTransaction(async (trx) => {
    // Lock the organisation row to hand out the next per-organisation claim number.
    const org = await trx.selectFrom('organisations').selectAll().where('id', '=', ctx.orgId).forUpdate().executeTakeFirstOrThrow();
    const number = org.next_claim_number;
    await trx.updateTable('organisations').set({ next_claim_number: number + 1 }).where('id', '=', org.id).execute();
    const { receivedDate, deadlineAt } = computeReceipt(ctx.now, org.timezone, org.ack_business_days);
    const res = await trx
      .insertInto('claims')
      .values({
        org_id: ctx.orgId,
        number,
        reference: formatReference(number),
        received_at: ctx.now,
        received_date: receivedDate,
        ack_deadline_at: deadlineAt,
        document_key: key,
        document_name: input.fileName.slice(0, 255) || 'claim-form.pdf',
        document_size: input.file.length,
        external_reference: input.externalReference?.trim() || null,
        created_by_user_id: actorUserId(ctx.actor),
        created_by_api_key_id: actorApiKeyId(ctx.actor),
        created_at: ctx.now,
      })
      .executeTakeFirstOrThrow();
    const id = Number(res.insertId);
    await enqueueJob(trx, 'extract_claim', { claimId: id });
    await recordAudit(trx, ctx, {
      entityType: 'claim',
      entityId: id,
      claimId: id,
      action: 'claim.created',
      details: {
        fileName: input.fileName,
        size: input.file.length,
        externalReference: input.externalReference ?? null,
        source: ctx.actor.kind === 'api_key' ? 'public_api' : 'app',
      },
    });
    return trx.selectFrom('claims').selectAll().where('id', '=', id).executeTakeFirstOrThrow();
  });
  publishClaimChanged({ orgId: ctx.orgId, claimId: claim.id, version: claim.version, actorName: actorLabel(ctx.actor) });
  return claim;
}
