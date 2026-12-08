-- Review service only. Never run against production without separate approval.
CREATE TABLE IF NOT EXISTS reviews (
  id TEXT PRIMARY KEY,
  rating INTEGER NOT NULL CHECK (rating BETWEEN 1 AND 5),
  display_name TEXT NOT NULL CHECK (length(display_name) BETWEEN 1 AND 40),
  comment TEXT NOT NULL CHECK (length(comment) BETWEEN 1 AND 1200),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','published')),
  created_at TEXT NOT NULL,
  published_at TEXT,
  duplicate_key TEXT NOT NULL UNIQUE
);
CREATE INDEX IF NOT EXISTS reviews_public_newest ON reviews(status,published_at DESC,id DESC);
CREATE INDEX IF NOT EXISTS reviews_public_rating ON reviews(status,rating,published_at DESC,id DESC);
CREATE TABLE IF NOT EXISTS review_rate (
  day TEXT NOT NULL,
  bucket TEXT NOT NULL,
  count INTEGER NOT NULL CHECK (count BETWEEN 1 AND 5),
  PRIMARY KEY(day,bucket)
);

-- Test database only; never run on the production database.
CREATE TABLE IF NOT EXISTS tyme_test_environment (id INTEGER PRIMARY KEY CHECK (id=1), purpose TEXT NOT NULL CHECK (purpose='tyme-edge-synthetic-only-v1'));
INSERT OR IGNORE INTO tyme_test_environment(id,purpose) VALUES(1,'tyme-edge-synthetic-only-v1');
