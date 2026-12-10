-- Additive migration only. Execute on the exact approved database while locked, after separate authorization.
-- No existing records are edited. A missing table fails submissions closed.
CREATE TABLE IF NOT EXISTS review_token_claims (
  fingerprint TEXT NOT NULL PRIMARY KEY CHECK (length(fingerprint)=64 AND fingerprint NOT GLOB '*[^0-9a-f]*'),
  expires_at INTEGER NOT NULL CHECK (typeof(expires_at)='integer' AND expires_at>0)
);
CREATE INDEX IF NOT EXISTS review_token_claims_expiry ON review_token_claims(expires_at);
