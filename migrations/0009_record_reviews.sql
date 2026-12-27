PRAGMA foreign_keys = ON;
ALTER TABLE records ADD COLUMN review_id TEXT REFERENCES entries(id) ON DELETE SET NULL;
CREATE INDEX records_review ON records(review_id);
