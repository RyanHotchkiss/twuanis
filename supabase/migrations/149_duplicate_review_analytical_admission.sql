BEGIN;
-- The structural admission boundary is independent of price-integrity evidence:
-- price-ineligible inventory may still be structurally counted, but an applicable
-- unresolved/rejected review case is never a population member.
CREATE VIEW public.duplicate_review_eligible_marketplace_listings AS
SELECT l.id FROM public.listings l
WHERE NOT EXISTS (
 SELECT 1 FROM twuanis_canonical_private.listing_duplicate_cases c
 WHERE c.listing_id=l.id
   AND COALESCE(c.status,'') NOT IN ('DIFFERENT_PROPERTIES','NO_MATCH_AFTER_REVISION')
)
AND NOT EXISTS (SELECT 1 FROM twuanis_canonical_private.owner_price_rejections r WHERE r.listing_id=l.id)
AND (
 twuanis_canonical_private.screen_listing_price_threshold(l.transaction_type,l.property_type,l.currency,
  CASE WHEN l.transaction_type='sale' THEN l.current_price WHEN l.transaction_type='rent' THEN l.monthly_price END)->>'status' NOT IN ('BELOW_MINIMUM','OWNER_REVIEW')
 OR EXISTS (SELECT 1 FROM twuanis_canonical_private.owner_price_approvals a
  WHERE a.listing_id=l.id AND a.transaction_type=l.transaction_type AND a.property_type=l.property_type
    AND a.currency=l.currency AND a.amount=CASE WHEN l.transaction_type='sale' THEN l.current_price WHEN l.transaction_type='rent' THEN l.monthly_price END)
);
REVOKE ALL ON public.duplicate_review_eligible_marketplace_listings FROM PUBLIC,anon,authenticated;
GRANT SELECT ON public.duplicate_review_eligible_marketplace_listings TO service_role;
CREATE FUNCTION public.marketplace_review_eligibility(p_listing public.listings)
RETURNS SETOF public.duplicate_review_eligible_marketplace_listings
LANGUAGE sql STABLE ROWS 1 SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT e.* FROM public.duplicate_review_eligible_marketplace_listings e WHERE e.id=p_listing.id
$$;
REVOKE ALL ON FUNCTION public.marketplace_review_eligibility(public.listings) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.marketplace_review_eligibility(public.listings) TO service_role;
-- Preserve the existing installed view's output shape, current evidence and
-- pending-evaluation rules. The extra intersection applies immediately to
-- existing rows; it does not revise listings or historical evidence.
CREATE OR REPLACE VIEW public.analytically_eligible_marketplace_listings
WITH (security_invoker=true) AS
 SELECT l.id FROM public.listings l
 JOIN twuanis_canonical_private.listing_price_integrity_current c
   ON c.listing_id=l.id AND c.canonical_revision=l.canonical_revision AND c.evaluator_version=4
 JOIN public.duplicate_review_eligible_marketplace_listings r ON r.id=l.id
 WHERE l.canonical_domain_version=1 AND l.listing_status='active'
   AND c.freshness_status='CURRENT' AND c.analytical_eligible IS TRUE
   AND NOT EXISTS (SELECT 1 FROM twuanis_canonical_private.price_integrity_pending p WHERE p.listing_id=l.id);
NOTIFY pgrst, 'reload schema';
COMMIT;
