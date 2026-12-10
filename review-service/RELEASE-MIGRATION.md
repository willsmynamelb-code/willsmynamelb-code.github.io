# Release migration — PREPARATION ONLY

No deployment, production migration, URL activation, PR or publication authorized by this file.

## Scope
- Exact production Worker: tyme-reader-reviews. Existing DB: tyme-reader-reviews-db (binding DB; ID 2f27aee4-971c-47e9-8589-7f9abdc5435a).
- Keep REVIEW_MODE=locked, REVIEW_SUBMISSIONS_ENABLED=false, REVIEW_RETENTION_ENABLED=false, both URLs off, no routes or automatic builds. Verify dashboard state separately.
- The isolated hosted test DB has a different ID; never run production operations there or add its marker to production.

## Completed migration checkpoint / contingency only
The production and separate isolated additive migration were verified Dec 8, 2026, including primary-key and expiry index readback. Production initially had zero reviews, rate rows and token claims. Do not repeat the following migration procedure unless a new read-only check shows drift and separate authorization is obtained.

1. Obtain explicit authorization and verify exact DB identity, locked state, free-plan capacity, MFA, recovery/Time Travel availability and current schema. Record aggregate counts only; no actual review contents or secret values.
2. Execute only the two additive statements in migrations/0001_token_claims.sql in the authorized database. They are idempotent. Do not run a drop, rewrite or bulk update. New installs use schema.sql. No migration execution from CI.
3. Verify with read-only PRAGMA table_info('review_token_claims'); PRAGMA index_list('review_token_claims'); SELECT COUNT(*) FROM review_token_claims; compare review/rate aggregate counts against preflight. Initially expect zero token claims if never enabled; if not zero, stop and reconcile.
4. Deploy exact approved commit under separate authorization, keeping locked variables, existing encrypted secrets and bindings, both URLs off. Verify compatibility flag and disable automatic builds.
5. Before activation, confirm approved privacy language and retention/cleanup plan, production MFA, widget hostname/action and origin, CORS, free quota, rollback plan, and prior completed isolated concurrency evidence (do not repeat without specific justification). No synthetic reviews on public production. Active production site attributes stay blank until separate approval; staged inert endpoint/site-key values are preparation only. See README.md for read-only listing gate and proposed daily cron. Actual trigger remains unconfigured; never claim enforced retention before verification.

## Replay policy and rollback
One verified token yields one globally unique HMAC claim, regardless of IP or content. A failed later write does not release it; require fresh verification on retry. No raw token or new secret stored. Claims become eligible for cleanup 15 minutes after verification (Turnstile lifetime is five minutes); cleanup is opportunistic on later verified submissions and via the separately approved retention schedule. No hard deletion guarantee without traffic/schedule. Provider recovery copies may persist. Keep HMAC secret stable while accepting traffic; lock and drain at least 15 minutes before changing it. Never remove active claims. D1 uniqueness is the atomic arbitration; no separate read-before-write check determines the winner.

If release verification fails, lock submissions, disable URLs as authorized, preserve rows and claims, and roll back frontend/config independently. Do not drop the new table or roll back to a replay-vulnerable public service. An older locked version can coexist with the additive table. Missing migration fails new submissions closed. No paid resources required by this change; verify free limits and operational costs before activation.
