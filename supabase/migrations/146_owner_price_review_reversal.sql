-- Draft: independent review and separate authorization required before production execution.
-- Suppression is an intentional, undelivered disposition, distinct from SENT
-- and NEEDS_RESOLUTION. Existing leased requests retain their lease so an
-- already-started provider delivery can still record its real outcome.
ALTER TABLE twuanis_canonical_private.owner_price_review_requests
 DROP CONSTRAINT owner_price_review_requests_state_check;
ALTER TABLE twuanis_canonical_private.owner_price_review_requests
 ADD CONSTRAINT owner_price_review_requests_state_check
 CHECK (state IN ('PENDING','RETRY','SENT','NEEDS_RESOLUTION','SUPPRESSED'));
DO $notification_finish$
DECLARE def text; old text := $old$state=CASE WHEN nullif(p_command->>'messageId','') IS NOT NULL THEN 'SENT' ELSE 'RETRY' END$old$;
 replacement text := $new$state=CASE WHEN nullif(p_command->>'messageId','') IS NOT NULL THEN 'SENT' WHEN state='SUPPRESSED' THEN 'SUPPRESSED' ELSE 'RETRY' END$new$;
BEGIN
 SELECT pg_get_functiondef('public.owner_price_review_notification_service(text,uuid,jsonb)'::regprocedure) INTO def;
 IF strpos(def,old)=0 OR strpos(substring(def FROM strpos(def,old)+length(old)),old)>0 THEN
  RAISE EXCEPTION 'Unexpected notification finish definition; suppression patch refused';
 END IF;
 EXECUTE replace(def,old,replacement);
END $notification_finish$;

CREATE TABLE twuanis_canonical_private.owner_price_review_reversals (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), listing_id uuid NOT NULL REFERENCES public.listings(id),
 original_decision text NOT NULL CHECK(original_decision IN ('APPROVE','REJECT')),
 original_decided_at timestamptz NOT NULL, original_actor uuid NOT NULL,
 transaction_type text, property_type text, currency text, amount numeric,
 current_transaction_type text, current_property_type text, current_currency text, current_amount numeric,
 reversed_at timestamptz NOT NULL DEFAULT clock_timestamp(), reversed_by uuid NOT NULL,
 canonical_revision bigint NOT NULL, resulting_disposition text NOT NULL,
 UNIQUE(listing_id,original_decision,original_decided_at)
);
ALTER TABLE twuanis_canonical_private.owner_price_review_reversals ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON twuanis_canonical_private.owner_price_review_reversals FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION public.read_owner_approved_price_reviews() RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $fn$
DECLARE items jsonb;
BEGIN
 IF public.is_current_user_owner() IS DISTINCT FROM true THEN RAISE EXCEPTION 'Owner authorization required' USING ERRCODE='42501'; END IF;
 SELECT coalesce(jsonb_agg(jsonb_build_object(
  'listing_id',l.id,'revision',l.canonical_revision,'title',l.title,'description',l.description,
  'transaction_type',l.transaction_type,'property_type',l.property_type,'province',l.province,'canton',l.canton,'district',l.district,
  'currency',a.currency,'amount',a.amount,'approved_transaction_type',a.transaction_type,'approved_property_type',a.property_type,
  'approved_at',a.approved_at,'publication_status',l.listing_status,'property_area',l.property_area,'construction_area',l.construction_area,
  'images',l.images,'source_name',l.source_name,'source_url',l.source_url,'advertiser_name',l.advertiser_name,'agency_name',l.agency_name,'listing_agent_name',l.listing_agent_name,
  'matches_current_price',a.transaction_type IS NOT DISTINCT FROM l.transaction_type AND a.property_type IS NOT DISTINCT FROM l.property_type AND a.currency IS NOT DISTINCT FROM l.currency AND a.amount IS NOT DISTINCT FROM CASE WHEN l.transaction_type='sale' THEN l.current_price ELSE l.monthly_price END,
  'source_price_evidence',(SELECT e.raw_input->'raw_price_evidence' FROM twuanis_canonical_private.csv_source_evidence e WHERE e.source_name=l.source_name AND e.source_listing_id=l.source_listing_id ORDER BY e.source_observed_at DESC LIMIT 1)
 ) ORDER BY a.approved_at DESC,l.id),'[]'::jsonb) INTO items FROM twuanis_canonical_private.owner_price_approvals a JOIN public.listings l ON l.id=a.listing_id;
 RETURN jsonb_build_object('items',items,'approvedCount',jsonb_array_length(items));
END $fn$;
REVOKE ALL ON FUNCTION public.read_owner_approved_price_reviews() FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.read_owner_approved_price_reviews() TO authenticated;

CREATE FUNCTION public.command_owner_reverse_price_review(p_listing uuid,p_revision bigint,p_decision text,p_decided_at timestamptz) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $fn$
DECLARE l public.listings%ROWTYPE; a twuanis_canonical_private.owner_price_approvals%ROWTYPE; r twuanis_canonical_private.owner_price_rejections%ROWTYPE;
 v_amount numeric; screen jsonb; matched boolean:=false; disposition text; lifecycle jsonb; original_actor uuid; original_time timestamptz;
 audit_transaction text; audit_type text; audit_currency text; audit_amount numeric;
BEGIN
 IF public.is_current_user_owner() IS DISTINCT FROM true THEN RAISE EXCEPTION 'Owner authorization required' USING ERRCODE='42501'; END IF;
 IF p_listing IS NULL OR p_revision IS NULL OR p_decision NOT IN ('APPROVE','REJECT') OR p_decision IS NULL OR p_decided_at IS NULL THEN RAISE EXCEPTION 'Listing, revision and decision identity required' USING ERRCODE='22023'; END IF;
 SELECT * INTO l FROM public.listings WHERE id=p_listing;
 IF NOT FOUND THEN RAISE EXCEPTION 'Listing unavailable' USING ERRCODE='P0002'; END IF;
 IF l.publisher_account_id IS NOT NULL THEN PERFORM twuanis_canonical_private.lock_publisher(l.publisher_account_id); ELSE PERFORM twuanis_canonical_private.lock_capacity_policy(false); END IF;
 SELECT * INTO l FROM public.listings WHERE id=p_listing FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Listing unavailable' USING ERRCODE='P0002'; END IF;
 IF l.canonical_revision IS DISTINCT FROM p_revision THEN RAISE EXCEPTION 'Listing changed; refresh review' USING ERRCODE='40001'; END IF;
 v_amount:=CASE WHEN l.transaction_type='sale' THEN l.current_price WHEN l.transaction_type='rent' THEN l.monthly_price END;
 screen:=twuanis_canonical_private.screen_listing_price_threshold(l.transaction_type,l.property_type,l.currency,v_amount);
 IF p_decision='APPROVE' THEN
  SELECT * INTO a FROM twuanis_canonical_private.owner_price_approvals WHERE listing_id=l.id FOR UPDATE;
  IF NOT FOUND OR a.approved_at IS DISTINCT FROM p_decided_at THEN RAISE EXCEPTION 'Approval changed; refresh review' USING ERRCODE='40001'; END IF;
  original_actor:=a.approved_by; original_time:=a.approved_at;
  audit_transaction:=a.transaction_type; audit_type:=a.property_type; audit_currency:=a.currency; audit_amount:=a.amount;
  matched:=a.transaction_type IS NOT DISTINCT FROM l.transaction_type AND a.property_type IS NOT DISTINCT FROM l.property_type AND a.currency IS NOT DISTINCT FROM l.currency AND a.amount IS NOT DISTINCT FROM v_amount;
  IF matched AND l.listing_status='active' AND screen->>'status' IN ('BELOW_MINIMUM','OWNER_REVIEW') THEN
   lifecycle:=twuanis_canonical_private.s3_command(l.id,l.canonical_revision,'trusted','admin:'||auth.uid()::text,gen_random_uuid(),'{"lifecycle":{"event":"unpublish","reason":"Owner price approval reversed"}}'::jsonb,NULL);
   IF NOT EXISTS(SELECT 1 FROM public.listings WHERE id=l.id AND listing_status='draft') THEN RAISE EXCEPTION 'Unable to withdraw approved listing' USING ERRCODE='23514'; END IF;
  END IF;
  DELETE FROM twuanis_canonical_private.owner_price_approvals WHERE listing_id=l.id AND approved_at=p_decided_at;
 ELSE
  SELECT * INTO r FROM twuanis_canonical_private.owner_price_rejections WHERE listing_id=l.id FOR UPDATE;
  IF NOT FOUND OR r.rejected_at IS DISTINCT FROM p_decided_at THEN RAISE EXCEPTION 'Rejection changed; refresh review' USING ERRCODE='40001'; END IF;
  original_actor:=r.rejected_by; original_time:=r.rejected_at;
  -- Rejection records do not retain the original price tuple; do not infer it.
  DELETE FROM twuanis_canonical_private.owner_price_rejections WHERE listing_id=l.id AND rejected_at=p_decided_at;
 END IF;
 -- Suppress only the decision's applicable price tuple. Rejections contain
 -- no original tuple, so their restriction applies to the locked current tuple.
 -- UPDATE takes request row locks: an in-flight claim either completes before
 -- this update or skips the locked request. Keep leases to reconcile finish.
 UPDATE twuanis_canonical_private.owner_price_review_requests q SET state='SUPPRESSED'
 WHERE q.listing_id=l.id AND q.state IN ('PENDING','RETRY')
  AND q.transaction_type=CASE WHEN p_decision='APPROVE' THEN audit_transaction ELSE l.transaction_type END
  AND q.property_type=CASE WHEN p_decision='APPROVE' THEN audit_type ELSE l.property_type END
  AND q.currency=CASE WHEN p_decision='APPROVE' THEN audit_currency ELSE l.currency END
  AND q.amount=CASE WHEN p_decision='APPROVE' THEN audit_amount ELSE v_amount END;
 IF EXISTS(SELECT 1 FROM twuanis_canonical_private.owner_price_approvals x WHERE x.listing_id=l.id AND x.transaction_type=l.transaction_type AND x.property_type=l.property_type AND x.currency=l.currency AND x.amount=v_amount) THEN
  disposition:='approval_still_applies';
 ELSIF screen->>'status' IN ('BELOW_MINIMUM','OWNER_REVIEW') THEN
  disposition:='pending_review';
 ELSE
  disposition:='no_review_required';
 END IF;
 IF disposition='pending_review' AND EXISTS(SELECT 1 FROM public.listings WHERE id=l.id AND listing_status='active') THEN RAISE EXCEPTION 'Active listing requires price review; reversal cannot safely leave it public' USING ERRCODE='23514'; END IF;
 INSERT INTO twuanis_canonical_private.owner_price_review_reversals(listing_id,original_decision,original_decided_at,original_actor,transaction_type,property_type,currency,amount,current_transaction_type,current_property_type,current_currency,current_amount,reversed_by,canonical_revision,resulting_disposition)
 VALUES(l.id,p_decision,original_time,original_actor,audit_transaction,audit_type,audit_currency,audit_amount,l.transaction_type,l.property_type,l.currency,v_amount,auth.uid(),p_revision,disposition);
 RETURN jsonb_build_object('ok',true,'listing_id',l.id,'disposition',disposition,'withdrawn',lifecycle IS NOT NULL,'approval_matched_current',matched);
END $fn$;
REVOKE ALL ON FUNCTION public.command_owner_reverse_price_review(uuid,bigint,text,timestamptz) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.command_owner_reverse_price_review(uuid,bigint,text,timestamptz) TO authenticated;
