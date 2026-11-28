-- Read-only, service-only keyset access to accepted source evidence.
-- This migration does not create jobs, alter evidence, or admit facts.
CREATE OR REPLACE FUNCTION public.read_accepted_characteristic_evidence_batch(
  p_after uuid DEFAULT NULL,
  p_limit integer DEFAULT 25
)
RETURNS TABLE (
  listing_id uuid,
  property_type text,
  transaction_type text,
  bedrooms text,
  bathrooms text,
  parking text,
  year_built_range text,
  accepted_observations jsonb
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $function$
BEGIN
  IF p_limit IS NULL OR p_limit < 1 OR p_limit > 100 THEN
    RAISE EXCEPTION 'batch size must be between 1 and 100' USING ERRCODE = '22023';
  END IF;
  RETURN QUERY
  SELECT l.id, l.property_type::text, l.transaction_type::text,
    l.bedrooms::text, l.bathrooms::text, l.parking::text, l.year_built_range::text,
    COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'observation_id', o.id,
        'source_name', o.source_name,
        'source_listing_id', o.source_listing_id,
        'source_observation_id', o.source_observation_id,
        'source_observed_at', o.source_observed_at,
        'result_revision', o.result_revision,
        'raw_evidence', jsonb_build_object(
          'description', e.raw_input->'description',
          'raw_bedrooms', e.raw_input->'raw_bedrooms',
          'raw_bathrooms', e.raw_input->'raw_bathrooms',
          'raw_parking', e.raw_input->'raw_parking',
          'raw_year_built', e.raw_input->'raw_year_built',
          'raw_detail_attributes', e.raw_input->'raw_detail_attributes',
          'raw_insight_attributes', e.raw_input->'raw_insight_attributes',
          'raw_source_attributes', e.raw_input->'raw_source_attributes',
          'raw_jsonld', e.raw_input->'raw_jsonld'
        )
      ) ORDER BY o.source_observed_at, o.id)
      FROM public.listing_source_observations o
      LEFT JOIN twuanis_canonical_private.csv_source_evidence e
        ON e.source_name = o.source_name
       AND e.source_listing_id = o.source_listing_id
       AND e.source_observation_id = o.source_observation_id
      WHERE o.listing_id = l.id AND o.outcome = 'accepted'
    ), '[]'::jsonb)
  FROM public.listings l
  WHERE l.listing_status = 'active'
    AND l.canonical_domain_version = 1
    AND l.property_type IN ('House', 'Condo', 'Cabin')
    AND l.transaction_type IN ('sale', 'rent')
    AND (p_after IS NULL OR l.id > p_after)
  ORDER BY l.id
  LIMIT p_limit;
END
$function$;

REVOKE ALL ON FUNCTION public.read_accepted_characteristic_evidence_batch(uuid, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.read_accepted_characteristic_evidence_batch(uuid, integer) TO service_role;
