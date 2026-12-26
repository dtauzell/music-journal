CREATE TABLE openrouter_calls (
 id TEXT PRIMARY KEY,
 user_id TEXT NOT NULL REFERENCES authorized_accounts(id) ON DELETE CASCADE,
 requested_at TEXT NOT NULL,
 model TEXT NOT NULL,
 requested_model TEXT NOT NULL,
 cost REAL,
 result TEXT NOT NULL DEFAULT '',
 error TEXT NOT NULL DEFAULT ''
);
CREATE INDEX openrouter_calls_user_time ON openrouter_calls(user_id, requested_at DESC);
