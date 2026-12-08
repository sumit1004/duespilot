CREATE TABLE IF NOT EXISTS users (
  id INT UNSIGNED PRIMARY KEY AUTO_INCREMENT,
  name VARCHAR(100) NOT NULL,
  email VARCHAR(254) NOT NULL UNIQUE,
  password_hash VARCHAR(100) NOT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS businesses (
  id INT UNSIGNED PRIMARY KEY AUTO_INCREMENT,
  user_id INT UNSIGNED NOT NULL UNIQUE,
  name VARCHAR(150) NOT NULL,
  demo BOOLEAN NOT NULL DEFAULT FALSE,
  mailbox VARCHAR(254) UNIQUE,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS business_settings (
  business_id INT UNSIGNED NOT NULL PRIMARY KEY,
  active BOOLEAN NOT NULL DEFAULT TRUE,
  interval_days SMALLINT UNSIGNED NOT NULL DEFAULT 3,
  max_reminders SMALLINT UNSIGNED NOT NULL DEFAULT 3,
  tone ENUM('Professional','Friendly','Firm') NOT NULL DEFAULT 'Professional',
  language ENUM('English','Hindi') NOT NULL DEFAULT 'English',
  recovery_mode ENUM('manual','automatic') NOT NULL DEFAULT 'manual',
  autopilot_paused TINYINT(1) NOT NULL DEFAULT 0,
  ai_provider VARCHAR(32) NOT NULL DEFAULT 'gemini',
  ai_primary_model VARCHAR(80) NOT NULL DEFAULT 'gemini-3.5-flash-lite',
  ai_fallback_model VARCHAR(80) NOT NULL DEFAULT 'gemini-3.6-flash',
  ai_needs_attention TINYINT(1) NOT NULL DEFAULT 0,
  ai_last_verified_at DATETIME NULL,
  ai_last_success_at DATETIME NULL,
  ai_last_error VARCHAR(300) NOT NULL DEFAULT '',
  ai_circuit_open_until DATETIME NULL,
  ai_consecutive_failures INT UNSIGNED NOT NULL DEFAULT 0,
  ai_available_models JSON NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  FOREIGN KEY (business_id) REFERENCES businesses(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS buyers (
  id INT UNSIGNED PRIMARY KEY AUTO_INCREMENT,
  business_id INT UNSIGNED NOT NULL,
  name VARCHAR(150) NOT NULL,
  email VARCHAR(254) NOT NULL,
  phone VARCHAR(24) NULL,
  whatsapp_consent TINYINT(1) NOT NULL DEFAULT 0,
  preferred_channel ENUM('gmail','whatsapp','both') NOT NULL DEFAULT 'gmail',
  UNIQUE KEY(id,business_id),
  INDEX(business_id,email),
  INDEX idx_buyers_phone (business_id,phone),
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  FOREIGN KEY (business_id) REFERENCES businesses(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS invoices (
  id INT UNSIGNED PRIMARY KEY AUTO_INCREMENT,
  business_id INT UNSIGNED NOT NULL,
  buyer_id INT UNSIGNED NOT NULL,
  number VARCHAR(64) NOT NULL,
  issued DATE NOT NULL,
  due DATE NOT NULL,
  total DECIMAL(14,2) NOT NULL,
  opening_paid DECIMAL(14,2) NOT NULL DEFAULT 0,
  notes TEXT NOT NULL,
  is_test BOOLEAN NOT NULL DEFAULT FALSE,
  recovery_mode_override ENUM('inherit','manual','automatic') NOT NULL DEFAULT 'inherit',
  paused BOOLEAN NOT NULL DEFAULT FALSE,
  archived BOOLEAN NOT NULL DEFAULT FALSE,
  UNIQUE KEY(business_id,number),
  UNIQUE KEY(id,business_id),
  INDEX(business_id,archived,due),
  CHECK(total>0 AND opening_paid>=0 AND opening_paid<=total),
  CHECK(due>=issued),
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  FOREIGN KEY(buyer_id,business_id) REFERENCES buyers(id,business_id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS documents (
  id INT UNSIGNED PRIMARY KEY AUTO_INCREMENT,
  business_id INT UNSIGNED NOT NULL,
  invoice_id INT UNSIGNED,
  name VARCHAR(180) NOT NULL,
  kind ENUM('Original','Evidence','Receipt','Report') NOT NULL,
  mime VARCHAR(80) NOT NULL,
  bytes MEDIUMBLOB NOT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  FOREIGN KEY (business_id) REFERENCES businesses(id) ON DELETE CASCADE,
  FOREIGN KEY(invoice_id,business_id) REFERENCES invoices(id,business_id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS payments (
  id INT UNSIGNED PRIMARY KEY AUTO_INCREMENT,
  business_id INT UNSIGNED NOT NULL,
  invoice_id INT UNSIGNED NOT NULL,
  amount DECIMAL(14,2) NOT NULL CHECK(amount>0),
  currency CHAR(3) NOT NULL DEFAULT 'INR',
  paid_on DATE NOT NULL,
  method VARCHAR(48) NOT NULL,
  payment_source VARCHAR(32) NOT NULL DEFAULT 'Manual',
  status VARCHAR(24) NOT NULL DEFAULT 'Verified',
  reference VARCHAR(120),
  provider_payment_id VARCHAR(64) NULL,
  provider_payment_link_id VARCHAR(64) NULL,
  provider_order_id VARCHAR(64) NULL,
  provider_account_id VARCHAR(64) NULL,
  provider_mode VARCHAR(16) NULL,
  is_test BOOLEAN NOT NULL DEFAULT FALSE,
  verification_source VARCHAR(32) NOT NULL DEFAULT 'Manual',
  verified_at DATETIME NULL,
  document_id INT UNSIGNED,
  request_key VARCHAR(80) NOT NULL,
  UNIQUE KEY(business_id,request_key),
  UNIQUE KEY(invoice_id,reference),
  UNIQUE KEY uq_payments_provider (provider_account_id,provider_mode,provider_payment_id),
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  FOREIGN KEY (invoice_id,business_id) REFERENCES invoices(id,business_id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS emails (
  id INT UNSIGNED PRIMARY KEY AUTO_INCREMENT,
  business_id INT UNSIGNED NOT NULL,
  invoice_id INT UNSIGNED NOT NULL,
  direction ENUM('Incoming','Outgoing') NOT NULL,
  transport ENUM('Simulated','Gmail','WhatsApp') NOT NULL,
  address VARCHAR(254) NOT NULL,
  subject VARCHAR(250) NOT NULL,
  body TEXT NOT NULL,
  message_id VARCHAR(400) NOT NULL,
  document_id INT UNSIGNED,
  analysis ENUM('Pending','Done','Review') NOT NULL DEFAULT 'Done',
  normalized_body TEXT NULL,
  quoted_body MEDIUMTEXT NULL,
  headers_json JSON NULL,
  processing_status ENUM('Received','Queued','Processing','Processed','Retry scheduled','Failed','Owner review required') NOT NULL DEFAULT 'Processed',
  processing_source VARCHAR(32) NULL,
  delivery_mode VARCHAR(16) NULL,
  approval_id INT UNSIGNED NULL,
  is_read TINYINT(1) NOT NULL DEFAULT 1,
  provider_status VARCHAR(32) NULL,
  provider_detail VARCHAR(300) NULL,
  external_chat_id VARCHAR(64) NULL,
  UNIQUE KEY(business_id,message_id),
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  FOREIGN KEY (invoice_id,business_id) REFERENCES invoices(id,business_id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS email_documents (
  email_id INT UNSIGNED NOT NULL,
  document_id INT UNSIGNED NOT NULL,
  PRIMARY KEY(email_id,document_id),
  FOREIGN KEY(email_id) REFERENCES emails(id) ON DELETE CASCADE,
  FOREIGN KEY(document_id) REFERENCES documents(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS approvals (
  id INT UNSIGNED PRIMARY KEY AUTO_INCREMENT,
  business_id INT UNSIGNED NOT NULL,
  invoice_id INT UNSIGNED NOT NULL,
  kind ENUM('Reminder','Document','Clarification','PaymentLink','Acknowledgement') NOT NULL,
  address VARCHAR(254) NOT NULL,
  subject VARCHAR(250) NOT NULL,
  body TEXT NOT NULL,
  reason VARCHAR(600) NOT NULL,
  document_id INT UNSIGNED,
  payment_link_id INT UNSIGNED NULL,
  balance DECIMAL(14,2) NOT NULL,
  version INT NOT NULL DEFAULT 1,
  state ENUM('Pending','Sending','Accepted','Simulated','Rejected','Cancelled','Uncertain') NOT NULL DEFAULT 'Pending',
  transport ENUM('Simulated','Gmail','WhatsApp') NOT NULL,
  channel ENUM('gmail','whatsapp') NOT NULL DEFAULT 'gmail',
  recipient_phone VARCHAR(24) NULL,
  provider_message_id VARCHAR(255) NULL,
  provider_status VARCHAR(32) NULL,
  smtp_result VARCHAR(500),
  delivery_mode ENUM('Manual','Automatic') NOT NULL DEFAULT 'Manual',
  processing_source VARCHAR(32) NOT NULL DEFAULT 'AI',
  policy_decision VARCHAR(32) NOT NULL DEFAULT 'require_approval',
  policy_reason VARCHAR(300) NOT NULL DEFAULT '',
  in_reply_to_email_id INT UNSIGNED NULL,
  ai_run_id INT UNSIGNED NULL,
  INDEX(business_id,state),
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  FOREIGN KEY (invoice_id,business_id) REFERENCES invoices(id,business_id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS email_reconciliations (
  approval_id INT UNSIGNED PRIMARY KEY,
  business_id INT UNSIGNED NOT NULL,
  outcome ENUM('Found in Sent','No submission found') NOT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY(approval_id) REFERENCES approvals(id) ON DELETE CASCADE,
  FOREIGN KEY(business_id) REFERENCES businesses(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS payment_commitments (
  id INT UNSIGNED PRIMARY KEY AUTO_INCREMENT,
  business_id INT UNSIGNED NOT NULL,
  invoice_id INT UNSIGNED NOT NULL,
  amount DECIMAL(14,2) NOT NULL,
  promised_on DATE NOT NULL,
  state ENUM('Promised','Met','Missed','Review') NOT NULL DEFAULT 'Promised',
  UNIQUE KEY(invoice_id,promised_on,amount),
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  FOREIGN KEY (invoice_id,business_id) REFERENCES invoices(id,business_id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS followup_tasks (
  id INT UNSIGNED PRIMARY KEY AUTO_INCREMENT,
  business_id INT UNSIGNED NOT NULL,
  invoice_id INT UNSIGNED NOT NULL,
  kind ENUM('Reminder','Commitment','Verification','Dispute','Clarification','Missed commitment','Payment Review') NOT NULL,
  due DATE NOT NULL,
  detail VARCHAR(1000) NOT NULL,
  state ENUM('Pending','Completed','Cancelled') NOT NULL DEFAULT 'Pending',
  task_key VARCHAR(180) NOT NULL,
  UNIQUE KEY(invoice_id,task_key),
  INDEX(state,due),
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  FOREIGN KEY (invoice_id,business_id) REFERENCES invoices(id,business_id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS agent_runs (
  id INT UNSIGNED PRIMARY KEY AUTO_INCREMENT,
  business_id INT UNSIGNED NOT NULL,
  invoice_id INT UNSIGNED NOT NULL,
  trigger_name VARCHAR(50) NOT NULL,
  state ENUM('Running','Completed','Failed') NOT NULL DEFAULT 'Running',
  summary VARCHAR(1000),
  email_id INT UNSIGNED,
  processing_source VARCHAR(32) NOT NULL DEFAULT 'AI',
  model VARCHAR(80) NULL,
  input_tokens INT UNSIGNED NOT NULL DEFAULT 0,
  output_tokens INT UNSIGNED NOT NULL DEFAULT 0,
  cached_tokens INT UNSIGNED NOT NULL DEFAULT 0,
  http_status SMALLINT UNSIGNED NULL,
  error_code VARCHAR(64) NULL,
  UNIQUE KEY(email_id),
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  FOREIGN KEY (invoice_id,business_id) REFERENCES invoices(id,business_id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS agent_actions (
  id INT UNSIGNED PRIMARY KEY AUTO_INCREMENT,
  business_id INT UNSIGNED NOT NULL,
  invoice_id INT UNSIGNED NOT NULL,
  run_id INT UNSIGNED,
  tool VARCHAR(64) NOT NULL,
  arguments JSON,
  result JSON,
  summary VARCHAR(1000) NOT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  FOREIGN KEY (invoice_id,business_id) REFERENCES invoices(id,business_id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS email_sync_state (
  business_id INT UNSIGNED NOT NULL PRIMARY KEY,
  uid_validity VARCHAR(32),
  last_uid BIGINT UNSIGNED NOT NULL DEFAULT 0,
  last_success DATETIME,
  error VARCHAR(300),
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  FOREIGN KEY (business_id) REFERENCES businesses(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS sessions (
  session_id VARCHAR(128) COLLATE utf8mb4_bin PRIMARY KEY,
  expires INT UNSIGNED NOT NULL,
  data MEDIUMTEXT,
  INDEX(expires)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS demo_sessions (
  token_hash CHAR(64) COLLATE utf8mb4_bin PRIMARY KEY,
  business_id INT UNSIGNED NOT NULL UNIQUE,
  csrf CHAR(64) COLLATE utf8mb4_bin NOT NULL,
  request_count INT UNSIGNED NOT NULL DEFAULT 0,
  expires_at DATETIME NOT NULL,
  last_seen_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_demo_sessions_expiry (expires_at),
  FOREIGN KEY (business_id) REFERENCES businesses(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS upload_batches (
  id VARCHAR(36) PRIMARY KEY,
  business_id INT UNSIGNED NOT NULL,
  state ENUM('Ready','Imported') NOT NULL DEFAULT 'Ready',
  payload LONGTEXT NOT NULL,
  expires_at DATETIME NOT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  INDEX(business_id, expires_at),
  FOREIGN KEY (business_id) REFERENCES businesses(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS upload_batch_files (
  id VARCHAR(36) PRIMARY KEY,
  batch_id VARCHAR(36) NOT NULL,
  business_id INT UNSIGNED NOT NULL,
  name VARCHAR(180) NOT NULL,
  format VARCHAR(16) NOT NULL,
  size_bytes INT UNSIGNED NOT NULL,
  status ENUM('Extracted','Needs review','Failed') NOT NULL,
  document_id INT UNSIGNED,
  raw_bytes MEDIUMBLOB,
  error VARCHAR(500),
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX(batch_id, business_id),
  FOREIGN KEY (batch_id) REFERENCES upload_batches(id) ON DELETE CASCADE,
  FOREIGN KEY (business_id) REFERENCES businesses(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS payment_settings (
  business_id INT UNSIGNED PRIMARY KEY,
  allow_partial_payments TINYINT(1) NOT NULL DEFAULT 1,
  link_expiry_days INT UNSIGNED NOT NULL DEFAULT 7,
  auto_attach_payment_link TINYINT(1) NOT NULL DEFAULT 1,
  auto_acknowledge_payment TINYINT(1) NOT NULL DEFAULT 1,
  default_invoice_environment VARCHAR(16) NOT NULL DEFAULT 'live',
  connection_status VARCHAR(40) NOT NULL DEFAULT 'Not configured',
  last_verified_at DATETIME NULL,
  last_webhook_at DATETIME NULL,
  last_poll_attempt_at DATETIME NULL,
  next_poll_at DATETIME NULL,
  polling_status VARCHAR(40) NOT NULL DEFAULT 'Idle',
  last_reconciled_at DATETIME NULL,
  last_error VARCHAR(255) NOT NULL DEFAULT '',
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  FOREIGN KEY (business_id) REFERENCES businesses(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS payment_link_operations (
  id INT UNSIGNED PRIMARY KEY AUTO_INCREMENT,
  business_id INT UNSIGNED NOT NULL,
  invoice_id INT UNSIGNED NOT NULL,
  reference_id VARCHAR(40) NOT NULL,
  request_key VARCHAR(80) NOT NULL,
  amount_paise BIGINT UNSIGNED NOT NULL,
  currency CHAR(3) NOT NULL DEFAULT 'INR',
  status VARCHAR(24) NOT NULL DEFAULT 'Pending',
  provider_payment_link_id VARCHAR(64) NULL,
  last_error VARCHAR(255) NOT NULL DEFAULT '',
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_plink_op_ref (reference_id),
  UNIQUE KEY uq_plink_op_req (business_id,request_key),
  INDEX idx_plink_op_inv (business_id,invoice_id,status),
  FOREIGN KEY (invoice_id,business_id) REFERENCES invoices(id,business_id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS payment_links (
  id INT UNSIGNED PRIMARY KEY AUTO_INCREMENT,
  business_id INT UNSIGNED NOT NULL,
  invoice_id INT UNSIGNED NOT NULL,
  provider VARCHAR(24) NOT NULL DEFAULT 'razorpay',
  provider_account_id VARCHAR(64) NOT NULL,
  provider_mode VARCHAR(16) NOT NULL,
  is_test BOOLEAN NOT NULL DEFAULT FALSE,
  provider_payment_link_id VARCHAR(64) NOT NULL,
  reference_id VARCHAR(40) NOT NULL,
  short_url VARCHAR(255) NOT NULL,
  amount DECIMAL(14,2) NOT NULL,
  amount_paise BIGINT UNSIGNED NOT NULL,
  amount_paid_paise BIGINT UNSIGNED NOT NULL DEFAULT 0,
  currency CHAR(3) NOT NULL DEFAULT 'INR',
  accept_partial TINYINT(1) NOT NULL DEFAULT 1,
  is_tranche BOOLEAN NOT NULL DEFAULT FALSE,
  status VARCHAR(32) NOT NULL DEFAULT 'created',
  callback_url VARCHAR(255) NULL,
  expires_at DATETIME NULL,
  cancelled_at DATETIME NULL,
  last_synced_at DATETIME NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_payment_link_provider (provider_account_id,provider_mode,provider_payment_link_id),
  UNIQUE KEY uq_payment_link_ref (reference_id),
  INDEX idx_payment_links_inv (business_id,invoice_id,status),
  FOREIGN KEY (invoice_id,business_id) REFERENCES invoices(id,business_id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS payment_webhook_events (
  id INT UNSIGNED PRIMARY KEY AUTO_INCREMENT,
  business_id INT UNSIGNED NULL,
  provider VARCHAR(24) NOT NULL DEFAULT 'razorpay',
  provider_account_id VARCHAR(64) NOT NULL DEFAULT '',
  provider_mode VARCHAR(16) NOT NULL DEFAULT '',
  event_id VARCHAR(96) NULL,
  delivery_hash CHAR(64) NOT NULL,
  event_type VARCHAR(64) NOT NULL,
  signature_verified TINYINT(1) NOT NULL DEFAULT 0,
  payload JSON NOT NULL,
  processing_status VARCHAR(24) NOT NULL DEFAULT 'Received',
  attempts INT UNSIGNED NOT NULL DEFAULT 0,
  next_retry_at DATETIME NULL,
  error_message VARCHAR(255) NOT NULL DEFAULT '',
  received_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  processed_at DATETIME NULL,
  UNIQUE KEY uq_webhook_delivery (provider,delivery_hash),
  UNIQUE KEY uq_webhook_event (provider,provider_account_id,event_id),
  INDEX idx_webhook_status (processing_status,next_retry_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS payment_reconciliations (
  id INT UNSIGNED PRIMARY KEY AUTO_INCREMENT,
  business_id INT UNSIGNED NOT NULL,
  invoice_id INT UNSIGNED NOT NULL,
  payment_id INT UNSIGNED NULL,
  payment_link_id INT UNSIGNED NULL,
  event_kind VARCHAR(32) NOT NULL,
  provider VARCHAR(24) NOT NULL DEFAULT 'razorpay',
  provider_account_id VARCHAR(64) NOT NULL DEFAULT '',
  provider_mode VARCHAR(16) NOT NULL DEFAULT '',
  provider_payment_id VARCHAR(64) NULL,
  provider_refund_id VARCHAR(64) NULL,
  provider_dispute_id VARCHAR(64) NULL,
  external_ref VARCHAR(96) NOT NULL,
  amount DECIMAL(14,2) NOT NULL DEFAULT 0.00,
  excess_amount DECIMAL(14,2) NOT NULL DEFAULT 0.00,
  balance_adjustment DECIMAL(14,2) NOT NULL DEFAULT 0.00,
  status VARCHAR(24) NOT NULL DEFAULT 'Reconciled',
  summary VARCHAR(255) NOT NULL,
  details JSON NULL,
  ai_status VARCHAR(24) NOT NULL DEFAULT 'None',
  ai_attempts INT UNSIGNED NOT NULL DEFAULT 0,
  ack_approval_id INT UNSIGNED NULL,
  ai_error VARCHAR(255) NOT NULL DEFAULT '',
  resolved_at DATETIME NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_reconcile_ext (provider,provider_account_id,provider_mode,event_kind,external_ref),
  INDEX idx_reconcile_inv (business_id,invoice_id,status),
  INDEX idx_reconcile_ai (business_id,event_kind,ai_status,ack_approval_id),
  FOREIGN KEY (invoice_id,business_id) REFERENCES invoices(id,business_id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE OR REPLACE VIEW invoice_balances AS
SELECT i.*, b.name buyer, b.email, b.phone buyer_phone, b.whatsapp_consent, b.preferred_channel,
 COALESCE(p.verified,0.00) verified,
 COALESCE(p.razorpay_verified,0.00) razorpay_verified,
 COALESCE(p.manual_verified,0.00) manual_verified,
 COALESCE(r.refunded,0.00) refunded,
 COALESCE(p.verified,0.00)-COALESCE(r.refunded,0.00) net_recovered,
 COALESCE(p.razorpay_verified,0.00)-COALESCE(r.refunded,0.00) razorpay_recovered,
 COALESCE(p.manual_verified,0.00) manual_recovered,
 COALESCE(p.test_verified,0.00) test_verified,
 COALESCE(r.test_refunded,0.00) test_refunded,
 COALESCE(p.test_verified,0.00)-COALESCE(r.test_refunded,0.00) test_recovered,
 GREATEST(0.00, i.total-i.opening_paid-COALESCE(p.verified,0.00)+COALESCE(r.refunded,0.00)-COALESCE(p.test_verified,0.00)+COALESCE(r.test_refunded,0.00)) test_outstanding,
 CASE WHEN i.is_test=1 OR biz.demo=1
  THEN GREATEST(0.00, i.total-i.opening_paid-COALESCE(p.verified,0.00)+COALESCE(r.refunded,0.00)-COALESCE(p.test_verified,0.00)+COALESCE(r.test_refunded,0.00))
  ELSE GREATEST(0.00, i.total-i.opening_paid-COALESCE(p.verified,0.00)+COALESCE(r.refunded,0.00))
 END outstanding
FROM invoices i JOIN buyers b ON b.id=i.buyer_id AND b.business_id=i.business_id
JOIN businesses biz ON biz.id=i.business_id
LEFT JOIN (
 SELECT invoice_id,
  SUM(CASE WHEN is_test=0 AND COALESCE(provider_mode,'live')<>'test' THEN amount ELSE 0.00 END) verified,
  SUM(CASE WHEN payment_source='Razorpay' AND is_test=0 AND COALESCE(provider_mode,'live')<>'test' THEN amount ELSE 0.00 END) razorpay_verified,
  SUM(CASE WHEN payment_source<>'Razorpay' AND is_test=0 THEN amount ELSE 0.00 END) manual_verified,
  SUM(CASE WHEN is_test=1 OR provider_mode='test' THEN amount ELSE 0.00 END) test_verified
 FROM payments GROUP BY invoice_id
) p ON p.invoice_id=i.id
LEFT JOIN (
 SELECT invoice_id,
  SUM(CASE WHEN COALESCE(provider_mode,'live')<>'test' AND event_kind IN ('Refund','ChargebackLost') AND status='Reconciled' THEN balance_adjustment ELSE 0.00 END) refunded,
  SUM(CASE WHEN provider_mode='test' AND event_kind IN ('Refund','ChargebackLost') AND status='Reconciled' THEN balance_adjustment ELSE 0.00 END) test_refunded
 FROM payment_reconciliations GROUP BY invoice_id
) r ON r.invoice_id=i.id;

CREATE OR REPLACE VIEW live_invoice_balances AS
SELECT v.* FROM invoice_balances v JOIN businesses b ON b.id=v.business_id
WHERE b.demo=1
OR (NOT EXISTS (SELECT 1 FROM emails e WHERE e.invoice_id=v.id AND e.transport='Simulated')
AND NOT EXISTS (SELECT 1 FROM approvals a WHERE a.invoice_id=v.id AND a.transport='Simulated'));

CREATE TABLE IF NOT EXISTS mail_diagnostics (
  business_id INT UNSIGNED NOT NULL,
  request_key CHAR(36) NOT NULL,
  address VARCHAR(254) NOT NULL,
  state ENUM('Submitting','Accepted','Uncertain') NOT NULL,
  message_id VARCHAR(400),
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY(business_id,request_key),
  FOREIGN KEY(business_id) REFERENCES businesses(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS ai_requests (
  id INT UNSIGNED PRIMARY KEY AUTO_INCREMENT,
  business_id INT UNSIGNED NOT NULL,
  invoice_id INT UNSIGNED NULL,
  run_id INT UNSIGNED NULL,
  provider VARCHAR(32) NOT NULL DEFAULT 'gemini',
  model VARCHAR(80) NOT NULL DEFAULT '',
  operation VARCHAR(48) NOT NULL,
  processing_source VARCHAR(24) NOT NULL DEFAULT 'AI',
  status VARCHAR(24) NOT NULL DEFAULT 'Success',
  http_status SMALLINT UNSIGNED NULL,
  error_code VARCHAR(64) NOT NULL DEFAULT '',
  error_message VARCHAR(300) NOT NULL DEFAULT '',
  input_tokens INT UNSIGNED NOT NULL DEFAULT 0,
  output_tokens INT UNSIGNED NOT NULL DEFAULT 0,
  cached_tokens INT UNSIGNED NOT NULL DEFAULT 0,
  duration_ms INT UNSIGNED NOT NULL DEFAULT 0,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_ai_req_biz (business_id, created_at),
  INDEX idx_ai_req_inv (business_id, invoice_id, created_at),
  FOREIGN KEY (business_id) REFERENCES businesses(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS ai_jobs (
  id INT UNSIGNED PRIMARY KEY AUTO_INCREMENT,
  business_id INT UNSIGNED NOT NULL,
  invoice_id INT UNSIGNED NOT NULL,
  email_id INT UNSIGNED NULL,
  trigger_name VARCHAR(50) NOT NULL,
  job_key VARCHAR(120) NOT NULL,
  status ENUM('Queued','Processing','Completed','Retry scheduled','Failed','Owner review required') NOT NULL DEFAULT 'Queued',
  attempts INT UNSIGNED NOT NULL DEFAULT 0,
  max_attempts INT UNSIGNED NOT NULL DEFAULT 5,
  next_retry_at DATETIME NULL,
  last_http_status SMALLINT UNSIGNED NULL,
  last_error_code VARCHAR(64) NOT NULL DEFAULT '',
  last_error VARCHAR(300) NOT NULL DEFAULT '',
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_ai_job_key (business_id, job_key),
  INDEX idx_ai_job_due (business_id, status, next_retry_at),
  FOREIGN KEY (invoice_id,business_id) REFERENCES invoices(id,business_id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS ai_cache (
  id INT UNSIGNED PRIMARY KEY AUTO_INCREMENT,
  business_id INT UNSIGNED NOT NULL,
  invoice_id INT UNSIGNED NOT NULL,
  email_id INT UNSIGNED NULL,
  cache_key CHAR(64) NOT NULL,
  model VARCHAR(80) NOT NULL,
  prompt_version VARCHAR(24) NOT NULL,
  response_json JSON NOT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  expires_at DATETIME NOT NULL,
  UNIQUE KEY uq_ai_cache (business_id, cache_key),
  INDEX idx_ai_cache_exp (expires_at),
  FOREIGN KEY (invoice_id,business_id) REFERENCES invoices(id,business_id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
