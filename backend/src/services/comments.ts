import { getDb, withTransaction } from '../db/db.js';
import type { Claim } from '../db/types.js';
import { unprocessable } from '../lib/errors.js';
import { publishClaimChanged } from '../realtime/publish.js';
import { getVisibleClaim } from './claims/queries.js';
import { canViewClaim } from './claims/visibility.js';
import { requireUserActor, userCtx, type Ctx } from './context.js';
import { toSessionUser } from './auth.js';
import { mentionEmail, queueEmails } from './notifications.js';

/** Mentions are written `@[Display name](userId)` (the app's autocomplete inserts them). */
const MENTION_RE = /@\[([^\]\n]{1,200})\]\((\d{1,12})\)/g;

export function parseMentions(body: string): number[] {
  return [...new Set([...body.matchAll(MENTION_RE)].map((m) => Number(m[2])))];
}

/** Active users of the organisation who can see this claim (the people who can be mentioned). */
async function usersWhoCanSee(claim: Claim) {
  const users = await getDb().selectFrom('users').selectAll().where('org_id', '=', claim.org_id).where('active', '=', 1).orderBy('name').execute();
  const out = [];
  for (const u of users) {
    if (u.role !== 'adjuster' || (await canViewClaim(getDb(), userCtx(toSessionUser(u)), claim))) out.push(u);
  }
  return out;
}

export async function mentionableUsers(ctx: Ctx, claimId: number) {
  const claim = await getVisibleClaim(ctx, claimId);
  return (await usersWhoCanSee(claim)).map((u) => ({ id: u.id, name: u.name, role: u.role }));
}

/**
 * Adds a comment. Mentioned people must be able to see the claim; they are emailed. Comments
 * don't change the claim itself (no version bump, so they never cause edit conflicts) but viewers
 * are told so the comment appears live.
 */
export async function addComment(ctx: Ctx, claimId: number, body: string) {
  const author = requireUserActor(ctx);
  const claim = await getVisibleClaim(ctx, claimId);
  const mentioned = parseMentions(body);
  const allowed = mentioned.length ? await usersWhoCanSee(claim) : [];
  const notAllowed = mentioned.filter((id) => !allowed.some((u) => u.id === id));
  if (notAllowed.length) {
    const names = [...body.matchAll(MENTION_RE)].filter((m) => notAllowed.includes(Number(m[2]))).map((m) => m[1]);
    throw unprocessable('cannot_mention', `${[...new Set(names)].join(', ')} can't see this claim, so they can't be mentioned.`, { userIds: notAllowed });
  }
  const commentId = await withTransaction(async (trx) => {
    const res = await trx.insertInto('claim_comments').values({ claim_id: claim.id, user_id: author.id, body, created_at: ctx.now }).executeTakeFirstOrThrow();
    const id = Number(res.insertId);
    for (const userId of mentioned) await trx.insertInto('claim_comment_mentions').values({ comment_id: id, user_id: userId }).execute();
    const recipients = allowed.filter((u) => mentioned.includes(u.id) && u.id !== author.id).map((u) => ({ id: u.id, email: u.email, name: u.name }));
    await queueEmails(trx, recipients, (r) => mentionEmail(r, claim, author.name, body.replace(MENTION_RE, '@$1')));
    return id;
  });
  publishClaimChanged({ orgId: ctx.orgId, claimId: claim.id, version: claim.version, actorName: author.name });
  const people = await getDb().selectFrom('users').select(['id', 'name']).where('id', 'in', [author.id, ...mentioned]).execute();
  const person = (id: number) => ({ id, name: people.find((p) => p.id === id)?.name ?? 'Unknown user' });
  return { id: commentId, user: person(author.id), body, mentions: mentioned.map(person), createdAt: ctx.now.toISOString() };
}
