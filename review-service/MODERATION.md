# D1 Studio moderation — private dashboard only

Use the existing Cloudflare dashboard account with MFA enabled and verified. Open only tyme-reader-reviews-db for real moderation; during tests use the distinct test database. Do not share screenshots containing review content. The dashboard grants broader rights than a dedicated moderation app, so never use arbitrary table edits, bulk updates, or bulk deletes. No admin endpoint exists in the Worker.

## Read pending queue
In Studio > Query, run the following read-only statement. Treat all reviews equally, irrespective of rating.

```sql
SELECT id,rating,display_name,comment,created_at FROM reviews WHERE status='pending' ORDER BY created_at,id LIMIT 50;
```

## Approve one authentic review
Check the complete review for consent, relevance, authenticity, private details and abuse. Copy the exact UUID from the chosen row. Replace only the placeholder with that UUID; never use a name, partial ID or a wildcard. The following atomic statement updates status and publication timestamp together, only for an unprocessed pending row. Run once; expect exactly one returned ID. Zero rows means stop and inspect; never broaden the filter. Do not edit the review content.

```sql
UPDATE reviews SET status='published', published_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id='REPLACE_WITH_EXACT_REVIEW_ID' AND status='pending' AND published_at IS NULL RETURNING id,status,published_at;
```

## Remove one review
Confirm the exact UUID and status (pending or published). Replace the two placeholders only. Run only after deciding to remove a single review for an approved moderation reason or valid removal request. Expect exactly one returned ID. If zero, stop and inspect. This deletes the active row, not necessarily provider recovery copies.

```sql
DELETE FROM reviews WHERE id='REPLACE_WITH_EXACT_REVIEW_ID' AND status='REPLACE_WITH_CONFIRMED_STATUS' RETURNING id,status;
```

## Check publication/removal
```sql
SELECT id,status,published_at FROM reviews WHERE id='REPLACE_WITH_EXACT_REVIEW_ID';
```

If approval returned a timestamp, verify the public list only after publication approval. If removal returned one row, the read-only check should return zero rows. Never publish private details or synthetic test reviews; never suppress criticism merely because of rating. Do not paste actual review contents into chats or trackers. D1 Studio's mobile editing and authentication must be verified with synthetic test records before release.
