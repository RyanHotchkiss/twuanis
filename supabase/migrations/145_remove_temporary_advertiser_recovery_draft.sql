-- DRAFT: owner review and separate production activation required.
-- The inspected production object is a zero-argument procedure owned by
-- postgres. Do not alter recovered listings or the permanent recovery function.
DO $check$
BEGIN
 IF EXISTS (
  SELECT 1 FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid=p.pronamespace
  WHERE n.nspname='twuanis_canonical_private' AND p.proname='recover_remaining_advertisers'
   AND (p.prokind<>'p' OR pg_catalog.pg_get_function_identity_arguments(p.oid)<>'' OR pg_catalog.pg_get_userbyid(p.proowner)<>'postgres')
 ) THEN RAISE EXCEPTION 'temporary advertiser recovery object differs from inspected production definition'; END IF;
 IF pg_catalog.to_regprocedure('twuanis_canonical_private.recover_remaining_advertisers()') IS NOT NULL AND NOT coalesce((SELECT pg_catalog.md5(pg_catalog.pg_get_functiondef(p.oid))='8914e34d565259295f0d0dbeab0e124a' AND p.prosecdef AND p.proconfig=ARRAY['search_path=pg_catalog'] AND pg_catalog.pg_get_userbyid(p.proowner)='postgres' AND p.proacl::text='{postgres=X/postgres,service_role=X/postgres}' FROM pg_catalog.pg_proc p WHERE p.oid=pg_catalog.to_regprocedure('public.recover_listing_advertiser_attribution(uuid,bigint)')),false) THEN
  RAISE EXCEPTION 'permanent advertiser recovery prerequisite missing or changed';
 END IF;
END $check$;
DROP PROCEDURE IF EXISTS twuanis_canonical_private.recover_remaining_advertisers();
