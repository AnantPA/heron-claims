import { sql } from 'kysely';
import { getDb, withTransaction } from '../../db/db.js';
import type { Claim, ExtractionJson } from '../../db/types.js';
import { NoTextError, UnreadablePdfError, extractPdfLines } from '../../extraction/pdfText.js';
import { parseClaimForm, type ParsedForm } from '../../extraction/parse.js';
import { conflict } from '../../lib/errors.js';
import { claimExtractions } from '../../lib/metrics.js';
import { getLogger } from '../../lib/logger.js';
import { fromMinor } from '../../lib/money.js';
import { getObjectBuffer } from '../../lib/s3.js';
import { publishClaimChanged } from '../../realtime/publish.js';
import { recordAudit } from '../audit.js';
import { systemCtx, type Ctx } from '../context.js';
import { enqueueJob } from '../jobs.js';
import { mutateClaim } from './mutate.js';

const normalisePolicyNumber = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]/g, '');

async function setStatus(claim: Claim, status: 'processing' | 'pending') {
  await getDb()
    .updateTable('claims')
    .set({ processing_status: status, version: sql`version + 1` })
    .where('id', '=', claim.id)
    .execute();
  publishClaimChanged({ orgId: claim.org_id, claimId: claim.id, version: claim.version + 1, actorName: 'System' });
}

function toExtractionJson(p: ParsedForm): ExtractionJson {
  return {
    policyNumber: p.policyNumber,
    policyholderName: p.policyholderName,
    incidentDate: p.incidentDate,
    amountClaimed: { value: p.amountClaimed.value === null ? null : fromMinor(p.amountClaimed.value), confidence: p.amountClaimed.confidence },
    lossType: p.lossType,
    description: p.description,
  };
}

async function finish(claimId: number, outcome: { lines: string[]; parsed: ParsedForm } | { error: string }) {
  const done = await withTransaction(async (trx) => {
    const claim = await trx.selectFrom('claims').selectAll().where('id', '=', claimId).forUpdate().executeTakeFirst();
    if (!claim || claim.processing_status !== 'processing') return null;
    const ctx = systemCtx(claim.org_id);
    if ('error' in outcome) {
      await trx
        .updateTable('claims')
        .set({ processing_status: 'failed', processing_error: outcome.error.slice(0, 500), version: sql`version + 1` })
        .where('id', '=', claimId)
        .execute();
      await recordAudit(trx, ctx, { entityType: 'claim', entityId: claimId, claimId, action: 'claim.form_read_failed', details: { error: outcome.error } });
      return claim;
    }
    const { parsed, lines } = outcome;
    const ex = toExtractionJson(parsed);
    let suggestedPolicyId: number | null = null;
    if (ex.policyNumber.value) {
      const exact = await trx
        .selectFrom('policies')
        .select('id')
        .where('org_id', '=', claim.org_id)
        .where('policy_number', '=', ex.policyNumber.value)
        .executeTakeFirst();
      const match =
        exact ??
        (await trx
          .selectFrom('policies')
          .select('id')
          .where('org_id', '=', claim.org_id)
          .where(sql`REGEXP_REPLACE(UPPER(policy_number), '[^A-Z0-9]', '')`, '=', normalisePolicyNumber(ex.policyNumber.value))
          .executeTakeFirst());
      suggestedPolicyId = match?.id ?? null;
    }
    // Fill only values nobody has typed in yet (a retried read never overwrites manual entries).
    await trx
      .updateTable('claims')
      .set({
        processing_status: 'completed',
        processing_error: null,
        extraction: JSON.stringify(ex),
        suggested_policy_id: suggestedPolicyId,
        policy_number_text: claim.policy_number_text ?? ex.policyNumber.value,
        policyholder_name: claim.policyholder_name ?? ex.policyholderName.value,
        incident_date: claim.incident_date ?? ex.incidentDate.value,
        amount_claimed: claim.amount_claimed ?? ex.amountClaimed.value,
        loss_type: claim.loss_type ?? ex.lossType.value,
        description: claim.description ?? ex.description.value,
        version: sql`version + 1`,
      })
      .where('id', '=', claimId)
      .execute();
    await trx
      .insertInto('claim_documents')
      .values({ claim_id: claimId, extracted_text: lines.join('\n') })
      .onDuplicateKeyUpdate({ extracted_text: lines.join('\n') })
      .execute();
    const confidence = Object.fromEntries(Object.entries(ex).map(([k, v]) => [k, v.confidence]));
    await recordAudit(trx, ctx, { entityType: 'claim', entityId: claimId, claimId, action: 'claim.form_read', details: { confidence } });
    return claim;
  });
  if (done) {
    claimExtractions.inc({ result: 'error' in outcome ? 'failed' : 'completed' });
    publishClaimChanged({ orgId: done.org_id, claimId, version: done.version + 1, actorName: 'System' });
  }
}

/**
 * Background job: reads the claim form. Permanent problems (no text layer, not a PDF, password
 * protected) fail at once; anything else is retried by the job runner and fails on the last attempt.
 */
export async function runExtraction(claimId: number, opts: { finalAttempt?: boolean } = { finalAttempt: true }): Promise<void> {
  const claim = await getDb().selectFrom('claims').selectAll().where('id', '=', claimId).executeTakeFirst();
  if (!claim || (claim.processing_status !== 'pending' && claim.processing_status !== 'processing')) return;
  if (claim.processing_status === 'pending') await setStatus(claim, 'processing');
  try {
    const buf = await getObjectBuffer(claim.document_key);
    const lines = await extractPdfLines(buf);
    const org = await getDb().selectFrom('organisations').select('currency').where('id', '=', claim.org_id).executeTakeFirstOrThrow();
    // US insurers write 03/10/2026 for March 10; everyone else here means 3 October.
    const parsed = parseClaimForm(lines, { today: claim.received_date, dateOrder: org.currency === 'USD' ? 'mdy' : 'dmy' });
    await finish(claimId, { lines, parsed });
  } catch (err) {
    if (err instanceof NoTextError || err instanceof UnreadablePdfError) {
      await finish(claimId, { error: err.message });
      return;
    }
    getLogger().error({ err, claimId }, 'Claim form reading failed');
    if (opts.finalAttempt) {
      await finish(claimId, { error: 'The form could not be read. Enter the values by hand, or ask an Admin to retry.' });
      return;
    }
    await setStatus({ ...claim, version: claim.version + 1 }, 'pending');
    throw err;
  }
}

/** Admin action: queue the form to be read again. */
export async function retryProcessing(ctx: Ctx, claimId: number) {
  return mutateClaim(ctx, claimId, undefined, async (trx, claim) => {
    if (claim.processing_status !== 'failed') throw conflict('not_failed', 'Only forms whose reading failed can be retried.');
    await trx.updateTable('claims').set({ processing_status: 'pending', processing_error: null }).where('id', '=', claimId).execute();
    await enqueueJob(trx, 'extract_claim', { claimId });
    await recordAudit(trx, ctx, { entityType: 'claim', entityId: claimId, claimId, action: 'claim.form_read_retried' });
  });
}
