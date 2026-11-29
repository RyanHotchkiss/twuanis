BEGIN;

-- 1. Install the recognition function temporarily.

CREATE FUNCTION
    twuanis_canonical_private.evaluate_starting_price_currency(
        p_description text,
        p_amount numeric,
        p_currency text,
        p_construction_area numeric
    )
RETURNS jsonb
LANGUAGE sql
IMMUTABLE
SET search_path TO 'pg_catalog'
AS $function$

WITH candidates AS (
    SELECT
        upper(m[1]) AS currency_token,
        m[2] AS raw_amount,
        m[3] AS raw_area
    FROM regexp_matches(
        coalesce(p_description, ''),
        '(?:desde|starting[[:space:]]+at|from)[[:space:]]*(USD|CRC|US[$]|[$]|₡)[[:space:]]*([0-9]+(?:[,.][0-9]+)*)[[:space:]]*•[[:space:]]*([0-9]+(?:[.,][0-9]+)?)[[:space:]]*m²[[:space:]]+habitables',
        'gi'
    ) AS m
),
interpreted AS (
    SELECT
        *,
        CASE
            WHEN raw_amount ~ '^[0-9]+$'
                THEN raw_amount::numeric
            WHEN raw_amount ~ '^[0-9]{1,3}(,[0-9]{3})+$'
                THEN replace(raw_amount, ',', '')::numeric
            WHEN raw_amount ~ '^[0-9]{1,3}([.][0-9]{3})+$'
                THEN replace(raw_amount, '.', '')::numeric
            ELSE NULL
        END AS candidate_amount,
        replace(raw_area, ',', '.')::numeric
            AS candidate_area,
        CASE
            WHEN currency_token IN ('USD', 'US$')
                THEN 'USD'
            WHEN currency_token IN ('CRC', '₡')
                THEN 'CRC'
            ELSE NULL
        END AS explicit_currency
    FROM candidates
),
matched AS (
    SELECT *
    FROM interpreted
    WHERE candidate_amount = p_amount
      AND candidate_area = p_construction_area
),
classified AS (
    SELECT
        *,
        CASE
            WHEN explicit_currency IS NOT NULL
             AND explicit_currency <> p_currency
                THEN true
            WHEN currency_token = '$'
             AND p_currency = 'CRC'
                THEN true
            ELSE false
        END AS currency_discrepancy
    FROM matched
)
SELECT jsonb_build_object(
    'rule', 'STARTING_PRICE_CURRENCY_V1',
    'price_semantics', 'STARTING_PRICE',
    'matching_configuration_count', count(*),
    'currency_discrepancy',
        count(*) = 1
        AND coalesce(bool_or(currency_discrepancy), false),
    'matched_evidence',
        coalesce(
            jsonb_agg(to_jsonb(classified)),
            '[]'::jsonb
        )
)
FROM classified;

$function$;


REVOKE ALL ON FUNCTION
    twuanis_canonical_private.evaluate_starting_price_currency(
        text, numeric, text, numeric
    )
FROM PUBLIC, anon, authenticated, service_role;


-- 2. Preserve the original evaluator definition
--    and listing state for comparison.

CREATE TEMP TABLE price_test_original_evaluator AS
SELECT pg_get_functiondef(
    'twuanis_canonical_private.decide_listing_price_v4(public.listings)'::regprocedure
) AS definition;


CREATE TEMP TABLE price_test_baseline AS
SELECT
    l.id,
    l.current_price,
    l.currency,
    l.construction_area,
    l.canonical_revision,
    l.listing_status,
    twuanis_canonical_private
        .decide_listing_price_v4(l) AS decision,
    EXISTS (
        SELECT 1
        FROM public.analytically_eligible_marketplace_listings e
        WHERE e.id = l.id
    ) AS analytical_eligible
FROM public.listings l
WHERE l.id IN (
    '8f1c4f3e-93c0-4875-8db4-140086f6eda1',
    '9142f8c7-f80e-4d14-81ea-d0521ec125f4',
    'd9483d10-8410-4dc3-94c7-20111272ca87'
);


-- 3. Extend the existing evaluator without
--    reconstructing its existing decision rules.

DO $migration$
DECLARE
    original_definition text;
    corrected_definition text;
    original_fragment text :=
        'analytical_eligible := publication_allowed;';
    replacement_fragment text;
BEGIN

    SELECT definition
    INTO STRICT original_definition
    FROM price_test_original_evaluator;

    replacement_fragment := $replacement$

    analytical_eligible := publication_allowed;

    IF decision->>'assertion_kind'
        = 'retained_source_asking_price'
       AND l.transaction_type = 'sale'
       AND decision->>'retained_evidence' IS NOT NULL
       AND decision->>'source_observation' IS NOT NULL
    THEN

        DECLARE
            retained_description text;
            starting_price_evidence jsonb;
            starting_price_conflict boolean;
        BEGIN

            SELECT e.raw_input->>'description'
            INTO retained_description
            FROM twuanis_canonical_private.csv_source_evidence e
            JOIN public.listing_source_observations o
                ON o.source_observation_id =
                   e.source_observation_id
               AND o.source_name = e.source_name
               AND o.source_listing_id =
                   e.source_listing_id
            WHERE e.id =
                (decision->>'retained_evidence')::uuid
              AND o.id =
                (decision->>'source_observation')::uuid
              AND o.listing_id = l.id
              AND o.source_name = l.source_name
              AND o.source_listing_id =
                  l.source_listing_id
              AND o.outcome = 'accepted'
              AND o.result_revision <=
                  l.canonical_revision;

            IF FOUND THEN

                starting_price_evidence :=
                    twuanis_canonical_private
                    .evaluate_starting_price_currency(
                        retained_description,
                        l.current_price::numeric,
                        l.currency::text,
                        l.construction_area::numeric
                    );

                starting_price_conflict := coalesce(
                    (
                        starting_price_evidence
                        ->>'currency_discrepancy'
                    )::boolean,
                    false
                );

                decision := decision || jsonb_build_object(
                    'starting_price_evidence',
                    starting_price_evidence
                );

                IF starting_price_conflict THEN

                    analytical_eligible := false;

                    review_reasons := array_append(
                        review_reasons,
                        'PRICE_STARTING_CURRENCY_DISCREPANCY'
                    );

                    supplementary_review_reasons :=
                        array_append(
                            supplementary_review_reasons,
                            'PRICE_STARTING_CURRENCY_DISCREPANCY'
                        );

                    IF integrity_status = 'APPROVED' THEN
                        integrity_status := 'REVIEW_REQUIRED';
                    END IF;

                    decision := decision || jsonb_build_object(
                        'review_reasons',
                            to_jsonb(review_reasons),
                        'reasons',
                            coalesce(
                                decision->'reasons',
                                '[]'::jsonb
                            ) || jsonb_build_array(
                                'PRICE_STARTING_CURRENCY_DISCREPANCY'
                            ),
                        'supplementary_reasons',
                            coalesce(
                                decision->'supplementary_reasons',
                                '[]'::jsonb
                            ) || jsonb_build_array(
                                'PRICE_STARTING_CURRENCY_DISCREPANCY'
                            )
                    );

                END IF;

            END IF;

        END;

    END IF;

    $replacement$;

    -- Require exactly one matching assignment.
    -- Abort rather than modifying an unexpected definition.

    IF (
        SELECT count(*)
        FROM regexp_matches(
            original_definition,
            'analytical_eligible[[:space:]]*:=[[:space:]]*publication_allowed[[:space:]]*;',
            'g'
        )
    ) <> 1 THEN

        RAISE EXCEPTION
            'EXPECTED_EVALUATOR_ASSIGNMENT_NOT_FOUND';

    END IF;

    corrected_definition := regexp_replace(
        original_definition,
        'analytical_eligible[[:space:]]*:=[[:space:]]*publication_allowed[[:space:]]*;',
        replacement_fragment
    );

    EXECUTE corrected_definition;

END;
$migration$;


-- 4. Assert that the corrected evaluator is installed
--    and produces the required direct decision.

DO $verification$
DECLARE
    d jsonb;
BEGIN

    IF strpos(
        pg_get_functiondef(
            'twuanis_canonical_private.decide_listing_price_v4(public.listings)'::regprocedure
        ),
        'PRICE_STARTING_CURRENCY_DISCREPANCY'
    ) = 0 THEN

        RAISE EXCEPTION
            'CORRECTED_EVALUATOR_NOT_INSTALLED';

    END IF;

    SELECT twuanis_canonical_private
        .decide_listing_price_v4(l)
    INTO STRICT d
    FROM public.listings l
    WHERE l.id =
        '8f1c4f3e-93c0-4875-8db4-140086f6eda1';

    IF d->>'status' IS DISTINCT FROM 'REVIEW_REQUIRED'
       OR d->>'publication_allowed' IS DISTINCT FROM 'true'
       OR d->>'analytical_eligible' IS DISTINCT FROM 'false'
       OR d->>'mandatory_review_required'
          IS DISTINCT FROM 'false'
    THEN

        RAISE EXCEPTION
            'CORRECTED_DIRECT_DECISION_FAILED: %', d;

    END IF;

END;
$verification$;


-- 5. Invalidate the previous approval.

SELECT twuanis_canonical_private
    .invalidate_current_price_integrity(
        '8f1c4f3e-93c0-4875-8db4-140086f6eda1'::uuid
    );


-- 6. Record and refresh the corrected decision
--    through the existing persistence mechanism.

CREATE TEMP TABLE price_test_persistence AS
SELECT twuanis_canonical_private
    .process_pending_price_integrity(
        '8f1c4f3e-93c0-4875-8db4-140086f6eda1'::uuid
    ) AS result;


-- 7. Capture the actual resulting state.

CREATE TEMP TABLE price_test_final AS
SELECT
    l.id,
    l.current_price,
    l.currency,
    l.construction_area,
    l.canonical_revision,
    l.listing_status,
    twuanis_canonical_private
        .decide_listing_price_v4(l) AS decision,
    EXISTS (
        SELECT 1
        FROM public.analytically_eligible_marketplace_listings e
        WHERE e.id = l.id
    ) AS analytical_eligible
FROM public.listings l
WHERE l.id IN (
    '8f1c4f3e-93c0-4875-8db4-140086f6eda1',
    '9142f8c7-f80e-4d14-81ea-d0521ec125f4',
    'd9483d10-8410-4dc3-94c7-20111272ca87'
);


-- 8. Verify persistence and preservation.

DO $verification$
DECLARE
    p jsonb;
BEGIN

    SELECT result
    INTO STRICT p
    FROM price_test_persistence;

    IF p->>'processing_status'
           IS DISTINCT FROM 'COMPLETED'
       OR p->>'integrity_status'
           IS DISTINCT FROM 'REVIEW_REQUIRED'
       OR p->>'analytical_eligible'
           IS DISTINCT FROM 'false'
       OR p->>'recorded_analytical_eligible'
           IS DISTINCT FROM 'false'
       OR p->>'evaluation_performed'
           IS DISTINCT FROM 'true'
    THEN

        RAISE EXCEPTION
            'PERSISTENCE_VERIFICATION_FAILED: %', p;

    END IF;

    IF (SELECT count(*) FROM price_test_final) <> 3
       OR (SELECT count(*) FROM price_test_baseline) <> 3
    THEN

        RAISE EXCEPTION
            'EXPECTED_THREE_LISTINGS';

    END IF;

    IF EXISTS (
        SELECT 1
        FROM price_test_final f
        JOIN price_test_baseline b ON b.id = f.id
        WHERE f.current_price IS DISTINCT FROM b.current_price
           OR f.currency IS DISTINCT FROM b.currency
           OR f.construction_area
               IS DISTINCT FROM b.construction_area
           OR f.canonical_revision
               IS DISTINCT FROM b.canonical_revision
           OR f.listing_status
               IS DISTINCT FROM b.listing_status
           OR f.decision->>'publication_allowed'
               IS DISTINCT FROM
                  b.decision->>'publication_allowed'
    ) THEN

        RAISE EXCEPTION
            'CANONICAL_STATE_OR_PUBLICATION_CHANGED';

    END IF;

    IF NOT EXISTS (
        SELECT 1
        FROM price_test_final
        WHERE id =
            '8f1c4f3e-93c0-4875-8db4-140086f6eda1'
          AND analytical_eligible = false
          AND listing_status = 'active'
          AND decision->>'publication_allowed' = 'true'
    ) THEN

        RAISE EXCEPTION
            'AFFECTED_LISTING_NOT_EXCLUDED';

    END IF;

    IF (
        SELECT count(*)
        FROM price_test_final
        WHERE id IN (
            '9142f8c7-f80e-4d14-81ea-d0521ec125f4',
            'd9483d10-8410-4dc3-94c7-20111272ca87'
        )
        AND analytical_eligible = true
        AND decision->>'publication_allowed' = 'true'
        AND decision->>'analytical_eligible' = 'true'
    ) <> 2 THEN

        RAISE EXCEPTION
            'USD_LISTING_ELIGIBILITY_CHANGED';

    END IF;

END;
$verification$;


-- 9. Return the complete verification result.

SELECT jsonb_pretty(
    jsonb_build_object(
        'test_status', 'PASSED',
        'corrected_evaluator_installed', true,
        'persistence',
            (SELECT result FROM price_test_persistence),
        'listings',
            (
                SELECT jsonb_agg(
                    jsonb_build_object(
                        'listing_id', f.id,
                        'price', f.current_price,
                        'currency', f.currency,
                        'construction_area', f.construction_area,
                        'canonical_revision', f.canonical_revision,
                        'listing_status', f.listing_status,
                        'integrity_status',
                            f.decision->>'status',
                        'publication_allowed',
                            f.decision->>'publication_allowed',
                        'previous_analytical_eligibility',
                            b.analytical_eligible,
                        'current_analytical_eligibility',
                            f.analytical_eligible,
                        'review_reasons',
                            f.decision->'review_reasons',
                        'starting_price_evidence',
                            f.decision->'starting_price_evidence'
                    )
                    ORDER BY f.currency, f.id
                )
                FROM price_test_final f
                JOIN price_test_baseline b ON b.id = f.id
            )
    )
) AS verification_result;


-- 10. Roll back every change.

COMMIT;