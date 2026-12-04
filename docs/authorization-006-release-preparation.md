# Authorization 006 — Duplicate Review release preparation

Status: The previously accepted implementation and evidence are retained. Authorization 007 adds an explicit view-security preservation change; independent review of the corrected candidate, source preservation, production deployment, activation and live verification are PENDING. This document does not authorize those operations. Recheck the deployment alias and dependency definitions immediately before any separately authorized release.

## Exact release manifest and baseline

The Ready `twuanis-0` deployment `dpl_DvyoTCXMqk2c5cCFMgoauj9pkvRi` served both production domains when inspected for this preparation. The previously retained live-source artifact `/private/tmp/twuanis-crawl-release-cu3vkx5k` matches `4d09edf189baf21f04a794b275ed6af73bfe96e1`; each of the five existing candidate files was individually compared byte-for-byte with the corresponding file in that artifact and Git HEAD. Vercel does not attest that Git SHA. The artifact did not contain migration 149. [Complete candidate patch](authorization-006-candidate.patch) contains only these six accepted implementation and verification files:

- `supabase/migrations/149_duplicate_review_analytical_admission.sql` — new review eligibility view and service-only computed relationship; intersects the existing monetary eligibility view with review eligibility.
- `lib/canonical-market-population.ts` — shared whole-listing structural review filter and relationship validation.
- `lib/lpi-question.ts` — subject review eligibility at revision read.
- `lib/property-price-valuation-data.ts` — subject/structural/monetary review checks.
- `lib/statistics-engine.ts` — independent structural and matching acquisition review checks.
- `scripts/verification/canonical-market-population.cjs` — existing verification updated for the shared filter.

Preserve with the candidate: `docs/costa-rica-v2-step-1-2-baseline.md`, `docs/costa-rica-v2-step-1-2-installed-reconciliation.md`, `docs/costa-rica-v2-completion-and-acceptance-register.md`, `docs/authorization-006-release-preparation.md`, and `docs/authorization-006-candidate.patch`. The separately maintained authoritative external register is outside this Git repository. Exclude unrelated Admin Price Review, Devop, migration 148, supplementary extraction, sitemap, configuration, debug files and all other uncommitted work.

Migration 149 has no reference to migration 148 or its Devop objects. Its real prerequisites are existing `public.listings`, the duplicate-case table, Owner price approvals/rejections, `screen_listing_price_threshold(text,text,text,numeric)`, current price-integrity and pending tables, the existing eligibility view and the `anon`, `authenticated` and `service_role` roles. The supplied installed definitions establish these at export time, not their current live state. Before execution, confirm the exact installed view definition, column contracts, owner, privileges, current duplicate status identities, and that the two new object names are absent; stop on any mismatch. Do not run `supabase db push` or execute/register migration 148.

## Separately authorized execution sequence

1. Record a current restorable production database recovery point and current `twuanis.com`/`www.twuanis.com` deployment ID. Confirm the owner/operator and migration privileges. Reinspect both domains and compare the current serving source with the recorded artifact; stop and rebase the candidate if it changed. Review the six-file patch and hashes; assemble the deployment artifact from that exact current live source plus the four application changes, preserving unrelated local work. Include the verification, migration and documentation files in the exact source commit. Follow `~/twuanis/AGENTS.md`: commit the exact candidate **before deployment**, record its SHA, and do not enable automatic GitHub-triggered production deployments. Commit and push remain separately authorized.
2. In Supabase SQL Editor, after the current dependency and backup checks, execute only the exact content of `supabase/migrations/149_duplicate_review_analytical_admission.sql` as one transaction. Confirm successful commit and run the read-only SQL below. Do not manually alter decisions or listing revisions.
3. Confirm the PostgREST schema reload and service-role access to `marketplace_review_eligibility`, including the actual `!inner()` and aliased left relationship forms. Check anon and authenticated roles cannot execute it. If the schema cache does not expose it, stop before deploying the app and investigate using existing operational procedures.
4. Verify Vercel project linkage to the existing `twuanis-0` project. Build and deploy the committed candidate using the existing Vercel CLI process without initial domain promotion (`vercel deploy --prod --skip-domain`); verify the candidate is Ready and inspect the candidate URL. Promote with `vercel promote <candidate-deployment-url>` only after the migration and checks pass. Verify both production domains resolve to the intended Ready deployment.
5. Run the read-only SQL and representative live checks below. Push the exact candidate commit to `production-baseline/2026-11-11-mobile-topbar` and synchronize `~/twuanis` without resetting or overwriting unrelated work. Record the Vercel deployment ID and commit SHA together and verify the deployed artifact, workspace and GitHub production branch match. If any step fails, stop; do not infer alignment.

**Migration-to-app interval:** the old application remains compatible with the additive relationship and unchanged monetary-view shape. Monetary acquisition immediately observes the stricter view. Existing old-application structural acquisition does not yet use the new relationship and can continue including held listings until the application deploys; therefore the correction is not fully active in this interval. Conversely, deploying the new app before the relationship exists can cause acquisition failures. Keep the interval short and do not report complete correction until both halves and live verification pass.

## Production read-only verification SQL

Run after the migration in Supabase SQL Editor. The first query inventories dependencies and relationship permissions. The second reports every originally affected listing against its **current** decision; legitimate approvals since the original export are not classified as errors. The third reports current active held cases that still appear in either eligibility view. Inspect approved entries separately for remaining Price Review and current price-integrity conditions. No mutation or reevaluation is performed.

```sql
SELECT current_database(), current_timestamp,
  to_regclass('public.duplicate_review_eligible_marketplace_listings') AS structural_view,
  to_regprocedure('public.marketplace_review_eligibility(public.listings)') AS structural_relationship,
  to_regclass('public.analytically_eligible_marketplace_listings') AS monetary_view,
  to_regprocedure('twuanis_canonical_private.screen_listing_price_threshold(text,text,text,numeric)') AS price_screen,
  has_function_privilege('service_role','public.marketplace_review_eligibility(public.listings)','EXECUTE') AS service_allowed,
  has_function_privilege('anon','public.marketplace_review_eligibility(public.listings)','EXECUTE') AS anon_allowed,
  has_function_privilege('authenticated','public.marketplace_review_eligibility(public.listings)','EXECUTE') AS authenticated_allowed;

WITH original(listing_id) AS (VALUES
    ('73ccbfe9-53ef-42f4-be60-3c213c346fcc'::uuid),
    ('f570dd96-eac4-4035-9d13-b9c9b6b77ddd'::uuid),
    ('842bea57-657a-4d6a-9312-6dcd9567f315'::uuid),
    ('6375a687-1aa1-400a-ba5b-7267194436f8'::uuid),
    ('0fcbe172-ffbe-47db-a19f-cc6c99ef9591'::uuid),
    ('ce348cb5-6ac0-4972-8b0e-8bb5933c4596'::uuid),
    ('a74216fc-0752-41d6-a526-5948a3f9721a'::uuid),
    ('186734ed-eca8-420b-abc8-6c257cfe0ecb'::uuid),
    ('06c6f83f-4bba-4977-8bc7-eacb79a32d61'::uuid),
    ('3cb0da83-0f7a-426f-bc6d-3e077516667c'::uuid),
    ('bcd647e1-0c66-458a-9274-a73520ea7098'::uuid),
    ('56bb307b-c255-4c3f-8398-20b7595e8113'::uuid),
    ('9c5d274c-d11a-4503-83fc-9eb595a70a89'::uuid),
    ('01627a50-b4bb-4edc-8b65-fb5273cba801'::uuid),
    ('77b46498-b9b7-4c28-add8-a3c9372ad96d'::uuid),
    ('d33d61bf-b6e7-49fb-b788-22cc199fcbb3'::uuid),
    ('89f46fc1-fe9b-4819-9940-8204449dfc6d'::uuid),
    ('a7c49a00-c848-4418-88e1-3484084be47a'::uuid),
    ('74a72f57-55e4-4552-86b0-d283f010a3b0'::uuid),
    ('9cc66a5d-7a15-46c3-bd02-dce0391298d3'::uuid),
    ('41264e42-64ac-4b4f-a529-09f386ede8a6'::uuid)
)
SELECT o.listing_id, l.transaction_type, l.listing_status, l.canonical_revision,
 c.status AS duplicate_review_status, c.version AS duplicate_review_version,
 (s.id IS NOT NULL) AS structural_review_eligible,
 (m.id IS NOT NULL) AS monetary_analytically_eligible,
 twuanis_canonical_private.screen_listing_price_threshold(l.transaction_type,l.property_type,l.currency,
   CASE l.transaction_type WHEN 'sale' THEN l.current_price WHEN 'rent' THEN l.monthly_price END)->>'status' AS price_threshold_status,
 EXISTS (SELECT 1 FROM twuanis_canonical_private.owner_price_rejections r WHERE r.listing_id=l.id) AS price_rejected,
 EXISTS (SELECT 1 FROM twuanis_canonical_private.owner_price_approvals a WHERE a.listing_id=l.id
   AND a.transaction_type=l.transaction_type AND a.property_type=l.property_type AND a.currency=l.currency
   AND a.amount=CASE l.transaction_type WHEN 'sale' THEN l.current_price WHEN 'rent' THEN l.monthly_price END) AS matching_price_approval,
 pic.integrity_status, pic.freshness_status, pic.analytical_eligible AS price_integrity_eligible
FROM original o LEFT JOIN public.listings l ON l.id=o.listing_id
LEFT JOIN twuanis_canonical_private.listing_duplicate_cases c ON c.listing_id=l.id
LEFT JOIN public.duplicate_review_eligible_marketplace_listings s ON s.id=l.id
LEFT JOIN public.analytically_eligible_marketplace_listings m ON m.id=l.id
LEFT JOIN twuanis_canonical_private.listing_price_integrity_current pic ON pic.listing_id=l.id
 AND pic.canonical_revision=l.canonical_revision AND pic.evaluator_version=4
ORDER BY o.listing_id;

SELECT c.status, count(*) AS active_held_cases,
 count(*) FILTER (WHERE s.id IS NOT NULL) AS incorrectly_structural_eligible,
 count(*) FILTER (WHERE m.id IS NOT NULL) AS incorrectly_monetary_eligible
FROM twuanis_canonical_private.listing_duplicate_cases c
JOIN public.listings l ON l.id=c.listing_id AND l.listing_status='active'
LEFT JOIN public.duplicate_review_eligible_marketplace_listings s ON s.id=l.id
LEFT JOIN public.analytically_eligible_marketplace_listings m ON m.id=l.id
WHERE c.status IN ('REVIEW_REQUIRED','AUTOMATIC_REJECTION','CONFIRM_DUPLICATE','UNRESOLVED')
GROUP BY c.status ORDER BY c.status;

SELECT c.status, count(*) AS active_approved_cases,
 count(*) FILTER (WHERE s.id IS NOT NULL) AS structurally_eligible,
 count(*) FILTER (WHERE m.id IS NOT NULL) AS monetarily_eligible
FROM twuanis_canonical_private.listing_duplicate_cases c
JOIN public.listings l ON l.id=c.listing_id AND l.listing_status='active'
LEFT JOIN public.duplicate_review_eligible_marketplace_listings s ON s.id=l.id
LEFT JOIN public.analytically_eligible_marketplace_listings m ON m.id=l.id
WHERE c.status IN ('DIFFERENT_PROPERTIES','NO_MATCH_AFTER_REVISION')
GROUP BY c.status ORDER BY c.status;
```

Expected: service execute true; anon/authenticated false; zero incorrect eligible counts for every held status. Approved rows need not all be eligible: Price Review, price integrity, canonical revision, pending status and other existing rules remain applicable. A missing original listing must be investigated, not treated as successful exclusion. For independent Price Review verification inspect matching approvals/rejections and price screen in the per-listing output; an approval in one review cannot override a hold in the other.

## Representative application acceptance

Using existing authorized Owner access and current listing states, compare a known eligible and a currently held published subject in both Sale and Rent. Verify held subjects do not generate analytical results or appear in relevant market population counts, while publication status and canonical revisions remain unchanged. Check a valid approved subject can execute where all other eligibility rules hold. Exercise Market Summary or Composition for structural inventory, Asking Price Distribution for monetary eligibility and Property Price / m² Position for normalized monetary eligibility. Compare Sale/Rent scopes separately and confirm BANK remains accessible under its existing authority. Avoid changing production review decisions for this verification unless separately authorized.

## Recovery

Record the pre-change deployment and fresh database backup before executing. If application rollback is needed after deployment, first promote the previously recorded Ready deployment and verify both domains. The old app works with migration 149 installed, subject to the incomplete structural exclusion during the interval described above. If migration rollback is separately authorized and needed, revert the application **first**; a new application still using `marketplace_review_eligibility` will fail after its removal. Then execute the following transaction only after checking no other deployed dependency uses the new view/function. It restores the exported prior eligibility view and removes only the objects introduced by 149; it intentionally returns the known analytical exclusion defect and does not delete listings, review decisions or historical evidence. Confirm exact production view options and definition against the pre-change snapshot before use.

```sql
BEGIN;
CREATE OR REPLACE VIEW public.analytically_eligible_marketplace_listings
WITH (security_invoker=true) AS
SELECT l.id FROM public.listings l
JOIN twuanis_canonical_private.listing_price_integrity_current c
 ON c.listing_id=l.id AND c.canonical_revision=l.canonical_revision AND c.evaluator_version=4
WHERE l.canonical_domain_version=1 AND l.listing_status='active'
 AND c.freshness_status='CURRENT' AND c.analytical_eligible IS TRUE
 AND NOT EXISTS (SELECT 1 FROM twuanis_canonical_private.price_integrity_pending p WHERE p.listing_id=l.id);
DROP FUNCTION public.marketplace_review_eligibility(public.listings);
DROP VIEW public.duplicate_review_eligible_marketplace_listings;
NOTIFY pgrst, 'reload schema';
COMMIT;
```

If recovery requires restoring a physical backup, use the Owner-approved Supabase recovery procedure and understand its broader point-in-time effects; it is not equivalent to the narrow rollback above. Verify both domains, database object definitions, and recorded review/evidence counts afterward.


## Authorization 007 — Preserve production view security

The supplied current production definition identifies `security_invoker=true`, owner `postgres`, and service-role SELECT. Migration 149 now explicitly preserves `security_invoker=true` when replacing the monetary eligibility view. The sole substantive difference from the Authorization 006 candidate patch is this view option; eligibility predicates and application code are unchanged. Candidate patch SHA-256: `a391d2ed5cfe6226f833af9b570bd596b1fe57f58af0581e5b68839bf6760a62`. Migration SHA-256: `b9d9a0db8267edc17b5ff0414177ae46cc15fcc2b1de71f6bb1133081a4ad8bd`.

The corrected view statement was applied only to the existing isolated Docker rehearsal. The view retained its rehearsal owner `supabase_admin`, option `security_invoker=true` and unchanged ACL (owner privileges and service-role SELECT, no anon/authenticated SELECT). Actual service-role PostgREST queries and direct view reads succeeded: three structurally eligible and two monetarily eligible synthetic listings; the approved, held and price-only-ineligible cases retained their expected outcomes. Both computed relationships worked; anonymous and authenticated access to each was denied. No grants were added during this verification. Rehearsal ownership differs from production; production owner and ACL preservation must be confirmed after separately authorized execution. Independent source review of the corrected candidate and separate Owner deployment authorization remain pending.
