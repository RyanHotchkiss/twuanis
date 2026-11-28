-- Draft: guards the exact installed function definition. Do not apply until
-- compatibility, security and transactional verification are complete.
DO $migration$
DECLARE
  definition text;
  corrected text;
  old_replay text := $before$'{""replayed"":true}'$before$;
  old_restore text := $before$'{""lifecycle"":{""event"":""restore"",""reason"":""observed again at source""}}'$before$;
  old_publish text := $before$'{""lifecycle"":{""event"":""publish"",""duration_seconds"":""7776000"",""reason"":""observed again at source""}}'$before$;
BEGIN
  SELECT pg_get_functiondef('public.ingest_canonical_source_observation(uuid,jsonb)'::regprocedure) INTO definition;
  IF md5(definition) <> '4d86c44efa4b3a4d224fc74924086f40' THEN
    RAISE EXCEPTION 'Installed source-ingestion function differs from reviewed definition';
  END IF;
  IF strpos(definition,old_replay)=0 OR strpos(definition,old_restore)=0 OR strpos(definition,old_publish)=0
     OR (SELECT count(*) FROM regexp_matches(definition, $pattern$'[^']*""[^']*'$pattern$, 'g')) <> 3 THEN
    RAISE EXCEPTION 'Expected source-ingestion JSON literal set differs';
  END IF;
  corrected:=replace(definition,old_replay,$after$'{"replayed":true}'$after$);
  corrected:=replace(corrected,old_restore,$after$'{"lifecycle":{"event":"restore","reason":"observed again at source"}}'$after$);
  corrected:=replace(corrected,old_publish,$after$'{"lifecycle":{"event":"publish","duration_seconds":"7776000","reason":"observed again at source"}}'$after$);
  EXECUTE corrected;
END
$migration$;
