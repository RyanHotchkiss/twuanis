-- Fixed Owner-approved thresholds. This migration only defines screening;
-- enforcement, review, and production activation require separate integration.
CREATE OR REPLACE FUNCTION twuanis_canonical_private.screen_listing_price_threshold(
  p_transaction text, p_property_type text, p_currency text, p_amount numeric
) RETURNS jsonb
LANGUAGE plpgsql IMMUTABLE
SET search_path = pg_catalog, pg_temp
AS $function$
DECLARE v_min numeric; v_max numeric;
BEGIN
  IF p_transaction NOT IN ('sale','rent') OR p_transaction IS NULL
     OR p_currency NOT IN ('USD','CRC') OR p_currency IS NULL
     OR p_amount IS NULL OR p_amount IN ('NaN'::numeric, 'Infinity'::numeric, '-Infinity'::numeric)
     OR p_property_type IS NULL OR btrim(p_property_type) = '' THEN
    RETURN jsonb_build_object('status','INVALID_INPUT');
  END IF;
  IF p_transaction = 'sale' THEN
    v_min := CASE p_currency WHEN 'USD' THEN 10000 ELSE 5000000 END;
    v_max := CASE p_currency WHEN 'USD' THEN 10000000 ELSE 5000000000 END;
  ELSE
    v_min := CASE p_currency WHEN 'USD' THEN 250 ELSE 125000 END;
    IF p_property_type = 'Commercial Property' THEN
      v_max := CASE p_currency WHEN 'USD' THEN 10000 ELSE 5000000 END;
    ELSE
      v_max := CASE p_currency WHEN 'USD' THEN 2000 ELSE 1000000 END;
    END IF;
  END IF;
  RETURN jsonb_build_object('status',CASE WHEN p_amount < v_min THEN 'BELOW_MINIMUM' WHEN p_amount > v_max THEN 'OWNER_REVIEW' ELSE 'PASS' END,'minimum',v_min,'maximum',v_max);
END
$function$;
