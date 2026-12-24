# Private workshop feedback — release candidate

The website and Worker are separate releases. No live changes are part of this candidate. Both new switches default off. The current Google Form stays available.

1. Before updating any connected branch, verify the production Worker still has automatic builds disabled. Confirm the existing D1 binding, live review settings, scheduled cleanup, logging controls, Turnstile hostname configuration and free plan capacity. Stop on any discrepancy. Do not apply the repository's locked review defaults to the live service.
2. Run the local tests from the repository root with Node 24 and the existing browser QA tools. No real responses or credentials are needed.

       node --test qa/reader-review-service.test.mjs qa/workshop-feedback.test.mjs
       node qa/workshop-feedback-browser.mjs

3. After separate authorization, verify the additive migration on isolated infrastructure, apply only migrations/0002_workshop_feedback.sql to the intended database and deploy with intake off. Preserve existing settings. Verify the scheduled trigger and enable WORKSHOP_RETENTION_ENABLED=true. The proposed policy removes feedback older than 30 days at the next scheduled cleanup. Keep cleanup enabled even when intake is paused.
4. After approval, enable WORKSHOP_FEEDBACK_ENABLED=true. Validate with synthetic content, real Turnstile and the authorized domain before switching the workshop link. Verify one private row, no public review, no analytics on the form, mobile layout, keyboard and fallback. Recheck the existing review routes. The receipt confirms a database insert only. No email is sent.
5. Only authorized staff should read feedback in the existing Cloudflare D1 console. View as plain text. Do not copy responses into public reviews, tracking tools or reports. Review before the retention window expires.

       SELECT created_at, resource, helpful, valuable, improve
       FROM workshop_feedback ORDER BY created_at DESC LIMIT 50;

6. To roll back, restore the previous Google Forms link and turn off WORKSHOP_FEEDBACK_ENABLED. Keep the table and cleanup. If the review service regresses, restore the previous Worker version and arrange separate cleanup of any remaining private rows. Never drop the database or disturb review data.
