PRAGMA foreign_keys = ON;
CREATE TABLE authorized_accounts (
 id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE COLLATE NOCASE,
 google_subject TEXT UNIQUE, role TEXT NOT NULL DEFAULT 'user' CHECK(role IN ('admin','user')),
 enabled INTEGER NOT NULL DEFAULT 1 CHECK(enabled IN (0,1)),
 created_at TEXT NOT NULL, updated_at TEXT NOT NULL, created_by TEXT REFERENCES authorized_accounts(id), last_login_at TEXT
);
CREATE TRIGGER protect_last_admin BEFORE UPDATE OF role, enabled ON authorized_accounts
WHEN OLD.role = 'admin' AND OLD.enabled = 1 AND (NEW.role != 'admin' OR NEW.enabled = 0)
AND (SELECT count(*) FROM authorized_accounts WHERE role='admin' AND enabled=1) <= 1
BEGIN SELECT RAISE(ABORT, 'Cannot disable or demote the last administrator'); END;
CREATE TABLE sessions (token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES authorized_accounts(id), expires_at INTEGER NOT NULL);
CREATE INDEX sessions_user ON sessions(user_id);
CREATE TABLE oauth_states (state_hash TEXT PRIMARY KEY, verifier TEXT NOT NULL, nonce TEXT NOT NULL, expires_at INTEGER NOT NULL);
CREATE TABLE api_tokens (id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES authorized_accounts(id), name TEXT NOT NULL, token_hash TEXT NOT NULL UNIQUE, created_at TEXT NOT NULL, last_used_at TEXT);
CREATE INDEX tokens_user ON api_tokens(user_id);
CREATE TABLE entries (
 id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES authorized_accounts(id),
 kind TEXT NOT NULL CHECK(kind IN ('album','song')), title TEXT NOT NULL, artist TEXT NOT NULL, album TEXT NOT NULL DEFAULT '',
 notes TEXT NOT NULL DEFAULT '', artwork_url TEXT NOT NULL DEFAULT '', music_url TEXT NOT NULL DEFAULT '',
 catalog_id TEXT NOT NULL DEFAULT '', identity_key TEXT NOT NULL,
 created_at TEXT NOT NULL, updated_at TEXT NOT NULL, UNIQUE(user_id, identity_key)
);
CREATE INDEX entries_user_updated ON entries(user_id, updated_at DESC);
CREATE TABLE audit_log (id TEXT PRIMARY KEY, actor_id TEXT NOT NULL REFERENCES authorized_accounts(id), target_id TEXT NOT NULL REFERENCES authorized_accounts(id), action TEXT NOT NULL, details TEXT NOT NULL, created_at TEXT NOT NULL);
