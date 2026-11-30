-- DRAFT: independent review and separate Owner authorization required before installation or execution.
-- Narrowly change the single installed threshold authority; fail rather than replace an unexpected definition.
-- Require the installed reversal suppression behavior before changing the queue.
DO $reversal_prerequisite$
DECLARE constraint_definition text; notification_definition text;
BEGIN
 SELECT pg_get_constraintdef(c.oid) INTO constraint_definition FROM pg_constraint c WHERE c.conrelid='twuanis_canonical_private.owner_price_review_requests'::regclass AND c.conname='owner_price_review_requests_state_check';
 SELECT pg_get_functiondef('public.owner_price_review_notification_service(text,uuid,jsonb)'::regprocedure) INTO notification_definition;
 IF strpos(coalesce(constraint_definition,''),'SUPPRESSED')=0 OR strpos(coalesce(notification_definition,''),$expected$WHEN state='SUPPRESSED' THEN 'SUPPRESSED'$expected$)=0 THEN
  RAISE EXCEPTION 'Price review reversal notification suppression prerequisite missing';
 END IF;
END $reversal_prerequisite$;
DO $threshold$
DECLARE d text; old text := $old$v_max := CASE p_currency WHEN 'USD' THEN 2000 ELSE 1000000 END;$old$;
 new text := $new$v_max := CASE p_currency WHEN 'USD' THEN 5000 ELSE 2500000 END;$new$;
BEGIN
 SELECT pg_get_functiondef('twuanis_canonical_private.screen_listing_price_threshold(text,text,text,numeric)'::regprocedure) INTO d;
 IF strpos(d,old)=0 OR strpos(substring(d FROM strpos(d,old)+length(old)),old)>0 THEN RAISE EXCEPTION 'Unexpected threshold definition; reset migration refused'; END IF;
 EXECUTE replace(d,old,new);
END $threshold$;

CREATE TABLE twuanis_canonical_private.owner_price_reset_runs (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), singleton boolean NOT NULL DEFAULT true UNIQUE CHECK(singleton),
 started_by uuid NOT NULL, started_at timestamptz NOT NULL DEFAULT clock_timestamp(), completed_at timestamptz,
 status text NOT NULL DEFAULT 'running' CHECK(status IN ('running','complete'))
);
CREATE TABLE twuanis_canonical_private.owner_price_reset_items (
 run_id uuid NOT NULL REFERENCES twuanis_canonical_private.owner_price_reset_runs(id), listing_id uuid NOT NULL REFERENCES public.listings(id),
 status text NOT NULL CHECK(status IN ('complete','skipped','failed')), processed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 rejected_preserved boolean NOT NULL DEFAULT false, approval_before jsonb, threshold_status text, original_status text,
 was_active boolean NOT NULL DEFAULT false, withdrawn boolean NOT NULL DEFAULT false, invalidated_at timestamptz, rental_maximum_affected boolean NOT NULL DEFAULT false,
 error_code text, error_message text, PRIMARY KEY(run_id,listing_id)
);
ALTER TABLE twuanis_canonical_private.owner_price_reset_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE twuanis_canonical_private.owner_price_reset_items ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON twuanis_canonical_private.owner_price_reset_runs,twuanis_canonical_private.owner_price_reset_items FROM PUBLIC,anon,authenticated,service_role;

-- Reset-specific requests coexist with immutable historical queue rows. Normal
-- requests continue to deduplicate by exactly the original listing/price tuple.
ALTER TABLE twuanis_canonical_private.owner_price_review_requests ADD COLUMN reset_run_id uuid REFERENCES twuanis_canonical_private.owner_price_reset_runs(id);
ALTER TABLE twuanis_canonical_private.owner_price_review_requests DROP CONSTRAINT owner_price_review_requests_listing_id_transaction_type_pro_key;
CREATE UNIQUE INDEX owner_price_review_requests_normal_tuple_key ON twuanis_canonical_private.owner_price_review_requests(listing_id,transaction_type,property_type,currency,amount) WHERE reset_run_id IS NULL;
CREATE UNIQUE INDEX owner_price_review_requests_reset_listing_key ON twuanis_canonical_private.owner_price_review_requests(reset_run_id,listing_id) WHERE reset_run_id IS NOT NULL;
ALTER TABLE twuanis_canonical_private.owner_price_review_requests DROP CONSTRAINT owner_price_review_requests_origin_check;
ALTER TABLE twuanis_canonical_private.owner_price_review_requests ADD CONSTRAINT owner_price_review_requests_origin_check CHECK(origin IN ('INVENTORY','RUN','UNSCOPED','CUSTOMER','RESET'));

-- Keep the old deduplication semantics for every ordinary notification.
DO $normal_record$
DECLARE d text; old text := $old$ON CONFLICT(listing_id,transaction_type,property_type,currency,amount) DO NOTHING RETURNING id INTO v_id;$old$;
 new text := $new$ON CONFLICT DO NOTHING RETURNING id INTO v_id;$new$;
 old_select text := $old$WHERE listing_id=l.id AND transaction_type=l.transaction_type AND property_type=l.property_type AND currency=l.currency AND amount=v_amount;$old$;
 new_select text := $new$WHERE listing_id=l.id AND transaction_type=l.transaction_type AND property_type=l.property_type AND currency=l.currency AND amount=v_amount AND reset_run_id IS NULL;$new$;
BEGIN
 SELECT pg_get_functiondef('twuanis_canonical_private.record_owner_price_review(uuid,text,text)'::regprocedure) INTO d;
 IF strpos(d,old)=0 OR strpos(d,old_select)=0 THEN RAISE EXCEPTION 'Unexpected notification recorder definition'; END IF;
 EXECUTE replace(replace(d,old,new),old_select,new_select);
END $normal_record$;
-- Reset notifications cannot be claimed before the full inventory is complete.
DO $notification$
DECLARE d text; old text := $old$WHERE r.state IN ('PENDING','RETRY') AND r.next_at<=$old$;
 old_group text := $old$AND r.transaction_type=l.transaction_type AND r.property_type=l.property_type AND r.currency=l.currency$old$;
 group_gate text := $new$AND (r.reset_run_id IS NULL OR EXISTS(SELECT 1 FROM twuanis_canonical_private.owner_price_reset_runs pr WHERE pr.id=r.reset_run_id AND pr.status='complete')) AND r.transaction_type=l.transaction_type AND r.property_type=l.property_type AND r.currency=l.currency$new$;
 new text := $new$WHERE (r.reset_run_id IS NULL OR EXISTS(SELECT 1 FROM twuanis_canonical_private.owner_price_reset_runs pr WHERE pr.id=r.reset_run_id AND pr.status='complete')) AND r.state IN ('PENDING','RETRY') AND r.next_at<=$new$;
BEGIN
 SELECT pg_get_functiondef('public.owner_price_review_notification_service(text,uuid,jsonb)'::regprocedure) INTO d;
 IF strpos(d,old)=0 OR strpos(substring(d FROM strpos(d,old)+length(old)),old)>0 THEN RAISE EXCEPTION 'Unexpected notification claim definition'; END IF;
 IF strpos(d,old_group)=0 THEN RAISE EXCEPTION 'Unexpected notification group definition'; END IF;
 EXECUTE replace(replace(d,old,new),old_group,group_gate);
END $notification$;

CREATE FUNCTION public.preview_owner_price_review_reset() RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $fn$
DECLARE result jsonb;
BEGIN
 IF public.is_current_user_owner() IS DISTINCT FROM true THEN RAISE EXCEPTION 'Owner authorization required' USING ERRCODE='42501'; END IF;
 WITH x AS (SELECT l.*, EXISTS(SELECT 1 FROM twuanis_canonical_private.owner_price_rejections r WHERE r.listing_id=l.id) rejected,
 EXISTS(SELECT 1 FROM twuanis_canonical_private.owner_price_approvals a WHERE a.listing_id=l.id) approved,
 twuanis_canonical_private.screen_listing_price_threshold(l.transaction_type,l.property_type,l.currency,CASE WHEN l.transaction_type='sale' THEN l.current_price ELSE l.monthly_price END)->>'status' screen
 FROM public.listings l)
 SELECT jsonb_build_object('examined',count(*),'rejected_preserved',count(*) FILTER(WHERE rejected),'approvals_to_revoke',count(*) FILTER(WHERE approved),
 'total',count(*),'remaining',count(*),'within_threshold',count(*) FILTER(WHERE NOT rejected AND listing_status IN ('active','draft') AND screen='PASS'),'requires_review',count(*) FILTER(WHERE NOT rejected AND listing_status IN ('active','draft') AND screen IN ('BELOW_MINIMUM','OWNER_REVIEW')),
 'active_to_withdraw',count(*) FILTER(WHERE NOT rejected AND listing_status='active' AND screen IN ('BELOW_MINIMUM','OWNER_REVIEW')),
 'increased_rent_maximum',count(*) FILTER(WHERE NOT rejected AND transaction_type='rent' AND property_type<>'Commercial Property' AND ((currency='USD' AND monthly_price>2000 AND monthly_price<=5000) OR (currency='CRC' AND monthly_price>1000000 AND monthly_price<=2500000))),
 'unpublished_unchanged',count(*) FILTER(WHERE NOT rejected AND listing_status<>'active'), 'unfinished_drafts_skipped',count(*) FILTER(WHERE NOT rejected AND listing_status='draft' AND screen='INVALID_INPUT'), 'archived_preserved',count(*) FILTER(WHERE listing_status='archived'), 'deleted_preserved',count(*) FILTER(WHERE listing_status='deleted'), 'invalid_active',count(*) FILTER(WHERE NOT rejected AND listing_status='active' AND screen='INVALID_INPUT')) INTO result FROM x;
 RETURN result;
END $fn$;
REVOKE ALL ON FUNCTION public.preview_owner_price_review_reset() FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.preview_owner_price_review_reset() TO authenticated;

CREATE FUNCTION public.process_owner_price_review_reset(p_limit integer DEFAULT 50) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $fn$
DECLARE run twuanis_canonical_private.owner_price_reset_runs%ROWTYPE; l public.listings%ROWTYPE; candidate record; approval jsonb; rejected boolean; screen text; v_amount numeric; withdrawn boolean; affected boolean; remaining bigint; failed bigint; withdrawn_ids uuid[]:=ARRAY[]::uuid[]; disposition text;
BEGIN
 IF public.is_current_user_owner() IS DISTINCT FROM true THEN RAISE EXCEPTION 'Owner authorization required' USING ERRCODE='42501'; END IF;
 IF p_limit IS NULL OR p_limit<1 OR p_limit>200 THEN RAISE EXCEPTION 'Batch size must be between 1 and 200' USING ERRCODE='22023'; END IF;
 INSERT INTO twuanis_canonical_private.owner_price_reset_runs(singleton,started_by) VALUES(true,auth.uid()) ON CONFLICT(singleton) DO NOTHING;
 SELECT * INTO STRICT run FROM twuanis_canonical_private.owner_price_reset_runs WHERE singleton FOR UPDATE;
 IF run.status <> 'complete' THEN
 FOR candidate IN SELECT p.id FROM public.listings p LEFT JOIN twuanis_canonical_private.owner_price_reset_items i ON i.run_id=run.id AND i.listing_id=p.id WHERE i.status IS NULL OR i.status='failed' ORDER BY CASE WHEN i.status='failed' THEN 1 ELSE 0 END,p.id LIMIT p_limit LOOP
  BEGIN
   SELECT * INTO l FROM public.listings WHERE id=candidate.id;
   IF l.publisher_account_id IS NOT NULL THEN PERFORM twuanis_canonical_private.lock_publisher(l.publisher_account_id); ELSE PERFORM twuanis_canonical_private.lock_capacity_policy(false); END IF;
   SELECT * INTO STRICT l FROM public.listings WHERE id=candidate.id FOR UPDATE;
   SELECT to_jsonb(a) INTO approval FROM twuanis_canonical_private.owner_price_approvals a WHERE a.listing_id=l.id FOR UPDATE;
   SELECT EXISTS(SELECT 1 FROM twuanis_canonical_private.owner_price_rejections r WHERE r.listing_id=l.id) INTO rejected;
   v_amount:=CASE WHEN l.transaction_type='sale' THEN l.current_price WHEN l.transaction_type='rent' THEN l.monthly_price END;
   screen:=twuanis_canonical_private.screen_listing_price_threshold(l.transaction_type,l.property_type,l.currency,v_amount)->>'status';
   IF NOT rejected AND l.listing_status='active' AND screen='INVALID_INPUT' THEN RAISE EXCEPTION 'Invalid active price identity; cannot screen listing' USING ERRCODE='22023'; END IF;
   disposition:=CASE WHEN l.listing_status IN ('archived','deleted') OR (NOT rejected AND l.listing_status='draft' AND screen='INVALID_INPUT') THEN 'skipped' ELSE 'complete' END;
   affected:=coalesce(NOT rejected AND l.transaction_type='rent' AND l.property_type<>'Commercial Property' AND ((l.currency='USD' AND l.monthly_price>2000 AND l.monthly_price<=5000) OR (l.currency='CRC' AND l.monthly_price>1000000 AND l.monthly_price<=2500000)),false);
   withdrawn:=false;
   IF NOT rejected AND screen IN ('BELOW_MINIMUM','OWNER_REVIEW') AND l.listing_status='active' THEN
    PERFORM twuanis_canonical_private.s3_command(l.id,l.canonical_revision,'trusted','admin:'||auth.uid()::text,gen_random_uuid(),'{"lifecycle":{"event":"unpublish","reason":"Owner price threshold reset"}}'::jsonb,NULL);
    IF NOT EXISTS(SELECT 1 FROM public.listings WHERE id=l.id AND listing_status='draft') THEN RAISE EXCEPTION 'Canonical withdrawal did not produce draft' USING ERRCODE='23514'; END IF;
    withdrawn:=true;
   END IF;
   -- Revocation must not release an old undelivered request, including prices
   -- that no longer require review. Preserve its lease for real finish results.
   IF NOT rejected THEN
    UPDATE twuanis_canonical_private.owner_price_review_requests q SET state='SUPPRESSED'
    WHERE q.listing_id=l.id AND q.reset_run_id IS NULL AND q.state IN ('PENDING','RETRY')
     AND q.transaction_type=l.transaction_type AND q.property_type=l.property_type AND q.currency=l.currency AND q.amount=v_amount;
   END IF;
   DELETE FROM twuanis_canonical_private.owner_price_approvals WHERE listing_id=l.id;
   IF NOT rejected AND l.listing_status IN ('active','draft') AND screen IN ('BELOW_MINIMUM','OWNER_REVIEW') THEN
    INSERT INTO twuanis_canonical_private.owner_price_review_requests(listing_id,transaction_type,property_type,currency,amount,origin,group_key,reset_run_id)
    VALUES(l.id,l.transaction_type,l.property_type,l.currency,v_amount,'RESET','inventory:reset:'||run.id::text,run.id) ON CONFLICT DO NOTHING;
   END IF;
   INSERT INTO twuanis_canonical_private.owner_price_reset_items(run_id,listing_id,status,rejected_preserved,approval_before,threshold_status,original_status,was_active,withdrawn,rental_maximum_affected)
   VALUES(run.id,l.id,disposition,rejected,approval,screen,l.listing_status,l.listing_status='active',withdrawn,affected)
   ON CONFLICT(run_id,listing_id) DO UPDATE SET status=excluded.status,processed_at=clock_timestamp(),rejected_preserved=excluded.rejected_preserved,approval_before=excluded.approval_before,threshold_status=excluded.threshold_status,original_status=excluded.original_status,was_active=excluded.was_active,withdrawn=excluded.withdrawn,rental_maximum_affected=excluded.rental_maximum_affected,error_code=NULL,error_message=NULL;
   IF withdrawn THEN withdrawn_ids:=array_append(withdrawn_ids,l.id); END IF;
  EXCEPTION WHEN OTHERS THEN
   INSERT INTO twuanis_canonical_private.owner_price_reset_items(run_id,listing_id,status,error_code,error_message) VALUES(run.id,candidate.id,'failed',SQLSTATE,SQLERRM)
   ON CONFLICT(run_id,listing_id) DO UPDATE SET status='failed',processed_at=clock_timestamp(),error_code=excluded.error_code,error_message=excluded.error_message;
  END;
 END LOOP;
 SELECT count(*) INTO remaining FROM public.listings p WHERE NOT EXISTS(SELECT 1 FROM twuanis_canonical_private.owner_price_reset_items i WHERE i.run_id=run.id AND i.listing_id=p.id AND i.status IN ('complete','skipped'));
 SELECT count(*) INTO failed FROM twuanis_canonical_private.owner_price_reset_items WHERE run_id=run.id AND status='failed';
 IF remaining=0 THEN UPDATE twuanis_canonical_private.owner_price_reset_runs SET status='complete',completed_at=clock_timestamp() WHERE id=run.id; END IF;
 ELSE
 remaining:=0; failed:=0;
 END IF;
 RETURN jsonb_build_object('run_id',run.id,'status',CASE WHEN remaining=0 THEN 'complete' ELSE 'running' END,'remaining',remaining,'failed',failed,
 'approvals_to_revoke',((SELECT count(*) FROM twuanis_canonical_private.owner_price_reset_items i WHERE i.run_id=run.id AND i.status IN ('complete','skipped') AND i.approval_before IS NOT NULL)+(SELECT count(*) FROM twuanis_canonical_private.owner_price_approvals a WHERE NOT EXISTS(SELECT 1 FROM twuanis_canonical_private.owner_price_reset_items i WHERE i.run_id=run.id AND i.listing_id=a.listing_id AND i.status IN ('complete','skipped')))), 'total',CASE WHEN run.status='complete' THEN (SELECT count(*) FROM twuanis_canonical_private.owner_price_reset_items i WHERE i.run_id=run.id) ELSE (SELECT count(*) FROM public.listings) END, 'examined',(SELECT count(*) FROM twuanis_canonical_private.owner_price_reset_items WHERE run_id=run.id), 'processed',(SELECT count(*) FROM twuanis_canonical_private.owner_price_reset_items WHERE run_id=run.id AND status='complete'), 'skipped',(SELECT count(*) FROM twuanis_canonical_private.owner_price_reset_items WHERE run_id=run.id AND status='skipped'), 'unfinished_drafts_skipped',(SELECT count(*) FROM twuanis_canonical_private.owner_price_reset_items i WHERE i.run_id=run.id AND i.status='skipped' AND i.original_status='draft' AND i.threshold_status='INVALID_INPUT' AND NOT i.rejected_preserved), 'archived_preserved',(SELECT count(*) FROM twuanis_canonical_private.owner_price_reset_items i WHERE i.run_id=run.id AND i.status='skipped' AND i.original_status='archived'), 'deleted_preserved',(SELECT count(*) FROM twuanis_canonical_private.owner_price_reset_items i WHERE i.run_id=run.id AND i.status='skipped' AND i.original_status='deleted'), 'outstanding_invalidations',(SELECT count(*) FROM twuanis_canonical_private.owner_price_reset_items i WHERE i.run_id=run.id AND i.withdrawn AND i.invalidated_at IS NULL), 'already_complete',run.status='complete',
 'withdrawn',(SELECT count(*) FROM twuanis_canonical_private.owner_price_reset_items i WHERE i.run_id=run.id AND i.status='complete' AND i.withdrawn),
 'withdrawn_ids',(SELECT coalesce(jsonb_agg(i.listing_id),'[]'::jsonb) FROM (SELECT z.listing_id FROM twuanis_canonical_private.owner_price_reset_items z WHERE z.run_id=run.id AND z.withdrawn AND z.invalidated_at IS NULL ORDER BY z.listing_id LIMIT 200) i),
 'rejected_preserved',(SELECT count(*) FROM twuanis_canonical_private.owner_price_reset_items i WHERE i.run_id=run.id AND i.status IN ('complete','skipped') AND i.rejected_preserved),
 'approvals_revoked',(SELECT count(*) FROM twuanis_canonical_private.owner_price_reset_items i WHERE i.run_id=run.id AND i.status IN ('complete','skipped') AND i.approval_before IS NOT NULL),
 'within_threshold',(SELECT count(*) FROM twuanis_canonical_private.owner_price_reset_items i WHERE i.run_id=run.id AND i.status='complete' AND NOT i.rejected_preserved AND i.threshold_status='PASS'),
 'requires_review',(SELECT count(*) FROM twuanis_canonical_private.owner_price_reset_items i WHERE i.run_id=run.id AND i.status='complete' AND NOT i.rejected_preserved AND i.threshold_status IN ('BELOW_MINIMUM','OWNER_REVIEW')),
 'active_to_withdraw',(SELECT count(*) FROM twuanis_canonical_private.owner_price_reset_items i WHERE i.run_id=run.id AND i.was_active AND i.threshold_status IN ('BELOW_MINIMUM','OWNER_REVIEW') AND NOT i.rejected_preserved), 'increased_rent_maximum',(SELECT count(*) FROM twuanis_canonical_private.owner_price_reset_items i WHERE i.run_id=run.id AND i.status='complete' AND i.rental_maximum_affected),
 'unpublished_unchanged',(SELECT count(*) FROM twuanis_canonical_private.owner_price_reset_items i WHERE i.run_id=run.id AND i.status IN ('complete','skipped') AND NOT i.rejected_preserved AND NOT i.was_active),
 'failures',(SELECT coalesce(jsonb_agg(jsonb_build_object('listing_id',listing_id,'code',error_code,'message',error_message)),'[]'::jsonb) FROM twuanis_canonical_private.owner_price_reset_items WHERE run_id=run.id AND status='failed'));
END $fn$;
REVOKE ALL ON FUNCTION public.process_owner_price_review_reset(integer) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.process_owner_price_review_reset(integer) TO authenticated;

-- Acknowledgement applies only after the application attempted targeted invalidation.
CREATE FUNCTION public.ack_owner_price_reset_invalidation(p_run uuid,p_listing uuid) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $fn$
BEGIN
 IF public.is_current_user_owner() IS DISTINCT FROM true THEN RAISE EXCEPTION 'Owner authorization required' USING ERRCODE='42501'; END IF;
 UPDATE twuanis_canonical_private.owner_price_reset_items SET invalidated_at=clock_timestamp() WHERE run_id=p_run AND listing_id=p_listing AND withdrawn AND invalidated_at IS NULL;
END $fn$;
REVOKE ALL ON FUNCTION public.ack_owner_price_reset_invalidation(uuid,uuid) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.ack_owner_price_reset_invalidation(uuid,uuid) TO authenticated;
