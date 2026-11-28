-- Read only. Returns extracted labels only for the latest accepted observation
-- of active imported canonical listings. Raw source text stays private.
CREATE OR REPLACE FUNCTION public.read_supplementary_presentation_batch(p_listing_ids uuid[])
RETURNS TABLE(listing_id uuid, semantic_characteristics jsonb)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $function$
BEGIN
  IF p_listing_ids IS NULL OR cardinality(p_listing_ids) > 100 OR array_position(p_listing_ids,NULL) IS NOT NULL THEN
    RAISE EXCEPTION 'up to 100 listing IDs required' USING ERRCODE = '22023';
  END IF;
  RETURN QUERY
  SELECT l.id, COALESCE((SELECT jsonb_agg(jsonb_build_object('dimension',x->'dimension','ontology_term_id',x->'ontology_term_id','label_en',x->'label_en','label_es',x->'label_es')) FROM jsonb_array_elements(CASE WHEN jsonb_typeof(e.semantic_characteristics)='array' THEN e.semantic_characteristics ELSE '[]'::jsonb END) x WHERE x->>'dimension' IN ('utility','environment','terrain','accessibility')), '[]'::jsonb)
  FROM public.listings l
  JOIN LATERAL (
    SELECT o.id FROM public.listing_source_observations o
    WHERE o.listing_id=l.id AND o.source_name=l.source_name
      AND o.source_listing_id=l.source_listing_id AND o.outcome='accepted'
    ORDER BY o.result_revision DESC NULLS LAST, o.source_observed_at DESC NULLS LAST,
      o.processed_at DESC NULLS LAST, o.id DESC LIMIT 1
  ) current_observation ON true
  JOIN LATERAL (
    SELECT se.semantic_characteristics FROM public.listing_supplementary_evidence se
    WHERE se.listing_id=l.id AND se.observation_id=current_observation.id
      AND se.source_name=l.source_name AND se.source_listing_id=l.source_listing_id
      AND se.extractor_version=2
    ORDER BY se.extracted_at DESC, se.id DESC LIMIT 1
  ) e ON true
  WHERE l.id=ANY(p_listing_ids) AND l.listing_status='active'
    AND l.canonical_domain_version=1 AND l.listing_origin='imported';
END
$function$;
REVOKE ALL ON FUNCTION public.read_supplementary_presentation_batch(uuid[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.read_supplementary_presentation_batch(uuid[]) TO service_role;
