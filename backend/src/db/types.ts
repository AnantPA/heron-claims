import type { ColumnType, Generated, Insertable, Selectable, Updateable } from 'kysely';

// mysql2 is configured so DATE columns come back as 'YYYY-MM-DD' strings, DATETIME as Date (UTC),
// DECIMAL as strings and JSON as parsed values.
type Timestamp = ColumnType<Date, Date | string | undefined, Date | string>;
type NullableTimestamp = ColumnType<Date | null, Date | string | null | undefined, Date | string | null>;
type Decimal = ColumnType<string, string | number, string | number>;
type NullableDecimal = ColumnType<string | null, string | number | null | undefined, string | number | null>;
type Json<T> = ColumnType<T, string, string>;
type NullableJson<T> = ColumnType<T | null, string | null | undefined, string | null>;
type Id = Generated<number>;

export type Role = 'handler' | 'adjuster' | 'admin';
export type ClaimState =
  | 'reported'
  | 'in_assessment'
  | 'information_requested'
  | 'denied'
  | 'approved'
  | 'partly_paid'
  | 'settled';
export type LossType = 'Water damage' | 'Fire' | 'Theft' | 'Storm' | 'Accidental damage' | 'Other';
export type CoverType = 'Home' | 'Contents' | 'Landlord';
export type Priority = 'Low' | 'Normal' | 'High' | 'Urgent';
export type ApproverGroup = 'adjusters' | 'admins' | 'users';
export type ProcessingStatus = 'pending' | 'processing' | 'completed' | 'failed';
export type ApiKeyAccess = 'read' | 'read_write';
export type WebhookEventType = 'claim.status_changed' | 'claim.approved' | 'claim.payment_recorded';

export const CLAIM_STATES: ClaimState[] = [
  'reported',
  'in_assessment',
  'information_requested',
  'denied',
  'approved',
  'partly_paid',
  'settled',
];
export const LOSS_TYPES: LossType[] = ['Water damage', 'Fire', 'Theft', 'Storm', 'Accidental damage', 'Other'];
export const COVER_TYPES: CoverType[] = ['Home', 'Contents', 'Landlord'];
export const PRIORITIES: Priority[] = ['Low', 'Normal', 'High', 'Urgent'];
export const WEBHOOK_EVENT_TYPES: WebhookEventType[] = [
  'claim.status_changed',
  'claim.approved',
  'claim.payment_recorded',
];

export interface OrganisationsTable {
  id: Id;
  name: string;
  timezone: string;
  currency: string;
  ack_business_days: number;
  next_claim_number: Generated<number>;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

export interface UsersTable {
  id: Id;
  org_id: number;
  email: string;
  name: string;
  role: Role;
  timezone: string;
  password_hash: string;
  active: Generated<number>;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

export interface SessionsTable {
  token_hash: string;
  user_id: number;
  created_at: Generated<Date>;
  expires_at: Timestamp;
}

export interface PoliciesTable {
  id: Id;
  org_id: number;
  policy_number: string;
  policyholder_name: string;
  dob_encrypted: string | null;
  cover_type: CoverType;
  excess: Decimal;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

export interface ApiKeysTable {
  id: Id;
  org_id: number;
  name: string;
  prefix: string;
  key_hash: string;
  access: ApiKeyAccess;
  created_by_user_id: number | null;
  created_at: Generated<Date>;
  revoked_at: NullableTimestamp;
  revoked_by_user_id: number | null;
  last_used_at: NullableTimestamp;
}

export interface RuleCondition {
  field: 'amount_claimed' | 'loss_type' | 'cover_type' | 'days_from_incident';
  operator: 'equals' | 'not_equals' | 'greater_than' | 'less_than' | 'in';
  value: string | number | Array<string | number>;
}

export interface ApprovalRulesTable {
  id: Id;
  org_id: number;
  name: string;
  position: number;
  enabled: Generated<number>;
  combinator: 'AND' | 'OR';
  conditions: Json<RuleCondition[]>;
  outcome: 'require_approval' | 'auto_deny';
  approvals_required: number | null;
  approver_group: ApproverGroup | null;
  priority: Priority | null;
  deny_reason: string | null;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

export interface ApprovalRuleUsersTable {
  rule_id: number;
  user_id: number;
}

export interface FieldExtraction<T> {
  value: T | null;
  confidence: number;
}

export interface ExtractionJson {
  policyNumber: FieldExtraction<string>;
  policyholderName: FieldExtraction<string>;
  incidentDate: FieldExtraction<string>;
  amountClaimed: FieldExtraction<string>;
  lossType: FieldExtraction<LossType>;
  description: FieldExtraction<string>;
}

export interface ClaimsTable {
  id: Id;
  org_id: number;
  number: number;
  reference: string;
  state: Generated<ClaimState>;
  version: Generated<number>;
  received_at: Timestamp;
  received_date: string;
  ack_deadline_at: Timestamp;
  document_key: string;
  document_name: string;
  document_size: number;
  processing_status: Generated<ProcessingStatus>;
  processing_error: string | null;
  extraction: NullableJson<ExtractionJson>;
  suggested_policy_id: number | null;
  policy_number_text: string | null;
  policyholder_name: string | null;
  incident_date: string | null;
  amount_claimed: NullableDecimal;
  loss_type: LossType | null;
  description: string | null;
  policy_id: number | null;
  external_reference: string | null;
  created_by_user_id: number | null;
  created_by_api_key_id: number | null;
  acknowledged_by_user_id: number | null;
  acknowledged_at: NullableTimestamp;
  overdue_notified_at: NullableTimestamp;
  approval_rule_id: number | null;
  approval_rule_name: string | null;
  approvals_required: number | null;
  approver_group: ApproverGroup | null;
  priority: Priority | null;
  settlement_amount: NullableDecimal;
  settlement_revision: Generated<number>;
  amount_payable: NullableDecimal;
  amount_paid: ColumnType<string, string | number | undefined, string | number>;
  denial_reason: string | null;
  denied_at: NullableTimestamp;
  denied_by_user_id: number | null;
  approved_at: NullableTimestamp;
  settled_at: NullableTimestamp;
  created_at: ColumnType<Date, Date | string | undefined, Date | string>;
  updated_at: ColumnType<Date, Date | string | undefined, Date | string>;
}

export interface ClaimDocumentsTable {
  claim_id: number;
  extracted_text: string;
}

export interface ClaimApproversTable {
  claim_id: number;
  user_id: number;
}

export interface ClaimDecisionsTable {
  id: Id;
  claim_id: number;
  user_id: number;
  kind: 'approve' | 'deny' | 'request_info';
  settlement_amount: NullableDecimal;
  settlement_revision: number | null;
  comment: string | null;
  created_at: ColumnType<Date, Date | string | undefined, Date | string>;
  invalidated_at: NullableTimestamp;
}

export interface ClaimMessagesTable {
  id: Id;
  claim_id: number;
  kind: 'question' | 'answer';
  user_id: number;
  body: string;
  created_at: ColumnType<Date, Date | string | undefined, Date | string>;
}

export interface ClaimCommentsTable {
  id: Id;
  claim_id: number;
  user_id: number;
  body: string;
  created_at: ColumnType<Date, Date | string | undefined, Date | string>;
}

export interface ClaimCommentMentionsTable {
  comment_id: number;
  user_id: number;
}

export interface PaymentsTable {
  id: Id;
  org_id: number;
  claim_id: number;
  amount: Decimal;
  payment_date: string;
  reference: string;
  created_by_user_id: number | null;
  created_by_api_key_id: number | null;
  created_at: ColumnType<Date, Date | string | undefined, Date | string>;
}

export interface WebhooksTable {
  id: Id;
  org_id: number;
  url: string;
  events: Json<WebhookEventType[]>;
  secret: string;
  enabled: Generated<number>;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

export interface WebhookDeliveriesTable {
  id: Id;
  webhook_id: number;
  org_id: number;
  event_id: string;
  event_type: WebhookEventType;
  payload: Json<unknown>;
  status: Generated<'pending' | 'delivered' | 'failed'>;
  attempts: Generated<number>;
  last_status_code: number | null;
  last_error: string | null;
  last_attempt_at: NullableTimestamp;
  delivered_at: NullableTimestamp;
  created_at: ColumnType<Date, Date | string | undefined, Date | string>;
}

export type JobType = 'extract_claim' | 'send_email' | 'deliver_webhook' | 'build_export';

export interface JobsTable {
  id: Id;
  type: JobType;
  payload: Json<Record<string, unknown>>;
  status: Generated<'queued' | 'running' | 'done' | 'failed'>;
  attempts: Generated<number>;
  max_attempts: number;
  run_at: ColumnType<Date, Date | string | undefined, Date | string>;
  locked_at: NullableTimestamp;
  locked_by: string | null;
  last_error: string | null;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

export interface ExportsTable {
  id: Id;
  org_id: number;
  user_id: number;
  filters: Json<Record<string, unknown>>;
  status: Generated<'queued' | 'running' | 'ready' | 'failed'>;
  row_count: number | null;
  file_key: string | null;
  error: string | null;
  created_at: Generated<Date>;
  completed_at: NullableTimestamp;
}

export interface AuditEventsTable {
  id: Id;
  org_id: number;
  entity_type: string;
  entity_id: number | null;
  claim_id: number | null;
  action: string;
  actor_type: 'user' | 'api_key' | 'system';
  actor_user_id: number | null;
  actor_api_key_id: number | null;
  actor_label: string;
  details: NullableJson<Record<string, unknown>>;
  created_at: ColumnType<Date, Date | string | undefined, Date | string>;
}

export interface Database {
  organisations: OrganisationsTable;
  users: UsersTable;
  sessions: SessionsTable;
  policies: PoliciesTable;
  api_keys: ApiKeysTable;
  approval_rules: ApprovalRulesTable;
  approval_rule_users: ApprovalRuleUsersTable;
  claims: ClaimsTable;
  claim_documents: ClaimDocumentsTable;
  claim_approvers: ClaimApproversTable;
  claim_decisions: ClaimDecisionsTable;
  claim_messages: ClaimMessagesTable;
  claim_comments: ClaimCommentsTable;
  claim_comment_mentions: ClaimCommentMentionsTable;
  payments: PaymentsTable;
  webhooks: WebhooksTable;
  webhook_deliveries: WebhookDeliveriesTable;
  jobs: JobsTable;
  exports: ExportsTable;
  audit_events: AuditEventsTable;
}

export type Organisation = Selectable<OrganisationsTable>;
export type User = Selectable<UsersTable>;
export type Policy = Selectable<PoliciesTable>;
export type ApiKey = Selectable<ApiKeysTable>;
export type ApprovalRule = Selectable<ApprovalRulesTable>;
export type Claim = Selectable<ClaimsTable>;
export type NewClaim = Insertable<ClaimsTable>;
export type ClaimUpdate = Updateable<ClaimsTable>;
export type Payment = Selectable<PaymentsTable>;
export type Webhook = Selectable<WebhooksTable>;
export type WebhookDelivery = Selectable<WebhookDeliveriesTable>;
export type Job = Selectable<JobsTable>;
export type Export = Selectable<ExportsTable>;
export type AuditEvent = Selectable<AuditEventsTable>;
