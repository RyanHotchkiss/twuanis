#!/usr/bin/env python3
"""Disposable PostgreSQL fixture; never connects to production."""
import json, shutil, subprocess, tempfile
from pathlib import Path
root=Path(__file__).resolve().parents[2]
work=Path(tempfile.mkdtemp(prefix='.advertiser-test-',dir=root)); data=work/'data'; sock=work/'sock';sock.mkdir();started=False
def run(args,**kw):
 p=subprocess.run(args,text=True,stdout=subprocess.PIPE,stderr=subprocess.PIPE,**kw)
 if p.returncode: raise RuntimeError(p.stderr)
 return p.stdout.strip()
try:
 run(['initdb','-D',str(data),'--auth=trust','--no-locale','--encoding=UTF8'])
 run(['pg_ctl','-D',str(data),'-l',str(work/'log'),'-o',f'-F -k {sock} -p 55447 -c listen_addresses=','start']);started=True
 db=['psql','-X','-h',str(sock),'-p','55447','-d','postgres','-v','ON_ERROR_STOP=1']
 def sql(q):return run(db+['-qAt'],input=q)
 sql('CREATE ROLE anon;CREATE ROLE authenticated;CREATE ROLE service_role;CREATE ROLE authenticator;CREATE ROLE supabase_admin;')
 restored=subprocess.run(db[:-2]+['-f',str(root/'supabase/backups/production-schema-2026-11-19.sql')],text=True,stdout=subprocess.PIPE,stderr=subprocess.PIPE)
 errors=[x for x in restored.stderr.splitlines() if 'ERROR:' in x]
 if not errors or any('supabase_vault' not in x for x in errors):raise RuntimeError('\n'.join(errors))
 sql("ALTER TABLE public.listings ADD COLUMN advertiser_name text, ADD COLUMN advertiser_type text;")
 # Install the checksum-verified inspected guard only in this disposable fixture.
 sql("DO $$ BEGIN IF NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='postgres') THEN CREATE ROLE postgres SUPERUSER; END IF; END $$;")
 guard=json.loads((root/'docs/database-reference/duplicate-admission-guard-production.json').read_text())
 sql(guard['definition'])
 sql('ALTER FUNCTION twuanis_canonical_private.guard_duplicate_admission() OWNER TO postgres;')
 sql('REVOKE ALL ON FUNCTION twuanis_canonical_private.guard_duplicate_admission() FROM PUBLIC,anon,authenticated,service_role;')
 migration=(root/'supabase/migrations/143_advertiser_attribution_evidence_draft.sql').read_text()
 sql('GRANT EXECUTE ON FUNCTION twuanis_canonical_private.guard_duplicate_admission() TO authenticated;')
 guard_mismatch=subprocess.run(db+['-qAt'],input=migration,text=True,stdout=subprocess.PIPE,stderr=subprocess.PIPE)
 assert guard_mismatch.returncode!=0 and 'approved duplicate-admission guard prerequisite missing or changed' in guard_mismatch.stderr,guard_mismatch.stderr
 sql('REVOKE EXECUTE ON FUNCTION twuanis_canonical_private.guard_duplicate_admission() FROM authenticated;')
 print('PASS: altered guard permissions stop migration before changes')
 sql((root/'supabase/migrations/143_advertiser_attribution_evidence_draft.sql').read_text())
 sql((root/'supabase/migrations/143_advertiser_attribution_evidence_draft.sql').read_text())
 sql("CREATE PROCEDURE twuanis_canonical_private.recover_remaining_advertisers() LANGUAGE plpgsql AS $$ BEGIN NULL; END $$; ALTER PROCEDURE twuanis_canonical_private.recover_remaining_advertisers() OWNER TO postgres;")
 cleanup=(root/'supabase/migrations/145_remove_temporary_advertiser_recovery_draft.sql').read_text()
 premature=subprocess.run(db+['-qAt'],input=cleanup,text=True,stdout=subprocess.PIPE,stderr=subprocess.PIPE)
 assert premature.returncode!=0 and 'permanent advertiser recovery prerequisite missing or changed' in premature.stderr,premature.stderr
 assert sql("SELECT to_regprocedure('twuanis_canonical_private.recover_remaining_advertisers()') IS NOT NULL")=='t'
 print('PASS: cleanup refuses to remove the temporary procedure without the permanent recovery function')
 recovery=(root/'supabase/migrations/144_reconcile_advertiser_recovery_draft.sql').read_text()
 sql(recovery);sql(recovery)
 assert sql("SELECT md5(pg_get_functiondef('public.recover_listing_advertiser_attribution(uuid,bigint)'::regprocedure))")=='8914e34d565259295f0d0dbeab0e124a'
 assert sql("SELECT has_function_privilege('service_role','public.recover_listing_advertiser_attribution(uuid,bigint)','EXECUTE') AND NOT has_function_privilege('authenticated','public.recover_listing_advertiser_attribution(uuid,bigint)','EXECUTE')")=='t'
 sql("REVOKE EXECUTE ON FUNCTION public.recover_listing_advertiser_attribution(uuid,bigint) FROM service_role;")
 mismatch=subprocess.run(db+['-qAt'],input=recovery,text=True,stdout=subprocess.PIPE,stderr=subprocess.PIPE)
 assert mismatch.returncode!=0 and 'installed advertiser recovery definition or permissions differ' in mismatch.stderr,mismatch.stderr
 sql("GRANT EXECUTE ON FUNCTION public.recover_listing_advertiser_attribution(uuid,bigint) TO service_role;")
 print('PASS: exact recovery function installs only when absent, checks permissions, and preserves an existing definition')
 sql(cleanup);sql(cleanup)
 assert sql("SELECT to_regprocedure('twuanis_canonical_private.recover_remaining_advertisers()') IS NULL")=='t'
 assert sql("SELECT to_regprocedure('public.recover_listing_advertiser_attribution(uuid,bigint)') IS NOT NULL")=='t'
 print('PASS: temporary recovery cleanup is scoped, preserves the permanent function and is repeatable')
 sql("""BEGIN; SET LOCAL session_replication_role=replica;
 INSERT INTO public.listings(id,canonical_domain_version,canonical_revision,listing_origin,listing_source_type,listing_status,source_name,source_listing_id,title,agency_name,listing_agent_name,published_at) VALUES ('a0000000-0000-4000-8000-000000000001',1,1,'imported','realtor','active','encuentra24','123','Fixture','Established agency','Established agent','2026-01-01Z');
 INSERT INTO twuanis_canonical_private.csv_source_evidence(id,source_name,source_listing_id,source_observation_id,source_observed_at,raw_input,unresolved_review) VALUES ('a0000000-0000-4000-8000-000000000002','encuentra24','123','obs','2026-01-01Z','{"raw_jsonld":"[{\\"offers\\":{\\"seller\\":{\\"name\\":\\"Jabes Real Estate\\"}}}]"}','{"status":"unresolved","canonical_authority":false}');
 INSERT INTO public.listing_source_observations(id,source_name,source_listing_id,source_observation_id,source_observed_at,listing_id,outcome,payload_fingerprint,result_revision) VALUES ('a0000000-0000-4000-8000-000000000003','encuentra24','123','obs','2026-01-01Z','a0000000-0000-4000-8000-000000000001','accepted',repeat('a',64),1); COMMIT;""")
 call="SELECT public.apply_source_advertiser_name('a0000000-0000-4000-8000-000000000001','a0000000-0000-4000-8000-000000000002',1)::text;"
 sql("BEGIN; SET LOCAL session_replication_role=replica; UPDATE public.listings SET published_at=NULL WHERE id='a0000000-0000-4000-8000-000000000001'; COMMIT;")
 blocked=subprocess.run(db+['-qAt'],input='SET ROLE service_role; '+call,text=True,stdout=subprocess.PIPE,stderr=subprocess.PIPE)
 assert blocked.returncode != 0 and 'attribution update changed unrelated listing fields' in blocked.stderr,blocked.stderr
 assert sql("SELECT advertiser_name IS NULL AND published_at IS NULL FROM public.listings WHERE id='a0000000-0000-4000-8000-000000000001'")=='t'
 sql("BEGIN; SET LOCAL session_replication_role=replica; UPDATE public.listings SET published_at='2026-01-01Z' WHERE id='a0000000-0000-4000-8000-000000000001'; COMMIT;")
 print('PASS: unrelated trigger mutation causes atomic rollback')
 sql("""CREATE FUNCTION public.fixture_after_attribution() RETURNS trigger LANGUAGE plpgsql AS $$BEGIN IF OLD.advertiser_name IS NULL AND NEW.advertiser_name IS NOT NULL THEN UPDATE public.listings SET title='Unexpected trigger change' WHERE id=NEW.id; END IF; RETURN NEW; END$$;
 CREATE TRIGGER fixture_after_attribution AFTER UPDATE ON public.listings FOR EACH ROW EXECUTE FUNCTION public.fixture_after_attribution();""")
 after_blocked=subprocess.run(db+['-qAt'],input='SET ROLE service_role; '+call,text=True,stdout=subprocess.PIPE,stderr=subprocess.PIPE)
 assert after_blocked.returncode!=0 and 'attribution update changed unrelated listing fields' in after_blocked.stderr,after_blocked.stderr
 assert sql("SELECT advertiser_name IS NULL AND title='Fixture' FROM public.listings WHERE id='a0000000-0000-4000-8000-000000000001'")=='t'
 sql('DROP TRIGGER fixture_after_attribution ON public.listings; DROP FUNCTION public.fixture_after_attribution();')
 print('PASS: AFTER-trigger mutation causes atomic rollback')
 before_listing=sql("SELECT (to_jsonb(l)-'advertiser_name'-'advertiser_type'-'updated_at')::text FROM public.listings l WHERE id='a0000000-0000-4000-8000-000000000001'")
 before_evidence=sql("SELECT md5(to_jsonb(e)::text) FROM twuanis_canonical_private.csv_source_evidence e WHERE id='a0000000-0000-4000-8000-000000000002'")
 result=json.loads(sql('SET ROLE service_role; '+call));assert result['status']=='updated',result
 after_listing=sql("SELECT (to_jsonb(l)-'advertiser_name'-'advertiser_type'-'updated_at')::text FROM public.listings l WHERE id='a0000000-0000-4000-8000-000000000001'")
 if before_listing!=after_listing:
  before_values=json.loads(before_listing);after_values=json.loads(after_listing)
  raise AssertionError({k:[before_values.get(k),after_values.get(k)] for k in before_values.keys()|after_values.keys() if before_values.get(k)!=after_values.get(k)})
 assert before_evidence==sql("SELECT md5(to_jsonb(e)::text) FROM twuanis_canonical_private.csv_source_evidence e WHERE id='a0000000-0000-4000-8000-000000000002'")
 assert sql("SELECT agency_name||':'||listing_agent_name FROM public.listings WHERE id='a0000000-0000-4000-8000-000000000001'")=='Established agency:Established agent'
 assert sql("SELECT advertiser_name||':'||advertiser_type||':'||canonical_revision FROM public.listings WHERE id='a0000000-0000-4000-8000-000000000001'")=='Jabes Real Estate:unknown:1'
 assert json.loads(sql('SET ROLE service_role; '+call))['status']=='unchanged'
 print('PASS: accepted evidence updates advertiser name; preserves revision; repeat is idempotent')
 assert json.loads(sql('SET ROLE service_role; '+call.replace('apply_source_advertiser_name','apply_source_listing_agent')))['status']=='no_agent_evidence'
 print('PASS: absent agent evidence remains absent without blocking ingestion')
 def rejected(query, expected):
  proc=subprocess.run(db+['-qAt'],input=query,text=True,stdout=subprocess.PIPE,stderr=subprocess.PIPE)
  assert proc.returncode != 0 and expected in proc.stderr,proc.stderr
 rejected('SET ROLE authenticated; '+call,'permission denied')
 rejected('SET ROLE service_role; '+call.replace(',1)::text;',',2)::text;'),'stale canonical revision')
 rejected('SET ROLE service_role; '+call.replace('000000000002','000000000099'),'matching retained source evidence required')
 sql("""BEGIN; SET LOCAL session_replication_role=replica;
 INSERT INTO twuanis_canonical_private.csv_source_evidence(id,source_name,source_listing_id,source_observation_id,source_observed_at,raw_input,unresolved_review) VALUES ('a0000000-0000-4000-8000-000000000006','encuentra24','123','rejected','2026-01-03Z','{"raw_jsonld":[{"offers":{"seller":{"name":"Unaccepted"}}}]}','{"status":"unresolved","canonical_authority":false}');
 INSERT INTO public.listing_source_observations(id,source_name,source_listing_id,source_observation_id,source_observed_at,listing_id,outcome,payload_fingerprint,result_revision) VALUES ('a0000000-0000-4000-8000-000000000007','encuentra24','123','rejected','2026-01-03Z','a0000000-0000-4000-8000-000000000001','rejected',repeat('c',64),1); COMMIT;""")
 rejected('SET ROLE service_role; '+call.replace('000000000002','000000000006'),'accepted source observation required')
 print('PASS: unauthorized caller, stale revision, missing evidence and rejected observation are refused')
 sql("""BEGIN; SET LOCAL session_replication_role=replica;
 INSERT INTO twuanis_canonical_private.csv_source_evidence(id,source_name,source_listing_id,source_observation_id,source_observed_at,raw_input,unresolved_review) VALUES ('a0000000-0000-4000-8000-000000000008','other-source','123','other','2026-01-04Z','{"raw_jsonld":[]}','{"status":"unresolved","canonical_authority":false}');
 INSERT INTO auth.users(id) VALUES('a0000000-0000-4000-8000-000000000009');
 COMMIT;""")
 rejected('SET ROLE service_role; '+call.replace('000000000002','000000000008'),'matching retained source evidence required')
 sql("BEGIN; SET LOCAL session_replication_role=replica; UPDATE public.listings SET owner_id='a0000000-0000-4000-8000-000000000009' WHERE id='a0000000-0000-4000-8000-000000000001'; COMMIT;")
 rejected('SET ROLE service_role; '+call,'ownerless imported listing required')
 sql("BEGIN; SET LOCAL session_replication_role=replica; UPDATE public.listings SET owner_id=NULL WHERE id='a0000000-0000-4000-8000-000000000001'; COMMIT;")
 assert sql("SELECT title||':'||canonical_revision||':'||listing_status FROM public.listings WHERE id='a0000000-0000-4000-8000-000000000001'")=='Fixture:1:active'
 print('PASS: foreign source and customer ownership are refused; unrelated fixture values remain unchanged')
 sql("""BEGIN; SET LOCAL session_replication_role=replica;
 INSERT INTO twuanis_canonical_private.csv_source_evidence(id,source_name,source_listing_id,source_observation_id,source_observed_at,raw_input,unresolved_review) VALUES ('a0000000-0000-4000-8000-000000000004','encuentra24','123','obs2','2026-01-02Z','{"raw_jsonld":{"@graph":[{"offers":[{"seller":{"name":"Century 21 Occidente"}}]}]}}','{"status":"unresolved","canonical_authority":false}');
 INSERT INTO public.listing_source_observations(id,source_name,source_listing_id,source_observation_id,source_observed_at,listing_id,outcome,payload_fingerprint,result_revision) VALUES ('a0000000-0000-4000-8000-000000000005','encuentra24','123','obs2','2026-01-02Z','a0000000-0000-4000-8000-000000000001','accepted',repeat('b',64),1); COMMIT;""")
 conflict_call=call.replace('000000000002','000000000004')
 assert json.loads(sql('SET ROLE service_role; '+conflict_call))['status']=='review_required'
 assert json.loads(sql('SET ROLE service_role; '+conflict_call))['status']=='review_required'
 assert sql("SELECT count(*) FROM twuanis_canonical_private.advertiser_attribution_conflicts")=='1'
 assert sql("SELECT advertiser_name FROM public.listings WHERE id='a0000000-0000-4000-8000-000000000001'")=='Jabes Real Estate'
 print('PASS: conflicting accepted source names preserve existing identity and create one review record')
 sql("""BEGIN; SET LOCAL session_replication_role=replica;
 INSERT INTO twuanis_canonical_private.csv_source_evidence(id,source_name,source_listing_id,source_observation_id,source_observed_at,raw_input,unresolved_review) VALUES ('a0000000-0000-4000-8000-000000000010','encuentra24','123','obs3','2026-01-05Z','{"raw_jsonld":[]}','{"status":"unresolved","canonical_authority":false}');
 INSERT INTO public.listing_source_observations(id,source_name,source_listing_id,source_observation_id,source_observed_at,listing_id,outcome,payload_fingerprint,result_revision) VALUES ('a0000000-0000-4000-8000-000000000011','encuentra24','123','obs3','2026-01-05Z','a0000000-0000-4000-8000-000000000001','accepted',repeat('d',64),1); COMMIT;""")
 absent_call=call.replace('000000000002','000000000010')
 assert json.loads(sql('SET ROLE service_role; '+absent_call))['status']=='no_name'
 assert sql("SELECT advertiser_name||':'||agency_name||':'||listing_agent_name FROM public.listings WHERE id='a0000000-0000-4000-8000-000000000001'")=='Jabes Real Estate:Established agency:Established agent'
 assert sql("SELECT count(*) FROM twuanis_canonical_private.advertiser_attribution_conflicts")=='1'
 print('PASS: omitted subsequent advertiser evidence preserves existing name, agency, agent and conflict record')
 rejected('SET ROLE service_role; '+call,'source observation is not current')
 rejected('SET ROLE service_role; '+conflict_call,'source observation is not current')
 assert sql("SELECT count(*) FROM twuanis_canonical_private.advertiser_attribution_conflicts")=='1'
 print('PASS: older accepted observations cannot overwrite or duplicate current attribution')
 profile_url='https://www.encuentra24.com/costa-rica-es/user/profile/id/12345'
 for suffix,linked in [('030',True),('040',False)]:
  lid='a0000000-0000-4000-8000-000000000'+suffix; eid='b0000000-0000-4000-8000-000000000'+suffix; oid='c0000000-0000-4000-8000-000000000'+suffix
  profile_raw={'raw_jsonld':json.dumps([{'offers':{'seller':{'name':'Jabes Real Estate'}}}]),'agency_profile_id':'12345','raw_advertiser_profile_name':'Century 21 Occidente','raw_advertiser_profile_url':profile_url,'raw_advertiser_profile_links':json.dumps([{'url':profile_url if linked else 'https://www.encuentra24.com/unrelated'}])}
  sql("""BEGIN; SET LOCAL session_replication_role=replica;
   INSERT INTO public.listings(id,canonical_domain_version,canonical_revision,listing_origin,listing_source_type,listing_status,source_name,source_listing_id,title) VALUES ('%s',1,1,'imported','realtor','draft','encuentra24','%s','Profile fixture');
   INSERT INTO twuanis_canonical_private.csv_source_evidence(id,source_name,source_listing_id,source_observation_id,source_observed_at,raw_input,unresolved_review) VALUES ('%s','encuentra24','%s','profile-obs','2026-01-01Z',%s::jsonb,'{"status":"unresolved","canonical_authority":false}');
   INSERT INTO public.listing_source_observations(id,source_name,source_listing_id,source_observation_id,source_observed_at,listing_id,outcome,payload_fingerprint,result_revision) VALUES ('%s','encuentra24','%s','profile-obs','2026-01-01Z','%s','accepted',repeat('8',64),1); COMMIT;""" % (lid,suffix,eid,suffix,"'"+json.dumps(profile_raw).replace("'","''")+"'",oid,suffix,lid))
  result=json.loads(sql("SET ROLE service_role; SELECT public.apply_source_advertiser_name('%s','%s',1)::text;" % (lid,eid)))
  assert result['status']==('review_required' if linked else 'updated'),result
  name=sql("SELECT coalesce(advertiser_name,'<missing>') FROM public.listings WHERE id='%s';" % lid)
  assert name==('<missing>' if linked else 'Jabes Real Estate'),name
  if linked:
   agent_block=json.loads(sql("SET ROLE service_role; SELECT public.apply_source_listing_agent('%s','%s',1)::text;" % (lid,eid)))
   assert agent_block['status']=='review_required' and agent_block['reason']=='advertiser_identity_conflict',agent_block
   assert sql("SELECT listing_agent_name IS NULL FROM public.listings WHERE id='%s';" % lid)=='t'
 print('PASS: linked conflicting profile enters review; unlinked profile cannot override accepted seller evidence')
 # Synthetic database rows using the source IDs, outcomes, timestamps and
 # seller-name projections verified by a read-only production query. These are
 # not copies of the full immutable production evidence payloads.
 sql("""BEGIN; SET LOCAL session_replication_role=replica;
 INSERT INTO public.listings(id,canonical_domain_version,canonical_revision,listing_origin,listing_source_type,listing_status,source_name,source_listing_id,title,advertiser_name,advertiser_type,published_at) VALUES ('eff0ee3a-4bbf-4cec-ba63-04443dba820c',1,2,'imported','realtor','active','encuentra24','32361857','Casa a la venta en Ciudad Colón','Jabes Real Estate','unknown','2026-10-21Z');
 INSERT INTO twuanis_canonical_private.csv_source_evidence(id,source_name,source_listing_id,source_observation_id,source_observed_at,raw_input,unresolved_review) VALUES
 ('707ada11-d599-4695-a7f4-95ea786d92ff','encuentra24','32361857','be9e1a83-f139-4f9a-b810-a79e94904500','2026-10-21 14:03:13.874+00','{"raw_jsonld":[{"offers":{"seller":{"name":"Jabes Real Estate"}}}]}','{"status":"unresolved","canonical_authority":false}'),
 ('4f0aabcd-6d44-4ed0-8f57-a88a1e5bfebe','encuentra24','32361857','e1d8c3db-c907-4ae8-b2f7-c6bf8f1fe2dd','2026-11-26 09:01:49.443+00','{"raw_jsonld":[{"offers":{"seller":{"name":"Century 21 Occidente"}}}]}','{"status":"unresolved","canonical_authority":false}');
 INSERT INTO public.listing_source_observations(id,source_name,source_listing_id,source_observation_id,source_observed_at,listing_id,outcome,payload_fingerprint,result_revision) VALUES
 ('d3b9489b-20da-4b88-a6f2-7e05b1f1ecec','encuentra24','32361857','be9e1a83-f139-4f9a-b810-a79e94904500','2026-10-21 14:03:13.874+00','eff0ee3a-4bbf-4cec-ba63-04443dba820c','accepted',repeat('1',64),2),
 ('73e1caf8-cdab-497f-851f-14fa7aa3d1ea','encuentra24','32361857','e1d8c3db-c907-4ae8-b2f7-c6bf8f1fe2dd','2026-11-26 09:01:49.443+00','eff0ee3a-4bbf-4cec-ba63-04443dba820c','conflict',repeat('2',64),2); COMMIT;""")
 known_call="SELECT public.record_source_advertiser_conflict('eff0ee3a-4bbf-4cec-ba63-04443dba820c','4f0aabcd-6d44-4ed0-8f57-a88a1e5bfebe',2)::text;"
 known_before=sql("SELECT md5(to_jsonb(l)::text) FROM public.listings l WHERE id='eff0ee3a-4bbf-4cec-ba63-04443dba820c'")
 assert json.loads(sql('SET ROLE service_role; '+known_call))['status']=='review_required'
 assert json.loads(sql('SET ROLE service_role; '+known_call))['status']=='review_required'
 assert sql("SELECT count(*) FROM twuanis_canonical_private.advertiser_attribution_conflicts WHERE listing_id='eff0ee3a-4bbf-4cec-ba63-04443dba820c' AND evidence_id='4f0aabcd-6d44-4ed0-8f57-a88a1e5bfebe'")=='1'
 assert known_before==sql("SELECT md5(to_jsonb(l)::text) FROM public.listings l WHERE id='eff0ee3a-4bbf-4cec-ba63-04443dba820c'")
 rejected('SET ROLE service_role; '+known_call.replace('4f0aabcd-6d44-4ed0-8f57-a88a1e5bfebe','707ada11-d599-4695-a7f4-95ea786d92ff'),'conflicting source observation required')
 rejected('SET ROLE authenticated; '+known_call,'permission denied')
 print('PASS: retained Jabes/Century identity projection produces one conflict record without altering listing')
 agent_payload={'raw_property_agent_evidence':json.dumps({'section':'Agente asignado','name':'Explicit Agent','profile_url':'','photo_url':'https://example.invalid/agent.jpg'}),'listing_agent_name':'Explicit Agent','listing_agent_photo_url':'https://example.invalid/agent.jpg'}
 sql("""BEGIN; SET LOCAL session_replication_role=replica;
 INSERT INTO public.listings(id,canonical_domain_version,canonical_revision,listing_origin,listing_source_type,listing_status,source_name,source_listing_id,title) VALUES ('a0000000-0000-4000-8000-000000000020',1,1,'imported','realtor','draft','encuentra24','456','Agent fixture');
 INSERT INTO twuanis_canonical_private.csv_source_evidence(id,source_name,source_listing_id,source_observation_id,source_observed_at,raw_input,unresolved_review) VALUES ('a0000000-0000-4000-8000-000000000021','encuentra24','456','agent-obs','2026-01-01Z',%s::jsonb,'{"status":"unresolved","canonical_authority":false}');
 INSERT INTO public.listing_source_observations(id,source_name,source_listing_id,source_observation_id,source_observed_at,listing_id,outcome,payload_fingerprint,result_revision) VALUES ('a0000000-0000-4000-8000-000000000022','encuentra24','456','agent-obs','2026-01-01Z','a0000000-0000-4000-8000-000000000020','accepted',repeat('e',64),1); COMMIT;""" % ("'"+json.dumps(agent_payload).replace("'","''")+"'"))
 agent_call="SELECT public.apply_source_listing_agent('a0000000-0000-4000-8000-000000000020','a0000000-0000-4000-8000-000000000021',1)::text;"
 assert json.loads(sql('SET ROLE service_role; '+agent_call))['status']=='updated'
 assert sql("SELECT listing_agent_name||':'||listing_agent_photo_url||':'||canonical_revision FROM public.listings WHERE id='a0000000-0000-4000-8000-000000000020'")=='Explicit Agent:https://example.invalid/agent.jpg:1'
 assert json.loads(sql('SET ROLE service_role; '+agent_call))['status']=='unchanged'
 rejected('SET ROLE authenticated; '+agent_call,'permission denied')
 rejected('SET ROLE service_role; '+agent_call.replace(',1)::text;',',2)::text;'),'stale canonical revision')
 rejected('SET ROLE service_role; '+agent_call.replace('000000000021','000000000099'),'matching retained source evidence required')
 sql("BEGIN; SET LOCAL session_replication_role=replica; UPDATE public.listings SET owner_id='a0000000-0000-4000-8000-000000000009' WHERE id='a0000000-0000-4000-8000-000000000020'; COMMIT;")
 rejected('SET ROLE service_role; '+agent_call,'ownerless imported listing required')
 sql("BEGIN; SET LOCAL session_replication_role=replica; UPDATE public.listings SET owner_id=NULL WHERE id='a0000000-0000-4000-8000-000000000020'; COMMIT;")
 print('PASS: agent operation rejects stale, unmatched and customer-owned records')
 print('PASS: accepted property-specific agent evidence fills missing name and photo without an ID; repeat is idempotent')
 sql("BEGIN; SET LOCAL session_replication_role=replica; UPDATE public.listings SET listing_status='active', published_at='2026-01-01Z', listing_agent_name=NULL, listing_agent_photo_url=NULL WHERE id='a0000000-0000-4000-8000-000000000020'; COMMIT;")
 active_attempt=subprocess.run(db+['-qAt'],input='SET ROLE service_role; '+agent_call,text=True,stdout=subprocess.PIPE,stderr=subprocess.PIPE)
 if active_attempt.returncode:
  assert sql("SELECT listing_agent_name IS NULL AND listing_agent_photo_url IS NULL FROM public.listings WHERE id='a0000000-0000-4000-8000-000000000020'")=='t'
  print('ACTIVE-AGENT GUARD: rejected synthetic active listing; changes rolled back:',active_attempt.stderr.strip().splitlines()[-1])
 else:
  assert json.loads(active_attempt.stdout)['status']=='updated'
  print('ACTIVE-AGENT GUARD: accepted source-backed update on synthetic active listing')
  other_agent={'raw_property_agent_evidence':json.dumps({'section':'Agente asignado','name':'Different Agent','profile_url':'','photo_url':'https://example.invalid/other.jpg'}),'listing_agent_name':'Different Agent','listing_agent_photo_url':'https://example.invalid/other.jpg'}
  sql("""BEGIN; SET LOCAL session_replication_role=replica;
  INSERT INTO twuanis_canonical_private.csv_source_evidence(id,source_name,source_listing_id,source_observation_id,source_observed_at,raw_input,unresolved_review) VALUES ('a0000000-0000-4000-8000-000000000023','encuentra24','456','agent-obs2','2026-01-02Z',%s::jsonb,'{"status":"unresolved","canonical_authority":false}');
  INSERT INTO public.listing_source_observations(id,source_name,source_listing_id,source_observation_id,source_observed_at,listing_id,outcome,payload_fingerprint,result_revision) VALUES ('a0000000-0000-4000-8000-000000000024','encuentra24','456','agent-obs2','2026-01-02Z','a0000000-0000-4000-8000-000000000020','accepted',repeat('f',64),1); COMMIT;""" % ("'"+json.dumps(other_agent).replace("'","''")+"'"))
  agent_conflict=agent_call.replace('000000000021','000000000023')
  assert json.loads(sql('SET ROLE service_role; '+agent_conflict))['status']=='review_required'
  assert json.loads(sql('SET ROLE service_role; '+agent_conflict))['status']=='review_required'
  assert sql("SELECT count(*) FROM twuanis_canonical_private.advertiser_attribution_conflicts WHERE listing_id='a0000000-0000-4000-8000-000000000020' AND dimension='listing_agent'")=='1'
  assert sql("SELECT listing_agent_name||':'||listing_agent_photo_url FROM public.listings WHERE id='a0000000-0000-4000-8000-000000000020'")=='Explicit Agent:https://example.invalid/agent.jpg'
  print('PASS: conflicting agent name and photograph leave accepted values intact and create one review record')
  mismatched_agent={'raw_property_agent_evidence':json.dumps({'section':'Agente asignado','name':'Evidence Name','profile_url':'','photo_url':''}),'listing_agent_name':'Different Submitted Name'}
  sql("""BEGIN; SET LOCAL session_replication_role=replica;
  INSERT INTO twuanis_canonical_private.csv_source_evidence(id,source_name,source_listing_id,source_observation_id,source_observed_at,raw_input,unresolved_review) VALUES ('a0000000-0000-4000-8000-000000000025','encuentra24','456','agent-obs3','2026-01-03Z',%s::jsonb,'{"status":"unresolved","canonical_authority":false}');
  INSERT INTO public.listing_source_observations(id,source_name,source_listing_id,source_observation_id,source_observed_at,listing_id,outcome,payload_fingerprint,result_revision) VALUES ('a0000000-0000-4000-8000-000000000026','encuentra24','456','agent-obs3','2026-01-03Z','a0000000-0000-4000-8000-000000000020','accepted',repeat('9',64),1); COMMIT;""" % ("'"+json.dumps(mismatched_agent).replace("'","''")+"'"))
  rejected('SET ROLE service_role; '+agent_call.replace('000000000021','000000000025'),'agent name evidence mismatch')
  assert sql("SELECT listing_agent_name||':'||listing_agent_photo_url FROM public.listings WHERE id='a0000000-0000-4000-8000-000000000020'")=='Explicit Agent:https://example.invalid/agent.jpg'
  print('PASS: mismatched agent evidence is rejected without modifying established attribution')
  sql("""BEGIN; SET LOCAL session_replication_role=replica;
  INSERT INTO twuanis_canonical_private.csv_source_evidence(id,source_name,source_listing_id,source_observation_id,source_observed_at,raw_input,unresolved_review) VALUES ('a0000000-0000-4000-8000-000000000027','encuentra24','456','agency-obs','2026-01-04Z','{"agency_name":"Unverified Agency","agency_logo_url":"https://example.invalid/logo.jpg"}','{"status":"unresolved","canonical_authority":false}');
  INSERT INTO public.listing_source_observations(id,source_name,source_listing_id,source_observation_id,source_observed_at,listing_id,outcome,payload_fingerprint,result_revision) VALUES ('a0000000-0000-4000-8000-000000000028','encuentra24','456','agency-obs','2026-01-04Z','a0000000-0000-4000-8000-000000000020','accepted',repeat('7',64),1); COMMIT;""")
  agency_call="SELECT public.review_source_agency_attribution('a0000000-0000-4000-8000-000000000020','a0000000-0000-4000-8000-000000000027',1)::text;"
  assert json.loads(sql('SET ROLE service_role; '+agency_call))['status']=='review_required'
  assert json.loads(sql('SET ROLE service_role; '+agency_call))['status']=='review_required'
  assert sql("SELECT count(*) FROM twuanis_canonical_private.advertiser_attribution_conflicts WHERE listing_id='a0000000-0000-4000-8000-000000000020' AND dimension='agency'")=='1'
  assert sql("SELECT agency_name IS NULL AND agency_logo_url IS NULL FROM public.listings WHERE id='a0000000-0000-4000-8000-000000000020'")=='t'
  rejected('SET ROLE authenticated; '+agency_call,'permission denied')
  print('PASS: unverified agency evidence is retained once for review and does not create an affiliation')
  sql("""BEGIN; SET LOCAL session_replication_role=replica;
  UPDATE public.listings SET agency_name='Established Agency',advertiser_name='Established Agency',agency_logo_url=NULL WHERE id='a0000000-0000-4000-8000-000000000020';
  INSERT INTO twuanis_canonical_private.csv_source_evidence(id,source_name,source_listing_id,source_observation_id,source_observed_at,raw_input,unresolved_review) VALUES ('a0000000-0000-4000-8000-000000000029','encuentra24','456','agency-linked','2026-01-05Z','{"agency_name":"Established Agency","agency_logo_url":"https://example.invalid/logo.jpg","agency_profile_id":"123","raw_advertiser_profile_name":"Established Agency","raw_advertiser_profile_url":"https://www.encuentra24.com/profile/id/123","raw_advertiser_profile_links":[{"url":"https://www.encuentra24.com/profile/id/123"}]}','{"status":"unresolved","canonical_authority":false}');
  INSERT INTO public.listing_source_observations(id,source_name,source_listing_id,source_observation_id,source_observed_at,listing_id,outcome,payload_fingerprint,result_revision) VALUES ('a0000000-0000-4000-8000-000000000030','encuentra24','456','agency-linked','2026-01-05Z','a0000000-0000-4000-8000-000000000020','accepted',repeat('8',64),1); COMMIT;""")
  logo_call=agency_call.replace('000000000027','000000000029')
  assert json.loads(sql('SET ROLE service_role; '+logo_call))['status']=='updated'
  assert json.loads(sql('SET ROLE service_role; '+logo_call))['status']=='unchanged'
  assert sql("SELECT agency_logo_url FROM public.listings WHERE id='a0000000-0000-4000-8000-000000000020'")=='https://example.invalid/logo.jpg'
  print('PASS: linked evidence fills only the established agency missing logo and replays idempotently')

finally:
 if started:subprocess.run(['pg_ctl','-D',str(data),'-m','immediate','stop'],stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
 shutil.rmtree(work,ignore_errors=True)
