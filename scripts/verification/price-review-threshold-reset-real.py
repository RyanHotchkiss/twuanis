#!/usr/bin/env python3
"""Disposable Unix-socket PostgreSQL verification; never connects to production."""
import csv
import json
import os
import shutil
import subprocess
import tempfile
import time
from pathlib import Path

root = Path(__file__).resolve().parents[2]
fixture = Path(tempfile.mkdtemp(prefix='.price-integrity-local-', dir=root))
data, socket = fixture / 'data', fixture / 'socket'
socket.mkdir()
started = False

def run(args, **kwargs):
    result = subprocess.run(args, text=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE, **kwargs)
    if result.returncode: raise RuntimeError(result.stderr)
    return result

try:
    run(['initdb', '-D', str(data), '--auth=trust', '--no-locale', '--encoding=UTF8'])
    run(['pg_ctl', '-D', str(data), '-l', str(fixture / 'server.log'), '-o', f'-F -k {socket} -p 55438 -c listen_addresses=', 'start'])
    started = True
    db = ['psql', '-X', '-h', str(socket), '-p', '55438', '-d', 'postgres']
    def sql(statement):
        return run(db + ['-qAt', '-v', 'ON_ERROR_STOP=1'], input=statement).stdout.strip()
    sql('CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role; CREATE ROLE authenticator; CREATE ROLE supabase_admin;')
    restore = subprocess.run(db + ['-f', str(root / 'supabase/backups/production-schema-2026-11-19.sql')], text=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    errors = [line for line in restore.stderr.splitlines() if 'ERROR:' in line]
    if len(errors) != 2 or not all('supabase_vault' in line for line in errors):
        raise RuntimeError('Unexpected baseline restore errors: ' + '\n'.join(errors))
    sql('DROP TRIGGER IF EXISTS canonical_publication_price_integrity ON public.listings;')
    migration = (root / 'supabase/migrations/134_price_integrity_production_reconciliation.sql').read_text()
    # The old historical backup predates the supplied installed functions. Replace
    # functions only in this disposable fixture to reconstruct that installed state.
    sql(migration.replace('IF f IS NULL THEN EXECUTE', 'IF true THEN EXECUTE'))
    csv.field_size_limit(20_000_000)
    print('QUALIFICATION: older saved schema functions; installed production definitions were not available in this fixture.')
    with open(Path.home() / 'Desktop/Export dependencies and publication integration.csv',newline='') as source:
        installed=[r for r in csv.DictReader(source) if r['function_name'] in ('s3_command','s3_command_with_administrative_clear','s3_admission_command','lock_publisher')]
    assert len(installed)==4 and all(r['function_definition'] for r in installed)
    sql('SET check_function_bodies=off;\n'+'\n'.join(r['function_definition'].rstrip(';\n')+';' for r in installed))
    print('Lifecycle entry points loaded from production export; supporting schema remains historical.')
    sql((root / 'supabase/migrations/138_encuentra24_source_ingestion_json_replay_fix.sql').read_text())
    sql((root / 'supabase/migrations/141_price_threshold_screen.sql').read_text())
    sql((root / 'supabase/migrations/142_owner_price_review.sql').read_text())
    sql('ALTER TABLE public.listings ADD COLUMN IF NOT EXISTS advertiser_name text;')
    sql((root / 'supabase/migrations/146_owner_price_review_reversal.sql').read_text())
    # Synthetic customer and taxonomy use actual schema, triggers and RPCs.
    customer='40000000-0000-4000-8000-000000000001'
    package='40000000-0000-4000-8000-000000000002'
    sql(f"""BEGIN; SET LOCAL session_replication_role=replica; INSERT INTO public.capacity_policy_guard(id) VALUES (1);
      INSERT INTO auth.users(id) VALUES ('{customer}'),('40000000-0000-4000-8000-000000000099');
      INSERT INTO twuanis_canonical_private.account_principals(id) VALUES ('{customer}'),('40000000-0000-4000-8000-000000000099');
      INSERT INTO public.ontology_terms(id,parent_id,term_name,term_type,slug,level,official_code) VALUES
      (9,NULL,'Costa Rica','country','cr',0,NULL),(3,9,'San José','province','san-jose',1,'3'),
      (304,3,'Central','canton','central',2,'304'),(30403,304,'District','district','district',3,'30403'),
      (1,NULL,'House','property_type','house',1,NULL);
      INSERT INTO public.packages(id,slug,name_en,name_es,description_en,description_es,hierarchy_level,display_order,billing_interval)
      VALUES ('{package}','fixture-customer','Fixture','Fixture','Fixture','Fixture',1,1,'monthly');
      INSERT INTO public.package_limits(package_id,listing_limit,publication_duration_seconds) VALUES ('{package}',20,2592000);
      INSERT INTO public.user_subscriptions(user_id,package_id,status,billing_cycle,started_at,current_period_start,current_period_end)
      VALUES ('{customer}','{package}','active','monthly',now()-interval '1 day',now()-interval '1 day',now()+interval '1 year'); COMMIT;""")
    def customer_sql(statement):
        return sql(f"SET request.jwt.claim.sub='{customer}'; SET ROLE authenticated; "+statement)
    input_data={'transaction':'sale','geography':{'province':'3','canton':'304','district':'30403'},
      'semantics':{'property_type':['1']},'measurements':{'property_area':{'value':'200'},'construction_area':{'value':'100'}},
      'money':{'amount':'125000','currency':'USD'},'content':{'title':'Fixture customer Sale','whatsapp':'50688888888'}}
    payload=json.dumps(input_data).replace("'","''")
    created=json.loads(customer_sql(f"SELECT public.create_customer_canonical_listing('40000000-0000-4000-8000-000000000003','{payload}'::jsonb)::text;"))
    assert created.get('listing_id') and created.get('revision') == '1', created
    created_id=created['listing_id']
    decision=json.loads(sql(f"SELECT twuanis_canonical_private.decide_listing_price_v4(l)::text FROM public.listings l WHERE id='{created_id}';"))
    assert decision.get('assertion_kind')=='authenticated_owner_asking_price' and decision.get('publication_allowed') is True, decision
    print('PASS: authenticated customer Sale creation creates a valid owner-asserted price event through historical-backup entry point.')
    publication=json.loads(customer_sql(f"SELECT public.publish_customer_canonical_listing('{created_id}',1,'40000000-0000-4000-8000-000000000004','publish')::text;"))
    state=json.loads(sql(f"SELECT jsonb_build_object('status',listing_status,'revision',canonical_revision)::text FROM public.listings WHERE id='{created_id}';"))
    assert state['status']=='active' and state['revision']==2, (state,publication)
    print('PASS: customer Sale publication committed through canonical database RPC.')
    edit=json.loads(customer_sql(f"SELECT public.edit_customer_canonical_listing('{created_id}',2,'40000000-0000-4000-8000-000000000005','{{\"money\":{{\"amount\":\"126000\",\"currency\":\"USD\"}}}}'::jsonb,'{{\"title\":\"Edited customer Sale\"}}'::jsonb)::text;"))
    after_edit=json.loads(sql(f"SELECT jsonb_build_object('amount',current_price,'title',title,'revision',canonical_revision)::text FROM public.listings WHERE id='{created_id}';"))
    assert after_edit['amount']==126000 and after_edit['revision']==3, (edit,after_edit)
    archived=json.loads(customer_sql(f"SELECT public.mutate_customer_canonical_listing('{created_id}',3,'40000000-0000-4000-8000-000000000006','{{\"lifecycle\":{{\"event\":\"archive\"}}}}'::jsonb)::text;"))
    restored=json.loads(customer_sql(f"SELECT public.mutate_customer_canonical_listing('{created_id}',4,'40000000-0000-4000-8000-000000000007','{{\"lifecycle\":{{\"event\":\"restore\"}}}}'::jsonb)::text;"))
    republished=json.loads(customer_sql(f"SELECT public.publish_customer_canonical_listing('{created_id}',5,'40000000-0000-4000-8000-000000000008','publish')::text;"))
    state=json.loads(sql(f"SELECT jsonb_build_object('status',listing_status,'revision',canonical_revision)::text FROM public.listings WHERE id='{created_id}';"))
    assert state['status']=='active' and state['revision']==6, (archived,restored,republished,state)
    duplicate=json.loads(customer_sql(f"SELECT public.prepare_customer_duplicate('{created_id}','40000000-0000-4000-8000-000000000009')::text;"))
    duplicated_id=duplicate['listing_id']
    copy_row=json.loads(sql(f"SELECT jsonb_build_object('status',listing_status,'owner',owner_id,'price',current_price,'source',source_name)::text FROM public.listings WHERE id='{duplicated_id}';"))
    assert copy_row['status']=='draft' and copy_row['owner']==customer and copy_row['price']==126000, (duplicate,copy_row)
    print('PASS: customer Sale edit, archive, restore, republish and duplicate canonical entry points.')
    input_data['transaction']='rent';input_data['money']={'amount':'750000','currency':'CRC'};input_data['content']['title']='Fixture customer Rent'
    rent_payload=json.dumps(input_data).replace("'","''")
    rent_created=json.loads(customer_sql(f"SELECT public.create_customer_canonical_listing('40000000-0000-4000-8000-000000000010','{rent_payload}'::jsonb)::text;"))
    rent_id=rent_created['listing_id']
    rent_published=json.loads(customer_sql(f"SELECT public.publish_customer_canonical_listing('{rent_id}',1,'40000000-0000-4000-8000-000000000011','publish')::text;"))
    rent_row=json.loads(sql(f"SELECT jsonb_build_object('status',listing_status,'rent',monthly_price,'sale',current_price,'currency',currency)::text FROM public.listings WHERE id='{rent_id}';"))
    assert rent_row=={'status':'active','rent':750000,'sale':None,'currency':'CRC'}, (rent_published,rent_row)
    print('PASS: customer Rent creation and publication keep transaction-specific monetary identity.')
    rent_edit=json.loads(customer_sql(f"SELECT public.edit_customer_canonical_listing('{rent_id}',2,'40000000-0000-4000-8000-000000000012','{{\"money\":{{\"amount\":\"760000\",\"currency\":\"CRC\"}}}}'::jsonb,'{{\"title\":\"Edited customer Rent\"}}'::jsonb)::text;"))
    rent_archive=json.loads(customer_sql(f"SELECT public.mutate_customer_canonical_listing('{rent_id}',3,'40000000-0000-4000-8000-000000000013','{{\"lifecycle\":{{\"event\":\"archive\"}}}}'::jsonb)::text;"))
    rent_restore=json.loads(customer_sql(f"SELECT public.mutate_customer_canonical_listing('{rent_id}',4,'40000000-0000-4000-8000-000000000014','{{\"lifecycle\":{{\"event\":\"restore\"}}}}'::jsonb)::text;"))
    rent_republish=json.loads(customer_sql(f"SELECT public.publish_customer_canonical_listing('{rent_id}',5,'40000000-0000-4000-8000-000000000015','publish')::text;"))
    rent_state=json.loads(sql(f"SELECT jsonb_build_object('status',listing_status,'revision',canonical_revision,'rent',monthly_price,'sale',current_price)::text FROM public.listings WHERE id='{rent_id}';"))
    assert rent_state=={'status':'active','revision':6,'rent':760000,'sale':None}, (rent_edit,rent_archive,rent_restore,rent_republish,rent_state)
    rent_duplicate=json.loads(customer_sql(f"SELECT public.prepare_customer_duplicate('{rent_id}','40000000-0000-4000-8000-000000000016')::text;"))
    rent_copy=json.loads(sql(f"SELECT jsonb_build_object('status',listing_status,'owner',owner_id,'rent',monthly_price,'sale',current_price)::text FROM public.listings WHERE id='{rent_duplicate['listing_id']}';"))
    assert rent_copy=={'status':'draft','owner':customer,'rent':760000,'sale':None}, (rent_duplicate,rent_copy)
    print('PASS: customer Rent edit, archive, restore, republish and duplicate canonical entry points.')
    stale = subprocess.run(db+['-qAt','-v','ON_ERROR_STOP=1'], input=f"SET request.jwt.claim.sub='{customer}'; SET ROLE authenticated; SELECT public.edit_customer_canonical_listing('{rent_id}',2,'40000000-0000-4000-8000-000000000017','{{\"money\":{{\"amount\":\"1\",\"currency\":\"CRC\"}}}}'::jsonb,'{{}}'::jsonb);", text=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    assert stale.returncode != 0 and 'stale canonical revision' in stale.stderr, ('Stale revision was not rejected for the expected reason', stale.stderr)
    foreign = subprocess.run(db+['-qAt','-v','ON_ERROR_STOP=1'], input=f"SET request.jwt.claim.sub='40000000-0000-4000-8000-000000000099'; SET ROLE authenticated; SELECT public.prepare_customer_duplicate('{rent_id}','40000000-0000-4000-8000-000000000018');", text=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    assert foreign.returncode != 0 and 'owned source required' in foreign.stderr, ('Non-owner was not rejected for the expected reason', foreign.stderr)
    unchanged=json.loads(sql(f"SELECT jsonb_build_object('revision',canonical_revision,'rent',monthly_price)::text FROM public.listings WHERE id='{rent_id}';"))
    assert unchanged=={'revision':6,'rent':760000}, unchanged
    assert sql(f"SELECT count(*) FROM public.listing_source_observations WHERE listing_id IN ('{created_id}','{rent_id}');")=='0'
    print('PASS: stale edits and non-owner duplication are rejected; customer prices require no source observation.')
    # Price changes exercise the real installed canonical mutation function.
    held=json.loads(customer_sql("SELECT public.edit_customer_canonical_listing('%s',6,'40000000-0000-4000-8000-000000000021','%s'::jsonb,'{}'::jsonb)::text;" % (created_id,json.dumps({'money':{'amount':'10000001','currency':'USD'}}))))
    changed=json.loads(sql(f"SELECT jsonb_build_object('status',listing_status,'price',current_price,'revision',canonical_revision)::text FROM public.listings WHERE id='{created_id}';"))
    assert held.get('price_review_id') and held.get('admission')=='PRICE_REVIEW_REQUIRED' and held.get('outcome')=='held' and changed=={'status':'draft','price':10000001,'revision':7},(held,changed)
    replay=json.loads(customer_sql("SELECT public.edit_customer_canonical_listing('%s',6,'40000000-0000-4000-8000-000000000021','%s'::jsonb,'{}'::jsonb)::text;" % (created_id,json.dumps({'money':{'amount':'10000001','currency':'USD'}}))))
    assert replay.get('admission')=='PRICE_REVIEW_REQUIRED' and replay.get('outcome')=='held' and replay.get('replayed') is True,replay
    print('PASS: actual canonical active-price change is held as draft and retry remains held.')
    rent_change=json.dumps({'money':{'amount':'1000001','currency':'CRC'}})
    rent_hold=json.loads(customer_sql("SELECT public.edit_customer_canonical_listing('%s',6,'40000000-0000-4000-8000-000000000027','%s'::jsonb,'{}'::jsonb)::text;" % (rent_id,rent_change)))
    rent_changed=json.loads(sql("SELECT jsonb_build_object('status',listing_status,'rent',monthly_price,'sale',current_price,'revision',canonical_revision)::text FROM public.listings WHERE id='%s';" % rent_id))
    assert rent_hold.get('admission')=='PRICE_REVIEW_REQUIRED' and rent_changed=={'status':'draft','rent':1000001,'sale':None,'revision':7},(rent_hold,rent_changed)
    print('PASS: actual canonical Rent price change is held without mixing Sale monetary identity.')
    high_input={'transaction':'sale','geography':{'province':'3','canton':'304','district':'30403'},'semantics':{'property_type':['1']},'measurements':{'property_area':{'value':'201'},'construction_area':{'value':'101'}},'money':{'amount':'10000001','currency':'USD'},'content':{'title':'High-price customer fixture','whatsapp':'50688888888'}}
    high_payload=json.dumps(high_input).replace("'","''")
    high_created=json.loads(customer_sql(f"SELECT public.create_customer_canonical_listing('40000000-0000-4000-8000-000000000022','{high_payload}'::jsonb)::text;"))
    high_id=high_created['listing_id']
    high_result=json.loads(customer_sql(f"SELECT public.publish_customer_canonical_listing('{high_id}',1,'40000000-0000-4000-8000-000000000023','publish')::text;"))
    assert high_result.get('admission')=='PRICE_REVIEW_REQUIRED' and high_result.get('outcome')=='held',high_result
    assert sql(f"SELECT listing_status FROM public.listings WHERE id='{high_id}';")=='draft'
    assert sql(f"SELECT count(*) FROM public.analytically_eligible_marketplace_listings WHERE id='{high_id}';")=='0'
    print('PASS: actual customer publication retains an above-maximum listing as draft for Owner review.')
    customer_case=high_result['price_review_id']
    customer_batch=json.loads(sql("SET ROLE service_role; SELECT public.owner_price_review_notification_service('claim','%s','{}'::jsonb)::text;" % customer_case))
    assert customer_batch['sale']==1 and customer_batch['rent']==0 and customer_batch['listing']['id']==high_id,customer_batch
    failed_finish=json.dumps({'group':customer_batch['group'],'token':customer_batch['token'],'messageId':None})
    sql("SET ROLE service_role; SELECT public.owner_price_review_notification_service('finish',NULL,'%s'::jsonb);" % failed_finish.replace("'","''"))
    assert sql("SELECT state FROM twuanis_canonical_private.owner_price_review_requests WHERE id='%s';" % customer_case)=='RETRY'
    assert sql("SELECT listing_status FROM public.listings WHERE id='%s';" % high_id)=='draft'
    sql("UPDATE twuanis_canonical_private.owner_price_review_requests SET next_at=clock_timestamp() WHERE id='%s';" % customer_case)
    customer_retry=json.loads(sql("SET ROLE service_role; SELECT public.owner_price_review_notification_service('claim','%s','{}'::jsonb)::text;" % customer_case))
    successful_finish=json.dumps({'group':customer_retry['group'],'token':customer_retry['token'],'messageId':'mock-provider-id'})
    sql("SET ROLE service_role; SELECT public.owner_price_review_notification_service('finish',NULL,'%s'::jsonb);" % successful_finish.replace("'","''"))
    assert sql("SET ROLE service_role; SELECT public.owner_price_review_notification_service('claim','%s','{}'::jsonb) IS NULL;" % customer_case)=='t'
    print('PASS: customer notification claim, mocked failure, retry and deduplicated completion preserve the review hold.')
    sql(f"INSERT INTO twuanis_canonical_private.owner_access_grants(user_id) VALUES ('{customer}');")
    approved_result=json.loads(customer_sql(f"SELECT public.command_owner_price_review('{high_id}',1,'APPROVE')::text;"))
    approved_status=sql(f"SELECT listing_status FROM public.listings WHERE id='{high_id}';")
    assert approved_status=='active' and approved_result.get('publication',{}).get('outcome')=='succeeded',(approved_status,approved_result)
    print('PASS: Owner approval uses canonical customer publication and verifies active state.')
    low_input=dict(high_input);low_input['money']={'amount':'9999','currency':'USD'};low_input['measurements']={'property_area':{'value':'202'},'construction_area':{'value':'102'}};low_input['content']={'title':'Below-minimum fixture','whatsapp':'50688888888'}
    low_payload=json.dumps(low_input).replace("'","''")
    low_created=json.loads(customer_sql(f"SELECT public.create_customer_canonical_listing('40000000-0000-4000-8000-000000000024','{low_payload}'::jsonb)::text;"))
    low_id=low_created['listing_id']
    low_result=json.loads(customer_sql(f"SELECT public.publish_customer_canonical_listing('{low_id}',1,'40000000-0000-4000-8000-000000000025','publish')::text;"))
    assert low_result.get('admission')=='PRICE_REVIEW_REQUIRED' and low_result.get('outcome')=='held',low_result
    assert sql(f"SELECT listing_status FROM public.listings WHERE id='{low_id}';")=='draft'
    assert sql(f"SELECT count(*) FROM public.analytically_eligible_marketplace_listings WHERE id='{low_id}';")=='0'
    print('PASS: below-minimum customer publication is held for the same Owner review.')
    low_case=low_result['price_review_id']
    low_rows=json.loads(customer_sql('SELECT public.read_owner_price_reviews()::text;'))['items']
    low_review=next(x for x in low_rows if x['listing_id']==low_id)
    assert low_review['review_reason']=='BELOW_MINIMUM' and low_review['threshold']==10000,low_review
    low_approval=json.loads(customer_sql("SELECT public.command_owner_price_review('%s',1,'APPROVE')::text;" % low_id))
    assert low_approval.get('publication',{}).get('outcome')=='succeeded' and sql("SELECT listing_status FROM public.listings WHERE id='%s';" % low_id)=='active',low_approval
    low_edit=json.dumps({'money':{'amount':'9000','currency':'USD'}})
    low_change=json.loads(customer_sql("SELECT public.edit_customer_canonical_listing('%s',2,'40000000-0000-4000-8000-000000000035','%s'::jsonb,'{}'::jsonb)::text;" % (low_id,low_edit)))
    assert low_change.get('admission')=='PRICE_REVIEW_REQUIRED' and sql("SELECT listing_status FROM public.listings WHERE id='%s';" % low_id)=='draft',low_change
    print('PASS: below-minimum review reason, approval, and a later changed-price review use the shared workflow.')
    sql("BEGIN; SET LOCAL session_replication_role=replica; INSERT INTO public.ontology_terms(id,parent_id,term_name,term_type,slug,level) VALUES (2,NULL,'Commercial Property','property_type','commercial',1); COMMIT;")
    for request,amount,ptype,area,expected in [('038','249','1','211','PRICE_REVIEW_REQUIRED'),('040','5000','2','212','succeeded'),('042','10001','2','213','PRICE_REVIEW_REQUIRED')]:
        test_input={'transaction':'rent','geography':{'province':'3','canton':'304','district':'30403'},'semantics':{'property_type':[ptype]},'measurements':{'property_area':{'value':area},'construction_area':{'value':area}},'money':{'amount':amount,'currency':'USD'},'content':{'title':'Rent policy fixture '+request,'whatsapp':'50688888888'}}
        payload=json.dumps(test_input).replace("'","''")
        created=json.loads(customer_sql("SELECT public.create_customer_canonical_listing('40000000-0000-4000-8000-000000000%s','%s'::jsonb)::text;" % (request,payload)))
        pubrequest=str(int(request)+1).zfill(3)
        outcome=json.loads(customer_sql("SELECT public.publish_customer_canonical_listing('%s',1,'40000000-0000-4000-8000-000000000%s','publish')::text;" % (created['listing_id'],pubrequest)))
        assert (outcome.get('admission') if expected=='PRICE_REVIEW_REQUIRED' else outcome.get('outcome'))==expected,outcome
        state=sql("SELECT listing_status FROM public.listings WHERE id='%s';" % created['listing_id'])
        assert state==('draft' if expected=='PRICE_REVIEW_REQUIRED' else 'active'),(state,outcome)
    print('PASS: below-minimum Rent and Commercial Rent exception use the unified review policy.')
    for fixture_name in ('installed-price-description-helper-20261128.csv','installed-price-statements-helper-20261128.csv'):
        with open(root/'scripts/verification/fixtures'/fixture_name,newline='') as source_helper:
            for row in csv.DictReader(source_helper): sql(row['definition'])
    source_when='2026-01-01T00:00:00Z';source_url='https://example.invalid/price-review-fixture';source_amount='10000001'
    source_raw={'source_name':'price-review-fixture','source_listing_id':'unique-1','observation_id':'obs-1','observed_at':source_when,'transaction_type':'sale','source_url':source_url,'current_price':source_amount,'currency':'USD','title':'Source price-review fixture','description':'Source price-review fixture','collection_eligibility':json.dumps({'status':'ELIGIBLE','reasons':[]}),'raw_jsonld':json.dumps([{'@type':'Product','offers':{'price':source_amount,'priceCurrency':'USD'}}]),'raw_price_evidence':json.dumps({'source_url':source_url,'observed_at':source_when,'flight_price':{'amount':{'value':source_amount},'currency':'USD','source_label':'price.amount.value','source_value':source_amount}})}
    source_id=sql("SELECT public.retain_csv_source_evidence('%s'::jsonb,'%s'::jsonb)::text;" % (json.dumps(source_raw).replace("'","''"),json.dumps({'status':'unresolved','canonical_authority':False,'values':{}})))
    source_input=dict(high_input);source_input['measurements']={'property_area':{'value':'203'},'construction_area':{'value':'103'}};source_input['content']={'title':'Source price-review fixture','description':'Source price-review fixture','whatsapp':'50688888888'}
    source_result=json.loads(sql("SET ROLE service_role; SELECT public.ingest_canonical_source_observation_in_run('%s','%s'::jsonb,'40000000-0000-4000-8000-000000000026','2026-01-01T00:00:00Z')::text;" % (source_id,json.dumps(source_input).replace("'","''"))))
    assert source_result.get('admission')=='PRICE_REVIEW_REQUIRED' and source_result.get('outcome')=='held',source_result
    assert sql("SELECT count(*) FROM public.analytically_eligible_marketplace_listings WHERE id='%s';" % source_result['listing_id'])=='0'
    assert sql("SELECT listing_status FROM public.listings WHERE id='%s';" % source_result['listing_id'])=='draft'
    print('PASS: actual run-scoped source ingestion retains an above-maximum listing as an unpublished review hold.')
    rent_source_raw=dict(source_raw);rent_source_raw.update({'source_listing_id':'unique-rent-1','observation_id':'rent-obs-1','transaction_type':'rent','current_price':'','monthly_price':'2001'})
    rent_source_raw['raw_jsonld']=json.dumps([{'@type':'Product','offers':{'price':'2001','priceCurrency':'USD'}}])
    rent_source_raw['raw_price_evidence']=json.dumps({'source_url':source_url,'observed_at':source_when,'flight_price':{'amount':{'value':'2001'},'currency':'USD','source_label':'price.amount.value','source_value':'2001'}})
    rent_source_id=sql("SELECT public.retain_csv_source_evidence('%s'::jsonb,'%s'::jsonb)::text;" % (json.dumps(rent_source_raw).replace("'","''"),json.dumps({'status':'unresolved','canonical_authority':False,'values':{}})))
    rent_source_input=dict(source_input);rent_source_input['transaction']='rent';rent_source_input['money']={'amount':'2001','currency':'USD'};rent_source_input['measurements']={'property_area':{'value':'204'},'construction_area':{'value':'104'}}
    rent_source_result=json.loads(sql("SET ROLE service_role; SELECT public.ingest_canonical_source_observation_in_run('%s','%s'::jsonb,'40000000-0000-4000-8000-000000000026','2026-01-01T00:00:00Z')::text;" % (rent_source_id,json.dumps(rent_source_input).replace("'","''"))))
    assert rent_source_result.get('admission')=='PRICE_REVIEW_REQUIRED' and rent_source_result.get('outcome')=='held',rent_source_result
    rent_source_row=json.loads(sql("SELECT jsonb_build_object('status',listing_status,'rent',monthly_price,'sale',current_price)::text FROM public.listings WHERE id='%s';" % rent_source_result['listing_id']))
    assert rent_source_row=={'status':'draft','rent':2001,'sale':None},rent_source_row
    print('PASS: actual run-scoped Rent ingestion is held without Sale price mixing.')
    source_case=source_result['price_review_id']
    assert sql("SET ROLE service_role; SELECT public.owner_price_review_notification_service('claim','%s','{}'::jsonb) IS NULL;" % source_case)=='t'
    sql("INSERT INTO twuanis_canonical_private.source_run_completions(source_name,run_id,payload,result) VALUES ('price-review-fixture','40000000-0000-4000-8000-000000000026','{}','{}');")
    run_batch=json.loads(sql("SET ROLE service_role; SELECT public.owner_price_review_notification_service('claim','%s','{}'::jsonb)::text;" % source_case))
    assert run_batch['sale']==1 and run_batch['rent']==1 and 'listing' not in run_batch,run_batch
    run_finish=json.dumps({'group':run_batch['group'],'token':run_batch['token'],'messageId':'mock-run-id'})
    sql("SET ROLE service_role; SELECT public.owner_price_review_notification_service('finish',NULL,'%s'::jsonb);" % run_finish.replace("'","''"))
    assert sql("SET ROLE service_role; SELECT public.owner_price_review_notification_service('claim','%s','{}'::jsonb) IS NULL;" % source_case)=='t'
    print('PASS: a completed mixed-transaction source run claims one consolidated notification and does not repeat it.')
    unscoped_raw=dict(source_raw);unscoped_raw['source_listing_id']='unique-unscoped-1';unscoped_raw['observation_id']='unscoped-obs-1'
    unscoped_id=sql("SELECT public.retain_csv_source_evidence('%s'::jsonb,'%s'::jsonb)::text;" % (json.dumps(unscoped_raw).replace("'","''"),json.dumps({'status':'unresolved','canonical_authority':False,'values':{}})))
    unscoped_input=dict(source_input);unscoped_input['measurements']={'property_area':{'value':'206'},'construction_area':{'value':'106'}}
    unscoped_result=json.loads(sql("SET ROLE service_role; SELECT public.ingest_canonical_source_observation('%s','%s'::jsonb)::text;" % (unscoped_id,json.dumps(unscoped_input).replace("'","''"))))
    assert unscoped_result.get('admission')=='PRICE_REVIEW_REQUIRED' and unscoped_result.get('outcome')=='held',unscoped_result
    unscoped_batch=json.loads(sql("SET ROLE service_role; SELECT public.owner_price_review_notification_service('claim','%s','{}'::jsonb)::text;" % unscoped_result['price_review_id']))
    assert unscoped_batch['sale']==1 and unscoped_batch['rent']==0,unscoped_batch
    unscoped_finish=json.dumps({'group':unscoped_batch['group'],'token':unscoped_batch['token'],'messageId':'mock-unscoped-id'})
    sql("SET ROLE service_role; SELECT public.owner_price_review_notification_service('finish',NULL,'%s'::jsonb);" % unscoped_finish.replace("'","''"))
    print('PASS: an unscoped source submission gets its own idempotent notification.')
    low_source_raw=dict(source_raw);low_source_raw.update({'source_listing_id':'unique-low-source','observation_id':'low-obs','current_price':'9999'})
    low_source_raw['raw_jsonld']=json.dumps([{'@type':'Product','offers':{'price':'9999','priceCurrency':'USD'}}])
    low_source_raw['raw_price_evidence']=json.dumps({'source_url':source_url,'observed_at':source_when,'flight_price':{'amount':{'value':'9999'},'currency':'USD','source_label':'price.amount.value','source_value':'9999'}})
    low_source_id=sql("SELECT public.retain_csv_source_evidence('%s'::jsonb,'%s'::jsonb)::text;" % (json.dumps(low_source_raw).replace("'","''"),json.dumps({'status':'unresolved','canonical_authority':False,'values':{}})))
    low_source_input=dict(source_input);low_source_input['money']={'amount':'9999','currency':'USD'};low_source_input['measurements']={'property_area':{'value':'209'},'construction_area':{'value':'109'}}
    low_source_result=json.loads(sql("SET ROLE service_role; SELECT public.ingest_canonical_source_observation('%s','%s'::jsonb)::text;" % (low_source_id,json.dumps(low_source_input).replace("'","''"))))
    assert low_source_result.get('admission')=='PRICE_REVIEW_REQUIRED' and low_source_result.get('outcome')=='held',low_source_result
    assert sql("SELECT listing_status FROM public.listings WHERE id='%s';" % low_source_result['listing_id'])=='draft'
    print('PASS: below-minimum imported source is retained for the same Owner review.')
    failed_raw=dict(source_raw);failed_raw['source_listing_id']='unique-failed-run';failed_raw['observation_id']='failed-run-obs'
    failed_evidence=sql("SELECT public.retain_csv_source_evidence('%s'::jsonb,'%s'::jsonb)::text;" % (json.dumps(failed_raw).replace("'","''"),json.dumps({'status':'unresolved','canonical_authority':False,'values':{}})))
    failed_input=dict(source_input);failed_input['measurements']={'property_area':{'value':'208'},'construction_area':{'value':'108'}}
    failed_result=json.loads(sql("SET ROLE service_role; SELECT public.ingest_canonical_source_observation_in_run('%s','%s'::jsonb,'40000000-0000-4000-8000-000000000033','2026-01-01T00:00:00Z')::text;" % (failed_evidence,json.dumps(failed_input).replace("'","''"))))
    sql("INSERT INTO twuanis_scraper_private.commands(id,requested_by,expires_at,state,scrapers,summary) VALUES ('40000000-0000-4000-8000-000000000034','%s',clock_timestamp()+interval '1 hour','failed',ARRAY['encuentra24-sale'],'%s'::jsonb);" % (customer,json.dumps({'weekly_run_id':'40000000-0000-4000-8000-000000000033'})))
    failed_batch=json.loads(sql("SET ROLE service_role; SELECT public.owner_price_review_notification_service('claim','%s','{}'::jsonb)::text;" % failed_result['price_review_id']))
    assert failed_batch['sale']==1 and failed_batch['rent']==0,failed_batch
    print('PASS: a failed scraper execution with recorded run identity is eligible for its consolidated notification.')
    source_listing=source_result['listing_id'];source_revision=sql("SELECT canonical_revision FROM public.listings WHERE id='%s';" % source_listing)
    source_approval=json.loads(customer_sql("SELECT public.command_owner_price_review('%s',%s,'APPROVE')::text;" % (source_listing,source_revision)))
    assert sql("SELECT listing_status FROM public.listings WHERE id='%s';" % source_listing)=='active' and source_approval.get('publication',{}).get('outcome')=='succeeded',source_approval
    print('PASS: Owner approval publishes eligible run-scoped imported source through canonical command.')
    changed_raw=dict(source_raw);changed_raw.update({'observation_id':'source-change-1','observed_at':'2026-01-03T00:00:00Z','current_price':'10000002'})
    changed_raw['raw_jsonld']=json.dumps([{'@type':'Product','offers':{'price':'10000002','priceCurrency':'USD'}}])
    changed_raw['raw_price_evidence']=json.dumps({'source_url':source_url,'observed_at':changed_raw['observed_at'],'flight_price':{'amount':{'value':'10000002'},'currency':'USD','source_label':'price.amount.value','source_value':'10000002'}})
    changed_evidence=sql("SELECT public.retain_csv_source_evidence('%s'::jsonb,'%s'::jsonb)::text;" % (json.dumps(changed_raw).replace("'","''"),json.dumps({'status':'unresolved','canonical_authority':False,'values':{}})))
    changed_input=dict(source_input);changed_input['money']={'amount':'10000002','currency':'USD'}
    source_change=json.loads(sql("SET ROLE service_role; SELECT public.ingest_canonical_source_observation_in_run('%s','%s'::jsonb,'40000000-0000-4000-8000-000000000044','2026-01-02T00:00:00Z')::text;" % (changed_evidence,json.dumps(changed_input).replace("'","''"))))
    assert source_change.get('admission')=='PRICE_REVIEW_REQUIRED' and source_change.get('outcome')=='held',source_change
    assert sql("SELECT listing_status FROM public.listings WHERE id='%s';" % source_listing)=='draft'
    assert sql("SELECT origin FROM twuanis_canonical_private.owner_price_review_requests WHERE id='%s';" % source_change['price_review_id'])=='RUN'
    print('PASS: a changed source price is retained, withheld and linked to the correct scraper run.')
    # Model a previously published, unreviewed high price using an explicit fixture setup.
    existing_input=dict(high_input);existing_input['measurements']={'property_area':{'value':'205'},'construction_area':{'value':'105'}};existing_input['money']={'amount':'10000002','currency':'USD'};existing_input['content']={'title':'Existing inventory fixture','whatsapp':'50688888888'}
    existing_payload=json.dumps(existing_input).replace("'","''")
    existing=json.loads(customer_sql("SELECT public.create_customer_canonical_listing('40000000-0000-4000-8000-000000000029','%s'::jsonb)::text;" % existing_payload))['listing_id']
    sql("INSERT INTO twuanis_canonical_private.owner_price_approvals(listing_id,transaction_type,property_type,currency,amount,approved_by) VALUES ('%s','sale','House','USD',10000002,'%s');" % (existing,customer))
    result=json.loads(customer_sql("SELECT public.publish_customer_canonical_listing('%s',1,'40000000-0000-4000-8000-000000000030','publish')::text;" % existing))
    assert result.get('outcome')=='succeeded',result
    sql("DELETE FROM twuanis_canonical_private.owner_price_approvals WHERE listing_id='%s';" % existing)
    existing_rent_input=dict(high_input);existing_rent_input['transaction']='rent';existing_rent_input['money']={'amount':'2001','currency':'USD'};existing_rent_input['measurements']={'property_area':{'value':'207'},'construction_area':{'value':'107'}};existing_rent_input['content']={'title':'Existing rent fixture','whatsapp':'50688888888'}
    existing_rent_payload=json.dumps(existing_rent_input).replace("'","''")
    existing_rent=json.loads(customer_sql("SELECT public.create_customer_canonical_listing('40000000-0000-4000-8000-000000000031','%s'::jsonb)::text;" % existing_rent_payload))['listing_id']
    sql("INSERT INTO twuanis_canonical_private.owner_price_approvals(listing_id,transaction_type,property_type,currency,amount,approved_by) VALUES ('%s','rent','House','USD',2001,'%s');" % (existing_rent,customer))
    assert json.loads(customer_sql("SELECT public.publish_customer_canonical_listing('%s',1,'40000000-0000-4000-8000-000000000032','publish')::text;" % existing_rent)).get('outcome')=='succeeded'
    sql("DELETE FROM twuanis_canonical_private.owner_price_approvals WHERE listing_id='%s';" % existing_rent)
    existing_low_input=dict(high_input);existing_low_input['money']={'amount':'9998','currency':'USD'};existing_low_input['measurements']={'property_area':{'value':'210'},'construction_area':{'value':'110'}};existing_low_input['content']={'title':'Existing low fixture','whatsapp':'50688888888'}
    existing_low_payload=json.dumps(existing_low_input).replace("'","''")
    existing_low=json.loads(customer_sql("SELECT public.create_customer_canonical_listing('40000000-0000-4000-8000-000000000036','%s'::jsonb)::text;" % existing_low_payload))['listing_id']
    sql("INSERT INTO twuanis_canonical_private.owner_price_approvals(listing_id,transaction_type,property_type,currency,amount,approved_by) VALUES ('%s','sale','House','USD',9998,'%s');" % (existing_low,customer))
    assert json.loads(customer_sql("SELECT public.publish_customer_canonical_listing('%s',1,'40000000-0000-4000-8000-000000000037','publish')::text;" % existing_low)).get('outcome')=='succeeded'
    sql("DELETE FROM twuanis_canonical_private.owner_price_approvals WHERE listing_id='%s';" % existing_low)
    inventory=json.loads(customer_sql('SELECT public.command_owner_apply_price_review_inventory()::text;'))
    assert any(x.get('listing_id')==existing for x in inventory.get('failures',[])) is False,inventory
    assert sql("SELECT listing_status FROM public.listings WHERE id='%s';" % existing)=='draft',inventory
    print('PASS: actual Owner inventory operation withholds a previously published unreviewed high price through canonical lifecycle.')
    initial_case=sql("SELECT id FROM twuanis_canonical_private.owner_price_review_requests WHERE listing_id='%s' AND origin='INVENTORY';" % existing)
    inventory_batch=json.loads(sql("SET ROLE service_role; SELECT public.owner_price_review_notification_service('claim','%s','{}'::jsonb)::text;" % initial_case))
    assert inventory_batch['sale']==2 and inventory_batch['rent']==1,inventory_batch
    assert inventory.get('automatic_deletions')==0 and sql("SELECT listing_status FROM public.listings WHERE id='%s';" % existing_low)=='draft',inventory
    inventory_finish=json.dumps({'group':inventory_batch['group'],'token':inventory_batch['token'],'messageId':'mock-inventory-id'})
    sql("SET ROLE service_role; SELECT public.owner_price_review_notification_service('finish',NULL,'%s'::jsonb);" % inventory_finish.replace("'","''"))
    assert sql("SET ROLE service_role; SELECT public.owner_price_review_notification_service('claim','%s','{}'::jsonb) IS NULL;" % initial_case)=='t'
    print('PASS: initial inventory receives one consolidated mixed-transaction notification.')
    # Exercise the actual Owner reversal against the installed lifecycle command.
    reverse_input=dict(existing_rent_input); reverse_input['money']={'amount':'143000','currency':'USD'}; reverse_input['measurements']={'property_area':{'value':'209'},'construction_area':{'value':'109'}}; reverse_input['content']={'title':'VENTA CONDOMINIO LOS PRÍNCIPES GUACIMA','whatsapp':'50688888888'}
    reverse_payload=json.dumps(reverse_input).replace("'","''")
    reverse_id=json.loads(customer_sql("SELECT public.create_customer_canonical_listing('a4000000-0000-4000-8000-000000000040','%s'::jsonb)::text;" % reverse_payload))['listing_id']
    sql("INSERT INTO twuanis_canonical_private.owner_price_approvals(listing_id,transaction_type,property_type,currency,amount,approved_by) VALUES ('%s','rent','House','USD',143000,'%s');" % (reverse_id,customer))
    assert json.loads(customer_sql("SELECT public.publish_customer_canonical_listing('%s',1,'a4000000-0000-4000-8000-000000000041','publish')::text;" % reverse_id)).get('outcome')=='succeeded'
    stamp=sql("SELECT approved_at::text FROM twuanis_canonical_private.owner_price_approvals WHERE listing_id='%s'" % reverse_id)
    approved_before=json.loads(customer_sql('SELECT public.read_owner_approved_price_reviews()::text;'))
    assert any(x['listing_id']==reverse_id and x['matches_current_price'] for x in approved_before['items'])
    bad_request="SELECT public.command_owner_reverse_price_review('%s',2,'APPROVE','%s');" % (reverse_id,stamp)
    unauthorized=subprocess.run(db+['-v','ON_ERROR_STOP=1'],input="SET request.jwt.claim.sub='40000000-0000-4000-8000-000000000099'; SET ROLE authenticated; "+bad_request,text=True,stdout=subprocess.PIPE,stderr=subprocess.PIPE)
    assert unauthorized.returncode!=0 and 'Owner authorization required' in unauthorized.stderr
    stale=subprocess.run(db+['-v','ON_ERROR_STOP=1'],input="SET request.jwt.claim.sub='%s'; SET ROLE authenticated; SELECT public.command_owner_reverse_price_review('%s',999,'APPROVE','%s');" % (customer,reverse_id,stamp),text=True,stdout=subprocess.PIPE,stderr=subprocess.PIPE)
    assert stale.returncode!=0 and 'Listing changed' in stale.stderr
    bad_stamp=subprocess.run(db+['-v','ON_ERROR_STOP=1'],input="SET request.jwt.claim.sub='%s'; SET ROLE authenticated; SELECT public.command_owner_reverse_price_review('%s',2,'APPROVE','2000-01-01Z');" % (customer,reverse_id),text=True,stdout=subprocess.PIPE,stderr=subprocess.PIPE)
    assert bad_stamp.returncode!=0 and 'Approval changed' in bad_stamp.stderr
    sql("CREATE FUNCTION public.fixture_withdraw_fail() RETURNS trigger LANGUAGE plpgsql AS $$BEGIN IF OLD.listing_status='active' AND NEW.listing_status='draft' THEN RAISE EXCEPTION 'fixture withdrawal failure'; END IF; RETURN NEW; END$$; CREATE TRIGGER fixture_withdraw_failure BEFORE UPDATE ON public.listings FOR EACH ROW EXECUTE FUNCTION public.fixture_withdraw_fail();")
    failed_withdraw=subprocess.run(db+['-v','ON_ERROR_STOP=1'],input="SET request.jwt.claim.sub='%s'; SET ROLE authenticated; " % customer+bad_request,text=True,stdout=subprocess.PIPE,stderr=subprocess.PIPE)
    assert failed_withdraw.returncode!=0 and 'fixture withdrawal failure' in failed_withdraw.stderr,failed_withdraw.stderr
    assert sql("SELECT listing_status FROM public.listings WHERE id='%s'" % reverse_id)=='active'
    assert sql("SELECT count(*) FROM twuanis_canonical_private.owner_price_approvals WHERE listing_id='%s'" % reverse_id)=='1'
    sql("DROP TRIGGER fixture_withdraw_failure ON public.listings; DROP FUNCTION public.fixture_withdraw_fail();")
    sql("CREATE FUNCTION public.fixture_reversal_fail() RETURNS trigger LANGUAGE plpgsql AS $$BEGIN RAISE EXCEPTION 'fixture audit failure'; END$$; CREATE TRIGGER fixture_audit_failure BEFORE INSERT ON twuanis_canonical_private.owner_price_review_reversals FOR EACH ROW EXECUTE FUNCTION public.fixture_reversal_fail();")
    failed=subprocess.run(db+['-v','ON_ERROR_STOP=1'],input="SET request.jwt.claim.sub='%s'; SET ROLE authenticated; " % customer+bad_request,text=True,stdout=subprocess.PIPE,stderr=subprocess.PIPE)
    assert failed.returncode!=0 and 'fixture audit failure' in failed.stderr,failed.stderr
    assert sql("SELECT listing_status FROM public.listings WHERE id='%s'" % reverse_id)=='active'
    assert sql("SELECT count(*) FROM twuanis_canonical_private.owner_price_approvals WHERE listing_id='%s'" % reverse_id)=='1'
    sql("DROP TRIGGER fixture_audit_failure ON twuanis_canonical_private.owner_price_review_reversals; DROP FUNCTION public.fixture_reversal_fail();")
    result=json.loads(customer_sql("SELECT public.command_owner_reverse_price_review('%s',2,'APPROVE','%s')::text;" % (reverse_id,stamp)))
    assert result['ok'] and result['withdrawn'] and result['disposition']=='pending_review',result
    assert sql("SELECT listing_status||':'||monthly_price::text||':'||currency FROM public.listings WHERE id='%s'" % reverse_id)=='draft:143000:USD'
    assert sql("SELECT count(*) FROM twuanis_canonical_private.owner_price_approvals WHERE listing_id='%s'" % reverse_id)=='0'
    assert sql("SELECT count(*) FROM public.analytically_eligible_marketplace_listings WHERE id='%s'" % reverse_id)=='0'
    pending=json.loads(customer_sql('SELECT public.read_owner_price_reviews()::text;'))
    assert any(x['listing_id']==reverse_id for x in pending['items'])
    approved_after=json.loads(customer_sql('SELECT public.read_owner_approved_price_reviews()::text;'))
    assert not any(x['listing_id']==reverse_id for x in approved_after['items'])
    assert sql("SELECT count(*) FROM twuanis_canonical_private.owner_price_review_reversals WHERE listing_id='%s'" % reverse_id)=='1'
    repeated=subprocess.run(db+['-v','ON_ERROR_STOP=1'],input="SET request.jwt.claim.sub='%s'; SET ROLE authenticated; SELECT public.command_owner_reverse_price_review('%s',2,'APPROVE','%s');" % (customer,reverse_id,stamp),text=True,stdout=subprocess.PIPE,stderr=subprocess.PIPE)
    assert repeated.returncode!=0
    assert sql("SELECT count(*) FROM twuanis_canonical_private.owner_price_review_reversals WHERE listing_id='%s'" % reverse_id)=='1'
    print('PASS: approved active Rent reversal withdraws atomically, preserves price, records audit and rejects replay.')
    revision=sql("SELECT canonical_revision FROM public.listings WHERE id='%s'" % reverse_id)
    rejected_result=json.loads(customer_sql("SELECT public.command_owner_price_review('%s',%s,'REJECT')::text;" % (reverse_id,revision)))
    assert rejected_result['ok']
    rejected_stamp=sql("SELECT rejected_at::text FROM twuanis_canonical_private.owner_price_rejections WHERE listing_id='%s'" % reverse_id)
    notification_count=sql("SELECT count(*) FROM twuanis_canonical_private.owner_price_review_requests WHERE listing_id='%s'" % reverse_id)
    undo=json.loads(customer_sql("SELECT public.command_owner_reverse_price_review('%s',%s,'REJECT','%s')::text;" % (reverse_id,revision,rejected_stamp)))
    assert undo['ok'] and undo['disposition']=='pending_review'
    assert sql("SELECT listing_status FROM public.listings WHERE id='%s'" % reverse_id)=='draft'
    assert sql("SELECT count(*) FROM twuanis_canonical_private.owner_price_rejections WHERE listing_id='%s'" % reverse_id)=='0'
    assert sql("SELECT count(*) FROM twuanis_canonical_private.owner_price_review_requests WHERE listing_id='%s'" % reverse_id)==notification_count
    print('PASS: unauthorized, stale revision and decision fail; audit failure rolls back; undo rejection stays draft and creates no notification.')
    sql("INSERT INTO twuanis_canonical_private.owner_price_approvals(listing_id,transaction_type,property_type,currency,amount,approved_by) VALUES ('%s','rent','House','USD',143000,'%s');" % (reverse_id,customer))
    draft_stamp=sql("SELECT approved_at::text FROM twuanis_canonical_private.owner_price_approvals WHERE listing_id='%s'" % reverse_id)
    draft_result=json.loads(customer_sql("SELECT public.command_owner_reverse_price_review('%s',%s,'APPROVE','%s')::text;" % (reverse_id,revision,draft_stamp)))
    assert draft_result['ok'] and not draft_result['withdrawn'] and draft_result['disposition']=='pending_review'
    assert sql("SELECT listing_status FROM public.listings WHERE id='%s'" % reverse_id)=='draft'
    print('PASS: reversing a matching approval on a draft leaves it unpublished.')
    # A historical approval must not change the listing when its tuple differs.
    sql("INSERT INTO twuanis_canonical_private.owner_price_approvals(listing_id,transaction_type,property_type,currency,amount,approved_by) VALUES ('%s','rent','House','USD',140000,'%s');" % (reverse_id,customer))
    historical_stamp=sql("SELECT approved_at::text FROM twuanis_canonical_private.owner_price_approvals WHERE listing_id='%s'" % reverse_id)
    historical=json.loads(customer_sql("SELECT public.command_owner_reverse_price_review('%s',%s,'APPROVE','%s')::text;" % (reverse_id,revision,historical_stamp)))
    assert historical['ok'] and not historical['withdrawn'] and not historical['approval_matched_current']
    assert sql("SELECT listing_status||':'||monthly_price::text FROM public.listings WHERE id='%s'" % reverse_id)=='draft:143000'
    # Existing reject after reversal remains usable, and a later normal price stays unpublished.
    assert json.loads(customer_sql("SELECT public.command_owner_price_review('%s',%s,'REJECT')::text;" % (reverse_id,revision)))['ok']
    changed_stamp=sql("SELECT rejected_at::text FROM twuanis_canonical_private.owner_price_rejections WHERE listing_id='%s'" % reverse_id)
    sql("BEGIN; SET LOCAL session_replication_role=replica; UPDATE public.listings SET monthly_price=1000 WHERE id='%s'; COMMIT;" % reverse_id)
    changed=json.loads(customer_sql("SELECT public.command_owner_reverse_price_review('%s',%s,'REJECT','%s')::text;" % (reverse_id,revision,changed_stamp)))
    assert changed['ok'] and changed['disposition']=='no_review_required'
    assert sql("SELECT listing_status||':'||monthly_price::text FROM public.listings WHERE id='%s'" % reverse_id)=='draft:1000'
    print('PASS: historical approval does not withdraw; changed normal price remains draft and is not falsely marked for review.')
    sql("BEGIN; SET LOCAL session_replication_role=replica; UPDATE public.listings SET monthly_price=143000 WHERE id='%s'; COMMIT;" % reverse_id)
    approved_again=json.loads(customer_sql("SELECT public.command_owner_price_review('%s',%s,'APPROVE')::text;" % (reverse_id,revision)))
    assert approved_again['ok'] and approved_again['publication']['published'],approved_again
    current_revision=sql("SELECT canonical_revision FROM public.listings WHERE id='%s'" % reverse_id)
    again_stamp=sql("SELECT approved_at::text FROM twuanis_canonical_private.owner_price_approvals WHERE listing_id='%s'" % reverse_id)
    assert json.loads(customer_sql("SELECT public.command_owner_reverse_price_review('%s',%s,'APPROVE','%s')::text;" % (reverse_id,current_revision,again_stamp)))['ok']
    latest_revision=sql("SELECT canonical_revision FROM public.listings WHERE id='%s'" % reverse_id)
    assert json.loads(customer_sql("SELECT public.command_owner_price_review('%s',%s,'REJECT')::text;" % (reverse_id,latest_revision)))['ok']
    print('PASS: approval and rejection continue to work after reversal.')
    # Requests are real notification-service rows; delivery is never invoked.
    def notification_fixture(suffix, state='PENDING', decision='APPROVE', group=None, amount=143000):
        listing='b5000000-0000-4000-8000-%012d' % suffix
        request='c5000000-0000-4000-8000-%012d' % suffix
        group=group or 'reversal-fixture-%d' % suffix
        sql("""BEGIN; SET LOCAL session_replication_role=replica;
          INSERT INTO public.listings(id,canonical_domain_version,canonical_revision,listing_origin,listing_source_type,listing_status,source_name,source_listing_id,transaction_type,property_type,currency,monthly_price,title)
          VALUES ('%s',1,1,'imported','realtor','draft','encuentra24','fixture-%d','rent','House','USD',%d,'Notification fixture');
          INSERT INTO twuanis_canonical_private.owner_price_review_requests(id,listing_id,transaction_type,property_type,currency,amount,origin,group_key,state)
          VALUES ('%s','%s','rent','House','USD',%d,'UNSCOPED','%s','%s'); COMMIT;""" % (listing,suffix,amount,request,listing,amount,group,state))
        return listing,request,group
    def add_decision(listing, decision, approved_amount=143000):
        if decision=='APPROVE':
            sql("INSERT INTO twuanis_canonical_private.owner_price_approvals(listing_id,transaction_type,property_type,currency,amount,approved_by) VALUES ('%s','rent','House','USD',%d,'%s')" % (listing,approved_amount,customer))
            return sql("SELECT approved_at::text FROM twuanis_canonical_private.owner_price_approvals WHERE listing_id='%s'" % listing)
        sql("INSERT INTO twuanis_canonical_private.owner_price_rejections(listing_id,rejected_by) VALUES ('%s','%s')" % (listing,customer))
        return sql("SELECT rejected_at::text FROM twuanis_canonical_private.owner_price_rejections WHERE listing_id='%s'" % listing)
    def reverse_fixture(listing,decision,stamp):
        return json.loads(customer_sql("SELECT public.command_owner_reverse_price_review('%s',1,'%s','%s')::text;" % (listing,decision,stamp)))
    def claim_fixture(request):
        value=sql("SET ROLE service_role; SELECT coalesce(public.owner_price_review_notification_service('claim','%s','{}'::jsonb)::text,'null');" % request)
        return json.loads(value)
    for suffix,state,decision in [(101,'PENDING','APPROVE'),(102,'RETRY','APPROVE'),(103,'PENDING','REJECT'),(104,'RETRY','REJECT')]:
        listing,request,group=notification_fixture(suffix,state,decision)
        stamp=add_decision(listing,decision)
        assert claim_fixture(request) is None
        assert reverse_fixture(listing,decision,stamp)['ok']
        assert sql("SELECT state FROM twuanis_canonical_private.owner_price_review_requests WHERE id='%s'" % request)=='SUPPRESSED'
        assert claim_fixture(request) is None
    print('PASS: both decisions suppress existing pending and retry requests, and real claims return no notification.')
    listing,request,group=notification_fixture(105,'SENT')
    stamp=add_decision(listing,'APPROVE');assert reverse_fixture(listing,'APPROVE',stamp)['ok']
    assert sql("SELECT state FROM twuanis_canonical_private.owner_price_review_requests WHERE id='%s'" % request)=='SENT'
    # Old approval tuple is suppressed; independent current tuple stays eligible.
    listing,request,group=notification_fixture(106,amount=143001)
    stamp=add_decision(listing,'APPROVE',143000);assert reverse_fixture(listing,'APPROVE',stamp)['ok']
    assert sql("SELECT state FROM twuanis_canonical_private.owner_price_review_requests WHERE id='%s'" % request)=='PENDING'
    assert claim_fixture(request) is not None
    # New price produces a separate request under the existing uniqueness rule.
    listing,request,group=notification_fixture(107)
    stamp=add_decision(listing,'REJECT');assert reverse_fixture(listing,'REJECT',stamp)['ok']
    sql("BEGIN; SET LOCAL session_replication_role=replica; UPDATE public.listings SET monthly_price=143002 WHERE id='%s'; COMMIT;" % listing)
    next_id=sql("SELECT twuanis_canonical_private.record_owner_price_review('%s','UNSCOPED',NULL)" % listing)
    assert next_id!=request and claim_fixture(next_id) is not None
    # Existing uniqueness also covers a later return to the exact old tuple.
    sql("BEGIN; SET LOCAL session_replication_role=replica; UPDATE public.listings SET monthly_price=143000 WHERE id='%s'; COMMIT;" % listing)
    returned_id=sql("SELECT twuanis_canonical_private.record_owner_price_review('%s','UNSCOPED',NULL)" % listing)
    assert returned_id==request and claim_fixture(returned_id) is None
    print('LIMITATION: an independently changed price returning to the identical old tuple reuses the suppressed request under existing uniqueness.')
    # Shared groups retain unrelated eligible listings and counts.
    first,first_id,group=notification_fixture(108,group='reversal-mixed-group')
    second,second_id,_=notification_fixture(109,group=group)
    stamp=add_decision(first,'REJECT');assert reverse_fixture(first,'REJECT',stamp)['ok']
    batch=claim_fixture(second_id);assert batch and batch['rent']==1 and batch['sale']==0,batch
    assert sql("SELECT state FROM twuanis_canonical_private.owner_price_review_requests WHERE id='%s'" % first_id)=='SUPPRESSED'
    # A request claimed before reversal remains suppressed after a failed finish.
    listing,request,group=notification_fixture(110)
    batch=claim_fixture(request);assert batch and batch['token']
    stamp=add_decision(listing,'APPROVE');assert reverse_fixture(listing,'APPROVE',stamp)['ok']
    assert sql("SELECT state||':'||(lease IS NOT NULL)::text FROM twuanis_canonical_private.owner_price_review_requests WHERE id='%s'" % request)=='SUPPRESSED:true'
    payload=json.dumps({'group':group,'token':batch['token']}).replace("'","''")
    sql("SET ROLE service_role; SELECT public.owner_price_review_notification_service('finish',NULL,'%s'::jsonb)" % payload)
    assert sql("SELECT state FROM twuanis_canonical_private.owner_price_review_requests WHERE id='%s'" % request)=='SUPPRESSED' and claim_fixture(request) is None
    # A provider success reported for a pre-existing lease records the actual delivery.
    listing,request,group=notification_fixture(111)
    batch=claim_fixture(request);stamp=add_decision(listing,'APPROVE');assert reverse_fixture(listing,'APPROVE',stamp)['ok']
    payload=json.dumps({'group':group,'token':batch['token'],'messageId':'controlled-provider-result'}).replace("'","''")
    sql("SET ROLE service_role; SELECT public.owner_price_review_notification_service('finish',NULL,'%s'::jsonb)" % payload)
    assert sql("SELECT state||':'||provider_id FROM twuanis_canonical_private.owner_price_review_requests WHERE id='%s'" % request)=='SENT:controlled-provider-result'
    # Hold a real concurrent claim transaction while the reversal waits for its request row.
    listing,request,group=notification_fixture(113)
    claim_sql="BEGIN; SET ROLE service_role; SELECT public.owner_price_review_notification_service('claim','%s','{}'::jsonb)::text; SELECT pg_sleep(2); COMMIT;" % request
    concurrent=subprocess.Popen(db+['-qAt','-v','ON_ERROR_STOP=1','-c',claim_sql],text=True,stdout=subprocess.PIPE,stderr=subprocess.PIPE)
    reached=False
    for _ in range(100):
        if sql("SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE wait_event='PgSleep' AND query LIKE '%%pg_sleep(2)%%')")=='t': reached=True;break
        time.sleep(.02)
    assert reached,'concurrent claim did not acquire its lease'
    stamp=add_decision(listing,'APPROVE');assert reverse_fixture(listing,'APPROVE',stamp)['ok']
    concurrent_out,concurrent_err=concurrent.communicate(timeout=10)
    assert concurrent.returncode==0,concurrent_err
    concurrent_batch=json.loads(next(line for line in concurrent_out.splitlines() if line.startswith('{')))
    assert sql("SELECT state FROM twuanis_canonical_private.owner_price_review_requests WHERE id='%s'" % request)=='SUPPRESSED'
    payload=json.dumps({'group':group,'token':concurrent_batch['token']}).replace("'","''")
    sql("SET ROLE service_role; SELECT public.owner_price_review_notification_service('finish',NULL,'%s'::jsonb)" % payload)
    assert sql("SELECT state FROM twuanis_canonical_private.owner_price_review_requests WHERE id='%s'" % request)=='SUPPRESSED' and claim_fixture(request) is None
    print('PASS: concurrent claim and reversal serialize on the request; failed finish cannot restore retry eligibility.')
    # Force audit failure after suppression and verify the whole transaction rolls back.
    listing,request,group=notification_fixture(112,'RETRY')
    stamp=add_decision(listing,'APPROVE')
    sql("CREATE FUNCTION public.fixture_suppression_fail() RETURNS trigger LANGUAGE plpgsql AS $$BEGIN RAISE EXCEPTION 'fixture suppression rollback'; END$$; CREATE TRIGGER fixture_suppression_failure BEFORE INSERT ON twuanis_canonical_private.owner_price_review_reversals FOR EACH ROW EXECUTE FUNCTION public.fixture_suppression_fail();")
    failure=subprocess.run(db+['-v','ON_ERROR_STOP=1'],input="SET request.jwt.claim.sub='%s'; SET ROLE authenticated; SELECT public.command_owner_reverse_price_review('%s',1,'APPROVE','%s');" % (customer,listing,stamp),text=True,stdout=subprocess.PIPE,stderr=subprocess.PIPE)
    assert failure.returncode!=0 and 'fixture suppression rollback' in failure.stderr,failure.stderr
    assert sql("SELECT state FROM twuanis_canonical_private.owner_price_review_requests WHERE id='%s'" % request)=='RETRY'
    assert sql("SELECT count(*) FROM twuanis_canonical_private.owner_price_approvals WHERE listing_id='%s'" % listing)=='1'
    assert claim_fixture(request) is None
    sql("DROP TRIGGER fixture_suppression_failure ON twuanis_canonical_private.owner_price_review_reversals; DROP FUNCTION public.fixture_suppression_fail();")
    print('PASS: delivered history, independent prices, mixed groups, leased finishes and transactional suppression rollback.')
    # Owner-authorized reset uses disposable records and the canonical lifecycle.
    rental=dict(existing_rent_input);rental['money']={'amount':'3000','currency':'USD'};rental['measurements']={'property_area':{'value':'220'},'construction_area':{'value':'120'}};rental['content']={'title':'Reset in-range Rent','whatsapp':'50688888888'}
    rental_payload=json.dumps(rental).replace("'","''")
    rental_id=json.loads(customer_sql("SELECT public.create_customer_canonical_listing('b4000000-0000-4000-8000-000000000040','%s'::jsonb)::text;" % rental_payload))['listing_id']
    sql("INSERT INTO twuanis_canonical_private.owner_price_approvals(listing_id,transaction_type,property_type,currency,amount,approved_by) VALUES ('%s','rent','House','USD',3000,'%s');" % (rental_id,customer))
    assert json.loads(customer_sql("SELECT public.publish_customer_canonical_listing('%s',1,'b4000000-0000-4000-8000-000000000041','publish')::text;" % rental_id))['outcome']=='succeeded'
    ordinary_listing,ordinary_request,_=notification_fixture(130,amount=143333)
    sql("""BEGIN; SET LOCAL session_replication_role=replica;
    INSERT INTO public.listings(id,canonical_domain_version,canonical_revision,listing_origin,listing_source_type,listing_status,transaction_type,property_type,currency,monthly_price,title) VALUES
    ('d5000000-0000-4000-8000-000000000001',1,1,'customer','customer','draft','rent','House','USD',NULL,'Unfinished draft'),
    ('d5000000-0000-4000-8000-000000000002',1,1,'customer','customer','archived','rent','House','USD',143000,'Archived fixture'),
    ('d5000000-0000-4000-8000-000000000003',1,1,'customer','customer','deleted','rent','House','USD',143000,'Deleted fixture');
    INSERT INTO twuanis_canonical_private.owner_price_approvals(listing_id,transaction_type,property_type,currency,amount,approved_by)
    VALUES ('d5000000-0000-4000-8000-000000000002','rent','House','USD',143000,'%s'); COMMIT;""" % customer)
    high_rent=dict(rental);high_rent['money']={'amount':'6000','currency':'USD'};high_rent['measurements']={'property_area':{'value':'230'},'construction_area':{'value':'130'}};high_rent['content']={'title':'Eligible before reset','whatsapp':'50688888888'}
    high_payload=json.dumps(high_rent).replace("'","''")
    high_listing=json.loads(customer_sql("SELECT public.create_customer_canonical_listing('b4000000-0000-4000-8000-000000000042','%s'::jsonb)::text;" % high_payload))['listing_id']
    sql("INSERT INTO twuanis_canonical_private.owner_price_approvals(listing_id,transaction_type,property_type,currency,amount,approved_by) VALUES ('%s','rent','House','USD',6000,'%s');" % (high_listing,customer))
    assert json.loads(customer_sql("SELECT public.publish_customer_canonical_listing('%s',1,'b4000000-0000-4000-8000-000000000043','publish')::text;" % high_listing))['outcome']=='succeeded'
    assert sql("SELECT count(*) FROM public.analytically_eligible_marketplace_listings WHERE id='%s'" % high_listing)=='1'
    sql((root / 'supabase/migrations/147_owner_price_review_threshold_reset.sql').read_text())
    for transaction,ptype,currency,lo,hi in [('sale','House','USD',10000,10000000),('sale','House','CRC',5000000,5000000000),('rent','House','USD',250,5000),('rent','Condo','CRC',125000,2500000),('rent','Commercial Property','USD',250,10000),('rent','Commercial Property','CRC',125000,5000000)]:
        for amount,expected in [(lo-1,'BELOW_MINIMUM'),(lo,'PASS'),(hi,'PASS'),(hi+1,'OWNER_REVIEW')]:
            got=json.loads(sql("SELECT twuanis_canonical_private.screen_listing_price_threshold('%s','%s','%s',%s)::text" % (transaction,ptype,currency,amount)))
            assert got['status']==expected,(transaction,ptype,currency,amount,got)
    for idx,(currency,amount,held) in enumerate([('USD',5000,False),('USD',5001,True),('CRC',2500000,False),('CRC',2500001,True)],1):
        revised=dict(existing_rent_input);revised['money']={'amount':str(amount),'currency':currency};revised['measurements']={'property_area':{'value':str(300+idx)},'construction_area':{'value':str(200+idx)}};revised['content']={'title':'Revised threshold %d' % idx,'whatsapp':'50688888888'}
        payload=json.dumps(revised).replace("'","''")
        new_listing=json.loads(customer_sql("SELECT public.create_customer_canonical_listing('e4000000-0000-4000-8000-%012d','%s'::jsonb)::text;" % (idx,payload)))['listing_id']
        published=json.loads(customer_sql("SELECT public.publish_customer_canonical_listing('%s',1,'e5000000-0000-4000-8000-%012d','publish')::text;" % (new_listing,idx)))
        assert (published.get('admission')=='PRICE_REVIEW_REQUIRED')==held,published
        raw=dict(rent_source_raw);raw.update({'source_listing_id':'revised-%d' % idx,'observation_id':'revised-%d' % idx,'currency':currency,'monthly_price':str(amount)})
        raw['raw_jsonld']=json.dumps([{'@type':'Product','offers':{'price':str(amount),'priceCurrency':currency}}])
        raw['raw_price_evidence']=json.dumps({'source_url':source_url,'observed_at':source_when,'flight_price':{'amount':{'value':str(amount)},'currency':currency,'source_label':'price.amount.value','source_value':str(amount)}})
        evid=sql("SELECT public.retain_csv_source_evidence('%s'::jsonb,'%s'::jsonb)::text;" % (json.dumps(raw).replace("'","''"),json.dumps({'status':'unresolved','canonical_authority':False,'values':{}})))
        imported=json.loads(sql("SET ROLE service_role; SELECT public.ingest_canonical_source_observation('%s','%s'::jsonb)::text;" % (evid,payload)))
        assert (imported.get('admission')=='PRICE_REVIEW_REQUIRED')==held,imported
    print('PASS: actual customer and source ingestion threshold gates honor revised USD and CRC Rent boundaries.')
    preview=json.loads(customer_sql('SELECT public.preview_owner_price_review_reset()::text;'))
    assert preview['increased_rent_maximum']>=1 and preview['rejected_preserved']>=1,preview
    not_owner=subprocess.run(db+['-v','ON_ERROR_STOP=1'],input="SET request.jwt.claim.sub='40000000-0000-4000-8000-000000000099'; SET ROLE authenticated; SELECT public.process_owner_price_review_reset(1);",text=True,stdout=subprocess.PIPE,stderr=subprocess.PIPE)
    assert not_owner.returncode!=0 and 'Owner authorization required' in not_owner.stderr
    first=json.loads(customer_sql('SELECT public.process_owner_price_review_reset(1)::text;'))
    assert first['status']=='running',first
    assert claim_fixture(ordinary_request) is not None
    reset_probe='d6000000-0000-4000-8000-000000000001'
    sql("INSERT INTO twuanis_canonical_private.owner_price_review_requests(id,listing_id,transaction_type,property_type,currency,amount,origin,group_key,reset_run_id) VALUES ('%s','%s','rent','House','USD',143333,'RESET','inventory:reset:%s','%s')" % (reset_probe,ordinary_listing,first['run_id'],first['run_id']))
    assert claim_fixture(reset_probe) is None
    sql("CREATE FUNCTION public.fixture_reset_failure() RETURNS trigger LANGUAGE plpgsql AS $$BEGIN IF OLD.listing_id='%s'::uuid THEN RAISE EXCEPTION 'injected reset failure'; END IF; RETURN OLD; END$$; CREATE TRIGGER fixture_reset_failure BEFORE DELETE ON twuanis_canonical_private.owner_price_approvals FOR EACH ROW EXECUTE FUNCTION public.fixture_reset_failure();" % rental_id)
    failed_run=json.loads(customer_sql('SELECT public.process_owner_price_review_reset(200)::text;'))
    assert failed_run['failed']==1 and any(f['listing_id']==rental_id and 'injected reset failure' in f['message'] for f in failed_run['failures']),failed_run
    assert sql("SELECT listing_status FROM public.listings WHERE id='%s'" % rental_id)=='active'
    assert sql("SELECT count(*) FROM twuanis_canonical_private.owner_price_approvals WHERE listing_id='%s'" % rental_id)=='1'
    sql('DROP TRIGGER fixture_reset_failure ON twuanis_canonical_private.owner_price_approvals; DROP FUNCTION public.fixture_reset_failure();')
    second=json.loads(customer_sql('SELECT public.process_owner_price_review_reset(200)::text;'))
    assert second['skipped']>=3 and second['unfinished_drafts_skipped']>=1 and second['archived_preserved']>=1 and second['deleted_preserved']>=1,second
    assert sql("SELECT string_agg(listing_status,',' ORDER BY id) FROM public.listings WHERE id IN ('d5000000-0000-4000-8000-000000000002','d5000000-0000-4000-8000-000000000003')")=='archived,deleted'
    assert sql("SELECT count(*) FROM twuanis_canonical_private.owner_price_review_requests WHERE reset_run_id='%s' AND listing_id IN ('d5000000-0000-4000-8000-000000000002','d5000000-0000-4000-8000-000000000003')" % second['run_id'])=='0'
    pending_after=json.loads(customer_sql('SELECT public.read_owner_price_reviews()::text;'))
    assert not any(i['listing_id'] in ('d5000000-0000-4000-8000-000000000002','d5000000-0000-4000-8000-000000000003') for i in pending_after['items'])
    assert sql("SELECT count(*) FROM twuanis_canonical_private.owner_price_reset_items WHERE run_id='%s' AND listing_id='d5000000-0000-4000-8000-000000000002' AND approval_before IS NOT NULL" % second['run_id'])=='1'
    assert sql("SELECT listing_status FROM public.listings WHERE id='%s'" % rental_id)=='active',second
    assert sql("SELECT count(*) FROM twuanis_canonical_private.owner_price_approvals WHERE listing_id='%s'" % rental_id)=='0'
    assert sql("SELECT count(*) FROM twuanis_canonical_private.owner_price_rejections WHERE listing_id='%s'" % reverse_id)=='1'
    assert second['status']=='complete' and second['failed']==0,second
    assert sql("SELECT count(*) FROM public.analytically_eligible_marketplace_listings WHERE id='%s'" % high_listing)=='0'
    assert sql("SELECT listing_status FROM public.listings WHERE id='%s'" % high_listing)=='draft'
    reset_request=sql("SELECT id FROM twuanis_canonical_private.owner_price_review_requests WHERE origin='RESET' AND reset_run_id='%s' LIMIT 1" % second['run_id'])
    assert reset_request
    reset_batch=claim_fixture(reset_request);assert reset_batch and reset_batch['group']=='inventory:reset:'+second['run_id'],reset_batch
    reset_count=int(sql("SELECT count(*) FROM twuanis_canonical_private.owner_price_review_requests WHERE reset_run_id='%s' AND state IN ('PENDING','RETRY') AND lease='%s'" % (second['run_id'],reset_batch['token'])))
    assert reset_count==reset_batch['sale']+reset_batch['rent'] and reset_count>0
    assert len(second['withdrawn_ids'])==second['withdrawn'] and second['withdrawn_ids']
    pending_invalidation=json.loads(customer_sql('SELECT public.process_owner_price_review_reset(50)::text;'))
    assert set(pending_invalidation['withdrawn_ids'])==set(second['withdrawn_ids'])
    for invalidation_id in pending_invalidation['withdrawn_ids']:
        customer_sql("SELECT public.ack_owner_price_reset_invalidation('%s','%s')" % (second['run_id'],invalidation_id))
    assert json.loads(customer_sql('SELECT public.process_owner_price_review_reset(50)::text;'))['withdrawn_ids']==[]
    final_report=json.loads(customer_sql('SELECT public.process_owner_price_review_reset(50)::text;'))
    for key in ('total','examined','processed','skipped','withdrawn','rejected_preserved','approvals_revoked','within_threshold','requires_review','archived_preserved','deleted_preserved','unfinished_drafts_skipped'):
        assert final_report[key]==second[key],(key,final_report,second)
    assert final_report['outstanding_invalidations']==0
    repeat=json.loads(customer_sql('SELECT public.process_owner_price_review_reset(50)::text;'))
    assert repeat['already_complete'] and repeat['run_id']==second['run_id'],repeat
    assert sql("SELECT count(*) FROM public.analytically_eligible_marketplace_listings WHERE id IN (SELECT listing_id FROM twuanis_canonical_private.owner_price_reset_items WHERE run_id='%s' AND withdrawn)" % second['run_id'])=='0'
    print('PASS: completed reset yields one consolidated eligible group; repeated processing is idempotent; withdrawals are analytically excluded.')
    print('RESET RESULT',json.dumps(second))
    print('PASS: threshold boundaries, Owner guard, resumable processing, rejection retention and expanded Rent maximum.')
    # Existing approved monetary identity survives a subsequent unchanged source observation.
    source_listing=source_result['listing_id']
    current_rev=sql("SELECT canonical_revision FROM public.listings WHERE id='%s'" % source_listing)
    approved_after_reset=json.loads(customer_sql("SELECT public.command_owner_price_review('%s',%s,'APPROVE')::text;" % (source_listing,current_rev)))
    assert approved_after_reset['ok'],approved_after_reset
    approved_stamp=sql("SELECT approved_at::text FROM twuanis_canonical_private.owner_price_approvals WHERE listing_id='%s'" % source_listing)
    approved_revision=sql("SELECT canonical_revision FROM public.listings WHERE id='%s'" % source_listing)
    assert json.loads(customer_sql("SELECT public.command_owner_reverse_price_review('%s',%s,'APPROVE','%s')::text;" % (source_listing,approved_revision,approved_stamp)))['ok']
    next_revision=sql("SELECT canonical_revision FROM public.listings WHERE id='%s'" % source_listing)
    assert json.loads(customer_sql("SELECT public.command_owner_price_review('%s',%s,'REJECT')::text;" % (source_listing,next_revision)))['ok']
    rejected_stamp=sql("SELECT rejected_at::text FROM twuanis_canonical_private.owner_price_rejections WHERE listing_id='%s'" % source_listing)
    assert json.loads(customer_sql("SELECT public.command_owner_reverse_price_review('%s',%s,'REJECT','%s')::text;" % (source_listing,next_revision,rejected_stamp)))['ok']
    assert json.loads(customer_sql("SELECT public.command_owner_price_review('%s',%s,'APPROVE')::text;" % (source_listing,next_revision)))['ok']
    print('PASS: Undo Approval and Undo Rejection continue working after threshold reset.')
    existing_approval=sql("SELECT approved_at::text FROM twuanis_canonical_private.owner_price_approvals WHERE listing_id='%s'" % source_listing)
    repeat_after_approval=json.loads(customer_sql('SELECT public.process_owner_price_review_reset(50)::text;'))
    assert repeat_after_approval['already_complete'] and repeat_after_approval['approvals_revoked']==second['approvals_revoked']
    assert sql("SELECT approved_at::text FROM twuanis_canonical_private.owner_price_approvals WHERE listing_id='%s'" % source_listing)==existing_approval
    existing_requests=sql("SELECT count(*) FROM twuanis_canonical_private.owner_price_review_requests WHERE listing_id='%s'" % source_listing)
    unchanged=dict(changed_raw);unchanged.update({'observation_id':'post-reset-unchanged','observed_at':'2026-01-04T00:00:00Z'})
    unchanged['raw_price_evidence']=json.dumps({'source_url':source_url,'observed_at':'2026-01-04T00:00:00Z','flight_price':{'amount':{'value':'10000002'},'currency':'USD','source_label':'price.amount.value','source_value':'10000002'}})
    evidence=sql("SELECT public.retain_csv_source_evidence('%s'::jsonb,'%s'::jsonb)::text;" % (json.dumps(unchanged).replace("'","''"),json.dumps({'status':'unresolved','canonical_authority':False,'values':{}})))
    unchanged_result=json.loads(sql("SET ROLE service_role; SELECT public.ingest_canonical_source_observation('%s','%s'::jsonb)::text;" % (evidence,json.dumps(changed_input).replace("'","''"))))
    assert unchanged_result.get('outcome') in ('accepted','succeeded','noop'),unchanged_result
    assert unchanged_result.get('admission')!='PRICE_REVIEW_REQUIRED',unchanged_result
    print('UNCHANGED SOURCE RESULT',json.dumps(unchanged_result))
    assert sql("SELECT approved_at::text FROM twuanis_canonical_private.owner_price_approvals WHERE listing_id='%s'" % source_listing)==existing_approval
    assert sql("SELECT count(*) FROM twuanis_canonical_private.owner_price_review_requests WHERE listing_id='%s'" % source_listing)==existing_requests
    print('PASS: an unchanged accepted source price preserves its approval and creates no new review request.')
    owner='30000000-0000-4000-8000-000000000001'
    sale='30000000-0000-4000-8000-000000000002'
    rent='30000000-0000-4000-8000-000000000003'
    impostor='30000000-0000-4000-8000-000000000004'
    mismatch='30000000-0000-4000-8000-000000000005'
    mixed='30000000-0000-4000-8000-000000000006'
    # Synthetic setup bypasses constraints triggered by incomplete external fixtures,
    # not the evaluator itself; no publication is claimed by this test.
    sql(f"""BEGIN; SET LOCAL session_replication_role=replica;
      INSERT INTO auth.users(id) VALUES ('{owner}');
      INSERT INTO public.listings(id,owner_id,canonical_domain_version,canonical_revision,listing_origin,listing_source_type,listing_status,transaction_type,current_price,monthly_price,currency,title) VALUES
      ('{sale}','{owner}',1,1,'customer','customer','draft','sale',125000,NULL,'USD','Customer Sale'),
      ('{rent}','{owner}',1,1,'customer','customer','draft','rent',NULL,750000,'CRC','Customer Rent'),
      ('{impostor}','{owner}',1,1,'customer','customer','draft','sale',125000,NULL,'USD','Untrusted Price'),
      ('{mismatch}','{owner}',1,1,'customer','customer','draft','sale',125001,NULL,'USD','Mismatched Price'),
      ('{mixed}','{owner}',1,1,'customer','customer','draft','sale',125000,500,'USD','Mixed Transactions');
      INSERT INTO public.listing_monetary_events(listing_id,operation_id,listing_revision,transaction_type,event_kind,new_amount,new_currency,actor_kind,actor_identity) VALUES
      ('{sale}',gen_random_uuid(),1,'sale','initial_observation',125000,'USD','owner','{owner}'),
      ('{rent}',gen_random_uuid(),1,'rent','initial_observation',750000,'CRC','owner','{owner}'),
      ('{impostor}',gen_random_uuid(),1,'sale','initial_observation',125000,'USD','trusted','not-the-owner'),
      ('{mismatch}',gen_random_uuid(),1,'sale','initial_observation',125000,'USD','owner','{owner}'),
      ('{mixed}',gen_random_uuid(),1,'sale','initial_observation',125000,'USD','owner','{owner}');
      COMMIT;""")
    for listing in (sale,rent):
        decision=json.loads(sql(f"SELECT twuanis_canonical_private.decide_listing_price_v4(l)::text FROM public.listings l WHERE id='{listing}';"))
        assert decision.get('assertion_kind') == 'authenticated_owner_asking_price', decision
        assert decision.get('evidence_format') == 'AUTHENTICATED_OWNER', decision
        assert decision.get('publication_allowed') is True, decision
        assert decision.get('analytical_eligible') is True, decision
        assert decision.get('structured_evidence',{}).get('status') == 'NOT_APPLICABLE', decision
    rejected=json.loads(sql(f"SELECT twuanis_canonical_private.decide_listing_price_v4(l)::text FROM public.listings l WHERE id='{impostor}';"))
    assert rejected.get('publication_allowed') is False, rejected
    assert rejected.get('assertion_kind') != 'authenticated_owner_asking_price', rejected
    for listing, reason in ((mismatch,'PRICE_CANONICAL_ASSERTION_MISSING'),(mixed,'PRICE_TRANSACTION_MIXING')):
        decision=json.loads(sql(f"SELECT twuanis_canonical_private.decide_listing_price_v4(l)::text FROM public.listings l WHERE id='{listing}';"))
        assert decision.get('publication_allowed') is False and reason in decision.get('blocking_reasons',[]), decision
    print('PASS: owner Sale/Rent assertions avoid scraper evidence; untrusted, mismatched and transaction-mixed prices fail; evaluator only, not publication.')
    sql("""INSERT INTO twuanis_canonical_private.listing_price_integrity_evidence
      (id, listing_id, canonical_revision, canonical_domain_version, evaluator_version,
       transaction_type, currency, evidence_format, integrity_status, publication_allowed,
       analytical_eligible, mandatory_review_required, supplementary_review_required, decision)
      VALUES ('10000000-0000-0000-0000-000000000001','20000000-0000-0000-0000-000000000001',
       1,1,4,'sale','CRC','fixture','APPROVED',true,true,false,false,'{}');
      INSERT INTO twuanis_canonical_private.price_historical_evidence_registry
      (listing_id,retained_evidence_id,source_name,source_listing_id,evidence_format,registration_reason)
      VALUES ('20000000-0000-0000-0000-000000000001','fixture','fixture','1','LEGACY_NO_PRICE_OBJECT','fixture');""")
    before = sql("SELECT (SELECT row_to_json(e)::text FROM twuanis_canonical_private.listing_price_integrity_evidence e WHERE id='10000000-0000-0000-0000-000000000001') || (SELECT row_to_json(h)::text FROM twuanis_canonical_private.price_historical_evidence_registry h WHERE retained_evidence_id='fixture');")
    sql(migration)
    after = sql("SELECT (SELECT row_to_json(e)::text FROM twuanis_canonical_private.listing_price_integrity_evidence e WHERE id='10000000-0000-0000-0000-000000000001') || (SELECT row_to_json(h)::text FROM twuanis_canonical_private.price_historical_evidence_registry h WHERE retained_evidence_id='fixture');")
    assert before == after, 'Reconciliation changed immutable evidence or historical authorization'
    permissions = sql("""SELECT bool_and(
        has_table_privilege('service_role', c.oid, 'SELECT') AND
        NOT has_table_privilege('anon', c.oid, 'SELECT') AND
        NOT has_table_privilege('authenticated', c.oid, 'SELECT'))
      FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
      WHERE (n.nspname='twuanis_canonical_private' AND c.relname IN
        ('listing_price_integrity_evidence','listing_price_integrity_current','price_historical_evidence_registry','price_integrity_pending'))
        OR (n.nspname='public' AND c.relname='analytically_eligible_marketplace_listings');""")
    assert permissions == 't', 'Unexpected relationship or table read grants'
    assert sql("SELECT has_function_privilege('service_role','public.marketplace_price_eligibility(public.listings)','EXECUTE') AND NOT has_function_privilege('anon','public.marketplace_price_eligibility(public.listings)','EXECUTE') AND NOT has_function_privilege('authenticated','public.marketplace_price_eligibility(public.listings)','EXECUTE');") == 't'
    immutable = subprocess.run(db + ['-v', 'ON_ERROR_STOP=1'], input="UPDATE twuanis_canonical_private.listing_price_integrity_evidence SET currency='USD' WHERE id='10000000-0000-0000-0000-000000000001';", text=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    assert immutable.returncode != 0, 'Evidence immutability trigger failed to reject update'
    sql("BEGIN; ALTER FUNCTION twuanis_canonical_private.finite_numeric(numeric) RENAME TO finite_numeric_fixture_original;\n" + migration.replace('BEGIN;', '', 1).replace('COMMIT;', 'ROLLBACK;', 1))
    print('PASS: isolated installed-state reconciliation, evidence/authorization retention, immutable update rejection, read/execute privileges, and finite_numeric creation branch.')
finally:
    if started:
        subprocess.run(['pg_ctl', '-D', str(data), '-m', 'immediate', 'stop'], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    shutil.rmtree(fixture, ignore_errors=True)
