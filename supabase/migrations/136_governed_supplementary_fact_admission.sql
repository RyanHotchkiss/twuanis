-- Draft: Owner-reviewed supplementary fact admission. Do not apply before
-- full installed-schema and transactional verification.
CREATE TABLE IF NOT EXISTS twuanis_canonical_private.supplementary_fact_admission_receipts (
  actor_id uuid NOT NULL,
  request_id uuid NOT NULL,
  listing_id uuid NOT NULL REFERENCES public.listings(id),
  evidence_id uuid NOT NULL REFERENCES public.listing_supplementary_evidence(id),
  expected_revision bigint NOT NULL,
  submitted_facts jsonb NOT NULL,
  result jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (actor_id, request_id)
);
REVOKE ALL ON TABLE twuanis_canonical_private.supplementary_fact_admission_receipts FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.admit_reviewed_supplementary_facts(
  p_listing uuid, p_evidence uuid, p_expected bigint, p_request uuid, p_facts jsonb
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO pg_catalog, pg_temp
AS $function$
DECLARE
  actor uuid := twuanis_canonical_private.assert_administrative_permission('listings.manage');
  e public.listing_supplementary_evidence%ROWTYPE;
  l public.listings%ROWTYPE;
  prior twuanis_canonical_private.supplementary_fact_admission_receipts%ROWTYPE;
  item record; supplied jsonb; domains jsonb := '{"facts":{}}'::jsonb;
  conflicts text[] := ARRAY[]::text[]; response jsonb;
BEGIN
  IF actor IS NULL OR p_listing IS NULL OR p_evidence IS NULL OR p_request IS NULL OR p_expected IS NULL OR p_expected < 1 THEN
    RAISE EXCEPTION 'explicit reviewer, evidence, request and revision required' USING ERRCODE='22023';
  END IF;
  PERFORM twuanis_canonical_private.s3_keys(p_facts, ARRAY['bedrooms','bathrooms','parking','year_built']);
  IF p_facts = '{}'::jsonb THEN RAISE EXCEPTION 'facts required' USING ERRCODE='22023'; END IF;
  PERFORM pg_advisory_xact_lock(3104,hashtext(jsonb_build_array('supplementary-fact',actor,p_request)::text));
  SELECT * INTO prior FROM twuanis_canonical_private.supplementary_fact_admission_receipts WHERE actor_id=actor AND request_id=p_request;
  IF FOUND THEN
    IF (prior.listing_id,prior.evidence_id,prior.expected_revision,prior.submitted_facts) IS DISTINCT FROM (p_listing,p_evidence,p_expected,p_facts) THEN RAISE EXCEPTION 'supplementary request conflict' USING ERRCODE='22023'; END IF;
    RETURN prior.result || '{"replayed":true}'::jsonb;
  END IF;
  -- Match canonical lock ordering: capacity policy precedes the listing lock.
  PERFORM twuanis_canonical_private.lock_capacity_policy(false);
  SELECT * INTO l FROM public.listings WHERE id=p_listing FOR UPDATE;
  IF NOT FOUND OR l.canonical_domain_version IS DISTINCT FROM 1 OR l.listing_status IS DISTINCT FROM 'active' OR l.listing_origin IS DISTINCT FROM 'imported' OR l.owner_id IS NOT NULL OR l.publisher_account_id IS NOT NULL THEN
    RAISE EXCEPTION 'active ownerless imported canonical listing required' USING ERRCODE='42501';
  END IF;
  IF l.canonical_revision IS DISTINCT FROM p_expected THEN RAISE EXCEPTION 'stale canonical revision' USING ERRCODE='40001'; END IF;
  SELECT se.* INTO e FROM public.listing_supplementary_evidence se
  JOIN public.listing_source_observations o ON o.id=se.observation_id AND o.listing_id=se.listing_id AND o.outcome='accepted'
    AND o.source_name=se.source_name AND o.source_listing_id=se.source_listing_id AND o.source_observation_id=se.source_observation_id
    AND o.source_observed_at=se.source_observed_at AND o.result_revision=se.source_revision
  WHERE se.id=p_evidence AND se.listing_id=p_listing AND se.source_name=l.source_name AND se.source_listing_id=l.source_listing_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'accepted source-linked supplementary evidence required' USING ERRCODE='42501'; END IF;
  FOR item IN SELECT key,value FROM jsonb_each(p_facts) ORDER BY key LOOP
    IF jsonb_typeof(item.value) IS DISTINCT FROM 'object' OR item.value->>'kind' NOT IN ('exact','category','range') OR item.value->>'kind' IS NULL THEN
      RAISE EXCEPTION 'supported fact kind required' USING ERRCODE='22023';
    END IF;
    supplied := e.configuration->item.key;
    IF supplied IS NULL OR NOT (
      (jsonb_typeof(supplied)='number' AND item.value=jsonb_build_object('kind','exact','value',supplied::text))
      OR (jsonb_typeof(supplied)='object' AND item.value=supplied)
    ) THEN RAISE EXCEPTION 'fact does not match reviewed evidence: %',item.key USING ERRCODE='22023'; END IF;
    IF EXISTS (SELECT 1 FROM public.listing_fact_evidence f WHERE f.listing_id=p_listing AND f.dimension=item.key) THEN
      conflicts:=array_append(conflicts,item.key);
    ELSE
      domains:=jsonb_set(domains,ARRAY['facts',item.key],item.value || jsonb_build_object('reference','supplementary:'||p_evidence::text));
    END IF;
  END LOOP;
  IF cardinality(conflicts)>0 THEN
    response:=jsonb_build_object('outcome','review_required','conflicting_dimensions',to_jsonb(conflicts),'revision',p_expected::text);
  ELSE
    domains:=twuanis_canonical_private.s4_domains(domains,'source');
    response:=twuanis_canonical_private.s3_command(p_listing,p_expected,'trusted','admin:'||actor::text,p_request,domains,NULL);
  END IF;
  INSERT INTO twuanis_canonical_private.supplementary_fact_admission_receipts(actor_id,request_id,listing_id,evidence_id,expected_revision,submitted_facts,result)
  VALUES(actor,p_request,p_listing,p_evidence,p_expected,p_facts,response);
  RETURN response;
END
$function$;
REVOKE ALL ON FUNCTION public.admit_reviewed_supplementary_facts(uuid,uuid,bigint,uuid,jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admit_reviewed_supplementary_facts(uuid,uuid,bigint,uuid,jsonb) TO authenticated;
