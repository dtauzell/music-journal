ALTER TABLE authorized_accounts ADD COLUMN password_hash TEXT NOT NULL DEFAULT '';

DELETE FROM sessions;
DROP TABLE oauth_states;
DROP TABLE oauth_attempts;

CREATE TABLE login_attempts (bucket TEXT PRIMARY KEY, attempts INTEGER NOT NULL, expires_at INTEGER NOT NULL);
CREATE INDEX login_attempts_expiry ON login_attempts(expires_at);
