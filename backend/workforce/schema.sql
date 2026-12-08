CREATE TABLE IF NOT EXISTS workforce_settings (
 business_id INT UNSIGNED PRIMARY KEY, autopilot BOOLEAN NOT NULL DEFAULT 0, paused BOOLEAN NOT NULL DEFAULT 0,
 welcome BOOLEAN NOT NULL DEFAULT 0, meeting BOOLEAN NOT NULL DEFAULT 1, deadline BOOLEAN NOT NULL DEFAULT 1,
 salary_notice BOOLEAN NOT NULL DEFAULT 1, owner_notice BOOLEAN NOT NULL DEFAULT 1,
 channel ENUM('email','manual','cloud','whatsapp_web') NOT NULL DEFAULT 'whatsapp_web', timezone VARCHAR(60) NOT NULL DEFAULT 'Asia/Kolkata',
 wa_web_enabled BOOLEAN NOT NULL DEFAULT 0, wa_web_status VARCHAR(32) NOT NULL DEFAULT 'disconnected',
 wa_web_name VARCHAR(120) NULL, wa_web_number VARCHAR(32) NULL,
 wa_web_error VARCHAR(300) NOT NULL DEFAULT '', wa_web_updated_at DATETIME NULL,
 wa_connected BOOLEAN NOT NULL DEFAULT 0, wa_disconnected BOOLEAN NOT NULL DEFAULT 0,
 wa_business_account_id VARCHAR(64) NULL, wa_phone_id VARCHAR(64) NULL,
 wa_display_number VARCHAR(32) NULL, wa_verified_name VARCHAR(120) NULL,
 wa_version VARCHAR(16) NOT NULL DEFAULT 'v21.0', wa_template_prefix VARCHAR(48) NOT NULL DEFAULT 'duespilot_',
 wa_token_enc TEXT NULL, wa_verify_token VARCHAR(128) NULL, wa_app_secret_enc TEXT NULL,
 wa_last_checked_at DATETIME NULL, wa_last_error VARCHAR(300) NOT NULL DEFAULT '',
 FOREIGN KEY(business_id) REFERENCES businesses(id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS workforce_workers (
 id INT UNSIGNED PRIMARY KEY AUTO_INCREMENT, business_id INT UNSIGNED NOT NULL, code VARCHAR(64) NOT NULL,
 name VARCHAR(120) NOT NULL, mobile VARCHAR(18), email VARCHAR(254), department VARCHAR(100) NOT NULL, designation VARCHAR(100) NOT NULL,
 joined DATE, salary_paise BIGINT UNSIGNED NOT NULL DEFAULT 0, pay_day TINYINT UNSIGNED NOT NULL DEFAULT 1,
 language ENUM('English','Hindi') NOT NULL, consent BOOLEAN NOT NULL, active BOOLEAN NOT NULL,
 UNIQUE KEY(business_id,code), UNIQUE KEY(business_id,email), UNIQUE KEY(business_id,mobile), UNIQUE KEY(business_id,id),
 FOREIGN KEY(business_id) REFERENCES businesses(id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS workforce_payroll (
 id INT UNSIGNED PRIMARY KEY AUTO_INCREMENT,business_id INT UNSIGNED NOT NULL, worker_id INT UNSIGNED NOT NULL,
 period CHAR(7) NOT NULL, amount BIGINT UNSIGNED NOT NULL, paid BIGINT UNSIGNED NOT NULL DEFAULT 0, due DATE NOT NULL,
 UNIQUE KEY(business_id,worker_id,period), UNIQUE KEY(business_id,id),CHECK(paid<=amount),
 FOREIGN KEY(business_id,worker_id) REFERENCES workforce_workers(business_id,id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS workforce_salary_payments (
 id INT UNSIGNED PRIMARY KEY AUTO_INCREMENT,business_id INT UNSIGNED NOT NULL,payroll_id INT UNSIGNED NOT NULL,
 amount BIGINT UNSIGNED NOT NULL,reference VARCHAR(128) NOT NULL, received DATE NOT NULL,created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
 UNIQUE KEY(business_id,reference), FOREIGN KEY(business_id,payroll_id) REFERENCES workforce_payroll(business_id,id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS workforce_attachments (
 id INT UNSIGNED PRIMARY KEY AUTO_INCREMENT, business_id INT UNSIGNED NOT NULL,
 name VARCHAR(180) NOT NULL, mime VARCHAR(120) NOT NULL, size_bytes INT UNSIGNED NOT NULL,
 sha256 CHAR(64) NOT NULL, data LONGBLOB NOT NULL,
 expires_at DATETIME NULL, created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
 KEY(business_id,id), KEY(expires_at),
 FOREIGN KEY(business_id) REFERENCES businesses(id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS workforce_notifications (
 id INT UNSIGNED PRIMARY KEY AUTO_INCREMENT,business_id INT UNSIGNED NOT NULL,request_key VARCHAR(150) NOT NULL,
 title VARCHAR(160) NOT NULL,template VARCHAR(32) NOT NULL,body TEXT NOT NULL,channel ENUM('email','manual','cloud','whatsapp_web') NOT NULL,
 rule_name VARCHAR(32) NOT NULL,attachment_id INT UNSIGNED NULL,run_at DATETIME NOT NULL,created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
 UNIQUE KEY(business_id,request_key), UNIQUE KEY(business_id,id), KEY(business_id,attachment_id),
 FOREIGN KEY(business_id) REFERENCES businesses(id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS workforce_notification_recipients (
 id INT UNSIGNED PRIMARY KEY AUTO_INCREMENT,business_id INT UNSIGNED NOT NULL,notification_id INT UNSIGNED NOT NULL,
 worker_id INT UNSIGNED, destination VARCHAR(254) NOT NULL, body TEXT NOT NULL,language VARCHAR(10) NOT NULL,
 state ENUM('Scheduled','Queued','Processing','Submitted','Sent','Delivered','Read','Failed','Paused','Cancelled','Manual send required','Delivery uncertain') NOT NULL,
 next_at DATETIME NOT NULL, attempts INT NOT NULL DEFAULT 0,provider_id VARCHAR(255),detail VARCHAR(500),
 submitted_at DATETIME NULL, delivered_at DATETIME NULL, read_at DATETIME NULL,
 updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
 UNIQUE KEY(notification_id,worker_id), KEY(state,next_at),
 FOREIGN KEY(business_id,notification_id) REFERENCES workforce_notifications(business_id,id) ON DELETE CASCADE,
 FOREIGN KEY(business_id,worker_id) REFERENCES workforce_workers(business_id,id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS workforce_reminders (
 id INT UNSIGNED PRIMARY KEY AUTO_INCREMENT,business_id INT UNSIGNED NOT NULL,request_key VARCHAR(100) NOT NULL,
 spec JSON NOT NULL, next_local CHAR(16) NOT NULL,anchor_day TINYINT NOT NULL,frequency ENUM('once','daily','weekly','monthly') NOT NULL,
 active BOOLEAN NOT NULL DEFAULT 1, UNIQUE KEY(business_id,request_key),FOREIGN KEY(business_id) REFERENCES businesses(id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS workforce_activity (
 id INT UNSIGNED PRIMARY KEY AUTO_INCREMENT,business_id INT UNSIGNED NOT NULL,description VARCHAR(350) NOT NULL,
 created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,KEY(business_id,id),FOREIGN KEY(business_id) REFERENCES businesses(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS ops_config (
 business_id INT UNSIGNED PRIMARY KEY, office VARCHAR(100), lat DECIMAL(9,6), lng DECIMAL(9,6), radius_m INT DEFAULT 100, accuracy_m INT DEFAULT 50,
 owner_phone VARCHAR(18), owner_verified BOOLEAN DEFAULT 0, challenge CHAR(64), expires DATETIME,
 daily_hour TINYINT NULL, report_channel VARCHAR(20) DEFAULT 'email', alerts BOOLEAN DEFAULT 0,
 FOREIGN KEY(business_id) REFERENCES businesses(id) ON DELETE CASCADE);
CREATE TABLE IF NOT EXISTS ops_tasks (
 id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,business_id INT UNSIGNED NOT NULL,worker_id INT UNSIGNED NOT NULL,request_key CHAR(36) NOT NULL,title VARCHAR(150) NOT NULL,description TEXT,deadline CHAR(16) NOT NULL,priority VARCHAR(12) NOT NULL,remind BOOLEAN NOT NULL,state VARCHAR(24) DEFAULT 'Assigned',progress INT DEFAULT 0,attachment_id INT UNSIGNED,submission_id INT UNSIGNED,created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,UNIQUE(business_id,request_key,worker_id),FOREIGN KEY(business_id,worker_id) REFERENCES workforce_workers(business_id,id) ON DELETE CASCADE);
CREATE TABLE IF NOT EXISTS ops_events (
 id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,business_id INT UNSIGNED NOT NULL,event_key VARCHAR(190) NOT NULL,worker_id INT UNSIGNED,task_id INT UNSIGNED,kind VARCHAR(48) NOT NULL,detail TEXT,created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,UNIQUE(business_id,event_key),FOREIGN KEY(business_id) REFERENCES businesses(id) ON DELETE CASCADE);
CREATE TABLE IF NOT EXISTS ops_attendance (
 id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,business_id INT UNSIGNED NOT NULL,worker_id INT UNSIGNED NOT NULL,token_hash CHAR(64) NOT NULL UNIQUE,action VARCHAR(8) NOT NULL,origin VARCHAR(255) NULL,expires DATETIME NOT NULL,distance_m DOUBLE,accuracy_m DOUBLE,challenge CHAR(8),confirmed DATETIME,local_day DATE,FOREIGN KEY(business_id,worker_id) REFERENCES workforce_workers(business_id,id) ON DELETE CASCADE);
CREATE TABLE IF NOT EXISTS ops_cash (
 id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,business_id INT UNSIGNED NOT NULL,kind VARCHAR(12) NOT NULL,amount DECIMAL(14,2) NOT NULL,day DATE NOT NULL,note VARCHAR(180),created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,FOREIGN KEY(business_id) REFERENCES businesses(id) ON DELETE CASCADE);

CREATE TABLE IF NOT EXISTS ops_exceptions (
 id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,business_id INT UNSIGNED NOT NULL,worker_id INT UNSIGNED NOT NULL,day DATE NOT NULL,kind VARCHAR(40) NOT NULL,note VARCHAR(240) NOT NULL,created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,FOREIGN KEY(business_id,worker_id) REFERENCES workforce_workers(business_id,id) ON DELETE CASCADE);

CREATE TABLE IF NOT EXISTS ops_inbox (
 business_id INT UNSIGNED NOT NULL,provider_id VARCHAR(400) NOT NULL,phone VARCHAR(18) NOT NULL,body TEXT NOT NULL,state VARCHAR(20) NOT NULL,created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,PRIMARY KEY(business_id,provider_id),FOREIGN KEY(business_id) REFERENCES businesses(id) ON DELETE CASCADE);
CREATE TABLE IF NOT EXISTS ops_recovery_requests (
 business_id INT UNSIGNED NOT NULL,request_key CHAR(36) NOT NULL,state VARCHAR(24) NOT NULL,created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,PRIMARY KEY(business_id,request_key),FOREIGN KEY(business_id) REFERENCES businesses(id) ON DELETE CASCADE);
CREATE TABLE IF NOT EXISTS ops_attendance_settings (
 business_id INT UNSIGNED PRIMARY KEY,enabled BOOLEAN DEFAULT 1,checkin TIME DEFAULT '09:00',checkout TIME DEFAULT '18:00',retention_days INT DEFAULT 90,FOREIGN KEY(business_id) REFERENCES businesses(id) ON DELETE CASCADE);
