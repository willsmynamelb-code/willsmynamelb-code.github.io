-- TEST DATABASE ONLY: tyme-reader-reviews-test. Confirm exact test ID and marker first.
-- Additive only; execute after separate approval, while test mode and URLs are off.
CREATE TABLE IF NOT EXISTS review_token_claims (
  fingerprint TEXT NOT NULL PRIMARY KEY CHECK (length(fingerprint)=64 AND fingerprint NOT GLOB '*[^0-9a-f]*'),
  expires_at INTEGER NOT NULL CHECK (typeof(expires_at)='integer' AND expires_at>0)
);
CREATE INDEX IF NOT EXISTS review_token_claims_expiry ON review_token_claims(expires_at);
