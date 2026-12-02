CREATE INDEX oauth_states_expiry ON oauth_states(expires_at);
CREATE INDEX sessions_expiry ON sessions(expires_at);
CREATE TABLE oauth_attempts (bucket TEXT PRIMARY KEY, attempts INTEGER NOT NULL, expires_at INTEGER NOT NULL);
CREATE INDEX oauth_attempts_expiry ON oauth_attempts(expires_at);
