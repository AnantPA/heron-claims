# Heron Claims — Design

Date: 2026-12-14
Source brief: `task/README.md` (practical for an interview). Sample forms: `task/samples/*.pdf`.

## 1. Intent

Build the whole Heron Claims practical from scratch: a multi-tenant B2B app where home insurers'
claim handlers upload claim-form PDFs, the system reads them, per-organisation approval rules decide who
signs off, adjusters assess and approve, and admins record (instalment) payments. Partner systems use a
public API and webhooks. The reviewer runs **exactly the README commands** on a clean Ubuntu 24.04 box
with only Docker Engine 27 + Compose v2, so everything must build and run inside Docker.

The user's instruction: implement **every** requirement in the brief, including the optional
"If you have time" items, without silent errors, and **nothing that the brief does not describe**.

## 2. Goals, non-goals, anti-goals

Goals
- Every numbered requirement 1–16, every technical requirement, and all five optional items (§9 checklist).
- Correctness under concurrency: two API containers + worker sharing MySQL/Redis.
- Org isolation everywhere (every query scoped by `org_id`).
- Regulated data handled carefully: DOB encrypted at rest and never sent to Handlers or partners.

Non-goals (not in the brief)
- OCR / scanned documents. SSO, MFA, password reset by email, user invitations by email.
- Public holidays in the business-day calculation (brief says Monday–Friday only).
- Currency conversion (all amounts are in the organisation's currency).

Anti-goals (would make this a failure even if it "works")
- App fails to start from a fresh clone with the README commands.
- A webhook/email silently lost because a process died between DB commit and enqueue.
- Payments exceeding the amount payable under a race between two API containers.
- One organisation seeing another's data.

## 3. Constraints (from the brief)

- Backend: Node.js + TypeScript + Express + MySQL 8. Frontend: React + TypeScript. Redis allowed.
- Docker Compose runs: API (≥2 containers behind one entry point), worker(s), frontend, MySQL,
  S3-compatible storage (MinIO), SMTP catcher (Mailpit).
- LB has a liveness and a readiness endpoint.
- AWS-ready: AWS SDK v3 for S3, all config in env vars.
- Extraction runs locally, no external services / keys.
- Seed: 2 orgs, each with ≥1 user per role, policies, a few rules, claims in different states.
- Large load: 200,000 claims into org 1 in < 10 minutes.
- No Node or make on the host: every command is `docker compose ...`.

## 4. Approaches considered

**Background work**
1. *BullMQ on Redis*: mature, but enqueue happens after the DB commit — a crash between commit and
   enqueue loses an email/webhook (dual write).
2. *MySQL `jobs` table (transactional outbox + queue)* — **chosen**. Jobs are inserted in the same
   transaction as the business change; workers claim them with `SELECT … FOR UPDATE SKIP LOCKED`
   (MySQL 8), retry with backoff, and recover stale locks. No dual write, inspectable, one less moving part.
3. Polling business tables per feature: scattered, harder to retry uniformly.

**Live updates across two API containers**
1. *Socket.IO + Redis adapter* — **chosen**: rooms per org/claim, `fetchSockets()` gives cross-node
   presence, `@socket.io/redis-emitter` lets the worker publish. Client uses websocket transport only,
   so nginx needs no sticky sessions.
2. Server-Sent Events + Redis pub/sub: presence would need a hand-built heartbeat registry.

**Data access**: Kysely (typed query builder) over mysql2 — **chosen** for compile-time checking of
a large surface; schema in plain SQL migration files with a small runner. (Prisma: heavy engine
binaries, weaker raw-SQL ergonomics for reports; Knex: untyped.)

**UI kit**: Mantine v7 — **chosen** for data-dense admin screens (tables, selects, date pickers,
modals, notifications) with little custom CSS.

## 5. Architecture

```
            host :8080
               │
            [lb] nginx ── /            → [frontend] nginx serving the Vite build
               │          /api/*, /public/*, /socket.io/*, /metrics → upstream
               ├──────────────► [api-1] Express (:3000)
               └──────────────► [api-2] Express (:3000)
 [worker] job runner + schedulers (extraction, email, webhooks, exports, overdue scan)
 [mysql] 8.0   [redis] 7   [minio] + [minio-init]   [mailpit] (:8025 UI)
 [migrate] one-shot, runs before api/worker      [tools] (profile) seed / load / tests
 [webhook-sink] tiny receiver that logs deliveries (:8090) — test tooling only
```

- One backend image runs `api`, `worker`, `migrate` and `tools` with different commands.
- nginx upstream has both APIs with `proxy_next_upstream` so one API down does not break the app.
- Health: `GET /health/live` (process up) and `GET /health/ready` (MySQL, Redis, S3 reachable; 503
  while draining on SIGTERM). Compose healthchecks use readiness; nginx waits for healthy APIs.
  nginx also proxies `/health/*` so they are reachable on :8080, and every API response carries
  `X-Served-By` (container hostname) so the load balancing is visible.
- Metrics: each API container serves `/metrics` (also reachable through nginx, one instance per
  request); the worker serves its own on `:9100/metrics` inside the network. Prometheus would scrape
  each container directly.

## 6. Domain decisions

### Users, auth, tenancy
- Email unique across the deployment; sign-in with email + password (bcrypt). Opaque session token in
  an httpOnly, SameSite=Lax cookie; sessions stored hashed in MySQL (works across both APIs).
- Each user has a timezone (set by Admin, editable by the user); timestamps are shown in the user's
  timezone. Business rules (received day, deadline, days-from-incident) use the **organisation's** timezone.
- Login attempts are rate-limited per IP+email (Redis).
- Admin user management: create (with initial password), edit name/role/timezone, deactivate/reactivate.

### Policies
- Fields: policy number (unique per org), policyholder name, date of birth, cover type
  (Home/Contents/Landlord), excess (≥ 0). Handlers/Admins create and edit (no delete: not in the brief).
- DOB encrypted with AES-256-GCM (key from env). Handlers can set/change it but responses to Handlers
  only carry `hasDateOfBirth`. Adjusters see DOB on the policy shown in a claim they can see; Admins
  everywhere. Partners never get it. DOB changes are audited (who/when, not the value).

### Claims and form reading
- Upload: PDF only (magic bytes `%PDF-` + MIME), ≤ 10 MB; stored in S3 under `orgs/{org}/claims/{uuid}.pdf`.
  Creates a claim in **Reported** with `received_at` (UTC) and the derived local `received_date` and
  acknowledgement deadline. A per-org human reference `CLM-000123`.
- Extraction job: pdfjs-dist text items grouped into lines by y-position → parser:
  - label synonyms: policy number/no./#/ref; policyholder/insured/name of insured/claimant;
    date of incident/loss/damage/event, incident/loss date; amount claimed/total claimed/claim amount/total;
    type/cause/nature of loss; description/what happened/details/circumstances.
  - label separators `:`, `-`, `.`, or plain whitespace; value on the same line or on the next line.
  - dates: ISO, `3 Oct 2026`, `3 October 2026`, `October 3, 2026`, `03/10/2026` (UK d/m/y), `3-Oct-2026`,
    `03.10.2026`; amounts with/without £/$/€/GBP, commas, decimals.
  - loss type: an explicit label mapped to the 6 categories, else keyword scoring of the description
    (Water damage, Fire, Theft, Storm, Accidental damage, else Other).
  - confidence per field 0–1 from how it was found (labelled + well-formed high; unlabelled/ambiguous
    lower; guessed type from keywords by score margin; missing → null with 0).
- Processing status: pending → processing → completed | failed (error shown; e.g. no text layer).
  Values are not editable and the claim can't be acknowledged until reading finishes (completed **or failed**).
  When reading fails (no text layer, parser error after 3 attempts) the Handler types the values in by hand
  and acknowledges as usual; Admins can also retry reading from the processing-failures view.
- Extraction output is kept immutable; current values are separate. UI shows each value with its
  confidence and an "edited" marker when a user changed it.
- Handler links a policy from the org's list (the policy matching the read policy number is suggested).

### Workflow
States: reported, in_assessment, information_requested, denied (final), approved, partly_paid, settled (final).

| Action | Who | From | Result |
|---|---|---|---|
| Edit values / link policy | Handler, Admin | reported, information_requested | values change |
| Acknowledge | Handler, Admin | reported (reading done; policy, incident date, amount, loss type set) | rules evaluated → in_assessment or denied (auto) |
| Set settlement amount | anyone in approver group | in_assessment | amount set; existing approvals invalidated |
| Approve | approver in group, not the acknowledger, not already approved current amount | in_assessment, amount set | approval recorded; when N distinct valid approvals → approved, payable = max(0, settlement − excess) |
| Deny (reason) | approver in group | in_assessment | denied |
| Request information (comment) | approver in group | in_assessment | information_requested |
| Answer & send back | Handler, Admin | information_requested | rules re-evaluated → in_assessment or denied; approvals from before are invalidated |
| Reassign approvals | Admin | in_assessment only | approver group replaced by named adjusters (≥ N); approvals by users kept in the new group still count; new approvers emailed |
| Record payment | Admin, API key (read-write) | approved, partly_paid | partly_paid or settled; sum never exceeds payable |
| Mark settled | Admin | approved with payable = 0 | settled |

- Approver group: all Adjusters, all Admins, or named users. Adjusters see claims waiting for them
  (in_assessment, in their group, not yet approved by them) and claims they decided (approve/deny/ask).
- Every claim mutation from the UI carries the claim `version` it was loaded at; a stale version → 409
  and the UI says someone else changed it and offers Reload. Version increments on every change.

### Approval rules
- Conditions on: amount claimed, type of loss, policy cover type, days from incident to received.
  Operators: equals, does not equal, greater than, less than (numeric fields), is one of. Combined with AND or OR.
  At least one condition.
- One outcome: require N (1–3) approvals from a group (Adjusters / Admins / named users) with priority
  (Low/Normal/High/Urgent), or deny automatically with a reason.
- Checked on acknowledge and on return from information requested, enabled rules in Admin order, first
  match wins; none match → 1 approval from any Adjuster, Normal. The claim stores the deciding rule's
  id and a name snapshot ("Default rule" otherwise) and shows it.
- Admins add, edit, reorder (drag or up/down), enable/disable, delete. All audited.
- **Preview (optional item):** the draft conditions are compiled to SQL and run against the org's
  existing claims; shows match count and the first 50 matches. Same semantics as the JS evaluator
  (shared test cases).

### Payments
- Amount > 0, date, reference (unique per claim, to stop an accidental double entry). Row lock on the
  claim (`SELECT … FOR UPDATE`) so the running total never exceeds the amount payable across containers.
- API payments default the date to today in the org's timezone if not given.

### Acknowledgement deadline
- Received day = local date in org timezone; Saturday/Sunday → following Monday. Deadline = 23:59:59.999
  local on the Nth business day after that day (Luxon, DST-safe), stored in UTC at receipt.
  N = org setting (default 5) at the time of receipt.
- Overdue = still `reported` and now > deadline (computed at query time, shown in list/detail).
- Worker scans every minute for newly overdue claims, marks `overdue_notified_at`, emails all Admins once per claim.
- Days from incident to receipt = calendar days from incident date to actual local received date.

### Claim list and detail
- Filters: state (multi), approver, type of loss, policy, received date range. Sort: received, deadline,
  amount, priority, state, reference. Offset pages with total count (indexed; fine at 200k).
- Detail: values + confidence, the PDF (streamed through the API), policy (DOB per role), approval
  requirement and approvals, payments, Q&A, comments, history, live presence.

### Live updates
- Rooms `org:{id}` (list viewers) and `claim:{id}` (detail viewers; joining checks access). After every
  committed change the API/worker emits `claim.changed {id, version, actor}`; clients refetch through
  the REST API (so visibility rules always apply). Detail page auto-refreshes unless the user has unsaved
  edits, in which case it shows "changed by X — reload".
- Presence: `fetchSockets()` on the claim room across both APIs → list of other viewers.

### Public API (`/public/v1`)
- API keys (Admin): name, read-only or read-write, shown once, stored as SHA-256 hash, revocable, audited.
- `GET /claims` (filters `state`, `changed_since`; cursor pagination over `(updated_at, id)`),
  `GET /claims/{id}`, `POST /claims` (multipart PDF + optional `external_reference`),
  `POST /claims/{id}/payments` (amount, payment_reference, optional date).
- Rate limit: 120 requests/minute per key (env-configurable), Redis-backed; 429 with `Retry-After`
  and `RateLimit-*` headers. Read-only keys get 403 on writes.
- OpenAPI 3.1 at `/public/v1/openapi.yaml` (also in the repo) and Swagger UI at `/public/docs`.
- Changes through the API are audited with the key that made them.

### Webhooks
- Admin registers URL + subscribed events (`claim.status_changed`, `claim.approved`,
  `claim.payment_recorded`); per-webhook secret; HMAC-SHA256 signature header; JSON body with event id,
  type, timestamp and the claim (same shape as the public API).
- Deliveries are rows + jobs created in the change's transaction; retries with exponential backoff.
- **Delivery log (optional item):** per webhook, each delivery with status, attempts, response code,
  error; "Send again" re-queues it.

### Email (Mailpit)
- Needs approval → each user in the approver group (on entering assessment, on reassign, and when their
  approval was invalidated by an amount change). Denied / information requested → the acknowledging
  Handler. Overdue → all Admins. Mentions (optional item) → the mentioned user.

### Reports (Admin) and CSV export
- Date range over received date. Claims by state, by type of loss; % acknowledged on time per month of
  receipt (on time = acknowledged ≤ deadline; late = acknowledged after or still unacknowledged past
  deadline; not-yet-due excluded); per month: total paid (by payment date) and total still payable
  on approved claims at the end of that month (payable of claims approved by then minus payments made
  by then); average days received → settled (claims settled in the range).
  The date range filters received date for the claim reports and the months shown for the payments report.
- CSV export of any filtered claim list (each user exports what they can see): async job streams rows
  in keyset batches to S3 via multipart upload; export list shows status; download when ready
  (live notification). CSV-injection-safe cells.

### Audit
- `audit_events`: actor (user, API key, or system), entity, action, field changes, time.
  Covers claims (every change), approval rules, API keys, payments, DOB changes.
  Claim history on the detail page; Admin audit page with filters.

### Organisation settings
- Timezone (IANA), currency (ISO 4217), acknowledgement period N (1–30 business days).

### Optional items (all included)
1. Rule preview (above). 2. Webhook delivery log + resend (above). 3. Admin view of processing failures
   with "retry reading". 4. Prometheus `/metrics` (HTTP, jobs, extraction, webhooks; queue depth) on API
   and worker. 5. Claim comments with @mentions (only users who can see the claim can be mentioned;
   mentioned users are emailed; comments update live).

## 7. Data model (MySQL)

organisations, users, sessions, policies, claims, claim_documents (extracted text), claim_approvers,
claim_decisions (approve/deny/request_info; `invalidated_at`, `settlement_revision`), claim_messages
(questions/answers), claim_comments + claim_comment_mentions, payments, approval_rules,
approval_rule_users, api_keys, webhooks, webhook_deliveries, jobs, exports, audit_events,
schema_migrations. Money as DECIMAL(14,2) in the DB, integer minor units in code.

## 8. Testing

- Unit (Vitest): extraction (samples + generated variants), deadline maths (weekends, DST, N), rules
  engine and SQL preview parity, money, CSV escaping, webhook signing.
- Integration (Vitest + supertest against the Compose MySQL/Redis/MinIO, separate test DB): auth, org
  isolation, role permissions, full workflow, optimistic locking 409, payment cap under concurrent
  requests, public API keys/rate limit/cursor pagination.
- Run: `docker compose run --rm tools npm test`.

## 9. Requirement checklist (brief → design)

| # | Requirement | Where |
|---|---|---|
| 1 | Email/password sign-in; user timezone | §6 Users |
| 2 | Policies; DOB hidden from Handlers after save, visible to Adjusters/Admins | §6 Policies |
| 3 | PDF ≤10 MB upload → Reported, received time, S3 | §6 Claims |
| 4 | Text extraction, 5 fields + description, loss type, confidence, status, corrections, link policy, local only | §6 Claims |
| 5 | States, settlement amount by group, approvals invalidated on change, info request loop, deny final, different approvers, acknowledger can't approve, reassign | §6 Workflow |
| 6 | Rules: conditions/operators/AND-OR, outcome, order, first match, default, CRUD/reorder/disable, deciding rule shown | §6 Rules |
| 7 | Payable = settlement − excess ≥ 0, payments by Admin/API, never over, Partly paid/Settled, settle at 0 | §6 Payments |
| 8 | N business days, org tz, weekend receipt, overdue, days incident→receipt | §6 Deadline |
| 9 | Filters, sort, paging, overdue + deadline, detail view | §6 List/detail |
| 10 | Live updates, presence, no silent overwrite | §6 Live updates |
| 11 | API keys RO/RW, revoke, list/get/create/payment, cursor, rate limit 429, OpenAPI | §6 Public API |
| 12 | Webhooks for 3 events | §6 Webhooks |
| 13 | 3 email notifications | §6 Email |
| 14 | 4 reports, date filter, async CSV export of any filtered list | §6 Reports |
| 15 | Audit: claims, rules, API keys, payments, DOB; API key shown | §6 Audit |
| 16 | Org settings | §6 Org settings |
| T | Compose incl. 2 APIs + LB, worker, MinIO, Mailpit; live/ready; AWS SDK + env; seed; 200k < 10 min | §5, seed/load scripts |
| S | README: commands, demo logins, API key how-to, OpenAPI location, tests, Notes | README |
| O | 5 optional items | §6 Optional |

## 10. Calls made by the builder (user may overturn)

- CSV export available to every role, scoped to the claims that role can see.
- Deadline fixed at receipt using the org's N/timezone at that moment.
- Approvals given before an information request don't carry over when the claim comes back.
- Only approving is blocked for the acknowledger (the brief's wording); deny/ask are allowed if in the group.
- Reassign targets are Adjusters; payment references unique per claim.
- Rules are validated on save: N ≤ number of people in the group. If the acknowledger exclusion leaves too
  few eligible approvers on a claim, an Admin reassigns it.
- Build order: Compose + core workflow first, then API/webhooks/email/reports, then the optional items.
- `webhook-sink` container added as test tooling (not a product feature).
- Seed wipes and recreates demo data each time it runs.
