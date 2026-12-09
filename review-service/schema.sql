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

-- Additive migration only. Execute on the exact approved database while locked, after separate authorization.
-- No existing records are edited. A missing table fails submissions closed.
CREATE TABLE IF NOT EXISTS review_token_claims (
  fingerprint TEXT NOT NULL PRIMARY KEY CHECK (length(fingerprint)=64 AND fingerprint NOT GLOB '*[^0-9a-f]*'),
  expires_at INTEGER NOT NULL CHECK (typeof(expires_at)='integer' AND expires_at>0)
);
CREATE INDEX IF NOT EXISTS review_token_claims_expiry ON review_token_claims(expires_at);
