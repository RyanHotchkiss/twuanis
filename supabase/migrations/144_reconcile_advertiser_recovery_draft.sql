-- DRAFT: review and separate production activation required.
-- Preserve the installed service-only historical recovery function. A clean
-- database receives the exact inspected definition; an existing function is
-- checked and never replaced.
DO $reconcile$
DECLARE p oid := pg_catalog.to_regprocedure('public.recover_listing_advertiser_attribution(uuid,bigint)');
BEGIN
 IF p IS NULL THEN
  EXECUTE $recovery_definition$CREATE OR REPLACE FUNCTION public.recover_listing_advertiser_attribution(p_listing_id uuid, p_expected_revision bigint)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog'
AS $function$
DECLARE
    v_listing public.listings%ROWTYPE;
    v_observation public.listing_source_observations%ROWTYPE;
    v_raw jsonb;
    v_schemas jsonb;
    v_evidence_count bigint;
    v_name_count bigint;
    v_advertiser_name text;
    v_evidence_id uuid;
BEGIN
    SELECT *
    INTO v_listing
    FROM public.listings
    WHERE id = p_listing_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'LISTING_NOT_FOUND';
    END IF;

    IF v_listing.canonical_revision
       IS DISTINCT FROM p_expected_revision THEN
        RAISE EXCEPTION 'STALE_LISTING_REVISION';
    END IF;

    IF v_listing.listing_origin
           IS DISTINCT FROM 'imported'
       OR v_listing.listing_status
           IS DISTINCT FROM 'active'
       OR v_listing.owner_id IS NOT NULL
       OR v_listing.source_name IS NULL
       OR v_listing.source_listing_id IS NULL THEN
        RAISE EXCEPTION 'LISTING_NOT_ELIGIBLE';
    END IF;

    SELECT o.*
    INTO v_observation
    FROM public.listing_source_observations o
    WHERE o.listing_id = v_listing.id
      AND o.source_name = v_listing.source_name
      AND o.source_listing_id = v_listing.source_listing_id
      AND o.outcome = 'accepted'
      AND o.result_revision <= v_listing.canonical_revision
    ORDER BY
        o.source_observed_at DESC NULLS LAST,
        o.processed_at DESC NULLS LAST,
        o.id DESC
    LIMIT 1;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'ACCEPTED_OBSERVATION_NOT_FOUND';
    END IF;

    SELECT COUNT(*)
    INTO v_evidence_count
    FROM twuanis_canonical_private.csv_source_evidence e
    WHERE e.source_name = v_observation.source_name
      AND e.source_listing_id = v_observation.source_listing_id
      AND e.source_observation_id =
          v_observation.source_observation_id
      AND e.source_observed_at =
          v_observation.source_observed_at;

    IF v_evidence_count <> 1 THEN
        RAISE EXCEPTION 'RETAINED_EVIDENCE_NOT_UNIQUE';
    END IF;

    SELECT e.id, e.raw_input
    INTO v_evidence_id, v_raw
    FROM twuanis_canonical_private.csv_source_evidence e
    WHERE e.source_name = v_observation.source_name
      AND e.source_listing_id = v_observation.source_listing_id
      AND e.source_observation_id =
          v_observation.source_observation_id
      AND e.source_observed_at =
          v_observation.source_observed_at;

    v_schemas :=
        CASE
            WHEN jsonb_typeof(v_raw->'raw_jsonld')
                 IN ('array', 'object')
            THEN v_raw->'raw_jsonld'

            WHEN pg_input_is_valid(
                v_raw->>'raw_jsonld',
                'jsonb'
            )
            THEN (v_raw->>'raw_jsonld')::jsonb

            ELSE '[]'::jsonb
        END;

    SELECT
        COUNT(DISTINCT seller_name),
        MIN(seller_name)
    INTO
        v_name_count,
        v_advertiser_name
    FROM (
        SELECT NULLIF(
            btrim(j.item #>> '{offers,seller,name}'),
            ''
        ) AS seller_name
        FROM jsonb_array_elements(
            CASE jsonb_typeof(v_schemas)
                WHEN 'array' THEN v_schemas
                WHEN 'object'
                    THEN jsonb_build_array(v_schemas)
                ELSE '[]'::jsonb
            END
        ) AS j(item)
    ) AS names
    WHERE seller_name IS NOT NULL;

    IF v_name_count = 0 THEN
        RAISE EXCEPTION 'ADVERTISER_NAME_NOT_FOUND';
    END IF;

    IF v_name_count > 1 THEN
        RAISE EXCEPTION 'CONFLICTING_ADVERTISER_NAMES';
    END IF;

    IF v_listing.advertiser_name IS NOT NULL
       AND v_listing.advertiser_name
           IS DISTINCT FROM v_advertiser_name THEN

        RETURN jsonb_build_object(
            'status', 'REVIEW_REQUIRED',
            'reason', 'ADVERTISER_IDENTITY_CONFLICT',
            'listing_id', v_listing.id,
            'existing_name', v_listing.advertiser_name,
            'observed_name', v_advertiser_name,
            'evidence_id', v_evidence_id
        );
    END IF;

    IF v_listing.advertiser_name = v_advertiser_name
       AND v_listing.advertiser_type IS NOT NULL THEN

        RETURN jsonb_build_object(
            'status', 'UNCHANGED',
            'listing_id', v_listing.id,
            'advertiser_name', v_advertiser_name,
            'advertiser_type', v_listing.advertiser_type,
            'evidence_id', v_evidence_id
        );
    END IF;

    UPDATE public.listings
    SET
        advertiser_name = v_advertiser_name,
        advertiser_type = COALESCE(
            v_listing.advertiser_type,
            'unknown'
        )
    WHERE id = v_listing.id;

    RETURN jsonb_build_object(
        'status', 'RECOVERED',
        'listing_id', v_listing.id,
        'advertiser_name', v_advertiser_name,
        'advertiser_type', COALESCE(
            v_listing.advertiser_type,
            'unknown'
        ),
        'evidence_id', v_evidence_id,
        'accepted_observation_id', v_observation.id,
        'canonical_revision', v_listing.canonical_revision
    );
END;
$function$
$recovery_definition$;
  ALTER FUNCTION public.recover_listing_advertiser_attribution(uuid,bigint) OWNER TO postgres;
  REVOKE ALL ON FUNCTION public.recover_listing_advertiser_attribution(uuid,bigint) FROM PUBLIC,anon,authenticated;
  GRANT EXECUTE ON FUNCTION public.recover_listing_advertiser_attribution(uuid,bigint) TO service_role;
 ELSE
  IF pg_catalog.md5(pg_catalog.pg_get_functiondef(p)) <> '8914e34d565259295f0d0dbeab0e124a'
   OR NOT coalesce((SELECT prosecdef AND provolatile='v' AND proconfig=ARRAY['search_path=pg_catalog'] AND pg_catalog.pg_get_userbyid(proowner)='postgres' AND proacl::text='{postgres=X/postgres,service_role=X/postgres}' FROM pg_catalog.pg_proc WHERE oid=p),false)
   OR NOT pg_catalog.has_function_privilege('service_role',p,'EXECUTE')
   OR pg_catalog.has_function_privilege('anon',p,'EXECUTE')
   OR pg_catalog.has_function_privilege('authenticated',p,'EXECUTE') THEN
   RAISE EXCEPTION 'installed advertiser recovery definition or permissions differ';
  END IF;
 END IF;
END $reconcile$;
