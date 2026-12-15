import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { PassThrough } from 'node:stream';
import { DateTime } from 'luxon';
import { getDb, withTransaction } from '../db/db.js';
import type { ClaimState, Export } from '../db/types.js';
import { PermanentJobError, type JobContext } from '../jobs/types.js';
import { csvRow } from '../lib/csv.js';
import { conflict, notFound } from '../lib/errors.js';
import { getObjectStream, uploadStream } from '../lib/s3.js';
import { publishToUser } from '../realtime/publish.js';
import { toSessionUser } from './auth.js';
import { filteredClaimsQuery, type ClaimFilters } from './claims/queries.js';
import { isOverdue, money } from './claims/serialize.js';
import { requireUserActor, userCtx, type Ctx } from './context.js';
import { enqueueJob } from './jobs.js';

const BATCH = 2000;

const STATE_LABELS: Record<ClaimState, string> = {
  reported: 'Reported',
  in_assessment: 'In assessment',
  information_requested: 'Information requested',
  denied: 'Denied',
  approved: 'Approved',
  partly_paid: 'Partly paid',
  settled: 'Settled',
};

function serialize(e: Export) {
  return {
    id: e.id,
    status: e.status,
    filters: e.filters,
    rowCount: e.row_count,
    error: e.error,
    createdAt: e.created_at.toISOString(),
    completedAt: e.completed_at?.toISOString() ?? null,
  };
}

/** Queues a CSV export of the claim list with these filters, as the requesting user sees it. */
export async function createExport(ctx: Ctx, filters: ClaimFilters) {
  const user = requireUserActor(ctx);
  const id = await withTransaction(async (trx) => {
    const res = await trx
      .insertInto('exports')
      .values({ org_id: ctx.orgId, user_id: user.id, filters: JSON.stringify(filters), created_at: ctx.now })
      .executeTakeFirstOrThrow();
    const exportId = Number(res.insertId);
    await enqueueJob(trx, 'build_export', { exportId });
    return exportId;
  });
  return serialize(await getDb().selectFrom('exports').selectAll().where('id', '=', id).executeTakeFirstOrThrow());
}

/** The user's own exports, newest first. */
export async function listExports(ctx: Ctx) {
  const user = requireUserActor(ctx);
  const rows = await getDb()
    .selectFrom('exports')
    .selectAll()
    .where('org_id', '=', ctx.orgId)
    .where('user_id', '=', user.id)
    .orderBy('created_at', 'desc')
    .orderBy('id', 'desc')
    .limit(50)
    .execute();
  return rows.map(serialize);
}

/** The finished file of one of the user's exports. */
export async function openExportDownload(ctx: Ctx, id: number) {
  const user = requireUserActor(ctx);
  const e = await getDb()
    .selectFrom('exports')
    .selectAll()
    .where('org_id', '=', ctx.orgId)
    .where('user_id', '=', user.id)
    .where('id', '=', id)
    .executeTakeFirst();
  if (!e) throw notFound('Export');
  if (e.status !== 'ready' || !e.file_key) throw conflict('export_not_ready', 'This export is not ready yet.');
  const stamp = DateTime.fromJSDate(e.completed_at ?? e.created_at, { zone: user.timezone }).toFormat('yyyyMMdd-HHmm');
  const { stream, contentLength } = await getObjectStream(e.file_key);
  return { stream, contentLength, fileName: `claims-${stamp}.csv` };
}

/**
 * Background job: writes the CSV. Rows are read in keyset batches (by claim id) and streamed
 * straight into a multipart upload, so memory stays flat even for hundreds of thousands of claims.
 * The same visibility rules as the list apply: it runs as the user who asked for it.
 */
export async function buildExport(exportId: number, job: JobContext): Promise<void> {
  const db = getDb();
  const e = await db.selectFrom('exports').selectAll().where('id', '=', exportId).executeTakeFirst();
  if (!e || e.status === 'ready') return;
  const userRow = await db.selectFrom('users').selectAll().where('id', '=', e.user_id).executeTakeFirst();
  if (!userRow || !userRow.active) throw new PermanentJobError('The user who asked for this export can no longer sign in.');
  const user = toSessionUser(userRow);
  const org = await db.selectFrom('organisations').select('currency').where('id', '=', e.org_id).executeTakeFirstOrThrow();
  await db.updateTable('exports').set({ status: 'running', error: null }).where('id', '=', exportId).execute();
  publishToUser(user.id, 'export:updated', { id: exportId, status: 'running' });

  try {
    const ctx = userCtx(user, job.now);
    const tz = user.timezone;
    const when = (d: Date | null) => (d ? DateTime.fromJSDate(d, { zone: tz }).toFormat('yyyy-MM-dd HH:mm') : null);
    const cur = org.currency;
    const key = `orgs/${e.org_id}/exports/${exportId}-${randomUUID()}.csv`;
    const out = new PassThrough();
    const upload = uploadStream(key, out, 'text/csv; charset=utf-8');
    upload.catch((err) => out.destroy(err));
    const write = async (chunk: string) => {
      if (!out.write(chunk)) await once(out, 'drain');
    };

    // A byte-order mark so spreadsheet apps read the file as UTF-8 (currency symbols, accents).
    await write('﻿');
    await write(
      csvRow([
        'Reference',
        'State',
        `Received at (${tz})`,
        'Received date',
        `Acknowledgement deadline (${tz})`,
        'Overdue',
        `Acknowledged at (${tz})`,
        'Form reading',
        'Policy number',
        'Policyholder',
        'Date of incident',
        'Type of loss',
        `Amount claimed (${cur})`,
        `Settlement amount (${cur})`,
        `Amount payable (${cur})`,
        `Amount paid (${cur})`,
        'Priority',
        'Approval rule',
        'External reference',
        `Last updated (${tz})`,
      ]),
    );

    const base = await filteredClaimsQuery(ctx, e.filters as ClaimFilters);
    let lastId = 0;
    let count = 0;
    for (;;) {
      const rows = await base
        .selectAll('c')
        .select('p.policy_number as linked_policy_number')
        .where('c.id', '>', lastId)
        .orderBy('c.id')
        .limit(BATCH)
        .execute();
      if (!rows.length) break;
      let chunk = '';
      for (const c of rows) {
        chunk += csvRow([
          c.reference,
          STATE_LABELS[c.state],
          when(c.received_at),
          c.received_date,
          when(c.ack_deadline_at),
          isOverdue(c, job.now) ? 'Yes' : 'No',
          when(c.acknowledged_at),
          c.processing_status,
          c.linked_policy_number ?? c.policy_number_text,
          c.policyholder_name,
          c.incident_date,
          c.loss_type,
          money(c.amount_claimed),
          money(c.settlement_amount),
          money(c.amount_payable),
          money(c.amount_paid),
          c.priority,
          c.approval_rule_name,
          c.external_reference,
          when(c.updated_at),
        ]);
      }
      await write(chunk);
      count += rows.length;
      lastId = rows[rows.length - 1].id;
      if (rows.length < BATCH) break;
    }
    out.end();
    await upload;
    await db
      .updateTable('exports')
      .set({ status: 'ready', row_count: count, file_key: key, completed_at: new Date() })
      .where('id', '=', exportId)
      .execute();
    publishToUser(user.id, 'export:updated', { id: exportId, status: 'ready' });
  } catch (err) {
    const final = job.attempt >= job.maxAttempts;
    const message = err instanceof Error ? err.message : String(err);
    await db
      .updateTable('exports')
      .set({ status: final ? 'failed' : 'queued', error: final ? message.slice(0, 1000) : null })
      .where('id', '=', exportId)
      .execute();
    publishToUser(user.id, 'export:updated', { id: exportId, status: final ? 'failed' : 'queued' });
    throw err;
  }
}
