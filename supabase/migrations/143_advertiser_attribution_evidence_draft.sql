-- DRAFT: do not apply without independent review and separate production authorization.
-- Attribution writes require accepted evidence, source identity and current revision.
-- The installed duplicate-admission guard is a separately reviewed prerequisite.
-- Never replace it here; refuse installation if its definition or security
-- configuration differs from the inspected production reference.
DO $guard_preflight$
DECLARE p oid := pg_catalog.to_regprocedure('twuanis_canonical_private.guard_duplicate_admission()');
BEGIN
 IF p IS NULL OR pg_catalog.md5(pg_catalog.pg_get_functiondef(p)) <> '22b652856078badd18fdb5fe4d8a74fa'
  OR NOT coalesce((SELECT prosecdef AND provolatile='v' AND proconfig=ARRAY['search_path=pg_catalog'] AND pg_catalog.pg_get_userbyid(proowner)='postgres' AND proacl::text='{postgres=X/postgres}' FROM pg_catalog.pg_proc WHERE oid=p),false) THEN
  RAISE EXCEPTION 'approved duplicate-admission guard prerequisite missing or changed';
 END IF;
END $guard_preflight$;
-- Preserve the installed nullable text columns and existing values.
ALTER TABLE public.listings ADD COLUMN IF NOT EXISTS advertiser_name text;
ALTER TABLE public.listings ADD COLUMN IF NOT EXISTS advertiser_type text;
DO $schema$
BEGIN
 IF EXISTS (SELECT 1 FROM pg_catalog.pg_attribute a LEFT JOIN pg_catalog.pg_attrdef d ON d.adrelid=a.attrelid AND d.adnum=a.attnum WHERE a.attrelid='public.listings'::regclass AND a.attname IN ('advertiser_name','advertiser_type') AND (a.atttypid<>'text'::regtype OR a.attnotnull OR d.oid IS NOT NULL)) THEN RAISE EXCEPTION 'installed advertiser column definition differs'; END IF;
 IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_constraint WHERE conrelid='public.listings'::regclass AND conname='listings_advertiser_name_nonempty') THEN
  ALTER TABLE public.listings ADD CONSTRAINT listings_advertiser_name_nonempty CHECK (advertiser_name IS NULL OR btrim(advertiser_name)<>'');
 ELSIF (SELECT pg_catalog.pg_get_constraintdef(oid) FROM pg_catalog.pg_constraint WHERE conrelid='public.listings'::regclass AND conname='listings_advertiser_name_nonempty') <> $name$CHECK (((advertiser_name IS NULL) OR (btrim(advertiser_name) <> ''::text)))$name$ THEN RAISE EXCEPTION 'installed advertiser name constraint differs'; END IF;
 IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_constraint WHERE conrelid='public.listings'::regclass AND conname='listings_advertiser_type_valid') THEN
  ALTER TABLE public.listings ADD CONSTRAINT listings_advertiser_type_valid CHECK (advertiser_type IS NULL OR advertiser_type=ANY(ARRAY['agency'::text,'independent_agent'::text,'private_seller'::text,'unknown'::text]));
 ELSIF (SELECT pg_catalog.pg_get_constraintdef(oid) FROM pg_catalog.pg_constraint WHERE conrelid='public.listings'::regclass AND conname='listings_advertiser_type_valid') <> $type$CHECK (((advertiser_type IS NULL) OR (advertiser_type = ANY (ARRAY['agency'::text, 'independent_agent'::text, 'private_seller'::text, 'unknown'::text]))))$type$ THEN RAISE EXCEPTION 'installed advertiser type constraint differs'; END IF;
END $schema$;
CREATE TABLE IF NOT EXISTS twuanis_canonical_private.advertiser_attribution_conflicts (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 listing_id uuid NOT NULL REFERENCES public.listings(id),
 evidence_id uuid NOT NULL REFERENCES twuanis_canonical_private.csv_source_evidence(id),
 observation_id uuid NOT NULL REFERENCES public.listing_source_observations(id),
 source_name text NOT NULL, source_listing_id text NOT NULL,
 source_observed_at timestamptz NOT NULL,
 dimension text NOT NULL DEFAULT 'advertiser_name', existing_name text, observed_names jsonb NOT NULL, existing_attribution jsonb, observed_attribution jsonb,
 status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','resolved')),
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 UNIQUE (listing_id, evidence_id, dimension)
);
ALTER TABLE twuanis_canonical_private.advertiser_attribution_conflicts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON twuanis_canonical_private.advertiser_attribution_conflicts FROM PUBLIC,anon,authenticated,service_role;

-- Extract only advertiser identities supported by the retained source fields.
CREATE OR REPLACE FUNCTION twuanis_canonical_private.source_advertiser_candidates(p_raw jsonb,p_source text)
RETURNS text[] LANGUAGE plpgsql STABLE SET search_path TO pg_catalog,pg_temp AS $candidates$
DECLARE schemas jsonb; names text[]; profile_links jsonb; profile_name text; profile_url text;
BEGIN
 schemas:=CASE WHEN jsonb_typeof(p_raw->'raw_jsonld') IN ('array','object') THEN p_raw->'raw_jsonld' WHEN pg_input_is_valid(p_raw->>'raw_jsonld','jsonb') THEN (p_raw->>'raw_jsonld')::jsonb ELSE '[]'::jsonb END;
 WITH RECURSIVE nodes(node) AS (
  SELECT value FROM jsonb_array_elements(CASE jsonb_typeof(schemas) WHEN 'array' THEN schemas WHEN 'object' THEN jsonb_build_array(schemas) ELSE '[]'::jsonb END)
  UNION ALL
  SELECT child.value FROM nodes n CROSS JOIN LATERAL jsonb_array_elements(CASE jsonb_typeof(n.node->'@graph') WHEN 'array' THEN n.node->'@graph' WHEN 'object' THEN jsonb_build_array(n.node->'@graph') ELSE '[]'::jsonb END) child
 )
 SELECT array_agg(DISTINCT candidate ORDER BY candidate) INTO names FROM (
  SELECT nullif(btrim(seller->>'name'),'') candidate FROM nodes
  CROSS JOIN LATERAL jsonb_array_elements(CASE jsonb_typeof(node->'offers') WHEN 'array' THEN node->'offers' WHEN 'object' THEN jsonb_build_array(node->'offers') ELSE '[]'::jsonb END) offer
  CROSS JOIN LATERAL jsonb_array_elements(CASE jsonb_typeof(offer->'seller') WHEN 'array' THEN offer->'seller' WHEN 'object' THEN jsonb_build_array(offer->'seller') ELSE '[]'::jsonb END) seller
 ) x WHERE candidate IS NOT NULL;
 -- Profile names are evidence only where the listing itself links to that
 -- exact source profile and its ID agrees with the captured association.
 profile_name:=nullif(btrim(p_raw->>'raw_advertiser_profile_name'),'');
 profile_url:=nullif(btrim(p_raw->>'raw_advertiser_profile_url'),'');
 profile_links:=CASE WHEN jsonb_typeof(p_raw->'raw_advertiser_profile_links')='array' THEN p_raw->'raw_advertiser_profile_links' WHEN pg_input_is_valid(p_raw->>'raw_advertiser_profile_links','jsonb') THEN (p_raw->>'raw_advertiser_profile_links')::jsonb ELSE '[]'::jsonb END;
 IF p_source='encuentra24' AND profile_name IS NOT NULL AND profile_url ~ '^https://([^/]+\.)?encuentra24\.com/'
  AND coalesce(p_raw->>'agency_profile_id','') ~ '^[0-9]+$'
  AND substring(profile_url FROM '/profile/id/([0-9]+)')=p_raw->>'agency_profile_id'
  AND jsonb_typeof(profile_links)='array'
  AND EXISTS(SELECT 1 FROM jsonb_array_elements(profile_links) link WHERE link->>'url'=profile_url) THEN
  SELECT array_agg(DISTINCT value ORDER BY value) INTO names FROM unnest(coalesce(names,ARRAY[]::text[])||ARRAY[profile_name]) value;
 END IF;
 RETURN coalesce(names,ARRAY[]::text[]);
END $candidates$;
REVOKE ALL ON FUNCTION twuanis_canonical_private.source_advertiser_candidates(jsonb,text) FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION public.apply_source_advertiser_name(p_listing uuid,p_evidence uuid,p_expected bigint)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO pg_catalog,pg_temp AS $fn$
DECLARE l public.listings%ROWTYPE; updated public.listings%ROWTYPE; e twuanis_canonical_private.csv_source_evidence%ROWTYPE;
 o public.listing_source_observations%ROWTYPE; names text[]; proposed text;
BEGIN
 IF p_listing IS NULL OR p_evidence IS NULL OR p_expected IS NULL THEN RAISE EXCEPTION 'listing, evidence and revision required' USING ERRCODE='22023'; END IF;
 SELECT * INTO l FROM public.listings WHERE id=p_listing FOR UPDATE;
 IF NOT FOUND OR l.listing_origin IS DISTINCT FROM 'imported' OR l.owner_id IS NOT NULL OR l.publisher_account_id IS NOT NULL THEN RAISE EXCEPTION 'ownerless imported listing required' USING ERRCODE='42501'; END IF;
 IF l.canonical_revision IS DISTINCT FROM p_expected THEN RAISE EXCEPTION 'stale canonical revision' USING ERRCODE='40001'; END IF;
 SELECT * INTO e FROM twuanis_canonical_private.csv_source_evidence WHERE id=p_evidence AND source_name=l.source_name AND source_listing_id=l.source_listing_id;
 IF NOT FOUND THEN RAISE EXCEPTION 'matching retained source evidence required' USING ERRCODE='42501'; END IF;
 SELECT * INTO o FROM public.listing_source_observations WHERE listing_id=l.id AND source_name=e.source_name AND source_listing_id=e.source_listing_id AND source_observation_id=e.source_observation_id AND source_observed_at=e.source_observed_at AND outcome='accepted' AND result_revision<=l.canonical_revision;
 IF NOT FOUND THEN RAISE EXCEPTION 'accepted source observation required' USING ERRCODE='42501'; END IF;
 IF EXISTS (SELECT 1 FROM public.listing_source_observations n WHERE n.listing_id=l.id AND n.outcome='accepted' AND (n.source_observed_at,n.processed_at,n.id)>(o.source_observed_at,o.processed_at,o.id)) THEN RAISE EXCEPTION 'source observation is not current' USING ERRCODE='40001'; END IF;
 names:=twuanis_canonical_private.source_advertiser_candidates(e.raw_input,e.source_name);
 IF coalesce(cardinality(names),0)=0 THEN RETURN jsonb_build_object('status','no_name','evidence_id',e.id); END IF;
 IF cardinality(names)>1 OR (l.advertiser_name IS NOT NULL AND l.advertiser_name IS DISTINCT FROM names[1]) THEN
  INSERT INTO twuanis_canonical_private.advertiser_attribution_conflicts(listing_id,evidence_id,observation_id,source_name,source_listing_id,source_observed_at,existing_name,observed_names)
  VALUES(l.id,e.id,o.id,e.source_name,e.source_listing_id,e.source_observed_at,l.advertiser_name,to_jsonb(names)) ON CONFLICT(listing_id,evidence_id,dimension) DO NOTHING;
  RETURN jsonb_build_object('status','review_required','evidence_id',e.id);
 END IF;
 proposed:=names[1];
 IF l.advertiser_name=proposed AND l.advertiser_type IS NOT NULL THEN RETURN jsonb_build_object('status','unchanged','evidence_id',e.id); END IF;
 UPDATE public.listings SET advertiser_name=proposed,advertiser_type=coalesce(l.advertiser_type,'unknown') WHERE id=l.id;
 SELECT * INTO STRICT updated FROM public.listings WHERE id=l.id;
 IF (to_jsonb(l)-'advertiser_name'-'advertiser_type'-'updated_at') IS DISTINCT FROM (to_jsonb(updated)-'advertiser_name'-'advertiser_type'-'updated_at') THEN
  RAISE EXCEPTION 'attribution update changed unrelated listing fields' USING ERRCODE='23514';
 END IF;
 RETURN jsonb_build_object('status','updated','evidence_id',e.id,'observation_id',o.id,'revision',l.canonical_revision);
END $fn$;
REVOKE ALL ON FUNCTION public.apply_source_advertiser_name(uuid,uuid,bigint) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.apply_source_advertiser_name(uuid,uuid,bigint) TO service_role;

-- Conflicting source observations are never admitted as facts, but their
-- advertiser identity discrepancies must remain available for Owner review.
CREATE OR REPLACE FUNCTION public.record_source_advertiser_conflict(p_listing uuid,p_evidence uuid,p_expected bigint)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO pg_catalog,pg_temp AS $conflict$
DECLARE l public.listings%ROWTYPE; e twuanis_canonical_private.csv_source_evidence%ROWTYPE;
 o public.listing_source_observations%ROWTYPE; names text[];
BEGIN
 IF p_listing IS NULL OR p_evidence IS NULL OR p_expected IS NULL THEN RAISE EXCEPTION 'listing, evidence and revision required' USING ERRCODE='22023'; END IF;
 SELECT * INTO l FROM public.listings WHERE id=p_listing FOR UPDATE;
 IF NOT FOUND OR l.listing_origin IS DISTINCT FROM 'imported' OR l.owner_id IS NOT NULL OR l.publisher_account_id IS NOT NULL THEN RAISE EXCEPTION 'ownerless imported listing required' USING ERRCODE='42501'; END IF;
 IF l.canonical_revision IS DISTINCT FROM p_expected THEN RAISE EXCEPTION 'stale canonical revision' USING ERRCODE='40001'; END IF;
 SELECT * INTO e FROM twuanis_canonical_private.csv_source_evidence WHERE id=p_evidence AND source_name=l.source_name AND source_listing_id=l.source_listing_id;
 IF NOT FOUND THEN RAISE EXCEPTION 'matching retained source evidence required' USING ERRCODE='42501'; END IF;
 SELECT * INTO o FROM public.listing_source_observations WHERE listing_id=l.id AND source_name=e.source_name AND source_listing_id=e.source_listing_id AND source_observation_id=e.source_observation_id AND source_observed_at=e.source_observed_at AND outcome='conflict';
 IF NOT FOUND THEN RAISE EXCEPTION 'conflicting source observation required' USING ERRCODE='42501'; END IF;
 names:=twuanis_canonical_private.source_advertiser_candidates(e.raw_input,e.source_name);
 IF cardinality(names)=0 OR (cardinality(names)=1 AND (l.advertiser_name IS NULL OR l.advertiser_name IS NOT DISTINCT FROM names[1])) THEN RETURN jsonb_build_object('status','no_identity_conflict','evidence_id',e.id); END IF;
 INSERT INTO twuanis_canonical_private.advertiser_attribution_conflicts(listing_id,evidence_id,observation_id,source_name,source_listing_id,source_observed_at,existing_name,observed_names)
 VALUES(l.id,e.id,o.id,e.source_name,e.source_listing_id,e.source_observed_at,l.advertiser_name,to_jsonb(names)) ON CONFLICT(listing_id,evidence_id,dimension) DO NOTHING;
 RETURN jsonb_build_object('status','review_required','reason','unaccepted_source_identity_conflict','evidence_id',e.id,'observation_id',o.id);
END $conflict$;
REVOKE ALL ON FUNCTION public.record_source_advertiser_conflict(uuid,uuid,bigint) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.record_source_advertiser_conflict(uuid,uuid,bigint) TO service_role;

-- A property-specific assigned-agent section can supply an agent name and
-- photograph without asserting an agent ID or an agency affiliation.
CREATE OR REPLACE FUNCTION public.apply_source_listing_agent(p_listing uuid,p_evidence uuid,p_expected bigint)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO pg_catalog,pg_temp AS $fn$
DECLARE l public.listings%ROWTYPE; updated public.listings%ROWTYPE;
 e twuanis_canonical_private.csv_source_evidence%ROWTYPE; o public.listing_source_observations%ROWTYPE;
 agent jsonb; name_check jsonb; candidate_name text; candidate_photo text; conflicts text[] := ARRAY[]::text[];
BEGIN
 IF p_listing IS NULL OR p_evidence IS NULL OR p_expected IS NULL THEN RAISE EXCEPTION 'listing, evidence and revision required' USING ERRCODE='22023'; END IF;
 -- Never attach an agent from evidence whose advertiser identity conflicts
 -- with the already accepted identity. The conflict record remains durable.
 name_check:=public.apply_source_advertiser_name(p_listing,p_evidence,p_expected);
 IF name_check->>'status'='review_required' THEN RETURN jsonb_build_object('status','review_required','reason','advertiser_identity_conflict','evidence_id',p_evidence); END IF;
 SELECT * INTO l FROM public.listings WHERE id=p_listing FOR UPDATE;
 IF NOT FOUND OR l.listing_origin IS DISTINCT FROM 'imported' OR l.owner_id IS NOT NULL OR l.publisher_account_id IS NOT NULL THEN RAISE EXCEPTION 'ownerless imported listing required' USING ERRCODE='42501'; END IF;
 IF l.canonical_revision IS DISTINCT FROM p_expected THEN RAISE EXCEPTION 'stale canonical revision' USING ERRCODE='40001'; END IF;
 SELECT * INTO e FROM twuanis_canonical_private.csv_source_evidence WHERE id=p_evidence AND source_name=l.source_name AND source_listing_id=l.source_listing_id;
 IF NOT FOUND THEN RAISE EXCEPTION 'matching retained source evidence required' USING ERRCODE='42501'; END IF;
 SELECT * INTO o FROM public.listing_source_observations WHERE listing_id=l.id AND source_name=e.source_name AND source_listing_id=e.source_listing_id AND source_observation_id=e.source_observation_id AND source_observed_at=e.source_observed_at AND outcome='accepted' AND result_revision<=l.canonical_revision;
 IF NOT FOUND THEN RAISE EXCEPTION 'accepted source observation required' USING ERRCODE='42501'; END IF;
 IF EXISTS (SELECT 1 FROM public.listing_source_observations n WHERE n.listing_id=l.id AND n.outcome='accepted' AND (n.source_observed_at,n.processed_at,n.id)>(o.source_observed_at,o.processed_at,o.id)) THEN RAISE EXCEPTION 'source observation is not current' USING ERRCODE='40001'; END IF;
 IF coalesce(pg_input_is_valid(e.raw_input->>'raw_property_agent_evidence','jsonb'),false) IS NOT TRUE THEN RETURN jsonb_build_object('status','no_agent_evidence','evidence_id',e.id); END IF;
 agent:=(e.raw_input->>'raw_property_agent_evidence')::jsonb;
 IF jsonb_typeof(agent) IS DISTINCT FROM 'object' OR agent->>'section' IS DISTINCT FROM 'Agente asignado' THEN RAISE EXCEPTION 'assigned agent section evidence required' USING ERRCODE='22023'; END IF;
 candidate_name:=nullif(btrim(agent->>'name'),''); candidate_photo:=nullif(btrim(agent->>'photo_url'),'');
 IF candidate_name IS NULL THEN RETURN jsonb_build_object('status','no_agent_name','evidence_id',e.id); END IF;
 IF candidate_name IS DISTINCT FROM nullif(btrim(e.raw_input->>'listing_agent_name'),'') THEN RAISE EXCEPTION 'agent name evidence mismatch' USING ERRCODE='22023'; END IF;
 IF candidate_photo IS NOT NULL AND (candidate_photo !~ '^https://[^[:space:]]+$' OR candidate_photo IS DISTINCT FROM nullif(btrim(e.raw_input->>'listing_agent_photo_url'),'')) THEN RAISE EXCEPTION 'agent photograph evidence mismatch' USING ERRCODE='22023'; END IF;
 IF l.listing_agent_name IS NOT NULL AND l.listing_agent_name IS DISTINCT FROM candidate_name THEN conflicts:=array_append(conflicts,'listing_agent_name'); END IF;
 IF candidate_photo IS NOT NULL AND l.listing_agent_photo_url IS NOT NULL AND l.listing_agent_photo_url IS DISTINCT FROM candidate_photo THEN conflicts:=array_append(conflicts,'listing_agent_photo_url'); END IF;
 IF cardinality(conflicts)>0 THEN
  INSERT INTO twuanis_canonical_private.advertiser_attribution_conflicts(listing_id,evidence_id,observation_id,source_name,source_listing_id,source_observed_at,dimension,existing_name,observed_names,existing_attribution,observed_attribution)
  VALUES(l.id,e.id,o.id,e.source_name,e.source_listing_id,e.source_observed_at,'listing_agent',l.listing_agent_name,to_jsonb(conflicts),jsonb_build_object('name',l.listing_agent_name,'photo_url',l.listing_agent_photo_url),jsonb_build_object('name',candidate_name,'photo_url',candidate_photo)) ON CONFLICT(listing_id,evidence_id,dimension) DO NOTHING;
  RETURN jsonb_build_object('status','review_required','evidence_id',e.id,'conflicting_fields',to_jsonb(conflicts));
 END IF;
 IF l.listing_agent_name IS NOT NULL AND (candidate_photo IS NULL OR l.listing_agent_photo_url IS NOT NULL) THEN RETURN jsonb_build_object('status','unchanged','evidence_id',e.id); END IF;
 UPDATE public.listings SET listing_agent_name=coalesce(l.listing_agent_name,candidate_name),listing_agent_photo_url=coalesce(l.listing_agent_photo_url,candidate_photo) WHERE id=l.id;
 SELECT * INTO STRICT updated FROM public.listings WHERE id=l.id;
 IF (to_jsonb(l)-'listing_agent_name'-'listing_agent_photo_url'-'updated_at') IS DISTINCT FROM (to_jsonb(updated)-'listing_agent_name'-'listing_agent_photo_url'-'updated_at') THEN RAISE EXCEPTION 'attribution update changed unrelated listing fields' USING ERRCODE='23514'; END IF;
 RETURN jsonb_build_object('status','updated','evidence_id',e.id,'observation_id',o.id,'revision',l.canonical_revision);
END $fn$;
REVOKE ALL ON FUNCTION public.apply_source_listing_agent(uuid,uuid,bigint) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.apply_source_listing_agent(uuid,uuid,bigint) TO service_role;

-- Agency candidates remain evidence for review until their affiliation can
-- be established independently. This function never writes agency fields.
CREATE OR REPLACE FUNCTION public.review_source_agency_attribution(p_listing uuid,p_evidence uuid,p_expected bigint)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO pg_catalog,pg_temp AS $fn$
DECLARE l public.listings%ROWTYPE; updated public.listings%ROWTYPE; e twuanis_canonical_private.csv_source_evidence%ROWTYPE;
 o public.listing_source_observations%ROWTYPE; observed_name text; observed_logo text; names text[]; links jsonb; profile_url text;
BEGIN
 IF p_listing IS NULL OR p_evidence IS NULL OR p_expected IS NULL THEN RAISE EXCEPTION 'listing, evidence and revision required' USING ERRCODE='22023'; END IF;
 SELECT * INTO l FROM public.listings WHERE id=p_listing FOR UPDATE;
 IF NOT FOUND OR l.listing_origin IS DISTINCT FROM 'imported' OR l.owner_id IS NOT NULL OR l.publisher_account_id IS NOT NULL THEN RAISE EXCEPTION 'ownerless imported listing required' USING ERRCODE='42501'; END IF;
 IF l.canonical_revision IS DISTINCT FROM p_expected THEN RAISE EXCEPTION 'stale canonical revision' USING ERRCODE='40001'; END IF;
 SELECT * INTO e FROM twuanis_canonical_private.csv_source_evidence WHERE id=p_evidence AND source_name=l.source_name AND source_listing_id=l.source_listing_id;
 IF NOT FOUND THEN RAISE EXCEPTION 'matching retained source evidence required' USING ERRCODE='42501'; END IF;
 SELECT * INTO o FROM public.listing_source_observations WHERE listing_id=l.id AND source_name=e.source_name AND source_listing_id=e.source_listing_id AND source_observation_id=e.source_observation_id AND source_observed_at=e.source_observed_at AND outcome='accepted' AND result_revision<=l.canonical_revision;
 IF NOT FOUND THEN RAISE EXCEPTION 'accepted source observation required' USING ERRCODE='42501'; END IF;
 IF EXISTS (SELECT 1 FROM public.listing_source_observations n WHERE n.listing_id=l.id AND n.outcome='accepted' AND (n.source_observed_at,n.processed_at,n.id)>(o.source_observed_at,o.processed_at,o.id)) THEN RAISE EXCEPTION 'source observation is not current' USING ERRCODE='40001'; END IF;
 observed_name:=nullif(btrim(e.raw_input->>'agency_name'),''); observed_logo:=nullif(btrim(e.raw_input->>'agency_logo_url'),'');
 IF observed_name IS NULL AND observed_logo IS NULL THEN RETURN jsonb_build_object('status','no_agency_evidence','evidence_id',e.id); END IF;
 -- A previously established agency can receive a missing logo only when the
 -- accepted property explicitly links to the named advertiser profile. This
 -- cannot establish an agency, replace a logo, or infer a classification.
 names:=twuanis_canonical_private.source_advertiser_candidates(e.raw_input,e.source_name);
 profile_url:=nullif(btrim(e.raw_input->>'raw_advertiser_profile_url'),'');
 links:=CASE WHEN jsonb_typeof(e.raw_input->'raw_advertiser_profile_links')='array' THEN e.raw_input->'raw_advertiser_profile_links' WHEN pg_input_is_valid(e.raw_input->>'raw_advertiser_profile_links','jsonb') THEN (e.raw_input->>'raw_advertiser_profile_links')::jsonb ELSE '[]'::jsonb END;
 IF e.source_name='encuentra24' AND l.agency_name IS NOT NULL AND l.advertiser_name=l.agency_name
  AND cardinality(names)=1 AND names[1]=l.agency_name
  AND nullif(btrim(e.raw_input->>'raw_advertiser_profile_name'),'')=l.agency_name
  AND profile_url ~ '^https://([^/]+\.)?encuentra24\.com/'
  AND coalesce(e.raw_input->>'agency_profile_id','') ~ '^[0-9]+$'
  AND substring(profile_url FROM '/profile/id/([0-9]+)')=e.raw_input->>'agency_profile_id'
  AND jsonb_typeof(links)='array' AND EXISTS(SELECT 1 FROM jsonb_array_elements(links) link WHERE link->>'url'=profile_url)
  AND (observed_name IS NULL OR observed_name=l.agency_name)
  AND observed_logo IS NOT NULL AND observed_logo ~ '^https://[^[:space:]]+$' AND l.agency_logo_url IS NULL THEN
  UPDATE public.listings SET agency_logo_url=observed_logo WHERE id=l.id;
  SELECT * INTO STRICT updated FROM public.listings WHERE id=l.id;
  IF (to_jsonb(l)-'agency_logo_url'-'updated_at') IS DISTINCT FROM (to_jsonb(updated)-'agency_logo_url'-'updated_at') THEN RAISE EXCEPTION 'attribution update changed unrelated listing fields' USING ERRCODE='23514'; END IF;
  RETURN jsonb_build_object('status','updated','field','agency_logo_url','evidence_id',e.id,'observation_id',o.id,'revision',l.canonical_revision);
 END IF;
 IF (observed_name IS NULL OR observed_name IS NOT DISTINCT FROM l.agency_name) AND (observed_logo IS NULL OR observed_logo IS NOT DISTINCT FROM l.agency_logo_url) THEN RETURN jsonb_build_object('status','unchanged','evidence_id',e.id); END IF;
 INSERT INTO twuanis_canonical_private.advertiser_attribution_conflicts(listing_id,evidence_id,observation_id,source_name,source_listing_id,source_observed_at,dimension,existing_name,observed_names,existing_attribution,observed_attribution)
 VALUES(l.id,e.id,o.id,e.source_name,e.source_listing_id,e.source_observed_at,'agency',l.agency_name,jsonb_build_array(observed_name),jsonb_build_object('name',l.agency_name,'logo_url',l.agency_logo_url),jsonb_build_object('name',observed_name,'logo_url',observed_logo)) ON CONFLICT(listing_id,evidence_id,dimension) DO NOTHING;
 RETURN jsonb_build_object('status','review_required','reason','agency_affiliation_unresolved','evidence_id',e.id);
END $fn$;
REVOKE ALL ON FUNCTION public.review_source_agency_attribution(uuid,uuid,bigint) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.review_source_agency_attribution(uuid,uuid,bigint) TO service_role;
