CREATE TABLE records (
 id TEXT PRIMARY KEY,
 user_id TEXT NOT NULL REFERENCES authorized_accounts(id) ON DELETE CASCADE,
 discogs_id INTEGER,
 artist TEXT NOT NULL,
 title TEXT NOT NULL,
 label TEXT NOT NULL DEFAULT '',
 catalog_number TEXT NOT NULL DEFAULT '',
 barcode TEXT NOT NULL DEFAULT '',
 year INTEGER,
 country TEXT NOT NULL DEFAULT '',
 format TEXT NOT NULL DEFAULT 'Vinyl',
 cover_url TEXT NOT NULL DEFAULT '',
 media_condition TEXT NOT NULL DEFAULT '',
 sleeve_condition TEXT NOT NULL DEFAULT '',
 notes TEXT NOT NULL DEFAULT '',
 added_at TEXT NOT NULL,
 updated_at TEXT NOT NULL
);
CREATE INDEX records_user_added ON records(user_id, added_at DESC);
CREATE INDEX records_user_discogs ON records(user_id, discogs_id);
