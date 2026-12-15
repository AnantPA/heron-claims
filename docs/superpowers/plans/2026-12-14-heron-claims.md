# Heron Claims Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build the complete Heron Claims practical (brief items 1–16, technical requirements, and the five optional items) runnable with Docker Compose only.

**Architecture:** One backend image (Express 5 + TypeScript, ESM) runs two API containers, a worker, a migrator and a tools container; nginx load-balances the APIs and fronts a static React build. MySQL 8 holds all state including a transactional job queue; Redis carries Socket.IO fan-out, presence and rate limits; MinIO stores PDFs and CSV exports; Mailpit catches email.

**Tech Stack:** Node 24 (alpine), Express 5, Kysely + mysql2, zod, Luxon, pdfjs-dist (legacy build), pdf-lib (fixtures/seed), Socket.IO 4 + @socket.io/redis-adapter + @socket.io/redis-emitter, ioredis, rate-limiter-flexible, @aws-sdk/client-s3 + lib-storage, nodemailer, bcryptjs, multer, prom-client, swagger-ui-express, pino; Vitest + supertest. Frontend: React 19, Vite, react-router, @tanstack/react-query, Mantine (core, dates, notifications, modals), socket.io-client.

**Spec:** `docs/superpowers/specs/2026-12-14-heron-claims-design.md` (implements `task/README.md`).

## Global Constraints

- Every reviewer command is `docker compose …`; no host Node/make. Entry point `http://localhost:8080`.
- At least two API containers (`api-1`, `api-2`) behind nginx `lb`; liveness `GET /health/live`, readiness `GET /health/ready`.
- All configuration from environment variables (`backend/src/config.ts`, validated with zod at startup; fail fast).
- S3 via AWS SDK v3 only; `S3_ENDPOINT` optional (MinIO locally, unset on AWS), `forcePathStyle` when endpoint set.
- Upload: PDF only (`%PDF-` magic + `application/pdf`), max 10 MB (10 × 1024 × 1024 bytes).
- Loss types exactly: `Water damage`, `Fire`, `Theft`, `Storm`, `Accidental damage`, `Other`. Cover types: `Home`, `Contents`, `Landlord`. Priorities: `Low`, `Normal`, `High`, `Urgent`.
- States: `reported`, `in_assessment`, `information_requested`, `denied`, `approved`, `partly_paid`, `settled`.
- Rule operators: `equals`, `not_equals`, `greater_than`, `less_than`, `in`; combinators `AND`/`OR`; approvals 1–3; groups `adjusters`/`admins`/`users`.
- Default when no rule matches: 1 approval, group `adjusters`, priority `Normal`, rule name `Default rule`.
- Acknowledgement period default 5 business days; deadline 23:59 local on the Nth business day after the (weekend→Monday) received day.
- Public API rate limit default 120 requests/minute/key (`PUBLIC_API_RATE_LIMIT_PER_MINUTE`).
- Money: DECIMAL(14,2) in MySQL, integer minor units in code; serialized as strings `"1234.50"`.
- Every DB query on tenant data is scoped by `org_id`; cross-org access returns 404.
- Seed: 2 organisations, every role in each; large load: 200,000 claims into org 1 in < 10 minutes.

## Review Focus

1. Two users acting on the same claim at once (two API containers): stale `version` → 409, never a silent overwrite; concurrent payments never exceed payable → Task 7 test `concurrent payments cannot exceed payable`.
2. Forms that don't match the common layout (no colon, label on its own line, `3 Oct 2026`, amount without symbol, missing fields, no text layer) → Task 4 tests on generated variants + `pdf without text fails processing`.
3. Weekend/late-night receipt across timezones and DST → Task 3 tests `saturday receipt counts from monday`, `23:30 UTC sunday in Europe/London`, `dst week`.
4. Adjuster visibility leaking claims (list, detail, socket room join, export, comments/mentions) → Task 6 test `adjuster cannot see unassigned claim`, Task 10 `socket join denied`, Task 11 `export respects visibility`.
5. Large org (200k claims): list, counts, reports, export stay responsive and bulk-loaded overdue claims don't flood email → Task 13 load script sets `overdue_notified_at`; Task 15 timed check.

---

## File structure

```
docker-compose.yml            all services; YAML anchor for api-1/api-2
nginx/nginx.conf              lb: upstream api, websocket upgrade, / → frontend
mysql/init/01-test-db.sql     creates heron_test + grants
webhook-sink/server.mjs       logs received webhooks, GET / lists last 100
samples/                      brief samples + generated variant PDFs
backend/
  Dockerfile  package.json  tsconfig.json  vitest.config.ts
  src/config.ts               env schema → `config`
  src/server.ts               API entry (http + socket.io, graceful shutdown)
  src/worker.ts               worker entry (job runner, schedulers, metrics server)
  src/app.ts                  `createApp(): Express`
  src/db/{db.ts,types.ts,migrate.ts,migrations/001_init.sql}
  src/lib/{errors,money,time,crypto,s3,redis,mailer,logger,csv,cursor,metrics,ids}.ts
  src/extraction/{pdfText,parse,dates,amounts,lossType}.ts
  src/rules/{types,engine,schema,sql}.ts
  src/services/{context,audit,jobs,events,auth,users,orgs,policies,rules,apiKeys,webhooks,
                notifications,reports,exports,comments}.ts
  src/services/claims/{create,queries,visibility,values,workflow,approvals,payments,serialize}.ts
  src/jobs/{runner,handlers/extract,handlers/email,handlers/webhook,handlers/export,overdueScan}.ts
  src/realtime/{socket,publish}.ts
  src/http/middleware/{session,apiKey,roles,errors,upload,rateLimit,metrics,version}.ts
  src/http/routes/{auth,me,users,org,policies,claims,rules,apiKeys,webhooks,reports,exports,audit,health}.ts
  src/http/public/{router.ts,openapi.yaml}
  src/scripts/{migrate,seed,loadLarge,pdfFixtures}.ts
  test/unit/*.test.ts  test/integration/*.test.ts  test/helpers.ts
frontend/
  Dockerfile  nginx.conf  package.json  vite.config.ts  tsconfig.json  index.html
  src/{main,App,api,auth,socket,format,types}.tsx?
  src/pages/{Login,Claims,ClaimDetail,Policies,Rules,Users,ApiKeys,Webhooks,Reports,Exports,Audit,Settings,ProcessingFailures}.tsx
  src/components/{Layout,StateBadge,ConfidenceValue,Presence,ConflictBanner,RuleEditor,ClaimFilters,UploadClaim,...}.tsx
README.md
```

---

### Task 1: Compose skeleton, health, config, migrations

**Files:** Create `docker-compose.yml`, `nginx/nginx.conf`, `mysql/init/01-test-db.sql`, `backend/{Dockerfile,package.json,tsconfig.json,vitest.config.ts}`, `backend/src/{config,server,worker,app}.ts`, `backend/src/db/*`, `backend/src/lib/{logger,redis,s3,errors}.ts`, `backend/src/http/routes/health.ts`, `backend/src/http/middleware/errors.ts`.

**Interfaces — produces:**
- `config` object (fields: `port, databaseUrl, redisUrl, s3: {endpoint?, region, bucket, accessKeyId?, secretAccessKey?}, smtp: {host, port, from}, dobKey (32-byte hex), publicApiRatePerMinute, appBaseUrl, sessionTtlHours`).
- `db: Kysely<Database>`; `withTransaction<T>(fn: (trx) => Promise<T>)`.
- `AppError(status, code, message, details?)` + `notFound()`, `forbidden()`, `badRequest()`, `conflict()`; JSON error body `{ error: { code, message, details? } }`.
- `ensureBucket()`, `putObject(key, body, contentType)`, `getObjectStream(key)`, `uploadStream(key, stream, contentType)`, `checkS3()`.
- Migration runner `runMigrations()` applies `migrations/*.sql` in order inside `GET_LOCK('heron_migrations')`, records in `schema_migrations`.
- Schema (001_init.sql): all tables in spec §7 with indexes: claims `(org_id, received_at)`, `(org_id, state, received_at)`, `(org_id, ack_deadline_at)`, `(org_id, loss_type)`, `(org_id, policy_id)`, `(org_id, updated_at, id)`, `(state, overdue_notified_at, ack_deadline_at)`, `(org_id, processing_status)`; `claim_decisions (user_id, claim_id)`; `claim_approvers (user_id, claim_id)`; `jobs (status, run_at)`; `audit_events (org_id, created_at)`, `(claim_id, created_at)`; unique `policies (org_id, policy_number)`, `claims (org_id, number)`, `payments (claim_id, reference)`, `users (email)`.

- [ ] Step 1: Write `test/unit/config.test.ts`: `parseConfig({})` throws listing `DATABASE_URL`; valid env returns `publicApiRatePerMinute === 120` by default.
- [ ] Step 2: Implement config, db, lib, migration SQL, health routes (`/health/live` → 200 `{status:"ok"}`; `/health/ready` → 200 when `SELECT 1`, Redis `PING`, S3 `HeadBucket` succeed, else 503 with failing checks; 503 once SIGTERM received).
- [ ] Step 3: Compose: mysql (healthcheck `mysqladmin ping`), redis, minio + `minio-init` (`mc mb --ignore-existing`), mailpit (8025), migrate (`node dist/scripts/migrate.js`, `restart: "no"`), api-1/api-2 (healthcheck wget `/health/ready`, depends_on migrate `service_completed_successfully`), worker, frontend, lb (8080), webhook-sink (8090), tools (profile `tools`).
- [ ] Step 4: Verify: `docker compose up -d --build` → `curl localhost:8080/api/health/ready` returns 200 from both APIs (stop api-1, still 200).

### Task 2: Auth, sessions, users, organisation settings, audit + jobs primitives

**Files:** `services/{context,auth,users,orgs,audit,jobs}.ts`, `http/middleware/{session,roles}.ts`, routes `auth, me, users, org, audit`, `lib/crypto.ts`.

**Interfaces — produces:**
- `type Actor = { kind:'user'; user: SessionUser } | { kind:'api_key'; apiKey: {id, orgId, name, access} } | { kind:'system' }`; `type Ctx = { orgId: number; actor: Actor; now: Date }`.
- `SessionUser = { id, orgId, email, name, role: 'handler'|'adjuster'|'admin', timezone }`.
- `requireUser`, `requireRole(...roles)` middleware; `req.ctx: Ctx`.
- `recordAudit(trx, ctx, { entityType: 'claim'|'rule'|'api_key'|'payment'|'policy_dob'|..., entityId, claimId?, action, changes? })`.
- `enqueueJob(trx, type: JobType, payload, runAt?)`; `JobType = 'extract_claim'|'send_email'|'deliver_webhook'|'build_export'`.
- `hashToken(token)`, `randomToken(bytes)`, `encryptDob(iso)`, `decryptDob(blob)`, `hmacSha256(secret, body)`.

- [ ] Step 1: Integration test `auth.test.ts`: login wrong password → 401 `invalid_credentials`; login ok sets `heron_session` httpOnly cookie; `GET /api/me` returns user with timezone; logout invalidates; deactivated user → 401; 11th rapid failed login → 429.
- [ ] Step 2: Integration test `users.test.ts`: handler `POST /api/users` → 403; admin creates user with timezone; email duplicate → 409; `PATCH /api/me {timezone:"Not/AZone"}` → 400.
- [ ] Step 3: Integration test `org.test.ts`: admin updates timezone/currency/ackBusinessDays (1–30); handler → 403.
- [ ] Step 4: Implement; run tests.

### Task 3: Time and money maths

**Files:** `lib/time.ts`, `lib/money.ts`; tests `test/unit/time.test.ts`, `money.test.ts`.

**Interfaces — produces:** `computeReceipt(receivedAt: Date, tz: string, n: number) → { receivedDate: 'YYYY-MM-DD', deadlineAt: Date }`; `daysBetween(fromIso, toIso): number`; `localDate(d: Date, tz): string`; `toMinor("1,234.50"|number|string): number`; `fromMinor(n): string`; `formatMoney(minor, currency)`.

- [ ] Step 1: Tests: Monday 10:00 Europe/London n=5 → deadline next Monday 23:59:59.999 London; Saturday receipt n=5 → deadline Monday+5 business days (following-following Monday); `2026-12-13T23:30Z` (Sunday) in Europe/London → received Sunday → counts as Monday 14 Dec → n=1 deadline Tue 15 Dec 23:59:59.999 London; `2026-12-14T23:30Z` in Asia/Kolkata (Tue local) → receivedDate `2026-12-15`; DST week (`2026-03-27` Friday London n=1 → Monday 30 Mar 22:59:59.999Z); `daysBetween('2026-10-03','2026-10-10') === 7`; `toMinor('£18,450.00')` = 1845000; `fromMinor(78540)` = `'785.40'`.
- [ ] Step 2: Implement with Luxon; run tests.

### Task 4: Claim form reading

**Files:** `extraction/{pdfText,parse,dates,amounts,lossType}.ts`, `scripts/pdfFixtures.ts` (`makeClaimPdf(lines: string[]): Promise<Buffer>` via pdf-lib Helvetica), `samples/*` (3 originals + generated variants), tests `test/unit/extraction.test.ts`.

**Interfaces — produces:**
- `extractPdfLines(buf: Buffer): Promise<string[]>` (pdfjs text items grouped by page then y (tolerance 2pt), sorted by x, joined with single spaces; throws `NoTextError` when no text).
- `parseClaimForm(lines: string[]): Extraction` where `Extraction = { policyNumber, policyholderName, incidentDate, amountClaimed, lossType, description: Field<string|null> }` and `Field<T> = { value: T; confidence: number }` (amount as minor units, date ISO).

- [ ] Step 1: Tests on `sample-1.pdf`: policy `HH-3318402` ≥0.9, name `Helen Marsh`, date `2026-11-22`, amount 214500, loss `Water damage` ≥0.9, description starts `The pipe under`. `sample-2.pdf`: `CT-4471209`, `Tom Whitaker`, `2026-11-26`, 132000, loss `Theft` (inferred, 0.4–0.85), description `My bicycle was taken…`. `sample-3.pdf`: `LL-5590034`, `Priya Nair`, 78540, `Accidental damage`.
- [ ] Step 2: Tests on generated variants: label on next line; `Date of loss: 3 October 2026`; `03/10/2026`; `October 3, 2026`; `Amount: GBP 2,000`; `Claim amount: 450`; `Name of insured:`; `Cause of loss: Burst pipe` → Water damage; description mentioning `storm`/`fire`/`burglary`; missing amount → value null, confidence 0; unlabeled policy-number-shaped token → found with confidence ≤0.6; ambiguous `05/06/2026` confidence < unambiguous; PDF with only images/no text → `NoTextError`.
- [ ] Step 3: Implement; run tests.

### Task 5: Policies

**Files:** `services/policies.ts`, `routes/policies.ts`; test `integration/policies.test.ts`.

**Interfaces — produces:** `serializePolicy(row, viewer: Actor) → { id, policyNumber, policyholderName, coverType, excess, hasDateOfBirth, dateOfBirth? }` (dateOfBirth only for adjuster/admin users).

- [ ] Step 1: Tests: handler creates policy with DOB → response has `hasDateOfBirth:true` and no `dateOfBirth`; handler GET → no DOB; admin GET → `dateOfBirth:'1961-04-02'`; DOB stored encrypted (raw column ≠ plaintext); handler changes DOB → audit event `policy_dob.changed` without value; duplicate policy number in org → 409, same number in other org OK; adjuster `GET /api/policies` → 403; delete with linked claim → 409; excess negative → 400.
- [ ] Step 2: Implement; run tests.

### Task 6: Claims: upload, processing, values, list, detail, visibility

**Files:** `services/claims/{create,queries,visibility,values,serialize}.ts`, `jobs/handlers/extract.ts`, `http/middleware/upload.ts`, `routes/claims.ts` (upload, list, get, form, patch, processing-failures, retry); tests `integration/claims.test.ts`.

**Interfaces — produces:**
- `createClaim(ctx, { file: Buffer, fileName, externalReference? }) → ClaimRow` (stores S3, computes receipt with org tz + N, allocates `number` via `SELECT next_claim_number … FOR UPDATE`, reference `CLM-` + 6-digit pad, enqueues `extract_claim`, audits `claim.created`, emits change).
- `runExtraction(claimId)` (pending/processing → completed|failed; sets values + confidence + `suggested_policy_id`).
- `listClaims(ctx, filters: ClaimFilters, page) → { items, total }`; `ClaimFilters = { states?, approverId?, lossTypes?, policyId?, receivedFrom?, receivedTo?, overdue? , sort, dir }`.
- `applyVisibility(qb, ctx)` (adjuster: in_assessment & eligible & not acknowledger, or any decision by them).
- `getClaimForViewer(ctx, id) → ClaimDetail` (404 if not visible).
- `updateClaimValues(ctx, id, { version, values?, policyId? })`.
- `assertVersion(row, expected)` → 409 `version_conflict` "This claim was changed by someone else after you opened it…".

- [ ] Step 1: Tests: upload non-PDF → 415; 11 MB → 413; upload as adjuster → 403; upload sample-1 → 201 state `reported`, `processingStatus:'pending'`, deadline computed; run `runExtraction` → values filled with confidences; editing while pending → 409 `processing_in_progress`; PATCH with stale version → 409 `version_conflict`; PATCH ok bumps version and audits field changes; list filter by state/lossType/policy/date range/approver and sort by amount; overdue flag true for reported past deadline; org B user GET org A claim → 404; adjuster cannot see a reported claim (`adjuster cannot see unassigned claim`); text-less PDF → processing `failed` with error; admin `GET /api/claims/processing-failures` lists it and `POST /:id/retry-processing` requeues.
- [ ] Step 2: Implement; run tests.

### Task 7: Rules engine, workflow, approvals, payments

**Files:** `rules/{types,engine,schema,sql}.ts`, `services/rules.ts`, `routes/rules.ts`, `services/claims/{workflow,approvals,payments}.ts`; tests `unit/rules.test.ts`, `integration/{rules,workflow,payments}.test.ts`.

**Interfaces — produces:**
- `evaluateRules(rules: Rule[], facts: { amountClaimed: number(minor), lossType, coverType, daysFromIncident }) → Decision` where `Decision = { kind:'approval', ruleId|null, ruleName, approvalsRequired, group, userIds, priority } | { kind:'deny', ruleId, ruleName, reason }`.
- `conditionsToSql(conditions, combinator)` → Kysely expression for preview (same semantics; parity tests).
- `ruleSchema` (zod): ≥1 condition; numeric ops only on `amount_claimed`/`days_from_incident`; `in` takes array; group `users` needs ≥ N user ids, all active adjuster/admin in org.
- Workflow functions, all `(ctx, claimId, { version, ... })`: `acknowledge`, `setSettlementAmount`, `approve`, `deny`, `requestInformation`, `respond`, `reassign`, `recordPayment` (also used by public API, version optional), `markSettled`.
- Rule CRUD: `listRules`, `createRule`, `updateRule`, `deleteRule`, `reorderRules(ids)`, `previewRule(ctx, draft) → { total, matches: ClaimSummary[] (≤50) }`.

- [ ] Step 1: Unit tests: AND vs OR; first matching enabled rule wins; disabled skipped; none → default; `in` on loss type; `greater_than` amount boundary (equal is not greater); days condition; deny outcome; SQL parity — same 10 fixtures produce same matches through `conditionsToSql` on the test DB.
- [ ] Step 2: Integration `workflow.test.ts`: acknowledge requires policy+values (422 listing missing fields); acknowledge → in_assessment with rule name; auto-deny rule → denied with reason and email to acknowledger job; acknowledger (admin) cannot approve → 403 `acknowledger_cannot_approve`; approve before amount set → 422; two-approval rule: same user twice → 409, two different → approved and payable = settlement − excess floored at 0; amount change after one approval invalidates it (count back to 0) and emails that approver; request info → information_requested + email job to acknowledger; respond → rules re-run, approvals invalidated; deny → final (further actions 409 `invalid_state`); reassign replaces group with named adjusters and emails them, non-admin → 403; adjuster outside group → 403.
- [ ] Step 3: Integration `payments.test.ts`: payment on in_assessment → 409; partial → partly_paid; reaching payable → settled; exceeding → 422 `exceeds_payable`; duplicate reference → 409; `concurrent payments cannot exceed payable` (10 parallel requests of 30% → total ≤ payable); payable 0 → markSettled ok, payment rejected; webhook deliveries + audit rows created in the same transaction.
- [ ] Step 4: Integration `rules.test.ts`: CRUD/reorder/disable audited; handler → 403; invalid operator for field → 400; preview returns count and matches.
- [ ] Step 5: Implement; run tests.

### Task 8: Notifications and job runner

**Files:** `jobs/{runner,overdueScan}.ts`, `jobs/handlers/{email,webhook}.ts`, `services/notifications.ts`, `lib/mailer.ts`; tests `integration/jobs.test.ts`.

**Interfaces — produces:** `runWorker({ concurrency, pollMs })`; `claimJobs(limit)` (`FOR UPDATE SKIP LOCKED`); retry backoff `min(2^attempt × 10s, 1h)`, `max_attempts` 8 (webhooks) / 5 (email) / 3 (extract, export); stale `running` > 5 min → requeued. `scanOverdue(now)` marks `overdue_notified_at` and enqueues one email to all active admins per claim. Email builders: `needsApprovalEmail`, `deniedEmail`, `infoRequestedEmail`, `overdueEmail`, `mentionEmail`.

- [ ] Step 1: Tests: failing handler retried with backoff then `failed` with `last_error`; two concurrent `claimJobs` never return the same job; `scanOverdue` emails admins once (second scan no new job); acknowledged claim never flagged.
- [ ] Step 2: Implement; run tests.

### Task 9: API keys, public API, OpenAPI, webhooks (+ delivery log)

**Files:** `services/{apiKeys,webhooks}.ts`, `routes/{apiKeys,webhooks}.ts`, `http/middleware/{apiKey,rateLimit}.ts`, `http/public/{router.ts,openapi.yaml}`, `lib/cursor.ts`; tests `integration/{publicApi,webhooks}.test.ts`.

**Interfaces — produces:** key format `hk_` + 40 base62 chars, stored `sha256`, `prefix` = first 10 chars; `toPublicClaim(row)`; cursor = base64url JSON `{u: updatedAtIso, i: id}`; webhook body `{ id, type, createdAt, data: { claim, previousState?, newState?, payment? } }`, header `Heron-Signature: t=<unix>,v1=<hex hmac of "t.body">`.

- [ ] Step 1: Tests: no key → 401; revoked key → 401; read key POST → 403; list `changed_since` + `state` + cursor walks all pages without duplicates; create claim via multipart with `external_reference` → 201 and audit actor is the key; payment via API on approved claim → 201, on reported → 409; 121st request in a minute → 429 with `Retry-After`; `GET /public/v1/openapi.yaml` 200; webhook subscribed to `claim.approved` gets delivery row when approved, not when denied; delivery to a 500 endpoint retries; resend creates a new attempt; signature verifies.
- [ ] Step 2: Implement; run tests.

### Task 10: Live updates and presence

**Files:** `realtime/{socket,publish}.ts`, wired in `server.ts`, publish called from `services/events.ts` after commit; test `integration/realtime.test.ts`.

**Interfaces — produces:** `publishClaimChanged({ orgId, claimId, version, actorName })` → rooms `org:{orgId}` event `claims:changed {claimId}` and `claim:{claimId}` event `claim:changed {claimId, version, actorName}`; `publishToUser(userId, event, payload)`; client events `claim:watch {claimId}` (ack `{ok}` or `{error}`), `claim:unwatch`; server event `presence {claimId, viewers:[{id,name,role}]}`.

- [ ] Step 1: Tests (two socket.io servers on random ports sharing Redis): `socket join denied` for adjuster on unassigned claim; presence lists both users across the two servers; change published by server A reaches a client on server B.
- [ ] Step 2: Implement; run tests.

### Task 11: Reports, CSV export, audit page, comments with mentions, metrics

**Files:** `services/{reports,exports,comments}.ts`, `jobs/handlers/export.ts`, `lib/{csv,metrics}.ts`, routes `reports, exports, audit` (+ comments in claims), `http/middleware/metrics.ts`; tests `unit/csv.test.ts`, `integration/{reports,exports,comments}.test.ts`.

**Interfaces — produces:** `getReports(ctx, { from?, to? }) → { byState, byLossType, ackOnTimeByMonth: [{month, onTime, late, share}], paymentsByMonth: [{month, approvedCount, payable, paid, outstanding}], avgDaysToSettle }`; `createExport(ctx, filters) → Export`; CSV cell escaping prefixes `= + - @ \t \r` with `'`; `addComment(ctx, claimId, body)` parses `@[Name](userId)` tokens; `/metrics` Prometheus text.

- [ ] Step 1: Tests: report numbers on a fixed dataset (on-time share 2/3, avg days 4.5, outstanding = payable − paid); export of filtered list contains exactly the filtered rows with header; `export respects visibility` for adjuster; download before ready → 409; `escapeCsv('=SUM(A1)')` → `"'=SUM(A1)"`; comment mention of user who can't see claim → 422; mention emails the user; `/metrics` contains `http_requests_total`.
- [ ] Step 2: Implement; run tests.

### Task 12: Frontend

**Files:** all of `frontend/`.

**Pages / behaviour:**
- Login; layout with role-aware nav (Claims, Policies [handler/admin], Rules/Users/API keys/Webhooks/Reports/Audit/Processing failures/Settings [admin], Exports [all]); profile timezone menu.
- Claims list: filters (state multi, approver, loss type, policy search, received date range), sortable columns, pagination, deadline + overdue badge, priority, upload button (handler/admin), "Export CSV" of current filters; live refresh on `claims:changed` (debounced 500 ms).
- Claim detail: values with confidence + edited marker, inline edit form (reported/info-requested, handler/admin), policy picker with suggestion, PDF iframe, approval panel (rule, N, group, priority, approvals list, actions per role/state), Q&A, payments (record form, admin), comments with @mention autocomplete, history; presence avatars; live refresh unless dirty → banner; 409 → conflict modal with Reload.
- Policies CRUD with DOB rules; Rules list (reorder ↑↓, enable toggle, delete) + editor (conditions builder, AND/OR, outcome) + preview; Users; API keys (create shows key once, revoke); Webhooks (CRUD, secret, delivery log + resend); Reports (date range, tables + bars); Exports list (status live, download); Audit (filters, paging); Processing failures (retry); Settings.
- All datetimes in the user's timezone (Intl with `timeZone`), money with org currency.

- [ ] Step 1: `npm run build` (tsc + vite) passes with zero type errors.
- [ ] Step 2: Manual check in browser via Compose for each role (Task 15).

### Task 13: Seed and large load

**Files:** `scripts/{seed,loadLarge}.ts`.

- [ ] Step 1: Seed wipes tables, creates Org 1 "Harbour Mutual" (Europe/London, GBP, N=5) and Org 2 "Lakeside Insurance" (America/New_York, USD, N=3); users per role (+ extra adjusters/admin in org 1) password `Password123!`; deterministic demo API keys (one RW, one RO per org); policies; rules (urgent large-claim 2 adjusters, theft over threshold named users, auto-deny late reporting > 180 days, landlord admins); ~35 claims org 1 / ~12 org 2 spread over 4 months via services with `ctx.now` in the past, covering every state, an overdue claim, a failed-processing claim, a zero-payable settled claim, comments; webhook to `http://webhook-sink:8090/hooks`.
- [ ] Step 2: Large load inserts 200,000 claims (+ policies, decisions, payments, audit) in multi-row batches of 2,000 via one shared PDF object; sets `overdue_notified_at` on overdue ones; prints elapsed time. Must finish < 10 min (target < 3).

### Task 14: README

- [ ] Sections: overview, prerequisites, setup/seed/large-data commands, URLs (app, Mailpit, MinIO console, webhook sink, OpenAPI/Swagger), demo logins table, API keys per org + how to create one, API usage example (curl), tests command, architecture, Notes (priorities, extraction coverage, interpretations from spec §10, limitations).

### Task 15: End-to-end verification

- [ ] From a fresh clone: `docker compose up -d --build`, seed, `docker compose run --rm tools npm test` all green, large load < 10 min, list/report/export responsive at 200k, two APIs serving (`docker compose stop api-1` and app still works), Mailpit receives the three email kinds, webhook-sink receives deliveries, browser walkthrough per role with two sessions for presence/conflict.
