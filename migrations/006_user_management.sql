-- Apply to the selected database before starting this application version.
-- Additive and rerunnable. No accounts, employees, assets or history are removed.
SET @user_management_sql = IF(
  EXISTS (SELECT 1 FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'users' AND COLUMN_NAME = 'deleted_at'),
  'SELECT 1', 'ALTER TABLE users ADD COLUMN deleted_at DATETIME NULL DEFAULT NULL');
PREPARE user_management_stmt FROM @user_management_sql;
EXECUTE user_management_stmt;
DEALLOCATE PREPARE user_management_stmt;

SET @user_management_sql = IF(
  EXISTS (SELECT 1 FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'users' AND COLUMN_NAME = 'session_version'),
  'SELECT 1', 'ALTER TABLE users ADD COLUMN session_version INT UNSIGNED NOT NULL DEFAULT 0');
PREPARE user_management_stmt FROM @user_management_sql;
EXECUTE user_management_stmt;
DEALLOCATE PREPARE user_management_stmt;
