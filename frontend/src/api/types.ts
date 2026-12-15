/**
 * Heron app API (`/api`, session-cookie auth) — exact request/response types.
 *
 * Derived by reading backend/src (http/routes/*.ts → services/**). The public partner API
 * (`/public/v1`, http/public/**) is NOT covered here except where its shapes leak into the app
 * (webhook payloads, see the informational section near the bottom).
 *
 * Conventions confirmed in code:
 * - JSON keys are camelCase everywhere in the app API. Some *values* are snake_case
 *   (claim states, rule fields/operators, audit entity types such as 'api_key'/'policy_dob').
 * - Money is a string with exactly 2 decimals, no thousands separators, no currency symbol,
 *   e.g. "1320.00", "0.00" (services/claims/serialize.ts `money()` = fromMinor(toMinor(v));
 *   policies' `excess` and report amounts use the same fromMinor). Currency is the organisation's
 *   (`Organisation.currency`). Money in request bodies may be a string or a number with at most
 *   2 decimal places and at most 12 integer digits (lib/validation.ts `moneySchema`,
 *   /^\d{1,12}(\.\d{1,2})?$/ — so no negatives, no separators, no symbols).
 * - Datetimes are UTC ISO strings from Date.toISOString(), e.g. "2026-12-14T09:30:00.000Z".
 * - Dates are 'YYYY-MM-DD' (MySQL DATE columns come back as strings). Claim received dates are in
 *   the organisation's timezone.
 * - Ids are positive integers.
 * - Session: POST /api/auth/login sets an httpOnly, SameSite=Lax cookie `heron_session`
 *   (TTL = SESSION_TTL_HOURS). Every /api route except /api/auth/* needs it (else 401 `unauthorized`).
 * - Every error is `ApiErrorResponse` (http/middleware/errors.ts).
 *
 * This file has no runtime imports. The bottom part holds runtime constants (enum arrays, labels),
 * the realtime (Socket.IO) contract and an endpoint index with role restrictions and error codes.
 */

// =================================================================================================
// Primitive aliases
// =================================================================================================

/** 2-decimal money string, e.g. "18450.00". */
export type Money = string;
/** Money accepted in request bodies: "1320", "1320.5", 1320.5 … (≤ 2 dp, ≤ 12 integer digits, ≥ 0). */
export type MoneyInput = string | number;
/** UTC ISO-8601 datetime from Date.toISOString(), e.g. "2026-12-14T09:30:00.000Z". */
export type IsoDateTime = string;
/** Calendar date 'YYYY-MM-DD'. */
export type IsoDate = string;
/** Calendar month 'YYYY-MM' (reports). */
export type YearMonth = string;

// =================================================================================================
// Enumerations (string-literal unions; runtime arrays at the bottom of the file)
// =================================================================================================

/** db/types.ts `Role`. */
export type Role = 'handler' | 'adjuster' | 'admin';

/** db/types.ts `ClaimState` (same order as CLAIM_STATES / the MySQL ENUM). */
export type ClaimState =
  | 'reported'
  | 'in_assessment'
  | 'information_requested'
  | 'denied'
  | 'approved'
  | 'partly_paid'
  | 'settled';

/** db/types.ts `LossType` (values contain spaces and capitals; send them verbatim). */
export type LossType = 'Water damage' | 'Fire' | 'Theft' | 'Storm' | 'Accidental damage' | 'Other';

/** db/types.ts `CoverType`. */
export type CoverType = 'Home' | 'Contents' | 'Landlord';

/** db/types.ts `Priority`. */
export type Priority = 'Low' | 'Normal' | 'High' | 'Urgent';

/** Who approves a claim: every active Adjuster, every active Admin, or the named users (claim_approvers). */
export type ApproverGroup = 'adjusters' | 'admins' | 'users';

/** Claim-form reading status (db/types.ts `ProcessingStatus`). */
export type ProcessingStatus = 'pending' | 'processing' | 'completed' | 'failed';

export type ApiKeyAccess = 'read' | 'read_write';

/** db/types.ts `WebhookEventType`. */
export type WebhookEventType = 'claim.status_changed' | 'claim.approved' | 'claim.payment_recorded';

/** webhook_deliveries.status. */
export type WebhookDeliveryStatus = 'pending' | 'delivered' | 'failed';

/** exports.status. */
export type ExportStatus = 'queued' | 'running' | 'ready' | 'failed';

/** rules/types.ts `RuleField`. */
export type RuleField = 'amount_claimed' | 'loss_type' | 'cover_type' | 'days_from_incident';

/**
 * rules/types.ts `RuleOperator`. 'greater_than' / 'less_than' only for the numeric fields
 * (amount_claimed, days_from_incident); 'in' ("is one of") takes a non-empty list.
 */
export type RuleOperator = 'equals' | 'not_equals' | 'greater_than' | 'less_than' | 'in';

export type RuleCombinator = 'AND' | 'OR';

export type RuleOutcome = 'require_approval' | 'auto_deny';

/** Keys of services/claims/queries.ts `SORTS` (claim list `sort` param). */
export type ClaimSortKey =
  | 'receivedAt'
  | 'ackDeadlineAt'
  | 'amountClaimed'
  | 'priority'
  | 'state'
  | 'reference'
  | 'incidentDate'
  | 'updatedAt';

export type SortDirection = 'asc' | 'desc';

/** The six values read from the claim form (services/claims/serialize.ts `ValueField`). */
export type ClaimValueField = 'policyNumber' | 'policyholderName' | 'incidentDate' | 'amountClaimed' | 'lossType' | 'description';

/**
 * services/claims/permissions.ts `ClaimAction` — what the current user may do right now
 * (`ClaimDetail.allowedActions`). Endpoint per action:
 * edit → PATCH /claims/:id · acknowledge → POST …/acknowledge · setAmount → POST …/settlement-amount ·
 * approve → POST …/approve · deny → POST …/deny · requestInfo → POST …/request-information ·
 * respond → POST …/respond · reassign → POST …/reassign · recordPayment → POST …/payments ·
 * markSettled → POST …/settle · comment → POST …/comments · retryProcessing → POST …/retry-processing
 */
export type ClaimAction =
  | 'edit'
  | 'acknowledge'
  | 'setAmount'
  | 'approve'
  | 'deny'
  | 'requestInfo'
  | 'respond'
  | 'reassign'
  | 'recordPayment'
  | 'markSettled'
  | 'comment'
  | 'retryProcessing';

/** claim_decisions.kind. */
export type DecisionKind = 'approve' | 'deny' | 'request_info';

/** claim_messages.kind (the information-request Q&A thread). */
export type MessageKind = 'question' | 'answer';

/**
 * Accepted by GET /api/audit `entityType`. NOTE: 'comment' is accepted as a filter but no code
 * path ever writes an audit event with entityType 'comment' (comments are not audited).
 */
export type AuditEntityType = 'claim' | 'rule' | 'api_key' | 'payment' | 'policy_dob' | 'webhook' | 'comment';

export type AuditActorType = 'user' | 'api_key' | 'system';

/** Fields that `missing_values` (422) can list before the approval rules can run (services/claims/workflow.ts). */
export type MissingValueField = 'policy' | 'incidentDate' | 'amountClaimed' | 'lossType';

// =================================================================================================
// Common shapes
// =================================================================================================

/** A person reference as serialized by the claim detail / API keys / rules. */
export interface UserRef {
  id: number;
  name: string;
}

/** `{ items }` wrapper used by many list endpoints (no paging). */
export interface ItemsResponse<T> {
  items: T[];
}

/** Offset-paged list that echoes page and pageSize (GET /claims, GET /webhooks/:id/deliveries). */
export interface PagedResponse<T> {
  items: T[];
  /** Total rows matching (all pages). */
  total: number;
  page: number;
  pageSize: number;
}

/**
 * Offset-paged list that does NOT echo page/pageSize (GET /audit, GET /policies) — backend
 * inconsistency; keep page/pageSize from the request.
 */
export interface CountedResponse<T> {
  items: T[];
  total: number;
}

// =================================================================================================
// Errors (http/middleware/errors.ts + lib/errors.ts)
// =================================================================================================

/**
 * Every non-2xx JSON response. `details` is omitted (undefined) unless listed in ApiErrorDetailsByCode.
 * Note `validation_error` sometimes has no details (e.g. 'Invalid id.', missing upload file,
 * rule reorder list mismatch).
 */
export interface ApiErrorResponse {
  error: {
    code: ApiErrorCode;
    message: string;
    details?: unknown;
  };
}

/** Every error code the app API can return (exhaustive from source; public-API-only codes excluded). */
export type ApiErrorCode =
  // generic
  | 'validation_error' // 400 — zod/body/query/param invalid
  | 'invalid_json' // 400 — body is not JSON
  | 'body_too_large' // 413 — JSON body > 1 MB
  | 'unauthorized' // 401 — no/expired session
  | 'forbidden' // 403 — role not allowed (requireRole) or service-level check
  | 'not_found' // 404 — missing, other org, or (claims) not visible to this user; also unknown routes
  | 'internal_error' // 500
  // auth
  | 'invalid_credentials' // 401
  | 'too_many_attempts' // 429 — details { retryAfterSeconds }
  // claim upload (POST /claims)
  | 'file_too_large' // 413 — > 10 MB
  | 'unsupported_file_type' // 415 — not a PDF
  | 'empty_file' // 400 — practically unreachable (an empty file fails the PDF check → 415 first)
  | 'upload_error' // 400 — other multer errors (e.g. file in a field other than "file", >1 file)
  // claim workflow
  | 'version_conflict' // 409
  | 'invalid_state' // 409
  | 'processing_in_progress' // 409
  | 'missing_values' // 422 — details { missing }
  | 'not_in_approver_group' // 403
  | 'acknowledger_cannot_approve' // 403
  | 'settlement_amount_required' // 422
  | 'already_approved' // 409
  | 'invalid_amount' // 422 — unreachable via the app (amount ≤ 0 is a 400 validation_error first)
  | 'invalid_approvers' // 422
  | 'not_enough_approvers' // 422
  | 'exceeds_payable' // 422 — details { amountPayable, amountPaid, amountOutstanding }
  | 'duplicate_payment_reference' // 409
  | 'amount_payable_not_zero' // 422
  | 'not_failed' // 409 — retry-processing on a form whose reading did not fail
  | 'cannot_mention' // 422 — details { userIds }
  // admin areas
  | 'email_taken' // 409
  | 'cannot_change_self' // 422
  | 'policy_number_taken' // 409
  | 'delivery_in_progress' // 409
  | 'export_not_ready'; // 409

/** One entry of `details` for `validation_error` (zod issues; `path` is dot-joined, '' for the root). */
export interface ValidationIssue {
  path: string;
  message: string;
}

export interface ApiErrorDetailsByCode {
  validation_error: ValidationIssue[] | undefined;
  too_many_attempts: { retryAfterSeconds: number };
  missing_values: { missing: MissingValueField[] };
  exceeds_payable: { amountPayable: Money; amountPaid: Money; amountOutstanding: Money };
  cannot_mention: { userIds: number[] };
}

// =================================================================================================
// Auth / me / org
// =================================================================================================

/** services/context.ts `SessionUser` (services/auth.ts toSessionUser). */
export interface SessionUser {
  id: number;
  orgId: number;
  email: string;
  name: string;
  role: Role;
  /** IANA timezone, e.g. "Europe/London". */
  timezone: string;
}

/** POST /api/auth/login body. Email is trimmed + lower-cased server-side. */
export interface LoginRequest {
  /** 1–254 chars. */
  email: string;
  /** 1–200 chars. */
  password: string;
}

/** POST /api/auth/login 200 response (also sets the `heron_session` cookie). */
export interface LoginResponse {
  user: SessionUser;
}

/** services/orgs.ts serializeOrg. */
export interface Organisation {
  id: number;
  name: string;
  /** IANA timezone. */
  timezone: string;
  /** ISO 4217, upper-case, e.g. "GBP". */
  currency: string;
  /** Business days (Mon–Fri) to acknowledge a claim; 1–30. */
  ackBusinessDays: number;
}

/** GET /api/me and PATCH /api/me response. NOTE the key is `organisation` (British spelling). */
export interface MeResponse {
  user: SessionUser;
  organisation: Organisation;
}

/** PATCH /api/me body (any role). */
export interface UpdateMeRequest {
  /** Trimmed, 1–200. */
  name?: string;
  /** Valid IANA zone. */
  timezone?: string;
}

/** PATCH /api/org body (admin). */
export interface UpdateOrgRequest {
  /** Trimmed, 1–200. */
  name?: string;
  timezone?: string;
  /** ISO 4217, case-insensitive (upper-cased server-side). */
  currency?: string;
  /** Integer 1–30. */
  ackBusinessDays?: number;
}

// =================================================================================================
// Users
// =================================================================================================

/** GET /api/users/directory item (any role; includes inactive users, ordered by name). */
export interface DirectoryUser {
  id: number;
  name: string;
  role: Role;
  active: boolean;
}

/** services/users.ts serializeUser (GET/POST/PATCH /api/users, admin). */
export interface User {
  id: number;
  email: string;
  name: string;
  role: Role;
  timezone: string;
  active: boolean;
  createdAt: IsoDateTime;
}

/** POST /api/users body (admin). Email must be unique across ALL organisations (409 email_taken). */
export interface CreateUserRequest {
  /** Valid email, ≤ 254 (lower-cased server-side). */
  email: string;
  /** Trimmed, 1–200. */
  name: string;
  role: Role;
  timezone: string;
  /** 8–200 chars. */
  password: string;
}

/**
 * PATCH /api/users/:id body (admin). An admin cannot deactivate themself or change their own role
 * (422 cannot_change_self). Deactivating, changing role or password of ANOTHER user ends that
 * user's sessions.
 */
export interface UpdateUserRequest {
  name?: string;
  role?: Role;
  timezone?: string;
  active?: boolean;
  /** 8–200 chars. */
  password?: string;
}

// =================================================================================================
// Audit
// =================================================================================================

/** GET /api/audit query (admin). */
export interface AuditListParams {
  entityType?: AuditEntityType;
  claimId?: number;
  actorUserId?: number;
  /** Default 1. */
  page?: number;
  /** Default 50, max 200. */
  pageSize?: number;
}

/** GET /api/audit response: newest first. NOTE: no page/pageSize echoed. */
export type AuditListResponse = CountedResponse<AuditEvent>;

export interface AuditActor {
  type: AuditActorType;
  /** Set when type === 'user'. */
  userId: number | null;
  /** Set when type === 'api_key'. */
  apiKeyId: number | null;
  /** User name, `API key "<name>" (<prefix>…)`, or 'System' — captured at the time of the event. */
  label: string;
}

/** Snapshot of a rule as written into rule.* audit details (names, not ids, for approvers). */
export interface RuleAuditSnapshot {
  name: string;
  enabled: boolean;
  combinator: RuleCombinator;
  conditions: RuleCondition[];
  outcome: RuleOutcome;
  approvalsRequired: number | null;
  approverGroup: ApproverGroup | null;
  /** Names (or `#<id>` if unknown). */
  approverUsers: string[];
  priority: Priority | null;
  denyReason: string | null;
}

/** `{ field: { from, to } }` for changed fields only (services/audit.ts diff). */
export type AuditChanges<T> = { [K in keyof T]?: { from: T[K]; to: T[K] } };

/** `details` per audit action, from every recordAudit() call site. */
export interface AuditDetailsByAction {
  // ---- entityType 'claim' (entityId = claimId = the claim) ----
  'claim.created': {
    fileName: string;
    /** Bytes. */
    size: number;
    externalReference: string | null;
    source: 'app' | 'public_api';
  };
  /** Form read OK: per-field confidence 0–1. */
  'claim.form_read': { confidence: Record<ClaimValueField, number> };
  'claim.form_read_failed': { error: string };
  'claim.form_read_retried': null;
  /** Values corrected by hand (amountClaimed as Money). */
  'claim.values_updated': { changes: AuditChanges<Record<ClaimValueField, string | null>> };
  /** Policy numbers of the old/new linked policy (null = none). */
  'claim.policy_linked': { from: string | null; to: string | null };
  'claim.acknowledged': { onTime: boolean };
  'claim.assessment_started': {
    rule: string;
    approvalsRequired: number;
    approverGroup: ApproverGroup;
    approverUserIds: number[];
    priority: Priority;
  };
  /** Manual denial by an approver: `{ reason }`. Automatic denial by an auto_deny rule: `{ automatic: true, rule, reason }`. */
  'claim.denied': { reason: string } | { automatic: true; rule: string; reason: string };
  'claim.information_requested': { question: string };
  'claim.information_provided': { answer: string; approvalsInvalidated: number };
  'claim.settlement_amount_set': { from: Money | null; to: Money; approvalsInvalidated: number };
  'claim.approval_given': { amount: Money; approvalsGiven: number; approvalsRequired: number };
  'claim.approved': { settlementAmount: Money; excess: Money; amountPayable: Money };
  /**
   * `from`: names of the previously named approvers, or the string `all adjusters` / `all admins`
   * when the claim was with a whole group. `to`: names of the new named approvers.
   */
  'claim.reassigned': { from: string[] | string; to: string[]; approvalsInvalidated: number };
  /** After the final payment: `{ amountPaid }`. Marked settled with nothing payable: `{ amountPayable: '0.00' }`. */
  'claim.settled': { amountPaid: Money } | { amountPayable: '0.00' };
  /** Written by the worker (actor 'system') when the acknowledgement deadline passed. */
  'claim.overdue': { deadline: IsoDateTime; adminsEmailed: number };
  // ---- entityType 'payment' (entityId = payment id, claimId = the claim) ----
  'payment.recorded': { amount: Money; date: IsoDate; reference: string; totalPaid: Money; amountPayable: Money };
  // ---- entityType 'rule' (entityId = rule id; claimId null) ----
  'rule.created': { rule: RuleAuditSnapshot };
  'rule.updated': { name: string; changes: AuditChanges<RuleAuditSnapshot> };
  'rule.enabled': { name: string };
  'rule.disabled': { name: string };
  'rule.deleted': { rule: RuleAuditSnapshot };
  /** entityId is null. Rule names in the old / new order. */
  'rule.reordered': { from: string[]; to: string[] };
  // ---- entityType 'api_key' ----
  'api_key.created': { name: string; access: ApiKeyAccess; prefix: string };
  'api_key.revoked': { name: string; prefix: string };
  // ---- entityType 'webhook' (entityId = webhook id) ----
  'webhook.created': { url: string; events: WebhookEventType[] };
  'webhook.updated': { changes: AuditChanges<{ url: string; events: WebhookEventType[]; enabled: boolean }> };
  'webhook.deleted': { url: string };
  'webhook.delivery_resent': { deliveryId: number; eventType: WebhookEventType };
  // ---- entityType 'policy_dob' (entityId = policy id). NOTE: these actions have no "policy_dob." prefix. ----
  dob_set: { policyNumber: string };
  dob_changed: { policyNumber: string };
  dob_removed: { policyNumber: string };
}

export type AuditAction = keyof AuditDetailsByAction;

export interface AuditEventBase {
  id: number;
  entityType: AuditEntityType;
  entityId: number | null;
  /** Set for claim.* and payment.recorded events. */
  claimId: number | null;
  actor: AuditActor;
  createdAt: IsoDateTime;
}

/**
 * services/audit.ts serializeAudit — discriminated on `action`.
 * Every writer in backend/src goes through recordAudit (actions/details above are exhaustive for it).
 */
// UNSURE: package.json has a `seed` script (dist/scripts/seed.js) whose source is not in backend/src.
// services/context.ts says seeding injects the clock into the services, so seeded rows should use the
// same actions/details — but that can't be verified; render unknown actions/details defensively.
export type AuditEvent = {
  [A in AuditAction]: AuditEventBase & { action: A; details: AuditDetailsByAction[A] };
}[AuditAction];

// =================================================================================================
// Policies (handler + admin only; adjusters get 403 on every /api/policies route)
// =================================================================================================

/**
 * services/policies.ts serializePolicy. `dateOfBirth` is present ONLY when the viewer is an adjuster
 * or admin AND a date of birth is stored — handlers never receive it (they see `hasDateOfBirth`).
 * Via /api/policies that means: admin → may have dateOfBirth; handler → never. Via ClaimDetail.policy
 * adjusters and admins may receive it.
 */
export interface Policy {
  id: number;
  policyNumber: string;
  policyholderName: string;
  coverType: CoverType;
  excess: Money;
  hasDateOfBirth: boolean;
  /** 'YYYY-MM-DD'; key absent (not null) when hidden or not stored. */
  dateOfBirth?: IsoDate;
  updatedAt: IsoDateTime;
}

/** GET /api/policies query. */
export interface PolicyListParams {
  /**
   * ≤ 100 chars, trimmed. Prefix match on policy number or policyholder name, or on the start of any
   * later word of the name (LIKE 'q%' / '% q%').
   */
  q?: string;
  /** Default 1. */
  page?: number;
  /** Default 25, max 100. */
  pageSize?: number;
}

/** GET /api/policies response, ordered by policyNumber. NOTE: no page/pageSize echoed. */
export type PolicyListResponse = CountedResponse<Policy>;

/**
 * POST /api/policies body. Handlers MAY set dateOfBirth (write) even though they can't read it back.
 * Unique policyNumber per organisation (409 policy_number_taken).
 */
export interface CreatePolicyRequest {
  /** Trimmed, 1–50. */
  policyNumber: string;
  /** Trimmed, 1–200. */
  policyholderName: string;
  /** 'YYYY-MM-DD' between 1900-01-01 and today (UTC); null/omitted = none. */
  dateOfBirth?: IsoDate | null;
  coverType: CoverType;
  excess: MoneyInput;
}

/**
 * PATCH /api/policies/:id body: any subset. `dateOfBirth` omitted = unchanged; null = remove;
 * a date = set/replace (audited as dob_set / dob_changed / dob_removed).
 */
export type UpdatePolicyRequest = Partial<CreatePolicyRequest>;

// =================================================================================================
// Claims
// =================================================================================================

/**
 * Claim list filters (GET /api/claims query; also the POST /api/exports JSON body).
 * Query encoding: arrays as a comma-separated value (`state=reported,in_assessment`) or as repeated
 * keys (`state=reported&state=in_assessment`); `state[]=` is NOT understood. Empty/whitespace items
 * are dropped. In a JSON body (exports) arrays or comma-separated strings are both accepted.
 */
export interface ClaimFilterParams {
  state?: ClaimState[];
  lossType?: LossType[];
  /**
   * Claims this user has approved (a valid or invalidated approve decision), or that are currently in
   * assessment waiting for them (in their group / named, and not acknowledged by them).
   * Unknown id in the org → empty result.
   */
  approverId?: number;
  policyId?: number;
  /** Inclusive, on the received date in the organisation's timezone. */
  receivedFrom?: IsoDate;
  /** Inclusive. */
  receivedTo?: IsoDate;
  /**
   * Default 'receivedAt'. 'reference' sorts by claim number. 'priority' and 'state' sort by MySQL
   * ENUM index (Low<Normal<High<Urgent; CLAIM_STATES order); NULLs sort first when ascending.
   * Ties broken by id in the same direction.
   */
  sort?: ClaimSortKey;
  /** Default 'desc'. */
  dir?: SortDirection;
}

/** GET /api/claims query. Adjusters only ever see their visible subset (see ClaimListItem). */
export interface ClaimListParams extends ClaimFilterParams {
  /** Default 1. */
  page?: number;
  /** Default 25, max 100. */
  pageSize?: number;
}

/**
 * services/claims/serialize.ts claimSummary — list rows (GET /claims, POST /rules/preview matches)
 * and the base of ClaimDetail.
 *
 * Visibility: handlers/admins see every claim in the org. Adjusters see only claims in assessment
 * that are waiting for them (their group 'adjusters' or named, and not acknowledged by them) plus
 * claims they have decided on (approved / denied / asked a question).
 */
export interface ClaimListItem {
  id: number;
  /** "CLM-000123". */
  reference: string;
  state: ClaimState;
  /** Optimistic-concurrency version; send it back with every action. */
  version: number;
  receivedAt: IsoDateTime;
  /** Received day in the organisation's timezone. */
  receivedDate: IsoDate;
  /** Acknowledgement deadline (23:59:59.999 local on the Nth business day). */
  ackDeadlineAt: IsoDateTime;
  /** state === 'reported' and now > ackDeadlineAt. */
  overdue: boolean;
  acknowledgedAt: IsoDateTime | null;
  processingStatus: ProcessingStatus;
  /** Linked policy id. */
  policyId: number | null;
  /**
   * In the LIST (and rule preview): the linked policy's number if linked, else the policy number
   * text from the form. In ClaimDetail: ALWAYS the form/typed text (= values.policyNumber) — the
   * detail query doesn't join the policy; use ClaimDetail.policy?.policyNumber for the linked one.
   */
  policyNumber: string | null;
  policyholderName: string | null;
  incidentDate: IsoDate | null;
  lossType: LossType | null;
  amountClaimed: Money | null;
  settlementAmount: Money | null;
  /** settlement − policy excess (never < 0); set when approved. */
  amountPayable: Money | null;
  /** Never null ("0.00" by default). */
  amountPaid: Money;
  /** Set when the rules put the claim in assessment; null while reported and after auto-denial. */
  priority: Priority | null;
  /** Name of the deciding rule ('Default rule' when none matched); null before acknowledgement. */
  approvalRuleName: string | null;
  approverGroup: ApproverGroup | null;
  approvalsRequired: number | null;
  /** Partner reference (claims created through the public API); app-created claims → null. */
  externalReference: string | null;
  updatedAt: IsoDateTime;
}

/** GET /api/claims response. */
export type ClaimListResponse = PagedResponse<ClaimListItem>;

/** One extracted value with the extractor's confidence (0–1, 0 when nothing was found). */
export interface FieldExtraction<T> {
  value: T | null;
  confidence: number;
}

/** What was read from the form (claims.extraction JSON; keys are camelCase). */
export interface ClaimExtraction {
  policyNumber: FieldExtraction<string>;
  policyholderName: FieldExtraction<string>;
  incidentDate: FieldExtraction<IsoDate>;
  /** Money string ("1320.00"). */
  amountClaimed: FieldExtraction<Money>;
  /** In practice always has a value (falls back to a keyword suggestion, 'Other' at 0.3). */
  lossType: FieldExtraction<LossType>;
  description: FieldExtraction<string>;
}

/** Current values of the six form fields (claimValues). amountClaimed is Money. */
export interface ClaimValues {
  policyNumber: string | null;
  policyholderName: string | null;
  incidentDate: IsoDate | null;
  amountClaimed: Money | null;
  lossType: LossType | null;
  description: string | null;
}

export interface SuggestedPolicy {
  id: number;
  policyNumber: string;
  policyholderName: string;
}

/** Who created the claim: a user (label = their name, or 'Unknown') or a partner API key. */
export type ClaimCreatedBy = { type: 'user'; label: string } | { type: 'api_key'; label: string };

export interface ClaimApprovalGiven {
  user: UserRef;
  /** The settlement amount approved. */
  amount: Money;
  createdAt: IsoDateTime;
}

/** Present whenever claims.approver_group is set (in assessment and after — incl. manually denied; null for reported / auto-denied). */
export interface ClaimApproval {
  /** null for the built-in default rule; may reference a rule that has since been deleted. */
  ruleId: number | null;
  ruleName: string | null;
  approvalsRequired: number | null;
  group: ApproverGroup;
  priority: Priority | null;
  /** Named approvers (only when group === 'users'; else empty). */
  approvers: UserRef[];
  /** Approvals that still count (not invalidated, for the current settlement amount). */
  approvals: ClaimApprovalGiven[];
  /** = approvals.length */
  approvalsGiven: number;
}

/** claim_decisions row (all of them, incl. invalidated ones), oldest first. */
export interface ClaimDecision {
  id: number;
  kind: DecisionKind;
  user: UserRef;
  /** Settlement amount for 'approve'; null for 'deny' / 'request_info'. */
  amount: Money | null;
  /** Denial reason ('deny') or the question ('request_info'); null for 'approve'. */
  comment: string | null;
  createdAt: IsoDateTime;
  /** True for an approval that still counts toward approvalsRequired. */
  counts: boolean;
  invalidatedAt: IsoDateTime | null;
}

/** Information-request Q&A thread entry, oldest first. */
export interface ClaimMessage {
  id: number;
  kind: MessageKind;
  user: UserRef;
  body: string;
  createdAt: IsoDateTime;
}

/** Payment on the claim, ordered by payment date then id. */
export interface ClaimPayment {
  id: number;
  amount: Money;
  date: IsoDate;
  reference: string;
  /** User name, or `API key "<name>" (<prefix>…)` when recorded via the public API. */
  recordedBy: string;
  createdAt: IsoDateTime;
}

/**
 * A comment (ClaimDetail.comments items and the POST /claims/:id/comments 201 body). Mentions are
 * written in `body` as `@[Display name](userId)`.
 */
export interface ClaimComment {
  id: number;
  user: UserRef;
  body: string;
  mentions: UserRef[];
  createdAt: IsoDateTime;
}

/** Who denied: a person, or `{ id: null, name: 'Rule: <rule name>' }` (or 'Rule: automatic') for auto-denial. */
export type ClaimDeniedBy = UserRef | { id: null; name: string };

/**
 * services/claims/queries.ts getClaimDetail — GET /claims/:id and the response of POST /claims,
 * PATCH /claims/:id and every POST /claims/:id/<action>.
 */
export interface ClaimDetail extends ClaimListItem {
  acknowledgedBy: UserRef | null;
  /** The uploaded form; size in bytes. Download: GET /api/claims/:id/form. */
  document: { name: string; size: number };
  /** Why reading failed (processingStatus 'failed'). */
  processingError: string | null;
  /** Current values (after manual edits). */
  values: ClaimValues;
  /** As read from the form; null until reading completed (stays null if it failed). */
  extraction: ClaimExtraction | null;
  /**
   * Fields whose current value differs from what was read (or, with no extraction, every non-null
   * field — i.e. typed in by hand).
   */
  edited: ClaimValueField[];
  /** Linked policy (dateOfBirth only for adjuster/admin viewers, see Policy). */
  policy: Policy | null;
  /** Policy matched from the form's policy number; only while no policy is linked. */
  suggestedPolicy: SuggestedPolicy | null;
  createdBy: ClaimCreatedBy;
  approval: ClaimApproval | null;
  /** max(0, amountPayable − amountPaid); null while amountPayable is null. */
  amountOutstanding: Money | null;
  denialReason: string | null;
  deniedAt: IsoDateTime | null;
  /** Only when state === 'denied', else null. */
  deniedBy: ClaimDeniedBy | null;
  approvedAt: IsoDateTime | null;
  settledAt: IsoDateTime | null;
  decisions: ClaimDecision[];
  messages: ClaimMessage[];
  payments: ClaimPayment[];
  /** Oldest first. */
  comments: ClaimComment[];
  /** What the signed-in user may do now (always includes 'comment'). */
  allowedActions: ClaimAction[];
}

/** GET /api/claims/processing-failures item (admin; newest received first, max 500, no paging). */
export interface ProcessingFailure {
  id: number;
  reference: string;
  state: ClaimState;
  receivedAt: IsoDateTime;
  documentName: string;
  processingError: string | null;
  updatedAt: IsoDateTime;
}

/**
 * POST /api/claims — multipart/form-data (handler, admin). Exactly one file in field **"file"**
 * (PDF, ≤ 10 MB; bytes must contain "%PDF-" in the first 1 KB; declared MIME must be
 * application/pdf, application/x-pdf, application/octet-stream, binary/octet-stream or empty).
 * No other fields are read by the app route (externalReference is public-API only).
 * Response 201: ClaimDetail (state 'reported', processingStatus 'pending').
 * (Field name constant: CLAIM_UPLOAD_FIELD at the bottom of this file.)
 */
export type CreateClaimFormData = FormData;

/**
 * PATCH /api/claims/:id body (handler, admin; claim must be reported or information_requested and
 * not being read). Omitted keys are unchanged; null (or a whitespace-only string) clears a value.
 */
export interface UpdateClaimRequest {
  version: number;
  /** Link (id) or unlink (null) a policy of the org (404 not_found 'Policy not found.' if unknown). */
  policyId?: number | null;
  values?: {
    /** Trimmed, ≤ 50. */
    policyNumber?: string | null;
    /** Trimmed, ≤ 200. */
    policyholderName?: string | null;
    /** 'YYYY-MM-DD' or null ('' is rejected — send null to clear). */
    incidentDate?: IsoDate | null;
    amountClaimed?: MoneyInput | null;
    lossType?: LossType | null;
    /** Trimmed, ≤ 5000. */
    description?: string | null;
  };
}

/** Body of acknowledge / approve / settle: just the version the user loaded. */
export interface VersionRequest {
  version: number;
}
export type AcknowledgeRequest = VersionRequest;
export type ApproveRequest = VersionRequest;
export type SettleRequest = VersionRequest;

/** POST /api/claims/:id/settlement-amount. amount > 0. */
export interface SetSettlementAmountRequest {
  version: number;
  amount: MoneyInput;
}

/** POST /api/claims/:id/deny. reason trimmed, 1–2000. */
export interface DenyRequest {
  version: number;
  reason: string;
}

/** POST /api/claims/:id/request-information. question trimmed, 1–5000. */
export interface RequestInformationRequest {
  version: number;
  question: string;
}

/** POST /api/claims/:id/respond. answer trimmed, 1–5000. */
export interface RespondRequest {
  version: number;
  answer: string;
}

/**
 * POST /api/claims/:id/reassign (admin). 1–20 ids (deduplicated); each must be an ACTIVE ADJUSTER of
 * the org (admins are not accepted here → 422 invalid_approvers); count ≥ approvalsRequired
 * (422 not_enough_approvers). Sets approverGroup to 'users'.
 */
export interface ReassignRequest {
  version: number;
  userIds: number[];
}

/**
 * POST /api/claims/:id/payments (admin). Response is 200 ClaimDetail (not 201, not the payment).
 * amount > 0 and ≤ outstanding; reference unique per claim.
 */
export interface RecordPaymentRequest {
  version: number;
  amount: MoneyInput;
  /** Required in the app API. */
  date: IsoDate;
  /** Trimmed, 1–100. */
  reference: string;
}

/** POST /api/claims/:id/comments body. Trimmed, 1–5000. Mention syntax: `@[Display name](userId)`. */
export interface AddCommentRequest {
  body: string;
}

/** GET /api/claims/:id/mentionable item: active users who can see the claim, ordered by name. */
export interface MentionableUser {
  id: number;
  name: string;
  role: Role;
}

/** GET /api/claims/:id/history: `{ items }`, oldest first, every audit event with this claimId (incl. payment.recorded). */
export type ClaimHistoryResponse = ItemsResponse<AuditEvent>;

// =================================================================================================
// Approval rules (admin only)
// =================================================================================================

/**
 * A stored condition (as returned). This is the backend's declared type; when written through the
 * API the value is normalised: amount_claimed → Money string ("5000.00"); days_from_incident →
 * integer 0–36500; loss_type → LossType; cover_type → CoverType; operator 'in' → deduplicated array
 * of those; other operators → a single value.
 */
// UNSURE: rows not written through the API (e.g. the seed script, whose source is missing) could
// hold an amount as a number; the engine tolerates both, so format amount values defensively.
export interface RuleCondition {
  field: RuleField;
  operator: RuleOperator;
  value: string | number | Array<string | number>;
}

/**
 * Condition in a request. `value` is validated per field: amount_claimed: number or numeric string
 * (≤ 2 dp, ≤ 12 digits); days_from_incident: integer 0–36500 (number or numeric string);
 * loss_type: a LossType; cover_type: a CoverType. 'in' requires a non-empty array; other operators
 * reject arrays; greater_than/less_than only for amount_claimed and days_from_incident.
 */
export interface RuleConditionInput {
  field: RuleField;
  operator: RuleOperator;
  value: string | number | Array<string | number>;
}

/**
 * services/rules.ts serialize. Invariants when created via the API:
 * - outcome 'require_approval': approvalsRequired 1–3, approverGroup set, priority set, denyReason null;
 *   approverUsers non-empty only for approverGroup 'users'.
 * - outcome 'auto_deny': approvalsRequired / approverGroup / priority null, approverUsers [], denyReason set.
 */
export interface Rule {
  id: number;
  name: string;
  /** 1-based evaluation order (first enabled match decides). */
  position: number;
  enabled: boolean;
  combinator: RuleCombinator;
  conditions: RuleCondition[];
  outcome: RuleOutcome;
  approvalsRequired: number | null;
  approverGroup: ApproverGroup | null;
  /** Ordered by user id; name 'Unknown user' if the user row is missing. */
  approverUsers: UserRef[];
  priority: Priority | null;
  denyReason: string | null;
  createdAt: IsoDateTime;
  updatedAt: IsoDateTime;
}

/**
 * POST /api/rules and PUT /api/rules/:id body (rules/schema.ts ruleInputSchema).
 * - outcome 'auto_deny': denyReason required (trimmed, ≤ 500); approval fields are ignored/nulled.
 * - outcome 'require_approval': approvalsRequired (1–3), approverGroup and priority required;
 *   with approverGroup 'users', approverUserIds (deduplicated, ≤ 50) must name ≥ approvalsRequired
 *   active adjusters/admins (422 invalid_approvers / not_enough_approvers); for 'adjusters'/'admins'
 *   the org must have ≥ approvalsRequired active users of that role (422 not_enough_approvers).
 *   denyReason is ignored.
 * - `enabled` omitted: true on create; unchanged on PUT.
 */
export interface RuleInput {
  /** Trimmed, 1–120. */
  name: string;
  enabled?: boolean;
  combinator: RuleCombinator;
  /** 1–20 conditions. */
  conditions: RuleConditionInput[];
  outcome: RuleOutcome;
  approvalsRequired?: number | null;
  approverGroup?: ApproverGroup | null;
  approverUserIds?: number[] | null;
  priority?: Priority | null;
  denyReason?: string | null;
}

/** POST /api/rules/reorder body: every rule id of the org exactly once, in the new order (else 400 validation_error, no details). Response: ItemsResponse<Rule>. */
export interface ReorderRulesRequest {
  ids: number[];
}

/** PATCH /api/rules/:id body. */
export interface SetRuleEnabledRequest {
  enabled: boolean;
}

/** POST /api/rules/preview body (conditions only). */
export interface RulePreviewRequest {
  combinator: RuleCombinator;
  /** 1–20. */
  conditions: RuleConditionInput[];
}

/**
 * POST /api/rules/preview response: how many of the org's claims (all states, no visibility filter)
 * match the conditions, and the 50 most recently received matches. Claims lacking a value never
 * match a condition on it.
 */
export interface RulePreviewResponse {
  total: number;
  matches: ClaimListItem[];
}

// =================================================================================================
// API keys (admin only)
// =================================================================================================

/** services/apiKeys.ts serialize. Listed newest first. */
export interface ApiKey {
  id: number;
  name: string;
  /** First 10 chars of the key, e.g. "hk_A1b2C3d". */
  prefix: string;
  access: ApiKeyAccess;
  createdAt: IsoDateTime;
  createdBy: UserRef | null;
  revokedAt: IsoDateTime | null;
  revokedBy: UserRef | null;
  /** Updated at most once a minute. */
  lastUsedAt: IsoDateTime | null;
}

/** POST /api/api-keys body. */
export interface CreateApiKeyRequest {
  /** Trimmed, 1–100. */
  name: string;
  access: ApiKeyAccess;
}

/** POST /api/api-keys 201 response. `key` ("hk_" + 40 base62 chars) is shown only here, never again. */
export interface CreateApiKeyResponse {
  key: string;
  apiKey: ApiKey;
}

// POST /api/api-keys/:id/revoke → ApiKey (idempotent: revoking a revoked key returns it unchanged).

// =================================================================================================
// Webhooks (admin only)
// =================================================================================================

/** services/webhooks.ts serialize. Listed by id. */
export interface Webhook {
  id: number;
  url: string;
  /** Deduplicated, in WEBHOOK_EVENT_TYPES order. */
  events: WebhookEventType[];
  enabled: boolean;
  /** "whsec_" + 32 base62 chars; used to verify the `Heron-Signature` header. Returned on every read. */
  secret: string;
  createdAt: IsoDateTime;
  updatedAt: IsoDateTime;
}

/** POST /api/webhooks body. */
export interface CreateWebhookRequest {
  /** Full http:// or https:// URL, trimmed, ≤ 2000. */
  url: string;
  /** ≥ 1 event. */
  events: WebhookEventType[];
  /** Default true. */
  enabled?: boolean;
}

/** PATCH /api/webhooks/:id body (any subset; empty body = no change). */
export type UpdateWebhookRequest = Partial<CreateWebhookRequest>;

/** services/webhooks.ts serializeDelivery. */
export interface WebhookDelivery {
  id: number;
  /** UUID of the event (same for every webhook and every resend of it). */
  eventId: string;
  eventType: WebhookEventType;
  /** From the payload's data.claim. */
  claimId: number | null;
  claimReference: string | null;
  status: WebhookDeliveryStatus;
  attempts: number;
  lastStatusCode: number | null;
  lastError: string | null;
  lastAttemptAt: IsoDateTime | null;
  deliveredAt: IsoDateTime | null;
  createdAt: IsoDateTime;
}

/** GET /api/webhooks/:id/deliveries query. */
export interface WebhookDeliveryListParams {
  /** Default 1. */
  page?: number;
  /** Default 25, max 100. */
  pageSize?: number;
}

/** GET /api/webhooks/:id/deliveries response, newest first. */
export type WebhookDeliveryListResponse = PagedResponse<WebhookDelivery>;

// POST /api/webhooks/:id/deliveries/:deliveryId/resend → WebhookDelivery (status 'pending');
// 409 delivery_in_progress if it is already pending.

// =================================================================================================
// Reports (admin only)
// =================================================================================================

/** GET /api/reports query. from ≤ to, else 400 validation_error with path 'to'. */
export interface ReportParams {
  from?: IsoDate;
  to?: IsoDate;
}

/** services/reports.ts getReports. */
export interface Reports {
  range: { from: IsoDate | null; to: IsoDate | null };
  currency: string;
  /** All 7 states in CLAIM_STATES order (count 0 included); claims received in range. */
  byState: Array<{ state: ClaimState; count: number }>;
  /** All 6 loss types in LOSS_TYPES order, plus a trailing `lossType: null` row only when count > 0. */
  byLossType: Array<{ lossType: LossType | null; count: number }>;
  /**
   * Per month of receipt (only months with received claims, ascending). share = onTime / (onTime + late),
   * null when both are 0; not-yet-due claims are excluded from the share.
   */
  ackOnTimeByMonth: Array<{ month: YearMonth; onTime: number; late: number; notYetDue: number; share: number | null }>;
  /**
   * Contiguous months (≤ 120) from `from` (or the earliest approval/payment) to `to` (or the current
   * month in the org timezone); [] when there is nothing yet. approvedPayable: amount payable of claims
   * approved that month; paid: payments dated that month; outstanding: cumulative payable − cumulative
   * paid at month end (≥ 0).
   */
  paymentsByMonth: Array<{ month: YearMonth; approvedCount: number; approvedPayable: Money; paid: Money; outstanding: Money }>;
  /** Average days received → settled (1 decimal) for claims settled in range; days null when claims = 0. */
  avgDaysToSettle: { days: number | null; claims: number };
}

// =================================================================================================
// Exports (every role; each user sees only their own exports)
// =================================================================================================

/**
 * Filters as STORED on an export (routes/claims.ts toFilters output; undefined keys dropped).
 * NOTE: the key names differ from the request (`states` / `lossTypes` instead of `state` / `lossType`).
 */
export interface StoredClaimFilters {
  states?: ClaimState[];
  lossTypes?: LossType[];
  approverId?: number;
  policyId?: number;
  receivedFrom?: IsoDate;
  receivedTo?: IsoDate;
  sort?: ClaimSortKey;
  dir?: SortDirection;
}

/** services/exports.ts serialize. GET /api/exports lists the user's own, newest first, max 50. */
export interface ClaimExport {
  id: number;
  status: ExportStatus;
  filters: StoredClaimFilters;
  /** Set when ready. */
  rowCount: number | null;
  /** Set when failed (final attempt). */
  error: string | null;
  createdAt: IsoDateTime;
  completedAt: IsoDateTime | null;
}

/**
 * POST /api/exports JSON body — the same filter schema as the claim list (claimFiltersSchema), minus
 * page/pageSize (extra keys are ignored). Body may be empty/{} (= everything the user can see).
 * `sort`/`dir` are accepted and stored but have no effect: CSV rows are always in claim-id order.
 * Response 201: ClaimExport (status 'queued'). Progress arrives via the realtime 'export:updated' event.
 */
export type CreateExportRequest = ClaimFilterParams;

// GET /api/exports/:id/download → CSV stream (see endpoint index).

// =================================================================================================
// Informational: webhook event bodies (sent to partners, NOT returned by the app API).
// These use snake_case keys (services/claims/public.ts) — unlike the app API.
// =================================================================================================

export interface PublicClaim {
  id: number;
  reference: string;
  state: ClaimState;
  external_reference: string | null;
  received_at: IsoDateTime;
  acknowledgement_deadline: IsoDateTime;
  overdue: boolean;
  acknowledged_at: IsoDateTime | null;
  processing_status: ProcessingStatus;
  policy_number: string | null;
  policy_linked: boolean;
  policyholder_name: string | null;
  incident_date: IsoDate | null;
  loss_type: LossType | null;
  amount_claimed: Money | null;
  description: string | null;
  approval_rule: string | null;
  approvals_required: number | null;
  priority: Priority | null;
  settlement_amount: Money | null;
  amount_payable: Money | null;
  amount_paid: Money;
  denial_reason: string | null;
  approved_at: IsoDateTime | null;
  settled_at: IsoDateTime | null;
  created_at: IsoDateTime;
  updated_at: IsoDateTime;
}

export interface PublicPayment {
  id: number;
  claim_id: number;
  amount: Money;
  date: IsoDate;
  reference: string;
  created_at: IsoDateTime;
}

/**
 * POSTed to webhook URLs with headers heron-event, heron-event-id, heron-delivery and
 * `heron-signature: t=<unix s>,v1=<hex HMAC-SHA256(secret, "<t>.<raw body>")>`.
 */
export interface WebhookEventBody {
  /** UUID. */
  id: string;
  type: WebhookEventType;
  createdAt: IsoDateTime;
  data: {
    claim: PublicClaim;
    /** claim.status_changed only. */
    previousState?: ClaimState;
    newState?: ClaimState;
    /** claim.payment_recorded only. */
    payment?: PublicPayment;
  };
}

// #################################################################################################
// #################################################################################################
//
//   RUNTIME CONSTANTS · REALTIME CONTRACT · ENDPOINT INDEX
//
// #################################################################################################
// #################################################################################################

// =================================================================================================
// 1. Enum arrays (exact values, in the backend's order) and labels
// =================================================================================================

/** db/types.ts / users.role ENUM. */
export const ROLES: readonly Role[] = ['handler', 'adjuster', 'admin'];

/** db/types.ts CLAIM_STATES. */
export const CLAIM_STATES: readonly ClaimState[] = [
  'reported',
  'in_assessment',
  'information_requested',
  'denied',
  'approved',
  'partly_paid',
  'settled',
];

/** db/types.ts LOSS_TYPES. */
export const LOSS_TYPES: readonly LossType[] = ['Water damage', 'Fire', 'Theft', 'Storm', 'Accidental damage', 'Other'];

/** db/types.ts COVER_TYPES. */
export const COVER_TYPES: readonly CoverType[] = ['Home', 'Contents', 'Landlord'];

/** db/types.ts PRIORITIES (ascending urgency; also the MySQL sort order). */
export const PRIORITIES: readonly Priority[] = ['Low', 'Normal', 'High', 'Urgent'];

export const APPROVER_GROUPS: readonly ApproverGroup[] = ['adjusters', 'admins', 'users'];

export const PROCESSING_STATUSES: readonly ProcessingStatus[] = ['pending', 'processing', 'completed', 'failed'];

export const API_KEY_ACCESS: readonly ApiKeyAccess[] = ['read', 'read_write'];

/** db/types.ts WEBHOOK_EVENT_TYPES — the only valid webhook event names. */
export const WEBHOOK_EVENT_TYPES: readonly WebhookEventType[] = ['claim.status_changed', 'claim.approved', 'claim.payment_recorded'];

export const WEBHOOK_DELIVERY_STATUSES: readonly WebhookDeliveryStatus[] = ['pending', 'delivered', 'failed'];

export const EXPORT_STATUSES: readonly ExportStatus[] = ['queued', 'running', 'ready', 'failed'];

/** rules/types.ts RULE_FIELDS. */
export const RULE_FIELDS: readonly RuleField[] = ['amount_claimed', 'loss_type', 'cover_type', 'days_from_incident'];

/** rules/types.ts RULE_OPERATORS. */
export const RULE_OPERATORS: readonly RuleOperator[] = ['equals', 'not_equals', 'greater_than', 'less_than', 'in'];

/** rules/types.ts NUMERIC_FIELDS — the only fields that accept greater_than / less_than. */
export const NUMERIC_RULE_FIELDS: readonly RuleField[] = ['amount_claimed', 'days_from_incident'];

export const RULE_COMBINATORS: readonly RuleCombinator[] = ['AND', 'OR'];

export const RULE_OUTCOMES: readonly RuleOutcome[] = ['require_approval', 'auto_deny'];

/** services/claims/queries.ts SORTS keys. */
export const CLAIM_SORT_KEYS: readonly ClaimSortKey[] = [
  'receivedAt',
  'ackDeadlineAt',
  'amountClaimed',
  'priority',
  'state',
  'reference',
  'incidentDate',
  'updatedAt',
];

export const SORT_DIRECTIONS: readonly SortDirection[] = ['asc', 'desc'];

/** services/claims/serialize.ts VALUE_FIELDS. */
export const CLAIM_VALUE_FIELDS: readonly ClaimValueField[] = [
  'policyNumber',
  'policyholderName',
  'incidentDate',
  'amountClaimed',
  'lossType',
  'description',
];

/** services/claims/permissions.ts ClaimAction (in the order allowedActions() may push them). */
export const CLAIM_ACTIONS: readonly ClaimAction[] = [
  'edit',
  'acknowledge',
  'setAmount',
  'approve',
  'deny',
  'requestInfo',
  'respond',
  'reassign',
  'recordPayment',
  'markSettled',
  'comment',
  'retryProcessing',
];

export const DECISION_KINDS: readonly DecisionKind[] = ['approve', 'deny', 'request_info'];

export const MESSAGE_KINDS: readonly MessageKind[] = ['question', 'answer'];

/** Accepted by GET /api/audit?entityType= ('comment' is never actually written). */
export const AUDIT_ENTITY_TYPES: readonly AuditEntityType[] = ['claim', 'rule', 'api_key', 'payment', 'policy_dob', 'webhook', 'comment'];

export const AUDIT_ACTOR_TYPES: readonly AuditActorType[] = ['user', 'api_key', 'system'];

/** Every audit action written anywhere in backend/src. */
export const AUDIT_ACTIONS: readonly AuditAction[] = [
  'claim.created',
  'claim.form_read',
  'claim.form_read_failed',
  'claim.form_read_retried',
  'claim.values_updated',
  'claim.policy_linked',
  'claim.acknowledged',
  'claim.assessment_started',
  'claim.denied',
  'claim.information_requested',
  'claim.information_provided',
  'claim.settlement_amount_set',
  'claim.approval_given',
  'claim.approved',
  'claim.reassigned',
  'claim.settled',
  'claim.overdue',
  'payment.recorded',
  'rule.created',
  'rule.updated',
  'rule.enabled',
  'rule.disabled',
  'rule.deleted',
  'rule.reordered',
  'api_key.created',
  'api_key.revoked',
  'webhook.created',
  'webhook.updated',
  'webhook.deleted',
  'webhook.delivery_resent',
  'dob_set',
  'dob_changed',
  'dob_removed',
];

/** services/workflow.ts REQUIRED order. */
export const MISSING_VALUE_FIELDS: readonly MissingValueField[] = ['policy', 'incidentDate', 'amountClaimed', 'lossType'];

/** services/exports.ts STATE_LABELS (used in the CSV "State" column). The only state labels the backend defines. */
export const CLAIM_STATE_LABELS: Readonly<Record<ClaimState, string>> = {
  reported: 'Reported',
  in_assessment: 'In assessment',
  information_requested: 'Information requested',
  denied: 'Denied',
  approved: 'Approved',
  partly_paid: 'Partly paid',
  settled: 'Settled',
};

/** services/claims/workflow.ts LABELS — phrases used in the `missing_values` message ("Add … first."). */
export const MISSING_VALUE_LABELS: Readonly<Record<MissingValueField, string>> = {
  policy: 'a linked policy',
  incidentDate: 'the date of incident',
  amountClaimed: 'the amount claimed',
  lossType: 'the type of loss',
};

/** rules/engine.ts DEFAULT_DECISION — applied when no enabled rule matches (ClaimApproval.ruleId null). */
export const DEFAULT_RULE_DECISION = {
  ruleName: 'Default rule',
  approvalsRequired: 1,
  group: 'adjusters',
  priority: 'Normal',
} as const satisfies { ruleName: string; approvalsRequired: number; group: ApproverGroup; priority: Priority };

/** POST /api/claims multipart field name for the PDF (http/middleware/upload.ts `.single('file')`). */
export const CLAIM_UPLOAD_FIELD = 'file';

/** Input limits enforced by the backend validators (for client-side validation). */
export const LIMITS = {
  claimFormMaxBytes: 10 * 1024 * 1024,
  claimsPageSizeDefault: 25,
  claimsPageSizeMax: 100,
  policiesPageSizeDefault: 25,
  policiesPageSizeMax: 100,
  auditPageSizeDefault: 50,
  auditPageSizeMax: 200,
  deliveriesPageSizeDefault: 25,
  deliveriesPageSizeMax: 100,
  denyReasonMax: 2000,
  questionMax: 5000,
  answerMax: 5000,
  commentMax: 5000,
  paymentReferenceMax: 100,
  reassignUserIdsMax: 20,
  claimPolicyNumberMax: 50,
  claimPolicyholderNameMax: 200,
  claimDescriptionMax: 5000,
  policyNumberMax: 50,
  policyholderNameMax: 200,
  dateOfBirthMin: '1900-01-01',
  ruleNameMax: 120,
  ruleConditionsMax: 20,
  ruleApprovalsRequiredMin: 1,
  ruleApprovalsRequiredMax: 3,
  ruleApproverUserIdsMax: 50,
  ruleDenyReasonMax: 500,
  ruleDaysFromIncidentMax: 36500,
  rulesReorderIdsMax: 500,
  apiKeyNameMax: 100,
  webhookUrlMax: 2000,
  userNameMax: 200,
  emailMax: 254,
  passwordMin: 8,
  passwordMax: 200,
  orgNameMax: 200,
  ackBusinessDaysMin: 1,
  ackBusinessDaysMax: 30,
  policyQueryMax: 100,
  exportsListMax: 50,
  processingFailuresMax: 500,
  rulePreviewMatchesMax: 50,
} as const;

// =================================================================================================
// 2. Realtime (Socket.IO) — backend/src/realtime/socket.ts + publish.ts
// =================================================================================================
//
// Connect: same origin, path '/socket.io', transports ['websocket'] ONLY (no polling), e.g.
//   io({ path: '/socket.io', transports: ['websocket'], withCredentials: true })
// Auth: the `heron_session` cookie from the handshake. Failure → 'connect_error' with
//   err.message === 'unauthorized'.
// Rooms joined automatically on connect: `org:{orgId}` and `user:{userId}`. `claim:{id}` is joined
//   only via 'claim:watch' after a visibility check (same rule as GET /api/claims/:id).
// Events carry ids only; clients refetch via REST so visibility rules apply to what they see.
//
// Usage with socket.io-client: `Socket<ServerToClientEvents, ClientToServerEvents>`.

/** 'claims:changed' — to the whole org room for ANY claim change in the org (even claims this user can't see). */
export interface ClaimsChangedEvent {
  claimId: number;
}

/**
 * 'claim:changed' — to the claim room (watchers). Emitted after every claim mutation, after form
 * reading status changes (actorName 'System'), on claim creation, AND when a comment is added.
 * NOTE: comments do not bump the version, so for a comment `version` equals the current version —
 * refetch on every event rather than comparing versions only. actorName is the user's name,
 * `API key "<name>" (<prefix>…)`, or 'System'.
 */
export interface ClaimChangedEvent {
  claimId: number;
  version: number;
  actorName: string;
}

export interface PresenceViewer {
  id: number;
  name: string;
  role: Role;
}

/**
 * 'presence' — SERVER→CLIENT only (there is no client 'presence' event). Broadcast to the claim
 * room whenever someone watches, unwatches or disconnects: the full list of distinct users in the
 * room (including yourself), sorted by name.
 */
export interface PresenceEvent {
  claimId: number;
  viewers: PresenceViewer[];
}

/**
 * 'export:updated' — to `user:{id}` of the export's owner, from the worker: 'running' when it starts,
 * 'ready' when done, 'failed' on the final failed attempt, 'queued' when a failed attempt will be
 * retried. Refetch GET /api/exports for rowCount/error.
 */
export interface ExportUpdatedEvent {
  id: number;
  status: ExportStatus;
}

export interface ServerToClientEvents {
  'claims:changed': (payload: ClaimsChangedEvent) => void;
  'claim:changed': (payload: ClaimChangedEvent) => void;
  presence: (payload: PresenceEvent) => void;
  'export:updated': (payload: ExportUpdatedEvent) => void;
}

/** Ack for 'claim:watch'. 'not_found' covers both a missing claim and one the user can't see. */
export type ClaimWatchAck = { ok: true } | { error: 'invalid_claim' | 'not_found' | 'server_error' };

export interface ClaimWatchPayload {
  claimId: number;
}

export interface ClientToServerEvents {
  /** Join the claim room (ack optional). On success a 'presence' event follows to everyone in the room. */
  'claim:watch': (payload: ClaimWatchPayload, ack: (result: ClaimWatchAck) => void) => void;
  /** Leave the claim room. No ack; ignored if not watching. */
  'claim:unwatch': (payload: ClaimWatchPayload) => void;
}

// =================================================================================================
// 3. Endpoint index
// =================================================================================================
//
// Format: METHOD /api/path → RequestType → ResponseType   [roles]   errors beyond the common ones
// Common to every route except /api/auth/*: 401 unauthorized. Common to every route with a body
// / query / :id: 400 validation_error (details ValidationIssue[], or none for 'Invalid id.').
// Role restriction failure (requireRole): 403 forbidden. Whole routers restricted: /policies
// (handler, admin), /rules /api-keys /webhooks /reports (admin) — any path under them, even unknown,
// returns 403 to other roles. Also global: 400 invalid_json, 413 body_too_large, 500 internal_error,
// 404 not_found for unknown routes.
//
// AUTH (no session needed)
//   POST   /api/auth/login   → LoginRequest → LoginResponse (sets cookie)          401 invalid_credentials; 429 too_many_attempts {retryAfterSeconds} (10 failures / 15 min per IP+email)
//   POST   /api/auth/logout  → (none) → 204 (clears cookie; always 204)
//
// ME / ORG / USERS
//   GET    /api/me                  → – → MeResponse                               [any]
//   PATCH  /api/me                  → UpdateMeRequest → MeResponse                 [any]
//   GET    /api/org                 → – → Organisation                             [any]
//   PATCH  /api/org                 → UpdateOrgRequest → Organisation              [admin]
//   GET    /api/users/directory     → – → ItemsResponse<DirectoryUser>             [any]
//   GET    /api/users               → – → ItemsResponse<User> (by name)            [admin]
//   POST   /api/users               → CreateUserRequest → User (201)               [admin]  409 email_taken
//   PATCH  /api/users/:id           → UpdateUserRequest → User                     [admin]  404; 422 cannot_change_self
//
// AUDIT
//   GET    /api/audit               → AuditListParams (query) → AuditListResponse  [admin]
//
// POLICIES                                                                          [handler, admin]
//   GET    /api/policies            → PolicyListParams (query) → PolicyListResponse
//   POST   /api/policies            → CreatePolicyRequest → Policy (201)                     409 policy_number_taken
//   GET    /api/policies/:id        → – → Policy                                             404
//   PATCH  /api/policies/:id        → UpdatePolicyRequest → Policy                           404; 409 policy_number_taken
//
// CLAIMS (all roles unless noted; a claim an adjuster can't see is 404 not_found everywhere)
//   GET    /api/claims                          → ClaimListParams (query) → ClaimListResponse
//   POST   /api/claims                          → multipart field "file" (PDF) → ClaimDetail (201)   [handler, admin]
//            400 validation_error (no file), 413 file_too_large, 415 unsupported_file_type, 400 upload_error, 400 empty_file
//   GET    /api/claims/processing-failures      → – → ItemsResponse<ProcessingFailure>            [admin]
//   GET    /api/claims/:id                      → – → ClaimDetail                                 404
//   GET    /api/claims/:id/history              → – → ClaimHistoryResponse                        404
//   GET    /api/claims/:id/form                 → – → the PDF bytes, streamed (NOT JSON, not a redirect/URL):
//            Content-Type application/pdf, Content-Disposition inline; filename="<reference>.pdf",
//            Cache-Control private, max-age=300. Use the URL directly (iframe/<a>; cookie auth).
//            404 not_found (claim not visible, or 'Claim form not found.' if the object is missing).
//   PATCH  /api/claims/:id                      → UpdateClaimRequest → ClaimDetail                [handler, admin]
//            403 forbidden; 404 (claim, or 'Policy not found.' for an unknown policyId); 409 version_conflict;
//            409 invalid_state (not reported / information_requested); 409 processing_in_progress (reading pending/processing)
//   POST   /api/claims/:id/retry-processing     → (no body, no version) → ClaimDetail             [admin]  404; 409 not_failed
//   GET    /api/claims/:id/mentionable          → – → ItemsResponse<MentionableUser>              404
//   POST   /api/claims/:id/comments             → AddCommentRequest → ClaimComment (201)          404; 422 cannot_mention {userIds}
//
//   Workflow actions — every one: body includes `version`; success → 200 ClaimDetail (fresh); every
//   success bumps the version (even a no-op such as re-setting the same settlement amount).
//   Common: 404 not_found; 409 version_conflict (no details: someone changed the claim — reload);
//   409 invalid_state (no details; message "Cannot <action> a claim that is <state>.").
//   POST   /api/claims/:id/acknowledge          → AcknowledgeRequest → ClaimDetail                [handler, admin]
//            state reported → in_assessment (rules) or denied (auto_deny rule).
//            409 processing_in_progress; 422 missing_values {missing: MissingValueField[]}
//   POST   /api/claims/:id/settlement-amount    → SetSettlementAmountRequest → ClaimDetail        [approver group; no requireRole]
//            state in_assessment. Changing the amount invalidates approvals given so far.
//            403 not_in_approver_group; (422 invalid_amount — unreachable, 400 first)
//   POST   /api/claims/:id/approve              → ApproveRequest → ClaimDetail                    [approver group]
//            state in_assessment → approved when approvalsRequired distinct approvals exist.
//            403 not_in_approver_group; 403 acknowledger_cannot_approve; 422 settlement_amount_required; 409 already_approved
//   POST   /api/claims/:id/deny                 → DenyRequest → ClaimDetail                       [approver group]
//            state in_assessment → denied.  403 not_in_approver_group
//   POST   /api/claims/:id/request-information  → RequestInformationRequest → ClaimDetail         [approver group]
//            state in_assessment → information_requested.  403 not_in_approver_group
//   POST   /api/claims/:id/respond              → RespondRequest → ClaimDetail                    [handler, admin]
//            state information_requested → rules re-run (in_assessment or denied); all approvals invalidated.
//            409 processing_in_progress; 422 missing_values {missing}
//   POST   /api/claims/:id/reassign             → ReassignRequest → ClaimDetail                   [admin]
//            state in_assessment.  422 invalid_approvers; 422 not_enough_approvers
//   POST   /api/claims/:id/payments             → RecordPaymentRequest → ClaimDetail (200)        [admin]
//            state approved | partly_paid → partly_paid or settled.
//            422 exceeds_payable {amountPayable, amountPaid, amountOutstanding}; 409 duplicate_payment_reference;
//            (422 invalid_amount — unreachable, 400 first)
//   POST   /api/claims/:id/settle               → SettleRequest → ClaimDetail                     [admin]
//            state approved with amountPayable "0.00" → settled.  422 amount_payable_not_zero
//   "Approver group" = the claim's approverGroup: 'adjusters' → any adjuster, 'admins' → any admin,
//   'users' → the named approvers. Handlers are never approvers. Route-level role is not restricted.
//   Non-user actors would get 403 forbidden ('This action must be performed by a signed-in user.').
//
// RULES                                                                             [admin]
//   GET    /api/rules               → – → ItemsResponse<Rule> (by position)
//   POST   /api/rules               → RuleInput → Rule (201)                         422 invalid_approvers / not_enough_approvers
//   POST   /api/rules/reorder       → ReorderRulesRequest → ItemsResponse<Rule>      400 validation_error (not every rule exactly once)
//   POST   /api/rules/preview       → RulePreviewRequest → RulePreviewResponse
//   GET    /api/rules/:id           → – → Rule                                       404
//   PUT    /api/rules/:id           → RuleInput → Rule                               404; 422 invalid_approvers / not_enough_approvers
//   PATCH  /api/rules/:id           → SetRuleEnabledRequest → Rule                   404
//   DELETE /api/rules/:id           → – → 204 (remaining rules renumbered 1..n)      404
//
// API KEYS                                                                          [admin]
//   GET    /api/api-keys            → – → ItemsResponse<ApiKey>
//   POST   /api/api-keys            → CreateApiKeyRequest → CreateApiKeyResponse (201)
//   POST   /api/api-keys/:id/revoke → (none) → ApiKey                                404
//
// WEBHOOKS                                                                          [admin]
//   GET    /api/webhooks                                  → – → ItemsResponse<Webhook>
//   POST   /api/webhooks                                  → CreateWebhookRequest → Webhook (201)
//   PATCH  /api/webhooks/:id                              → UpdateWebhookRequest → Webhook                 404
//   DELETE /api/webhooks/:id                              → – → 204 (its deliveries are deleted too)       404
//   GET    /api/webhooks/:id/deliveries                   → WebhookDeliveryListParams → WebhookDeliveryListResponse  404
//   POST   /api/webhooks/:id/deliveries/:deliveryId/resend → (none) → WebhookDelivery                      404; 409 delivery_in_progress
//
// REPORTS
//   GET    /api/reports             → ReportParams (query) → Reports                 [admin]
//
// EXPORTS (any role; own exports only)
//   GET    /api/exports             → – → ItemsResponse<ClaimExport>
//   POST   /api/exports             → CreateExportRequest (JSON) → ClaimExport (201)
//   GET    /api/exports/:id/download → – → CSV stream (NOT JSON): Content-Type text/csv; charset=utf-8,
//            Content-Disposition attachment; filename="claims-YYYYMMDD-HHmm.csv" (completion time in the
//            user's timezone), Cache-Control private, no-store. UTF-8 BOM first. 404; 409 export_not_ready.
//            Columns: Reference, State (CLAIM_STATE_LABELS), Received at (<tz>), Received date,
//            Acknowledgement deadline (<tz>), Overdue (Yes/No), Acknowledged at (<tz>),
//            Form reading (raw ProcessingStatus), Policy number, Policyholder, Date of incident,
//            Type of loss, Amount claimed (<cur>), Settlement amount (<cur>), Amount payable (<cur>),
//            Amount paid (<cur>), Priority, Approval rule, External reference, Last updated (<tz>)
//            — datetimes as 'yyyy-MM-dd HH:mm' in the user's timezone.
