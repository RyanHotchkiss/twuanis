-- INCOMPLETE DRAFT: do not apply or deploy. The incoming-listing review and
-- notification integrations and production compatibility checks are unfinished.
CREATE TABLE IF NOT EXISTS twuanis_canonical_private.owner_price_approvals (
 listing_id uuid PRIMARY KEY REFERENCES public.listings(id) ON DELETE CASCADE,
 transaction_type text NOT NULL, property_type text NOT NULL,
 currency text NOT NULL, amount numeric NOT NULL,
 approved_by uuid NOT NULL, approved_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
ALTER TABLE twuanis_canonical_private.owner_price_approvals ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON twuanis_canonical_private.owner_price_approvals FROM PUBLIC, anon, authenticated;

-- Owner rejections retain the listing and remain in force across source updates.
CREATE TABLE IF NOT EXISTS twuanis_canonical_private.owner_price_rejections (
 listing_id uuid PRIMARY KEY REFERENCES public.listings(id) ON DELETE RESTRICT,
 rejected_by uuid NOT NULL, rejected_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
ALTER TABLE twuanis_canonical_private.owner_price_rejections ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON twuanis_canonical_private.owner_price_rejections FROM PUBLIC,anon,authenticated,service_role;

-- Delivery state belongs to the price-review record and uses the existing email worker.
CREATE TABLE IF NOT EXISTS twuanis_canonical_private.owner_price_review_requests (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 listing_id uuid NOT NULL REFERENCES public.listings(id) ON DELETE CASCADE,
 transaction_type text NOT NULL,property_type text NOT NULL,currency text NOT NULL,amount numeric NOT NULL,
 origin text NOT NULL CHECK(origin IN ('INVENTORY','RUN','UNSCOPED','CUSTOMER')),
 group_key text NOT NULL,run_id uuid,source_name text,
 state text NOT NULL DEFAULT 'PENDING' CHECK(state IN ('PENDING','RETRY','SENT','NEEDS_RESOLUTION')),
 lease uuid,lease_until timestamptz,attempts integer NOT NULL DEFAULT 0,next_at timestamptz NOT NULL DEFAULT clock_timestamp(),provider_id text,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 UNIQUE(listing_id,transaction_type,property_type,currency,amount)
);
ALTER TABLE twuanis_canonical_private.owner_price_review_requests ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON twuanis_canonical_private.owner_price_review_requests FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION twuanis_canonical_private.record_owner_price_review(p_listing uuid,p_origin text,p_group text DEFAULT NULL)
RETURNS uuid LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $fn$
DECLARE l public.listings%ROWTYPE;v_amount numeric;v_id uuid;
BEGIN
 SELECT * INTO STRICT l FROM public.listings WHERE id=p_listing;
 v_amount:=CASE WHEN l.transaction_type='sale' THEN l.current_price ELSE l.monthly_price END;
 IF p_origin NOT IN ('INVENTORY','UNSCOPED','CUSTOMER') OR twuanis_canonical_private.screen_listing_price_threshold(l.transaction_type,l.property_type,l.currency,v_amount)->>'status' NOT IN ('BELOW_MINIMUM','OWNER_REVIEW') THEN RAISE EXCEPTION 'price review request invalid' USING ERRCODE='23514';END IF;
 INSERT INTO twuanis_canonical_private.owner_price_review_requests(listing_id,transaction_type,property_type,currency,amount,origin,group_key)
 VALUES(l.id,l.transaction_type,l.property_type,l.currency,v_amount,p_origin,coalesce(p_group,p_origin||':'||gen_random_uuid()::text))
 ON CONFLICT(listing_id,transaction_type,property_type,currency,amount) DO NOTHING RETURNING id INTO v_id;
 IF v_id IS NULL THEN SELECT id INTO v_id FROM twuanis_canonical_private.owner_price_review_requests WHERE listing_id=l.id AND transaction_type=l.transaction_type AND property_type=l.property_type AND currency=l.currency AND amount=v_amount;END IF;
 RETURN v_id;
END $fn$;
REVOKE ALL ON FUNCTION twuanis_canonical_private.record_owner_price_review(uuid,text,text) FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION public.read_owner_price_reviews()
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $fn$
DECLARE items jsonb; total bigint;
BEGIN
 IF public.is_current_user_owner() IS DISTINCT FROM true THEN RAISE EXCEPTION 'Owner authorization required' USING ERRCODE='42501'; END IF;
 SELECT count(*),coalesce(jsonb_agg(jsonb_build_object(
 'listing_id',l.id,'revision',l.canonical_revision,'title',l.title,'description',l.description,
 'transaction_type',l.transaction_type,'property_type',l.property_type,'province',l.province,
 'canton',l.canton,'district',l.district,'currency',l.currency,
 'amount',CASE WHEN l.transaction_type='sale' THEN l.current_price ELSE l.monthly_price END,
 'review_reason',CASE WHEN x.screen->>'status'='BELOW_MINIMUM' THEN 'BELOW_MINIMUM' ELSE 'ABOVE_MAXIMUM' END,'threshold',CASE WHEN x.screen->>'status'='BELOW_MINIMUM' THEN (x.screen->>'minimum')::numeric ELSE (x.screen->>'maximum')::numeric END,'property_area',l.property_area,
 'construction_area',l.construction_area,'images',l.images,'source_name',l.source_name,
 'source_url',l.source_url,'source_price_evidence',(SELECT e.raw_input->'raw_price_evidence' FROM twuanis_canonical_private.csv_source_evidence e WHERE e.source_name=l.source_name AND e.source_listing_id=l.source_listing_id ORDER BY e.source_observed_at DESC LIMIT 1)) ORDER BY l.id),'[]'::jsonb)
 INTO total,items FROM public.listings l
 CROSS JOIN LATERAL (SELECT twuanis_canonical_private.screen_listing_price_threshold(l.transaction_type,l.property_type,l.currency,CASE WHEN l.transaction_type='sale' THEN l.current_price ELSE l.monthly_price END) screen) x
 WHERE l.listing_status IN ('active','draft') AND x.screen->>'status' IN ('BELOW_MINIMUM','OWNER_REVIEW')
 AND NOT EXISTS (SELECT 1 FROM twuanis_canonical_private.owner_price_rejections r WHERE r.listing_id=l.id)
 AND NOT EXISTS (SELECT 1 FROM twuanis_canonical_private.owner_price_approvals a
 WHERE a.listing_id=l.id AND a.transaction_type=l.transaction_type AND a.property_type=l.property_type
 AND a.currency=l.currency AND a.amount=CASE WHEN l.transaction_type='sale' THEN l.current_price ELSE l.monthly_price END);
 RETURN jsonb_build_object('pendingCount',total,'items',items);
END $fn$;

CREATE OR REPLACE FUNCTION public.read_owner_rejected_price_reviews()
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $fn$
DECLARE items jsonb;
BEGIN
 IF public.is_current_user_owner() IS DISTINCT FROM true THEN RAISE EXCEPTION 'Owner authorization required' USING ERRCODE='42501'; END IF;
 SELECT coalesce(jsonb_agg(jsonb_build_object('listing_id',l.id,'revision',l.canonical_revision,'title',l.title,'transaction_type',l.transaction_type,'property_type',l.property_type,'currency',l.currency,'amount',CASE WHEN l.transaction_type='sale' THEN l.current_price ELSE l.monthly_price END,'source_url',l.source_url,'rejected_at',r.rejected_at) ORDER BY r.rejected_at DESC),'[]'::jsonb) INTO items
 FROM twuanis_canonical_private.owner_price_rejections r JOIN public.listings l ON l.id=r.listing_id;
 RETURN jsonb_build_object('items',items,'rejectedCount',jsonb_array_length(items));
END $fn$;
REVOKE ALL ON FUNCTION public.read_owner_rejected_price_reviews() FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.read_owner_rejected_price_reviews() TO authenticated;

CREATE OR REPLACE FUNCTION public.command_owner_price_review(p_listing uuid,p_revision bigint,p_decision text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $fn$
DECLARE l public.listings%ROWTYPE; v_amount numeric; v_screen jsonb; v_publication jsonb; v_duration bigint;
BEGIN
 IF public.is_current_user_owner() IS DISTINCT FROM true THEN RAISE EXCEPTION 'Owner authorization required' USING ERRCODE='42501'; END IF;
 IF p_decision NOT IN ('APPROVE','REJECT') OR p_decision IS NULL THEN RAISE EXCEPTION 'Invalid decision' USING ERRCODE='22023'; END IF;
 SELECT * INTO l FROM public.listings WHERE id=p_listing;
 IF NOT FOUND THEN RAISE EXCEPTION 'Listing unavailable' USING ERRCODE='P0002'; END IF;
 IF l.publisher_account_id IS NOT NULL THEN PERFORM twuanis_canonical_private.lock_publisher(l.publisher_account_id); ELSE PERFORM twuanis_canonical_private.lock_capacity_policy(false); END IF;
 SELECT * INTO l FROM public.listings WHERE id=p_listing FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Listing unavailable' USING ERRCODE='P0002'; END IF;
 IF l.canonical_revision IS DISTINCT FROM p_revision THEN RAISE EXCEPTION 'Listing changed; refresh review' USING ERRCODE='40001'; END IF;
 IF EXISTS(SELECT 1 FROM twuanis_canonical_private.owner_price_rejections r WHERE r.listing_id=l.id) THEN RETURN jsonb_build_object('ok',p_decision='REJECT','decision','REJECT','listing_id',l.id,'already_rejected',true); END IF;
 v_amount:=CASE WHEN l.transaction_type='sale' THEN l.current_price ELSE l.monthly_price END;
 v_screen:=twuanis_canonical_private.screen_listing_price_threshold(l.transaction_type,l.property_type,l.currency,v_amount);
 IF v_screen->>'status' NOT IN ('BELOW_MINIMUM','OWNER_REVIEW') THEN RAISE EXCEPTION 'Listing does not require price review' USING ERRCODE='23514'; END IF;
 IF EXISTS(SELECT 1 FROM twuanis_canonical_private.owner_price_approvals a WHERE a.listing_id=l.id AND a.transaction_type=l.transaction_type AND a.property_type=l.property_type AND a.currency=l.currency AND a.amount=v_amount) THEN RAISE EXCEPTION 'Price review already approved' USING ERRCODE='23514'; END IF;
 IF p_decision='APPROVE' THEN
  INSERT INTO twuanis_canonical_private.owner_price_approvals(listing_id,transaction_type,property_type,currency,amount,approved_by)
  VALUES(l.id,l.transaction_type,l.property_type,l.currency,v_amount,auth.uid())
  ON CONFLICT(listing_id) DO UPDATE SET transaction_type=excluded.transaction_type,property_type=excluded.property_type,currency=excluded.currency,amount=excluded.amount,approved_by=excluded.approved_by,approved_at=clock_timestamp();
  IF l.listing_status='draft' THEN
   IF l.published_at IS NOT NULL AND l.publication_expires_at IS NOT NULL AND l.publication_expires_at<=clock_timestamp() THEN
    v_publication:=jsonb_build_object('outcome','not_attempted','reason','previous publication expired');
   ELSE
    v_duration:=CASE WHEN l.publication_expires_at>clock_timestamp() THEN greatest(1,floor(extract(epoch FROM l.publication_expires_at-clock_timestamp()))::bigint) WHEN l.owner_id IS NULL THEN 7776000 ELSE 2592000 END;
    BEGIN
     v_publication:=twuanis_canonical_private.s3_command(l.id,l.canonical_revision,'trusted','admin:'||auth.uid()::text,gen_random_uuid(),jsonb_build_object('lifecycle',jsonb_build_object('event','publish','duration_seconds',v_duration::text,'reason','Owner price approved')),NULL);
    EXCEPTION WHEN OTHERS THEN
     v_publication:=jsonb_build_object('outcome','failed','code',SQLSTATE,'error',SQLERRM);
    END;
   END IF;
  ELSE v_publication:=jsonb_build_object('outcome','not_attempted','reason','listing is not a draft'); END IF;
  v_publication:=v_publication||jsonb_build_object('published',EXISTS(SELECT 1 FROM public.listings WHERE id=l.id AND listing_status='active'));
  RETURN jsonb_build_object('ok',true,'decision','APPROVE','publication',v_publication);
 END IF;
 -- Keep the original listing and evidence; only an Owner can register this hold.
 IF l.listing_status='active' THEN
  v_publication:=twuanis_canonical_private.s3_command(l.id,l.canonical_revision,'trusted','admin:'||auth.uid()::text,gen_random_uuid(),'{"lifecycle":{"event":"unpublish","reason":"Owner price review rejected"}}'::jsonb,NULL);
  IF NOT EXISTS(SELECT 1 FROM public.listings WHERE id=l.id AND listing_status='draft') THEN RAISE EXCEPTION 'Unable to withhold rejected listing' USING ERRCODE='23514'; END IF;
 END IF;
 INSERT INTO twuanis_canonical_private.owner_price_rejections(listing_id,rejected_by) VALUES(l.id,auth.uid());
 RETURN jsonb_build_object('ok',true,'decision','REJECT','listing_id',l.id);
END $fn$;
REVOKE ALL ON FUNCTION public.read_owner_price_reviews() FROM PUBLIC,anon;
REVOKE ALL ON FUNCTION public.command_owner_price_review(uuid,bigint,text) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.read_owner_price_reviews() TO authenticated;
GRANT EXECUTE ON FUNCTION public.command_owner_price_review(uuid,bigint,text) TO authenticated;

-- Prepared for separate Owner-authorized activation; installation does not run it.
CREATE OR REPLACE FUNCTION public.command_owner_apply_price_review_inventory()
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $fn$
DECLARE l public.listings%ROWTYPE; v_screen jsonb; v_result jsonb;
 withheld_count integer:=0; failures jsonb:='[]'::jsonb;
BEGIN
 IF public.is_current_user_owner() IS DISTINCT FROM true THEN RAISE EXCEPTION 'Owner authorization required' USING ERRCODE='42501'; END IF;
 FOR l IN SELECT * FROM public.listings WHERE listing_status='active' ORDER BY id LOOP
  v_screen:=twuanis_canonical_private.screen_listing_price_threshold(l.transaction_type,l.property_type,l.currency,CASE WHEN l.transaction_type='sale' THEN l.current_price ELSE l.monthly_price END);
  IF v_screen->>'status' IN ('BELOW_MINIMUM','OWNER_REVIEW') AND NOT EXISTS(SELECT 1 FROM twuanis_canonical_private.owner_price_approvals a WHERE a.listing_id=l.id AND a.transaction_type=l.transaction_type AND a.property_type=l.property_type AND a.currency=l.currency AND a.amount=CASE WHEN l.transaction_type='sale' THEN l.current_price ELSE l.monthly_price END) THEN
   BEGIN
    v_result:=twuanis_canonical_private.s3_command(l.id,l.canonical_revision,'trusted','admin:'||auth.uid()::text,gen_random_uuid(),'{"lifecycle":{"event":"unpublish","reason":"Owner price review required"}}'::jsonb,NULL);
    IF EXISTS(SELECT 1 FROM public.listings WHERE id=l.id AND listing_status='draft') THEN PERFORM twuanis_canonical_private.record_owner_price_review(l.id,'INVENTORY','inventory:initial');withheld_count:=withheld_count+1;
    ELSE failures:=failures||jsonb_build_array(jsonb_build_object('listing_id',l.id,'error','Unpublish did not yield draft status','result',v_result));END IF;
   EXCEPTION WHEN OTHERS THEN
    failures:=failures||jsonb_build_array(jsonb_build_object('listing_id',l.id,'code',SQLSTATE,'error',SQLERRM));
   END;
  END IF;
 END LOOP;
 RETURN jsonb_build_object('automatic_deletions',0,'withheld',withheld_count,'failures',failures);
END $fn$;
REVOKE ALL ON FUNCTION public.command_owner_apply_price_review_inventory() FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.command_owner_apply_price_review_inventory() TO authenticated;

-- Publication safety gate. It never alters a price or grants approval.
CREATE OR REPLACE FUNCTION twuanis_canonical_private.enforce_active_price_threshold()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $fn$
DECLARE v_amount numeric; v_screen jsonb;
BEGIN
 IF NEW.listing_status IS DISTINCT FROM 'active' THEN RETURN NEW; END IF;
 IF EXISTS(SELECT 1 FROM twuanis_canonical_private.owner_price_rejections r WHERE r.listing_id=NEW.id) THEN RAISE EXCEPTION 'Owner price review rejected' USING ERRCODE='23514'; END IF;
 v_amount:=CASE WHEN NEW.transaction_type='sale' THEN NEW.current_price WHEN NEW.transaction_type='rent' THEN NEW.monthly_price END;
 v_screen:=twuanis_canonical_private.screen_listing_price_threshold(NEW.transaction_type,NEW.property_type,NEW.currency,v_amount);
 IF v_screen->>'status' IN ('BELOW_MINIMUM','OWNER_REVIEW') AND NOT EXISTS(SELECT 1 FROM twuanis_canonical_private.owner_price_approvals a WHERE a.listing_id=NEW.id AND a.transaction_type=NEW.transaction_type AND a.property_type=NEW.property_type AND a.currency=NEW.currency AND a.amount=v_amount) THEN
  RAISE EXCEPTION 'Owner price approval required' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END $fn$;
REVOKE ALL ON FUNCTION twuanis_canonical_private.enforce_active_price_threshold() FROM PUBLIC,anon,authenticated;
DROP TRIGGER IF EXISTS owner_price_threshold_active_gate ON public.listings;
CREATE TRIGGER owner_price_threshold_active_gate BEFORE INSERT OR UPDATE OF listing_status,current_price,monthly_price,currency,property_type,transaction_type ON public.listings FOR EACH ROW EXECUTE FUNCTION twuanis_canonical_private.enforce_active_price_threshold();

-- Retain an imported canonical draft when the shared publication gate requires
-- Owner review. All other canonical publication errors continue unchanged.
DO $patch$
DECLARE d text; n text;
 original text := $old$result:=twuanis_canonical_private.s3_command(l.id,eligibility.publication_expected,'trusted','service_role',eligibility.publication_request,
 '{"lifecycle":{"event":"publish","duration_seconds":"7776000"}}'::jsonb,NULL);$old$;
 replacement text := $new$BEGIN
  result:=twuanis_canonical_private.s3_command(l.id,eligibility.publication_expected,'trusted','service_role',eligibility.publication_request,
   '{"lifecycle":{"event":"publish","duration_seconds":"7776000"}}'::jsonb,NULL);
 EXCEPTION WHEN check_violation THEN
  IF SQLERRM IS DISTINCT FROM 'Owner price approval required' THEN RAISE; END IF;
  RETURN jsonb_build_object('listing_id',l.id::text,'outcome','held','admission','PRICE_REVIEW_REQUIRED','price_review_id',twuanis_canonical_private.record_owner_price_review(l.id,'UNSCOPED',NULL));
 END;$new$;
BEGIN
 SELECT pg_get_functiondef('public.initially_publish_csv_listing(uuid)'::regprocedure) INTO d;
 IF strpos(d,original)=0 OR strpos(substring(d from strpos(d,original)+length(original)),original)>0 THEN RAISE EXCEPTION 'Unexpected CSV publication definition; price review patch refused'; END IF;
 n:=replace(d,original,replacement);EXECUTE n;
END $patch$;

-- Preserve the held outcome when the source ingestion result is recorded.
DO $patch$
DECLARE d text; n text;
 original text := $old$CASE WHEN result->>'admission' IN ('REVIEW_REQUIRED','AUTOMATIC_REJECTION') THEN 'held' ELSE 'accepted' END$old$;
 replacement text := $new$CASE WHEN result->>'admission' IN ('REVIEW_REQUIRED','AUTOMATIC_REJECTION','PRICE_REVIEW_REQUIRED') THEN 'held' ELSE 'accepted' END$new$;
BEGIN
 SELECT pg_get_functiondef('public.ingest_canonical_source_observation(uuid,jsonb)'::regprocedure) INTO d;
 IF strpos(d,original)=0 OR strpos(substring(d from strpos(d,original)+length(original)),original)>0 THEN RAISE EXCEPTION 'Unexpected source ingestion definition; price review patch refused'; END IF;
 n:=replace(d,original,replacement);EXECUTE n;
END $patch$;

-- Preserve an owned draft when its publication attempt is held for review.
-- The canonical publication command performs its existing authorization and
-- validations; only the explicit price-gate exception is converted to a hold.
DO $patch$
DECLARE d text; n text;
 original text := $old$RETURN twuanis_canonical_private.customer_publication_core(auth.uid(),p_listing,p_expected,p_request,p_event);$old$;
 replacement text := $new$BEGIN
  RETURN twuanis_canonical_private.customer_publication_core(auth.uid(),p_listing,p_expected,p_request,p_event);
 EXCEPTION WHEN check_violation THEN
  IF SQLERRM IS DISTINCT FROM 'Owner price approval required' THEN RAISE; END IF;
  RETURN jsonb_build_object('listing_id',p_listing::text,'outcome','held','admission','PRICE_REVIEW_REQUIRED','price_review_id',twuanis_canonical_private.record_owner_price_review(p_listing,'CUSTOMER',NULL));
 END;$new$;
BEGIN
 SELECT pg_get_functiondef('public.publish_customer_canonical_listing(uuid,bigint,uuid,text)'::regprocedure) INTO d;
 IF strpos(d,original)=0 OR strpos(substring(d from strpos(d,original)+length(original)),original)>0 THEN RAISE EXCEPTION 'Unexpected customer publication definition; price review patch refused'; END IF;
 n:=replace(d,original,replacement);EXECUTE n;
END $patch$;

-- A held token publication must not be recorded as successfully published.
DO $patch$
DECLARE d text; n text;
 original text := $old$IF result->>'admission' IN ('REVIEW_REQUIRED','AUTOMATIC_REJECTION') THEN RETURN result; END IF;$old$;
 replacement text := $new$IF result->>'admission' IN ('REVIEW_REQUIRED','AUTOMATIC_REJECTION','PRICE_REVIEW_REQUIRED') THEN RETURN result; END IF;$new$;
BEGIN
 SELECT pg_get_functiondef('public.publish_token_canonical_listing(text)'::regprocedure) INTO d;
 IF strpos(d,original)=0 OR strpos(substring(d from strpos(d,original)+length(original)),original)>0 THEN RAISE EXCEPTION 'Unexpected token publication definition; price review patch refused'; END IF;
 n:=replace(d,original,replacement);EXECUTE n;
END $patch$;

-- An existing active listing whose updated price requires review must retain
-- the proposed canonical price while its lifecycle is changed to draft.
DO $patch$
DECLARE d text; a text; b text; n text;
 declaration text := E'DECLARE\n l public.listings%ROWTYPE;';
 marker text := E' IF l.listing_status=''active'' THEN\n  admission_intent:=';
 ending text := $old$RETURN jsonb_build_object('outcome',CASE WHEN changed THEN 'succeeded' ELSE 'noop' END,'revision',finalrev::text,'receipt_id',rid::text,'replayed',false);$old$;
 hold text := $new$ IF before_l.listing_status='active' AND l.listing_status='active'
  AND twuanis_canonical_private.screen_listing_price_threshold(l.transaction_type,l.property_type,l.currency,CASE WHEN l.transaction_type='sale' THEN l.current_price ELSE l.monthly_price END)->>'status' IN ('BELOW_MINIMUM','OWNER_REVIEW')
  AND NOT EXISTS(SELECT 1 FROM twuanis_canonical_private.owner_price_approvals a WHERE a.listing_id=l.id AND a.transaction_type=l.transaction_type AND a.property_type=l.property_type AND a.currency=l.currency AND a.amount=CASE WHEN l.transaction_type='sale' THEN l.current_price ELSE l.monthly_price END) THEN
  l.listing_status:='draft';l.renewed_at:=before_l.renewed_at;l.publication_expires_at:=before_l.publication_expires_at;
  price_threshold_hold:=true;lifechanged:=true;changed:=true;ev:='unpublish';
 END IF;
$new$;
BEGIN
 SELECT pg_get_functiondef('twuanis_canonical_private.s3_admission_command(uuid,bigint,text,text,uuid,jsonb,jsonb,boolean,jsonb)'::regprocedure) INTO d;
 IF strpos(d,declaration)=0 OR strpos(d,marker)=0 OR strpos(d,ending)=0 THEN RAISE EXCEPTION 'Unexpected canonical mutation definition; price review patch refused'; END IF;
 a:=replace(d,declaration,E'DECLARE\n price_threshold_hold boolean:=false;\n l public.listings%ROWTYPE;');
 b:=replace(a,marker,hold||marker);
 n:=replace(b,ending,$new$RETURN jsonb_build_object('outcome',CASE WHEN price_threshold_hold THEN 'held' WHEN changed THEN 'succeeded' ELSE 'noop' END,'revision',finalrev::text,'receipt_id',rid::text,'replayed',false)||CASE WHEN price_threshold_hold THEN jsonb_build_object('admission','PRICE_REVIEW_REQUIRED','price_review_id',twuanis_canonical_private.record_owner_price_review(p_listing,CASE WHEN p_source IS NOT NULL OR l.owner_id IS NULL THEN 'UNSCOPED' ELSE 'CUSTOMER' END,NULL)) ELSE '{}'::jsonb END;$new$);
 EXECUTE n;
END $patch$;

-- Source updates held by the canonical command must not proceed as accepted.
DO $patch$
DECLARE d text; n text;
 original text := $old$IF result->>'admission' IN ('REVIEW_REQUIRED','AUTOMATIC_REJECTION') THEN INSERT INTO twuanis_canonical_private.source_ingestion_results VALUES(p_evidence,result); RETURN result; END IF;$old$;
 replacement text := $new$IF result->>'admission' IN ('REVIEW_REQUIRED','AUTOMATIC_REJECTION','PRICE_REVIEW_REQUIRED') THEN INSERT INTO twuanis_canonical_private.source_ingestion_results VALUES(p_evidence,result); RETURN result; END IF;$new$;
BEGIN
 SELECT pg_get_functiondef('public.ingest_canonical_source_observation(uuid,jsonb)'::regprocedure) INTO d;
 IF strpos(d,original)=0 THEN RAISE EXCEPTION 'Unexpected source update definition; price review patch refused'; END IF;
 n:=replace(d,original,replacement);EXECUTE n;
END $patch$;

-- Preserve a held outcome on idempotent replay of an existing-price update.
DO $patch$
DECLARE d text; n text;
 old_insert text := $old$INSERT INTO public.canonical_operation_receipts(id,authority_kind,authority_identity,operation_type,request_id,payload_fingerprint,outcome,listing_id,result_revision)
 VALUES(rid,p_actor_kind,p_actor_identity,op,p_request,fingerprint,CASE WHEN changed THEN 'succeeded' ELSE 'noop' END,p_listing,finalrev);$old$;
 new_insert text := $new$INSERT INTO public.canonical_operation_receipts(id,authority_kind,authority_identity,operation_type,request_id,payload_fingerprint,outcome,listing_id,result_revision,result_code)
 VALUES(rid,p_actor_kind,p_actor_identity,op,p_request,fingerprint,CASE WHEN changed THEN 'succeeded' ELSE 'noop' END,p_listing,finalrev,CASE WHEN price_threshold_hold THEN 'PRICE_REVIEW_REQUIRED' ELSE NULL END);$new$;
 old_replay text := $old$RETURN jsonb_build_object('outcome',receipt.outcome,'revision',receipt.result_revision::text,'receipt_id',receipt.id::text,'replayed',true);$old$;
 new_replay text := $new$RETURN jsonb_build_object('outcome',CASE WHEN receipt.result_code='PRICE_REVIEW_REQUIRED' THEN 'held' ELSE receipt.outcome END,'revision',receipt.result_revision::text,'receipt_id',receipt.id::text,'replayed',true)||CASE WHEN receipt.result_code='PRICE_REVIEW_REQUIRED' THEN jsonb_build_object('admission','PRICE_REVIEW_REQUIRED') ELSE '{}'::jsonb END;$new$;
BEGIN
 SELECT pg_get_functiondef('twuanis_canonical_private.s3_admission_command(uuid,bigint,text,text,uuid,jsonb,jsonb,boolean,jsonb)'::regprocedure) INTO d;
 IF strpos(d,old_insert)=0 OR strpos(d,old_replay)=0 THEN RAISE EXCEPTION 'Unexpected canonical receipt definition; price review patch refused';END IF;
 n:=replace(replace(d,old_insert,new_insert),old_replay,new_replay);EXECUTE n;
END $patch$;

-- Bind review requests to the same run identity already recorded by canonical
-- source ingestion, before that transaction becomes visible to the worker.
DO $patch$
DECLARE d text; n text;
 original text := $old$RETURN r||jsonb_build_object('run_id',p_run);$old$;
 replacement text := $new$IF r->>'admission'='PRICE_REVIEW_REQUIRED' THEN
  UPDATE twuanis_canonical_private.owner_price_review_requests q
  SET origin='RUN',group_key='run:'||e.source_name||':'||p_run::text,run_id=p_run,source_name=e.source_name
  FROM public.listings x WHERE q.listing_id=lid AND x.id=lid AND q.origin='UNSCOPED' AND q.attempts=0
  AND q.transaction_type=x.transaction_type AND q.property_type=x.property_type AND q.currency=x.currency
  AND q.amount=CASE WHEN x.transaction_type='sale' THEN x.current_price ELSE x.monthly_price END;
 END IF;
 RETURN r||jsonb_build_object('run_id',p_run);$new$;
BEGIN
 SELECT pg_get_functiondef('public.ingest_canonical_source_observation_in_run(uuid,jsonb,uuid,timestamp with time zone)'::regprocedure) INTO d;
 IF strpos(d,original)=0 OR strpos(substring(d from strpos(d,original)+length(original)),original)>0 THEN RAISE EXCEPTION 'Unexpected run ingestion definition; price notification patch refused';END IF;
 n:=replace(d,original,replacement);EXECUTE n;
END $patch$;

CREATE OR REPLACE FUNCTION public.owner_price_review_notification_service(p_operation text,p_case uuid DEFAULT NULL,p_command jsonb DEFAULT '{}'::jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $fn$
DECLARE q twuanis_canonical_private.owner_price_review_requests%ROWTYPE; v_token uuid:=gen_random_uuid(); v_sale integer;v_rent integer;v_listing jsonb;v_count integer;
BEGIN
 IF p_operation='claim' THEN
  SELECT r.* INTO q FROM twuanis_canonical_private.owner_price_review_requests r
  JOIN public.listings l ON l.id=r.listing_id
  WHERE r.state IN ('PENDING','RETRY') AND r.next_at<=clock_timestamp() AND (r.lease_until IS NULL OR r.lease_until<clock_timestamp())
   AND (p_case IS NULL OR r.id=p_case)
   AND r.transaction_type=l.transaction_type AND r.property_type=l.property_type AND r.currency=l.currency
   AND r.amount=CASE WHEN l.transaction_type='sale' THEN l.current_price ELSE l.monthly_price END
   AND NOT EXISTS(SELECT 1 FROM twuanis_canonical_private.owner_price_approvals a WHERE a.listing_id=l.id AND a.transaction_type=r.transaction_type AND a.property_type=r.property_type AND a.currency=r.currency AND a.amount=r.amount)
   AND NOT EXISTS(SELECT 1 FROM twuanis_canonical_private.owner_price_rejections rejected WHERE rejected.listing_id=l.id)
   AND (r.origin<>'RUN' OR (
    (EXISTS(SELECT 1 FROM twuanis_canonical_private.source_run_completions c WHERE c.run_id=r.run_id AND (c.source_name=r.source_name OR split_part(c.source_name,':',1)=r.source_name))
     OR EXISTS(SELECT 1 FROM twuanis_scraper_private.commands c WHERE c.state IN ('completed','failed','rejected','expired') AND jsonb_path_exists(c.summary,'$.** ? (@ == $r)',jsonb_build_object('r',r.run_id::text)))
     OR (
       EXISTS(SELECT 1 FROM twuanis_canonical_private.listing_admission_run_links x WHERE x.run_id=r.run_id AND x.source_name=r.source_name
         GROUP BY x.run_id HAVING min(x.started_at) <= clock_timestamp()-interval '69 minutes')
       AND NOT EXISTS(SELECT 1 FROM twuanis_canonical_private.owner_price_review_requests recent WHERE recent.run_id=r.run_id AND recent.source_name=r.source_name AND recent.created_at > clock_timestamp()-interval '69 minutes')
       AND NOT EXISTS(SELECT 1 FROM twuanis_scraper_private.worker_heartbeats h WHERE h.state='running' AND h.last_seen_at > clock_timestamp()-interval '2 minutes')
     ))
    AND NOT EXISTS(SELECT 1 FROM twuanis_scraper_private.commands c WHERE c.state IN ('requested','accepted','running') AND jsonb_path_exists(c.summary,'$.** ? (@ == $r)',jsonb_build_object('r',r.run_id::text)))
   ))
  ORDER BY r.created_at,r.id FOR UPDATE OF r SKIP LOCKED LIMIT 1;
  IF NOT FOUND THEN RETURN NULL;END IF;
  IF NOT pg_try_advisory_xact_lock(3217,hashtext(q.group_key)) THEN RETURN NULL;END IF;
  IF q.attempts>=8 THEN UPDATE twuanis_canonical_private.owner_price_review_requests SET state='NEEDS_RESOLUTION' WHERE group_key=q.group_key AND state IN ('PENDING','RETRY');RETURN NULL;END IF;
  UPDATE twuanis_canonical_private.owner_price_review_requests r SET lease=v_token,lease_until=clock_timestamp()+interval '2 minutes',attempts=r.attempts+1
  FROM public.listings l WHERE l.id=r.listing_id AND r.group_key=q.group_key AND r.state IN ('PENDING','RETRY') AND (r.lease_until IS NULL OR r.lease_until<clock_timestamp())
   AND r.transaction_type=l.transaction_type AND r.property_type=l.property_type AND r.currency=l.currency
   AND r.amount=CASE WHEN l.transaction_type='sale' THEN l.current_price ELSE l.monthly_price END
   AND NOT EXISTS(SELECT 1 FROM twuanis_canonical_private.owner_price_approvals a WHERE a.listing_id=l.id AND a.transaction_type=r.transaction_type AND a.property_type=r.property_type AND a.currency=r.currency AND a.amount=r.amount)
   AND NOT EXISTS(SELECT 1 FROM twuanis_canonical_private.owner_price_rejections rejected WHERE rejected.listing_id=l.id);
  SELECT count(*) FILTER(WHERE transaction_type='sale'),count(*) FILTER(WHERE transaction_type='rent') INTO v_sale,v_rent FROM twuanis_canonical_private.owner_price_review_requests WHERE lease=v_token;
  IF q.origin='CUSTOMER' THEN SELECT jsonb_build_object('id',l.id,'title',coalesce(l.title,''),'amount',q.amount::text,'currency',q.currency) INTO v_listing FROM public.listings l WHERE id=q.listing_id;END IF;
  RETURN jsonb_strip_nulls(jsonb_build_object('identity','batch-'||encode(sha256(convert_to(q.group_key,'UTF8')),'hex'),'group',q.group_key,'token',v_token,'sale',v_sale,'rent',v_rent,'listing',v_listing));
 ELSIF p_operation='finish' THEN
  IF p_command->>'group' IS NULL OR p_command->>'token' IS NULL THEN RAISE EXCEPTION 'Notification lease required' USING ERRCODE='22023';END IF;
  UPDATE twuanis_canonical_private.owner_price_review_requests SET state=CASE WHEN nullif(p_command->>'messageId','') IS NOT NULL THEN 'SENT' ELSE 'RETRY' END,provider_id=nullif(p_command->>'messageId',''),lease=NULL,lease_until=NULL,next_at=clock_timestamp()+least(3600,30*power(2,attempts))*interval '1 second'
  WHERE group_key=p_command->>'group' AND lease=(p_command->>'token')::uuid;
  GET DIAGNOSTICS v_count=ROW_COUNT;IF v_count=0 THEN RAISE EXCEPTION 'Notification lease mismatch';END IF;
  RETURN jsonb_build_object('ok',true,'count',v_count);
 END IF;
 RAISE EXCEPTION 'Unsupported notification operation' USING ERRCODE='22023';
END $fn$;
REVOKE ALL ON FUNCTION public.owner_price_review_notification_service(text,uuid,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.owner_price_review_notification_service(text,uuid,jsonb) TO service_role;
