# Heron Claims

Heron Claims is a claims-handling app for home insurers. Handlers upload claim forms and the app reads them. Approval rules decide who signs off each claim. Adjusters assess and approve, and Admins pay, often in instalments. Partner systems connect through a public API and webhooks.

Built with Node.js 24, TypeScript, Express 5, MySQL 8.4, Redis 7, MinIO (S3), React 19 and Mantine. Everything runs in Docker Compose.

## Run it

You need Docker Engine with Compose v2. The app uses ports 8080, 8025, 8090 and 9090 on localhost.

**1. Build and start everything.** The first build takes a few minutes.

```bash
docker compose up -d --build
```

**2. Load the demo data.** This creates two organisations with users, policies, approval rules and 47 claims covering every state.

```bash
docker compose run --rm tools npm run seed
```

**3. Open <http://localhost:8080>** and sign in with one of the [demo logins](#demo-logins).

### Large data (200,000 claims)

```bash
docker compose run --rm tools npm run load:large
```

Run it after the seed. It adds 200,000 claims to Harbour Mutual, plus 20,000 policies, payments, decisions and audit entries. It took **under 2 minutes** (115 seconds) on a laptop running Docker Desktop; the brief allows 10. Each run adds another 200,000; to start again, run the seed, which wipes all data first. Set `LOAD_CLAIMS` to load a different number, for example `docker compose run --rm -e LOAD_CLAIMS=50000 tools npm run load:large`.

### Tests

```bash
docker compose run --rm tools npm test
```

This runs 207 unit and integration tests with Vitest, in about a minute. The integration tests use the real MySQL, Redis, MinIO and Mailpit containers. They use a separate `heron_test` database and Redis database 1, so they never touch the demo data.

### Stop or reset

```bash
docker compose down        # stop, keep the data
docker compose down -v     # stop and delete all data
```

## Where things are

| What | Where |
|---|---|
| The app | <http://localhost:8080> |
| Emails the app sends (Mailpit) | <http://localhost:8025> |
| Webhooks received by the demo webhook | <http://localhost:8090> |
| Public API docs (Swagger UI) | <http://localhost:8080/public/docs/> |
| OpenAPI description | <http://localhost:8080/public/v1/openapi.yaml> (source: [`backend/src/http/public/openapi.yaml`](backend/src/http/public/openapi.yaml)) |
| Liveness / readiness of an API container (through the load balancer) | <http://localhost:8080/health/live>, <http://localhost:8080/health/ready> |
| Liveness of the load balancer itself | <http://localhost:8080/lb/health> |
| Prometheus metrics (API container) | <http://localhost:8080/metrics> |
| Stored claim forms (MinIO console) | <http://localhost:9090>, user `heron`, password `heron-minio-secret` |

## Demo logins

Every seeded user has the password **`Password123!`**.

**Harbour Mutual** (Europe/London, GBP, 5 business days to acknowledge)

| Role | Email | Name |
|---|---|---|
| Admin | `admin@harbour.example` | Amara Okafor |
| Admin | `admin2@harbour.example` | Rhys Morgan |
| Handler | `handler@harbour.example` | Hannah Price |
| Handler | `handler2@harbour.example` | Owen Hughes (Europe/Dublin) |
| Adjuster | `adjuster@harbour.example` | Priya Nair |
| Adjuster | `adjuster2@harbour.example` | Daniel Clarke |
| Adjuster | `adjuster3@harbour.example` | Grace Whitfield (America/New_York) |

**Lakeside Insurance** (America/New_York, USD, 3 business days to acknowledge)

| Role | Email | Name |
|---|---|---|
| Admin | `admin@lakeside.example` | Marcus Reed |
| Handler | `handler@lakeside.example` | Elena Torres |
| Adjuster | `adjuster@lakeside.example` | Jordan Blake |
| Adjuster | `adjuster2@lakeside.example` | Kim Nguyen (America/Chicago) |

A few seeded claims worth opening, as `admin@harbour.example`:
- **CLM-000020**: half approved; signing in as `adjuster3@harbour.example` gives the second approval.
- **CLM-000027**: a scanned form the app couldn't read; it is also overdue.
- **CLM-000010**: created and paid through the public API.

## API keys

**To get a key for an organisation,** sign in as that organisation's Admin and go to **API keys → Create key**. Choose read-only or read and write. The key is shown once.

The seed also creates fixed demo keys, so you can try the API straight away:

| Organisation | Access | Key |
|---|---|---|
| Harbour Mutual | Read and write | `hk_HarbourReadWrite000000000000000000000000` |
| Harbour Mutual | Read only | `hk_HarbourReadOnly0000000000000000000000000` |
| Lakeside Insurance | Read and write | `hk_LakesideReadWrite00000000000000000000000` |
| Lakeside Insurance | Read only | `hk_LakesideReadOnly000000000000000000000000` |

Send the key as `Authorization: Bearer <key>`, or as `X-API-Key: <key>`.

```bash
KEY=hk_HarbourReadWrite000000000000000000000000

# List claims, filtered by state and "changed since"; follow next_cursor for the next page
curl -H "Authorization: Bearer $KEY" \
  "http://localhost:8080/public/v1/claims?state=approved,partly_paid&changed_since=2026-01-01T00:00:00Z&limit=20"

# Get one claim (use an id from the list)
curl -H "Authorization: Bearer $KEY" http://localhost:8080/public/v1/claims/<id>

# Create a claim by uploading a claim form, with an optional external reference
curl -H "Authorization: Bearer $KEY" -F "file=@backend/samples/sample-1.pdf;type=application/pdf" \
  -F "external_reference=BRK-1001" http://localhost:8080/public/v1/claims

# Record a payment on an Approved or Partly paid claim (date is optional; it defaults to today)
curl -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" \
  -d '{"amount":"250.00","payment_reference":"BACS-1234","date":"2026-12-14"}' \
  http://localhost:8080/public/v1/claims/<id>/payments
```

**Rate limit:** 120 requests a minute for each key, set by `PUBLIC_API_RATE_LIMIT_PER_MINUTE` in `docker-compose.yml`. Every response carries `RateLimit-Limit`, `RateLimit-Remaining` and `RateLimit-Reset`. Past the limit, the API answers `429` with a `Retry-After` header.

## Webhooks

The seed registers a webhook for Harbour Mutual that posts to a small receiver in the stack. Open <http://localhost:8090> to see what arrived. Admins manage webhooks under **Webhooks**, which also has the delivery log with **Send again**.

Each delivery is a JSON `POST` with these headers:
- `Heron-Event`: the event name.
- `Heron-Signature`: `t=<unix seconds>,v1=<hex HMAC-SHA256 of "<t>.<raw body>">`, signed with the webhook's secret.

Failed deliveries are retried with increasing waits.

Webhooks can't be sent to private addresses: loopback, private networks, link-local addresses (including cloud metadata), or names that resolve to them. This is checked when a webhook is saved and again on every delivery, against the address actually connected to. Otherwise an Admin could point one at the database or another container and read the answers in the delivery log. The demo receiver is let through by `WEBHOOK_ALLOWED_HOSTS` in `docker-compose.yml`.

## Trying it behind the load balancer

nginx on port 8080 spreads requests over two API containers, `api-1` and `api-2`. Live updates also work across both, because Socket.IO is linked through Redis. To see failover, stop one container and keep using the app:

```bash
docker compose stop api-1
docker compose start api-1
```

A separate `worker` container runs the background jobs: reading forms, emails, webhooks, CSV exports and the overdue check.

## How it's built

```
browser ──► nginx :8080 ──┬─► frontend (static React build)
                          ├─► api-1 ─┐
                          └─► api-2 ─┼─► MySQL 8.4   (all data, plus the jobs queue)
                                     ├─► Redis 7     (live updates between containers, rate limits, who's viewing)
                          worker ────┼─► MinIO       (claim forms, CSV exports; AWS SDK v3)
                                     └─► Mailpit     (SMTP)
```

- **Background jobs go through a transactional outbox.** A `jobs` table in MySQL is written in the same transaction as the change that triggers the job. The worker claims jobs with `SELECT … FOR UPDATE SKIP LOCKED`. So an email or webhook is never lost and never sent for a change that rolled back. Failed jobs are retried with growing waits.
- **Edits can't silently overwrite each other.** Every claim has a version number, and every action sends the version the user loaded. If someone else saved first, the API answers `409`, and the page shows who changed the claim, with a Reload button. A form left open while someone else changes the claim is flagged straight away, through the live update.
- **All configuration is in environment variables** (see `x-backend-env` in [`docker-compose.yml`](docker-compose.yml)). Storage uses the AWS SDK, so on AWS the same code points at S3 by changing `S3_ENDPOINT` and the credentials.
- **Dates of birth are encrypted at rest** (AES-256-GCM). The API never sends them to Handlers.

Code layout:

| Folder | Contents |
|---|---|
| `backend/src/http` | Express routes for the app API (`/api`), the public API (`/public/v1`) and health checks |
| `backend/src/services` | Business rules |
| `backend/src/extraction` | Claim form reading |
| `backend/src/rules` | The approval rule engine |
| `backend/src/jobs` | The worker's job handlers |
| `backend/src/db/migrations` | Schema |
| `backend/test` | Unit and integration tests |
| `frontend/src` | The React app |

## Notes

### What I prioritised

1. **Correctness of the workflow and money.**
   - Every state change goes through one service, inside a transaction, with the version check.
   - Money is held in minor units (integer pence and cents) and sent as two-decimal strings, so there are no rounding errors.
   - Payments can't exceed what's payable, and a payment reference can't be used twice on a claim.
   - Nobody can approve a claim they acknowledged, and each approval must come from a different person.
2. **Running as several containers.** The API containers hold no state. Sessions, live updates, presence and rate limits live in MySQL and Redis, and jobs are safe to run from more than one worker.
3. **Working at 200,000 claims.** Lists use indexes that match the filters and sorts. Exports stream in keyset batches, and reports aggregate in SQL.
4. **A UI that explains itself.** Each claim shows which rule decided its approvals, why a form couldn't be read, what's missing before it can be acknowledged, and who else is looking at it.

All five "if you have time" items are built:
- **Rule preview:** "Preview matching claims" in the rule editor.
- **Webhook delivery log:** with "Send again".
- **Processing failures view:** **Unread forms**.
- **Metrics:** `/metrics` in Prometheus format.
- **Comments with @mentions:** the person mentioned gets an email.

### What claim form reading copes with

The reader runs locally, using `pdfjs-dist` to get the text and rules written in TypeScript to find the values. It has no external services and no OCR. It copes with:

- **Text-based PDFs of any length.** Text is rebuilt into lines in reading order, so tables and two-column "label | value" layouts read as lines.
- **Many label wordings**, with or without a colon, and with the value on the same line or the next one:
  - *Policy number:* "Policy number", "Policy no.", "Policy #", "Policy ref".
  - *Policyholder:* "Policyholder", "Insured", "Name of insured", "Claimant".
  - *Date of incident:* "Date of incident", "Date of loss", "Incident date", "When did it happen".
  - *Amount claimed:* "Amount claimed", "Total claimed", "Claim amount", "Total". Generic labels like "Amount", "Total" and "Name" are accepted with lower confidence.
  - *Type of loss:* "Type of loss", "Cause of loss", "Nature of claim".
  - *Description:* "Description", "What happened", "Details of loss". A description can run over several lines, until the next label or a "Signed" / "Declaration" line.
- **Dates:**
  - `2026-10-03`;
  - `3 Oct 2026` and `3rd October 2026`;
  - `October 3, 2026`;
  - `03/10/2026` and `3.10.26`.

  Numeric dates are read the way the organisation writes them: month first (`03/10/2026` is March 10) for US-dollar organisations, day first for everyone else. If only the other reading is a valid date, that one is used with lower confidence. A date in the future lowers the confidence too.
- **Amounts:** `£18,450.00`, `GBP 2,000`, `18450`, `$1,320.50` and `€75.50`, with or without a symbol. Amounts are in the organisation's currency, as the brief says.
- **Type of loss.** When a "Type of loss" line is present, its value is mapped onto the six categories: exact names score 0.95 and synonyms such as "escape of water" or "burglary" 0.85. When there's no such line, the type is suggested from the description by weighted keywords, with a confidence of 0.8 at most. When nothing matches, the type is **Other** at 0.3.
- **Missing values** stay empty with confidence 0, and the claim page lists them before the claim can be acknowledged.
- **Image-only PDFs** (scans) fail with a clear message ("no readable text") and appear under **Unread forms**. Values can still be typed in by hand.

The confidence score reflects how the value was found. A specific label with a value that parses cleanly scores 0.9–0.95. A generic label, a value on the next line, or a value that only loosely looks right scores lower. The tests in `backend/test/unit/extraction.test.ts` cover the three samples plus generated forms for each variation above.

It doesn't cope with:
- scanned documents (out of scope);
- forms where the values are far from their labels, in separate columns that don't line up;
- several claims in one PDF;
- amounts written with a decimal comma (`1.320,50`); these are left empty for the Handler to fill in, never misread;
- amounts in a currency other than the organisation's.

### Decisions where the brief left room

- **Who sees what**
  - Adjusters see claims where they're in the approver group, plus claims they've already decided. Other claims answer `404`, so their existence isn't revealed.
  - Users from another organisation always get `404`.
  - Adjusters can search policies to filter their claims, but only Handlers and Admins can add or change them, and the Policies page is theirs.
- **CSV export.** Anyone can export any list they can see, with the same filters. The export runs in the worker, and the person who asked for it gets a live notice when it's ready to download.
  - Times in the file are in your own timezone (set on your profile), named in the column header, and amounts are in the organisation's currency.
  - The file starts with a UTF-8 BOM, so Excel opens accents correctly.
- **Settlement amount.** It must be more than zero; to pay nothing, deny the claim. Changing it clears approvals already given, and re-entering the same amount keeps them. The amount payable is the settlement minus the policy excess, and never below zero. A claim with nothing payable can be marked settled straight away.
- **Reassigning approvals.** Turns the claim's approvers into the named adjusters. Approvals already given by people who stay on the claim still count.
- **The acknowledgement deadline** is the end of the Nth business day after the day the claim was received, in the organisation's timezone. Weekends are skipped; public holidays aren't modelled. The overdue email goes to all Admins once per claim.
- **Reports.**
  - "On time" counts acknowledgements made by the deadline.
  - A claim still unacknowledged past its deadline counts as late.
  - Claims not yet due are left out of the share.
  - "Average days to settle" is over claims settled inside the chosen period.
  - Paid is totalled by payment date. Still payable is what approved claims still owed at the end of each month.
- **Audit history** records:
  - claim actions and value corrections;
  - approval rules;
  - API keys;
  - webhooks;
  - payments;
  - date-of-birth changes, recording that the date changed but not the date itself.

  Comments aren't audited; they're already a visible, attributed record.
- **The public API and webhooks use snake_case JSON.** The app's own API uses camelCase. A payment recorded through the API shows the key's name on the claim and in the audit history.
- **Live updates use websockets only**, with no long-polling, so nginx needs no sticky sessions.
- **The seed** replays each demo claim's history through the real services, with past timestamps. It holds back the emails and webhooks those replays queue and deletes them at the end, so the running worker never sends a burst of old notifications. Overdue claims in the demo data are real, so their overdue email arrives within a minute or so.

### Performance at 200,000 claims

Measured through the load balancer on a laptop (Docker Desktop on WSL2), with Harbour Mutual holding 200,035 claims. Each figure is the best of three requests.

| Request | Time |
|---|---|
| Claims list, default sort, first page | 90 ms |
| Claims list, page 4,000 | 400 ms |
| Claims list, two states (17,768 matches) | 375 ms |
| Claims list, sorted by amount or by deadline | 80 ms |
| Claims list, type of loss and a six-month range | 100 ms |
| An Adjuster's own list (101,269 claims visible) | 0.77 s |
| Reports, last 30 days | 0.87 s |
| Reports, all time | 1.9 s |
| CSV export of all 200,000 claims | runs in the background and streams to MinIO |

The Adjuster's list and all-time reports are the slow ones. With more time I'd keep per-month report totals in a summary table, and a per-user "claims I can see" table.

### What I left out, or would do next

- **Accounts.** No sign-up, password reset or single sign-on; users are created by Admins. Sessions are cookie-based and stored in MySQL.
- **Business days** ignore public holidays.
- **Uploads.** The 10 MB limit and PDF check are enforced in the browser, the API and nginx, but files aren't scanned for viruses.
- **Webhook signing secrets** can't be rotated; delete the webhook and add it again.
- **Frontend tests.** There are none; the tests cover the backend, where the rules live. I checked the frontend by hand in each role.
- **Production deployment** (TLS, secrets manager, infrastructure as code) is not included. The containers are built to drop into ECS or Kubernetes as they are.

### AI tools

I built this with Claude Code. I used it to write the design and plan (in [`docs/superpowers`](docs/superpowers)), write the code test-first, and check the UI in a browser.
