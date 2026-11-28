-- Draft; do not apply until installed-schema and transactional verification.
-- This service-only operation can fill missing facts from the latest accepted
-- Encuentra24 source observation; it cannot edit other canonical domains.
CREATE TABLE IF NOT EXISTS twuanis_canonical_private.encuentra24_source_fact_receipts (
  request_id uuid PRIMARY KEY,
  listing_id uuid NOT NULL REFERENCES public.listings(id),
  evidence_id uuid NOT NULL REFERENCES twuanis_canonical_private.csv_source_evidence(id),
  expected_revision bigint NOT NULL,
  submitted_facts jsonb NOT NULL,
  result jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
REVOKE ALL ON twuanis_canonical_private.encuentra24_source_fact_receipts FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.admit_encuentra24_source_facts(
 p_listing uuid, p_evidence uuid, p_expected bigint, p_request uuid, p_facts jsonb
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO pg_catalog, pg_temp AS $function$
DECLARE
 l public.listings%ROWTYPE; e twuanis_canonical_private.csv_source_evidence%ROWTYPE;
 o public.listing_source_observations%ROWTYPE; old twuanis_canonical_private.encuentra24_source_fact_receipts%ROWTYPE;
 item record; existing public.listing_fact_evidence%ROWTYPE; ad jsonb; field_name text; raw_field text;
 original text; captured text; expected jsonb; m text[]; term public.ontology_terms%ROWTYPE;
 lo numeric; hi numeric; observed_year integer; conflicts text[] := ARRAY[]::text[];
 domains jsonb := '{"facts":{}}'::jsonb; response jsonb;
BEGIN
 IF p_listing IS NULL OR p_evidence IS NULL OR p_request IS NULL OR p_expected IS NULL OR p_expected<1 THEN RAISE EXCEPTION 'explicit identity, evidence, revision and request required' USING ERRCODE='22023'; END IF;
 PERFORM twuanis_canonical_private.s3_keys(p_facts,ARRAY['bedrooms','bathrooms','parking','year_built']);
 IF p_facts='{}'::jsonb THEN RAISE EXCEPTION 'facts required' USING ERRCODE='22023'; END IF;
 PERFORM pg_advisory_xact_lock(3104,hashtext(jsonb_build_array('encuentra24-source-facts',p_request)::text));
 SELECT * INTO old FROM twuanis_canonical_private.encuentra24_source_fact_receipts WHERE request_id=p_request;
 IF FOUND THEN
  IF (old.listing_id,old.evidence_id,old.expected_revision,old.submitted_facts) IS DISTINCT FROM (p_listing,p_evidence,p_expected,p_facts) THEN RAISE EXCEPTION 'source fact request conflict' USING ERRCODE='22023'; END IF;
  RETURN old.result || '{"replayed":true}'::jsonb;
 END IF;
 PERFORM twuanis_canonical_private.lock_capacity_policy(false);
 SELECT * INTO l FROM public.listings WHERE id=p_listing FOR UPDATE;
 IF NOT FOUND OR l.canonical_domain_version IS DISTINCT FROM 1 OR l.listing_status IS DISTINCT FROM 'active' OR l.listing_origin IS DISTINCT FROM 'imported' OR l.source_name IS DISTINCT FROM 'encuentra24' OR l.owner_id IS NOT NULL OR l.publisher_account_id IS NOT NULL OR l.transaction_type NOT IN ('sale','rent') THEN RAISE EXCEPTION 'active ownerless Encuentra24 listing required' USING ERRCODE='42501'; END IF;
 IF l.canonical_revision IS DISTINCT FROM p_expected THEN RAISE EXCEPTION 'stale canonical revision' USING ERRCODE='40001'; END IF;
 SELECT * INTO e FROM twuanis_canonical_private.csv_source_evidence WHERE id=p_evidence AND source_name=l.source_name AND source_listing_id=l.source_listing_id;
 IF NOT FOUND THEN RAISE EXCEPTION 'matching retained evidence required' USING ERRCODE='42501'; END IF;
 SELECT * INTO o FROM public.listing_source_observations WHERE listing_id=l.id AND source_name=e.source_name AND source_listing_id=e.source_listing_id AND source_observation_id=e.source_observation_id AND source_observed_at=e.source_observed_at AND outcome='accepted';
 IF NOT FOUND OR o.result_revision IS NULL OR o.result_revision>l.canonical_revision OR e.raw_input->>'transaction_type' IS DISTINCT FROM l.transaction_type THEN RAISE EXCEPTION 'accepted transaction-matched source observation required' USING ERRCODE='42501'; END IF;
 IF EXISTS (SELECT 1 FROM public.listing_source_observations newer WHERE newer.listing_id=l.id AND newer.outcome='accepted' AND (newer.result_revision,newer.source_observed_at,newer.id)>(o.result_revision,o.source_observed_at,o.id)) THEN RAISE EXCEPTION 'source observation is not current' USING ERRCODE='40001'; END IF;
 BEGIN ad := (e.raw_input->>'raw_index_ad')::jsonb; EXCEPTION WHEN invalid_text_representation THEN ad:=NULL; END;
 IF jsonb_typeof(ad) IS DISTINCT FROM 'object' OR ad->>'id' IS DISTINCT FROM l.source_listing_id THEN RAISE EXCEPTION 'source characteristic evidence unavailable' USING ERRCODE='22023'; END IF;
 observed_year := extract(year FROM o.source_observed_at AT TIME ZONE 'UTC')::integer;
 FOR item IN SELECT key,value FROM jsonb_each(p_facts) ORDER BY key LOOP
  field_name:=CASE item.key WHEN 'bedrooms' THEN 'rooms' WHEN 'bathrooms' THEN 'bathrooms' WHEN 'parking' THEN 'parking' WHEN 'year_built' THEN 'yearBuilt' END;
  raw_field:='raw_'||item.key; original:=btrim(coalesce(ad->>field_name,'')); captured:=btrim(coalesce(e.raw_input->>raw_field,'')); expected:=NULL;
  IF original='' OR original IS DISTINCT FROM captured THEN RAISE EXCEPTION 'characteristic source mismatch: %',item.key USING ERRCODE='22023'; END IF;
  IF original ~ '^[0-9]+(\.[0-9]+)?$' THEN
   lo:=original::numeric;
   IF lo>=0 AND (item.key<>'bathrooms' OR lo>0) AND (item.key='bathrooms' OR lo=trunc(lo)) AND (item.key<>'year_built' OR lo BETWEEN 1800 AND observed_year) THEN expected:=jsonb_build_object('kind','exact','value',trim_scale(lo)::text); END IF;
  ELSE
   m:=regexp_match(original,'^([0-9]+(\.[0-9]+)?)[[:space:]]*(-|–|—|to|a)[[:space:]]*([0-9]+(\.[0-9]+)?)$','i');
   IF m IS NOT NULL THEN
    lo:=m[1]::numeric; hi:=m[4]::numeric;
    IF lo>=0 AND lo<=hi AND (item.key<>'bathrooms' OR lo>0) AND (item.key='bathrooms' OR (lo=trunc(lo) AND hi=trunc(hi))) AND (item.key<>'year_built' OR (lo>=1800 AND hi<=observed_year)) THEN expected:=jsonb_build_object('kind','range','lower',trim_scale(lo)::text,'upper',trim_scale(hi)::text,'lower_inclusive',true,'upper_inclusive',true); END IF;
   ELSE
    m:=regexp_match(original,'^([0-9]+(\.[0-9]+)?)[[:space:]]*\+$');
    IF m IS NOT NULL THEN
     lo:=m[1]::numeric;
     IF lo>=0 AND (item.key<>'bathrooms' OR lo>0) AND (item.key='bathrooms' OR lo=trunc(lo)) AND (item.key<>'year_built' OR lo BETWEEN 1800 AND observed_year) THEN expected:=jsonb_build_object('kind','range','lower',trim_scale(lo)::text,'upper',NULL,'lower_inclusive',true,'upper_inclusive',false); END IF;
    ELSE
     SELECT * INTO term FROM public.ontology_terms t WHERE t.term_type=item.key AND original IN (t.term_name,t.term_name_en,t.term_name_es) AND NOT EXISTS (SELECT 1 FROM public.ontology_terms t2 WHERE t2.term_type=item.key AND t2.id<>t.id AND original IN (t2.term_name,t2.term_name_en,t2.term_name_es));
     IF FOUND THEN expected:=jsonb_build_object('kind','category','term',term.id::text); END IF;
    END IF;
   END IF;
  END IF;
  IF expected IS NULL OR expected IS DISTINCT FROM item.value THEN RAISE EXCEPTION 'unsupported source fact: %',item.key USING ERRCODE='22023'; END IF;
  SELECT * INTO existing FROM public.listing_fact_evidence WHERE listing_id=l.id AND dimension=item.key;
  IF FOUND THEN
   IF NOT ((existing.kind='exact' AND expected->>'kind'='exact' AND existing.exact_value=(expected->>'value')::numeric) OR (existing.kind='category' AND expected->>'kind'='category' AND existing.category_term_id=(expected->>'term')::bigint) OR (existing.kind='range' AND expected->>'kind'='range' AND existing.range_lower IS NOT DISTINCT FROM (expected->>'lower')::numeric AND existing.range_upper IS NOT DISTINCT FROM (expected->>'upper')::numeric AND existing.lower_inclusive=(expected->>'lower_inclusive')::boolean AND existing.upper_inclusive=(expected->>'upper_inclusive')::boolean)) THEN conflicts:=array_append(conflicts,item.key); END IF;
  ELSE domains:=jsonb_set(domains,ARRAY['facts',item.key],expected || jsonb_build_object('reference','source-evidence:'||p_evidence::text)); END IF;
 END LOOP;
 IF cardinality(conflicts)>0 THEN response:=jsonb_build_object('outcome','review_required','conflicting_dimensions',to_jsonb(conflicts),'revision',p_expected::text);
 ELSIF domains->'facts'='{}'::jsonb THEN response:=jsonb_build_object('outcome','noop','revision',p_expected::text);
 ELSE domains:=twuanis_canonical_private.s4_domains(domains,'source'); response:=twuanis_canonical_private.s3_command(p_listing,p_expected,'trusted','encuentra24:source-facts',p_request,domains,NULL); END IF;
 INSERT INTO twuanis_canonical_private.encuentra24_source_fact_receipts(request_id,listing_id,evidence_id,expected_revision,submitted_facts,result) VALUES(p_request,p_listing,p_evidence,p_expected,p_facts,response);
 RETURN response;
END $function$;
REVOKE ALL ON FUNCTION public.admit_encuentra24_source_facts(uuid,uuid,bigint,uuid,jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admit_encuentra24_source_facts(uuid,uuid,bigint,uuid,jsonb) TO service_role;
