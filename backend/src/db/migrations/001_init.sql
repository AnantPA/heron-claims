-- Heron Claims schema. All timestamps are UTC (the connection runs with time_zone '+00:00').
-- Money is DECIMAL(14,2) in the organisation's currency.

CREATE TABLE organisations (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(200) NOT NULL,
  timezone VARCHAR(64) NOT NULL DEFAULT 'Europe/London',
  currency CHAR(3) NOT NULL DEFAULT 'GBP',
  ack_business_days INT NOT NULL DEFAULT 5,
  next_claim_number INT UNSIGNED NOT NULL DEFAULT 1,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE users (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  org_id BIGINT UNSIGNED NOT NULL,
  email VARCHAR(254) NOT NULL,
  name VARCHAR(200) NOT NULL,
  role ENUM('handler', 'adjuster', 'admin') NOT NULL,
  timezone VARCHAR(64) NOT NULL,
  password_hash VARCHAR(100) NOT NULL,
  active TINYINT(1) NOT NULL DEFAULT 1,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_users_email (email),
  KEY ix_users_org_role (org_id, role),
  CONSTRAINT fk_users_org FOREIGN KEY (org_id) REFERENCES organisations (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE sessions (
  token_hash CHAR(64) NOT NULL PRIMARY KEY,
  user_id BIGINT UNSIGNED NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  expires_at DATETIME(3) NOT NULL,
  KEY ix_sessions_user (user_id),
  KEY ix_sessions_expires (expires_at),
  CONSTRAINT fk_sessions_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE policies (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  org_id BIGINT UNSIGNED NOT NULL,
  policy_number VARCHAR(50) NOT NULL,
  policyholder_name VARCHAR(200) NOT NULL,
  -- AES-256-GCM: base64(iv || auth tag || ciphertext). Never stored in clear.
  dob_encrypted VARCHAR(255) NULL,
  cover_type ENUM('Home', 'Contents', 'Landlord') NOT NULL,
  excess DECIMAL(14, 2) NOT NULL DEFAULT 0,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_policies_org_number (org_id, policy_number),
  KEY ix_policies_org_name (org_id, policyholder_name),
  CONSTRAINT fk_policies_org FOREIGN KEY (org_id) REFERENCES organisations (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE api_keys (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  org_id BIGINT UNSIGNED NOT NULL,
  name VARCHAR(100) NOT NULL,
  prefix VARCHAR(16) NOT NULL,
  key_hash CHAR(64) NOT NULL,
  access ENUM('read', 'read_write') NOT NULL,
  created_by_user_id BIGINT UNSIGNED NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  revoked_at DATETIME(3) NULL,
  revoked_by_user_id BIGINT UNSIGNED NULL,
  last_used_at DATETIME(3) NULL,
  UNIQUE KEY uq_api_keys_hash (key_hash),
  KEY ix_api_keys_org (org_id),
  CONSTRAINT fk_api_keys_org FOREIGN KEY (org_id) REFERENCES organisations (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE approval_rules (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  org_id BIGINT UNSIGNED NOT NULL,
  name VARCHAR(120) NOT NULL,
  position INT NOT NULL,
  enabled TINYINT(1) NOT NULL DEFAULT 1,
  combinator ENUM('AND', 'OR') NOT NULL,
  conditions JSON NOT NULL,
  outcome ENUM('require_approval', 'auto_deny') NOT NULL,
  approvals_required TINYINT UNSIGNED NULL,
  approver_group ENUM('adjusters', 'admins', 'users') NULL,
  priority ENUM('Low', 'Normal', 'High', 'Urgent') NULL,
  deny_reason VARCHAR(500) NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  KEY ix_rules_org_position (org_id, position),
  CONSTRAINT fk_rules_org FOREIGN KEY (org_id) REFERENCES organisations (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE approval_rule_users (
  rule_id BIGINT UNSIGNED NOT NULL,
  user_id BIGINT UNSIGNED NOT NULL,
  PRIMARY KEY (rule_id, user_id),
  CONSTRAINT fk_rule_users_rule FOREIGN KEY (rule_id) REFERENCES approval_rules (id) ON DELETE CASCADE,
  CONSTRAINT fk_rule_users_user FOREIGN KEY (user_id) REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE claims (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  org_id BIGINT UNSIGNED NOT NULL,
  number INT UNSIGNED NOT NULL,
  reference VARCHAR(20) NOT NULL,
  state ENUM('reported', 'in_assessment', 'information_requested', 'denied', 'approved', 'partly_paid', 'settled')
    NOT NULL DEFAULT 'reported',
  version INT UNSIGNED NOT NULL DEFAULT 1,
  received_at DATETIME(3) NOT NULL,
  -- The day received in the organisation's timezone (used by rules and reports).
  received_date DATE NOT NULL,
  ack_deadline_at DATETIME(3) NOT NULL,
  document_key VARCHAR(300) NOT NULL,
  document_name VARCHAR(255) NOT NULL,
  document_size INT UNSIGNED NOT NULL,
  processing_status ENUM('pending', 'processing', 'completed', 'failed') NOT NULL DEFAULT 'pending',
  processing_error VARCHAR(500) NULL,
  extraction JSON NULL,
  suggested_policy_id BIGINT UNSIGNED NULL,
  policy_number_text VARCHAR(50) NULL,
  policyholder_name VARCHAR(200) NULL,
  incident_date DATE NULL,
  amount_claimed DECIMAL(14, 2) NULL,
  loss_type ENUM('Water damage', 'Fire', 'Theft', 'Storm', 'Accidental damage', 'Other') NULL,
  description TEXT NULL,
  policy_id BIGINT UNSIGNED NULL,
  external_reference VARCHAR(100) NULL,
  created_by_user_id BIGINT UNSIGNED NULL,
  created_by_api_key_id BIGINT UNSIGNED NULL,
  acknowledged_by_user_id BIGINT UNSIGNED NULL,
  acknowledged_at DATETIME(3) NULL,
  overdue_notified_at DATETIME(3) NULL,
  approval_rule_id BIGINT UNSIGNED NULL,
  approval_rule_name VARCHAR(120) NULL,
  approvals_required TINYINT UNSIGNED NULL,
  approver_group ENUM('adjusters', 'admins', 'users') NULL,
  priority ENUM('Low', 'Normal', 'High', 'Urgent') NULL,
  settlement_amount DECIMAL(14, 2) NULL,
  settlement_revision INT UNSIGNED NOT NULL DEFAULT 0,
  amount_payable DECIMAL(14, 2) NULL,
  amount_paid DECIMAL(14, 2) NOT NULL DEFAULT 0,
  denial_reason VARCHAR(1000) NULL,
  denied_at DATETIME(3) NULL,
  denied_by_user_id BIGINT UNSIGNED NULL,
  approved_at DATETIME(3) NULL,
  settled_at DATETIME(3) NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_claims_org_number (org_id, number),
  KEY ix_claims_org_received (org_id, received_at),
  KEY ix_claims_org_state_received (org_id, state, received_at),
  KEY ix_claims_org_deadline (org_id, ack_deadline_at),
  KEY ix_claims_org_loss (org_id, loss_type, received_at),
  KEY ix_claims_org_policy (org_id, policy_id),
  KEY ix_claims_org_updated (org_id, updated_at, id),
  KEY ix_claims_overdue (state, overdue_notified_at, ack_deadline_at),
  KEY ix_claims_org_processing (org_id, processing_status),
  KEY ix_claims_org_amount (org_id, amount_claimed),
  KEY ix_claims_org_received_date (org_id, received_date),
  CONSTRAINT fk_claims_org FOREIGN KEY (org_id) REFERENCES organisations (id),
  CONSTRAINT fk_claims_policy FOREIGN KEY (policy_id) REFERENCES policies (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE claim_documents (
  claim_id BIGINT UNSIGNED NOT NULL PRIMARY KEY,
  extracted_text MEDIUMTEXT NOT NULL,
  CONSTRAINT fk_claim_documents_claim FOREIGN KEY (claim_id) REFERENCES claims (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- Named approvers when the claim's approver group is 'users'.
CREATE TABLE claim_approvers (
  claim_id BIGINT UNSIGNED NOT NULL,
  user_id BIGINT UNSIGNED NOT NULL,
  PRIMARY KEY (claim_id, user_id),
  KEY ix_claim_approvers_user (user_id, claim_id),
  CONSTRAINT fk_claim_approvers_claim FOREIGN KEY (claim_id) REFERENCES claims (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- Adjuster/admin decisions. An approval counts only while it is not invalidated and its
-- settlement_revision equals the claim's.
CREATE TABLE claim_decisions (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  claim_id BIGINT UNSIGNED NOT NULL,
  user_id BIGINT UNSIGNED NOT NULL,
  kind ENUM('approve', 'deny', 'request_info') NOT NULL,
  settlement_amount DECIMAL(14, 2) NULL,
  settlement_revision INT UNSIGNED NULL,
  comment TEXT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  invalidated_at DATETIME(3) NULL,
  KEY ix_decisions_claim (claim_id, created_at),
  KEY ix_decisions_user (user_id, claim_id),
  CONSTRAINT fk_decisions_claim FOREIGN KEY (claim_id) REFERENCES claims (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- Questions from approvers and answers from handlers.
CREATE TABLE claim_messages (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  claim_id BIGINT UNSIGNED NOT NULL,
  kind ENUM('question', 'answer') NOT NULL,
  user_id BIGINT UNSIGNED NOT NULL,
  body TEXT NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY ix_messages_claim (claim_id, created_at),
  CONSTRAINT fk_messages_claim FOREIGN KEY (claim_id) REFERENCES claims (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE claim_comments (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  claim_id BIGINT UNSIGNED NOT NULL,
  user_id BIGINT UNSIGNED NOT NULL,
  body TEXT NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY ix_comments_claim (claim_id, created_at),
  CONSTRAINT fk_comments_claim FOREIGN KEY (claim_id) REFERENCES claims (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE claim_comment_mentions (
  comment_id BIGINT UNSIGNED NOT NULL,
  user_id BIGINT UNSIGNED NOT NULL,
  PRIMARY KEY (comment_id, user_id),
  CONSTRAINT fk_mentions_comment FOREIGN KEY (comment_id) REFERENCES claim_comments (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE payments (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  org_id BIGINT UNSIGNED NOT NULL,
  claim_id BIGINT UNSIGNED NOT NULL,
  amount DECIMAL(14, 2) NOT NULL,
  payment_date DATE NOT NULL,
  reference VARCHAR(100) NOT NULL,
  created_by_user_id BIGINT UNSIGNED NULL,
  created_by_api_key_id BIGINT UNSIGNED NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_payments_claim_reference (claim_id, reference),
  KEY ix_payments_org_date (org_id, payment_date),
  CONSTRAINT fk_payments_claim FOREIGN KEY (claim_id) REFERENCES claims (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE webhooks (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  org_id BIGINT UNSIGNED NOT NULL,
  url VARCHAR(2000) NOT NULL,
  events JSON NOT NULL,
  secret VARCHAR(100) NOT NULL,
  enabled TINYINT(1) NOT NULL DEFAULT 1,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  KEY ix_webhooks_org (org_id),
  CONSTRAINT fk_webhooks_org FOREIGN KEY (org_id) REFERENCES organisations (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE webhook_deliveries (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  webhook_id BIGINT UNSIGNED NOT NULL,
  org_id BIGINT UNSIGNED NOT NULL,
  event_id CHAR(36) NOT NULL,
  event_type VARCHAR(50) NOT NULL,
  payload JSON NOT NULL,
  status ENUM('pending', 'delivered', 'failed') NOT NULL DEFAULT 'pending',
  attempts INT UNSIGNED NOT NULL DEFAULT 0,
  last_status_code INT NULL,
  last_error VARCHAR(1000) NULL,
  last_attempt_at DATETIME(3) NULL,
  delivered_at DATETIME(3) NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY ix_deliveries_webhook (webhook_id, created_at),
  CONSTRAINT fk_deliveries_webhook FOREIGN KEY (webhook_id) REFERENCES webhooks (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- Durable job queue. Jobs are inserted in the same transaction as the change that causes them
-- and claimed by workers with SELECT ... FOR UPDATE SKIP LOCKED.
CREATE TABLE jobs (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  type VARCHAR(40) NOT NULL,
  payload JSON NOT NULL,
  status ENUM('queued', 'running', 'done', 'failed') NOT NULL DEFAULT 'queued',
  attempts INT UNSIGNED NOT NULL DEFAULT 0,
  max_attempts INT UNSIGNED NOT NULL,
  run_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  locked_at DATETIME(3) NULL,
  locked_by VARCHAR(100) NULL,
  last_error TEXT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  KEY ix_jobs_status_run (status, run_at),
  KEY ix_jobs_status_locked (status, locked_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE exports (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  org_id BIGINT UNSIGNED NOT NULL,
  user_id BIGINT UNSIGNED NOT NULL,
  filters JSON NOT NULL,
  status ENUM('queued', 'running', 'ready', 'failed') NOT NULL DEFAULT 'queued',
  row_count INT UNSIGNED NULL,
  file_key VARCHAR(300) NULL,
  error VARCHAR(1000) NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  completed_at DATETIME(3) NULL,
  KEY ix_exports_user (user_id, created_at),
  CONSTRAINT fk_exports_org FOREIGN KEY (org_id) REFERENCES organisations (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE audit_events (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  org_id BIGINT UNSIGNED NOT NULL,
  entity_type VARCHAR(30) NOT NULL,
  entity_id BIGINT UNSIGNED NULL,
  claim_id BIGINT UNSIGNED NULL,
  action VARCHAR(60) NOT NULL,
  actor_type ENUM('user', 'api_key', 'system') NOT NULL,
  actor_user_id BIGINT UNSIGNED NULL,
  actor_api_key_id BIGINT UNSIGNED NULL,
  actor_label VARCHAR(200) NOT NULL,
  details JSON NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY ix_audit_org_created (org_id, created_at),
  KEY ix_audit_claim (claim_id, created_at),
  KEY ix_audit_org_entity (org_id, entity_type, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
