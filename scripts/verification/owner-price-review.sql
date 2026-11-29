-- Disposable-database test only; do not run against a production database.
CREATE ROLE anon;
CREATE ROLE authenticated;
CREATE ROLE service_role;
CREATE SCHEMA auth;
CREATE SCHEMA twuanis_canonical_private;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS $$SELECT '00000000-0000-0000-0000-000000000001'::uuid$$;
CREATE FUNCTION public.is_current_user_owner() RETURNS boolean LANGUAGE sql AS $$SELECT coalesce(current_setting('test.owner',true),'false')='true'$$;
CREATE TABLE public.listings(id uuid PRIMARY KEY,canonical_revision bigint,title text,description text,transaction_type text,property_type text,province text,canton text,district text,currency text,current_price numeric,monthly_price numeric,property_area numeric,construction_area numeric,images text,source_name text,source_listing_id text,source_url text,listing_status text,owner_id uuid,publisher_account_id uuid,published_at timestamptz,publication_expires_at timestamptz);
CREATE TABLE twuanis_canonical_private.csv_source_evidence(source_name text,source_listing_id text,source_observed_at timestamptz,raw_input jsonb);
\ir ../../supabase/migrations/141_price_threshold_screen.sql
SET check_function_bodies=off;
CREATE FUNCTION public.initially_publish_csv_listing(p_creation_receipt uuid) RETURNS jsonb LANGUAGE plpgsql AS $$DECLARE l record; eligibility record; result jsonb;BEGIN
 result:=twuanis_canonical_private.s3_command(l.id,eligibility.publication_expected,'trusted','service_role',eligibility.publication_request,
 '{"lifecycle":{"event":"publish","duration_seconds":"7776000"}}'::jsonb,NULL);
 RETURN result;END$$;
CREATE FUNCTION public.ingest_canonical_source_observation(p_evidence uuid,p_input jsonb) RETURNS jsonb LANGUAGE plpgsql AS $$DECLARE result jsonb;BEGIN IF result->>'admission' IN ('REVIEW_REQUIRED','AUTOMATIC_REJECTION') THEN INSERT INTO twuanis_canonical_private.source_ingestion_results VALUES(p_evidence,result); RETURN result; END IF;RETURN jsonb_build_object('outcome',CASE WHEN result->>'admission' IN ('REVIEW_REQUIRED','AUTOMATIC_REJECTION') THEN 'held' ELSE 'accepted' END);END$$;
CREATE FUNCTION public.publish_customer_canonical_listing(p_listing uuid,p_expected bigint,p_request uuid,p_event text) RETURNS jsonb LANGUAGE plpgsql AS $$BEGIN RETURN twuanis_canonical_private.customer_publication_core(auth.uid(),p_listing,p_expected,p_request,p_event);END$$;
CREATE FUNCTION public.publish_token_canonical_listing(p_token text) RETURNS jsonb LANGUAGE plpgsql AS $$DECLARE result jsonb;BEGIN IF result->>'admission' IN ('REVIEW_REQUIRED','AUTOMATIC_REJECTION') THEN RETURN result; END IF;RETURN result;END$$;
CREATE FUNCTION twuanis_canonical_private.lock_capacity_policy(boolean) RETURNS void LANGUAGE sql AS $$SELECT$$;
CREATE FUNCTION twuanis_canonical_private.lock_publisher(uuid) RETURNS uuid LANGUAGE sql AS $$SELECT $1$$;
CREATE FUNCTION public.ingest_canonical_source_observation_in_run(p_evidence uuid,p_input jsonb,p_run uuid,p_started_at timestamptz) RETURNS jsonb LANGUAGE plpgsql AS $$DECLARE r jsonb;BEGIN RETURN r||jsonb_build_object('run_id',p_run);END$$;
CREATE FUNCTION twuanis_canonical_private.s3_admission_command(p_listing uuid,p_expected bigint,p_actor_kind text,p_actor_identity text,p_request uuid,p_domains jsonb,p_source jsonb,p_administrative_clear boolean,p_extra_content jsonb) RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE
 l public.listings%ROWTYPE; before_l public.listings%ROWTYPE; receipt record; admission_intent jsonb; rid uuid;op text;fingerprint text;changed boolean;finalrev bigint;lifechanged boolean;ev text;
BEGIN
 IF l.listing_status='active' THEN
  admission_intent:=NULL;
 END IF;
 INSERT INTO public.canonical_operation_receipts(id,authority_kind,authority_identity,operation_type,request_id,payload_fingerprint,outcome,listing_id,result_revision)
 VALUES(rid,p_actor_kind,p_actor_identity,op,p_request,fingerprint,CASE WHEN changed THEN 'succeeded' ELSE 'noop' END,p_listing,finalrev);
 IF receipt IS NOT NULL THEN RETURN jsonb_build_object('outcome',receipt.outcome,'revision',receipt.result_revision::text,'receipt_id',receipt.id::text,'replayed',true);END IF;
 RETURN jsonb_build_object('outcome',CASE WHEN changed THEN 'succeeded' ELSE 'noop' END,'revision',finalrev::text,'receipt_id',rid::text,'replayed',false);
END$$;
\ir ../../supabase/migrations/142_owner_price_review.sql
SET check_function_bodies=on;
INSERT INTO public.listings(id,canonical_revision,title,transaction_type,property_type,currency,current_price,listing_status) VALUES
 ('00000000-0000-0000-0000-000000000011',1,'Review','sale','House','USD',10000001,'draft'),
 ('00000000-0000-0000-0000-000000000012',1,'Reject','sale','House','USD',10000001,'draft');
DO $$ BEGIN BEGIN PERFORM public.read_owner_price_reviews();RAISE EXCEPTION 'unauthorized read succeeded';EXCEPTION WHEN insufficient_privilege THEN NULL;END;END $$;
SET test.owner='true';
DO $$ DECLARE v jsonb; BEGIN
 IF (public.read_owner_price_reviews()->>'pendingCount')::int<>2 THEN RAISE EXCEPTION 'wrong initial count';END IF;
 BEGIN PERFORM public.command_owner_price_review('00000000-0000-0000-0000-000000000011',2,'APPROVE');RAISE EXCEPTION 'stale accepted';EXCEPTION WHEN serialization_failure THEN NULL;END;
 v:=public.command_owner_price_review('00000000-0000-0000-0000-000000000011',1,'APPROVE');IF v->>'ok'<>'true' THEN RAISE EXCEPTION 'approval failed';END IF;
 IF (public.read_owner_price_reviews()->>'pendingCount')::int<>1 THEN RAISE EXCEPTION 'approval count wrong';END IF;
 UPDATE public.listings SET current_price=10000002,canonical_revision=2 WHERE id='00000000-0000-0000-0000-000000000011';
 IF (public.read_owner_price_reviews()->>'pendingCount')::int<>2 THEN RAISE EXCEPTION 'changed price reused approval';END IF;
 v:=public.command_owner_price_review('00000000-0000-0000-0000-000000000012',1,'REJECT');IF v->>'ok'<>'true' OR NOT EXISTS(SELECT 1 FROM public.listings WHERE id='00000000-0000-0000-0000-000000000012') OR NOT EXISTS(SELECT 1 FROM twuanis_canonical_private.owner_price_rejections WHERE listing_id='00000000-0000-0000-0000-000000000012') THEN RAISE EXCEPTION 'retained rejection failed';END IF;
END $$;
CREATE TABLE public.retained_history(listing_id uuid NOT NULL REFERENCES public.listings(id));
INSERT INTO public.retained_history VALUES('00000000-0000-0000-0000-000000000011');
DO $$ DECLARE v jsonb;BEGIN
 v:=public.command_owner_price_review('00000000-0000-0000-0000-000000000011',2,'REJECT');
 IF v->>'ok'<>'true' OR NOT EXISTS(SELECT 1 FROM public.listings WHERE id='00000000-0000-0000-0000-000000000011') OR NOT EXISTS(SELECT 1 FROM public.retained_history WHERE listing_id='00000000-0000-0000-0000-000000000011') THEN RAISE EXCEPTION 'retained history was not preserved'; END IF;
END $$;
ALTER TABLE public.listings DISABLE TRIGGER owner_price_threshold_active_gate;
INSERT INTO public.listings(id,canonical_revision,title,transaction_type,property_type,currency,current_price,listing_status) VALUES
 ('00000000-0000-0000-0000-000000000013',1,'Below','sale','House','USD',9999,'active'),
 ('00000000-0000-0000-0000-000000000014',1,'Boundary','sale','House','USD',10000,'active');
ALTER TABLE public.listings ENABLE TRIGGER owner_price_threshold_active_gate;
CREATE FUNCTION twuanis_canonical_private.s3_command(p_listing uuid,p_expected bigint,p_actor_kind text,p_actor_identity text,p_request uuid,p_domains jsonb,p_source jsonb DEFAULT NULL) RETURNS jsonb LANGUAGE plpgsql AS $$BEGIN UPDATE public.listings SET listing_status='draft',canonical_revision=canonical_revision+1 WHERE id=p_listing AND canonical_revision=p_expected AND listing_status='active';RETURN '{"outcome":"succeeded"}'::jsonb;END$$;
ALTER TABLE public.listings DISABLE TRIGGER owner_price_threshold_active_gate;
INSERT INTO public.listings(id,canonical_revision,title,transaction_type,property_type,currency,current_price,listing_status) VALUES
 ('00000000-0000-0000-0000-000000000015',1,'Inventory below','sale','House','USD',9999,'active'),
 ('00000000-0000-0000-0000-000000000016',1,'Inventory review','sale','House','USD',10000001,'active');
ALTER TABLE public.listings ENABLE TRIGGER owner_price_threshold_active_gate;
DO $$ DECLARE v jsonb;BEGIN
 v:=public.command_owner_apply_price_review_inventory();
 IF (v->>'automatic_deletions')::int<>0 OR (v->>'withheld')::int<>3 OR jsonb_array_length(v->'failures')<>0 THEN RAISE EXCEPTION 'inventory apply failure %',v;END IF;
 IF NOT EXISTS(SELECT 1 FROM public.listings WHERE id='00000000-0000-0000-0000-000000000015' AND listing_status='draft') OR NOT EXISTS(SELECT 1 FROM public.listings WHERE id='00000000-0000-0000-0000-000000000016' AND listing_status='draft') THEN RAISE EXCEPTION 'inventory state mismatch';END IF;
END $$;

INSERT INTO public.listings(id,canonical_revision,title,transaction_type,property_type,currency,current_price,listing_status) VALUES ('00000000-0000-0000-0000-000000000017',1,'New review','sale','House','USD',10000001,'draft');
DO $$ BEGIN
 BEGIN UPDATE public.listings SET listing_status='active' WHERE id='00000000-0000-0000-0000-000000000017';RAISE EXCEPTION 'unapproved publication succeeded';EXCEPTION WHEN check_violation THEN NULL;END;
 PERFORM public.command_owner_price_review('00000000-0000-0000-0000-000000000017',1,'APPROVE');
 UPDATE public.listings SET listing_status='active' WHERE id='00000000-0000-0000-0000-000000000017';
 BEGIN UPDATE public.listings SET current_price=10000002 WHERE id='00000000-0000-0000-0000-000000000017';RAISE EXCEPTION 'changed price reused approval';EXCEPTION WHEN check_violation THEN NULL;END;
END $$;
