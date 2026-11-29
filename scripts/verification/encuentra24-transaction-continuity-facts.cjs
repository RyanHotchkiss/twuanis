'use strict'
const assert = require('node:assert/strict')
const fs = require('node:fs'), os = require('node:os'), path = require('node:path')
const { sourceCharacteristicFacts, sourceCharacteristicCategories, ingestObservation } = require('../scrapers/encuentra24-canonical-ingestion-adapter.cjs')
const { openInventories } = require('../scrapers/encuentra24-index/cycle-inventories.cjs')
const { initializeCycle, executeCycle } = require('../scrapers/encuentra24-index/cycle.cjs')
const { ingest } = require('../scrapers/encuentra24-index/ingestion.cjs')
async function main() {
 const id='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', time='2026-11-01T00:00:00.000Z'
 const row={ source_listing_id:'42', observed_at:time, raw_bedrooms:'3',raw_bathrooms:'2.5',raw_parking:'0',raw_year_built:'2018', raw_index_ad:JSON.stringify({id:'42',rooms:3,bathrooms:2.5,parking:0,yearBuilt:2018}) }
 assert.deepEqual(sourceCharacteristicFacts(row),{bedrooms:{kind:'exact',value:'3'},bathrooms:{kind:'exact',value:'2.5'},parking:{kind:'exact',value:'0'},year_built:{kind:'exact',value:'2018'}})
 for (const changed of [{raw_bedrooms:'3+'},{raw_bathrooms:'0'},{raw_index_ad:JSON.stringify({id:'42',age:2018})},{raw_index_ad:JSON.stringify({id:'different',rooms:3})}]) {
   const f=sourceCharacteristicFacts({...row,...changed}); if(changed.raw_bedrooms)assert.equal(f.bedrooms,undefined);if(changed.raw_bathrooms)assert.equal(f.bathrooms,undefined);if(changed.raw_index_ad)assert.equal(f.year_built,undefined)
 }
 const ranged={...row,raw_bedrooms:'3-4',raw_parking:'5+',raw_index_ad:JSON.stringify({id:'42',rooms:'3-4',parking:'5+'})}
 assert.deepEqual(sourceCharacteristicFacts(ranged),{bedrooms:{kind:'range',lower:'3',upper:'4',lower_inclusive:true,upper_inclusive:true},parking:{kind:'range',lower:'5',upper:null,lower_inclusive:true,upper_inclusive:false}})
 assert.deepEqual(sourceCharacteristicFacts({...ranged,raw_bedrooms:'4-3',raw_index_ad:JSON.stringify({id:'42',rooms:'4-3'})}),{})
 const categoryRow={...row,raw_bedrooms:'Studio',raw_index_ad:JSON.stringify({id:'42',rooms:'Studio'})}
 const ontologyClient={select:async()=>[{id:'1121',term_type:'bedrooms',term_name:'Studio',term_name_en:'Studio',term_name_es:'Estudio'}]}
 assert.deepEqual(await sourceCharacteristicCategories(ontologyClient,categoryRow),{bedrooms:{kind:'category',term:'1121'}})
 assert.deepEqual(await sourceCharacteristicCategories({select:async()=>[{id:'1121',term_type:'bedrooms',term_name:'Different'}]},categoryRow),{})
 assert.deepEqual(await sourceCharacteristicCategories(ontologyClient,{...categoryRow,raw_bedrooms:'Unclear'}),{})
 const admissionRow={...row,observation_id:'observation',source_url:'https://www.encuentra24.com/x/42',transaction_type:'sale',province:'San José',canton:'San José',property_type:'Casa',raw_property_area:'100 m2',raw_construction_area:'50 m2',current_price:'100000',currency:'USD'}
 for (const replay of [false,true]) {
   let requests=[];const client={select:async(_,q)=>[{id:'1',official_code:q.includes('canton')?'101':'1',term_name:q.includes('property_type')?'House':'San José'}],rpc:async(name,payload)=>{requests.push({name,payload});if(name==='retain_csv_source_evidence'&&replay&&requests.length===1)throw Error('immutable source observation evidence conflict');return name==='retain_csv_source_evidence'?'evidence':{admission:'ALLOW'}}}
   const result=await ingestObservation(client,admissionRow,{runId:id,startedAt:'2026-10-01T00:00:00.000Z'})
   assert.equal(Boolean(result.characteristic_recovery_required),replay)
   assert.equal(requests[0].payload.p_raw.raw_bedrooms,'3');assert.equal(requests[0].payload.p_raw.raw_year_built,'2018')
   const submitted=requests.find(x=>x.name==='ingest_canonical_source_observation_in_run');assert.deepEqual(submitted.payload.p_input.facts,replay?{}:sourceCharacteristicFacts(row))
   if(replay){assert.equal(requests[1].payload.p_raw.raw_bedrooms,undefined);assert.equal(result.characteristic_recovery_candidate.source_observation_id,'observation');assert.equal(result.characteristic_recovery_candidate.source_fields.raw_bedrooms,'3');assert.equal(result.characteristic_recovery_candidate.authority,'unverified_local_journal');assert.equal(result.characteristic_recovery_candidate.review_required,true);assert.equal(requests.some(x=>x.name==='admit_encuentra24_source_facts'),false)}
 }
 for (const replay of [false,true]) {
   const requests=[]
   const agentRow={...admissionRow,agent_id:'',agent_inventory_key:'agency-section:888',agency_profile_id:'888',agent_whatsapp:'+50688881111',agency_whatsapp:'+50688882222',listing_agent_name:'Explicit agent',raw_property_agent_evidence:JSON.stringify({section:'Agente asignado',name:'Explicit agent',profile_url:'',photo_url:''})}
   const client={select:async(_,q)=>[{id:'1',official_code:q.includes('canton')?'101':'1',term_name:q.includes('property_type')?'House':'San José'}],rpc:async(name,payload)=>{requests.push({name,payload});if(name==='retain_csv_source_evidence'&&replay&&requests.length===1)throw Error('immutable source observation evidence conflict');return name==='retain_csv_source_evidence'?'evidence':{admission:'ALLOW'}}}
   await ingestObservation(client,agentRow,{runId:id,startedAt:'2026-10-01T00:00:00.000Z'})
   const first=requests[0].payload
   assert.equal(first.p_raw.whatsapp,'+50688881111')
   assert.equal(first.p_raw.whatsapp_evidence_origin,'encuentra24_assigned_agent_profile')
   assert.equal(first.p_raw.agent_id,undefined)
   assert.equal(first.p_raw.agent_inventory_key,'agency-section:888')
   assert.equal(first.p_review.values.advertiser_contacts.agent_id,'')
   if(replay){const retained=requests[1].payload;assert.equal(retained.p_raw.agent_id,'agency-section:888');assert.equal(retained.p_raw.agent_inventory_key,undefined);assert.equal(retained.p_review.values.advertiser_contacts.agent_id,'agency-section:888');assert.equal(retained.p_raw.whatsapp,'+50688881111')}
 }
 console.log('PASS: internal agent key is separate from source ID; WhatsApp selection and immutable legacy replay remain unchanged')
 {
  const requests=[];const listing='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
  const client={select:async(table,q)=>table==='listings'?[{id:listing,canonical_revision:'2',source_name:'encuentra24',source_listing_id:'42'}]:[{id:'1',official_code:q.includes('canton')?'101':'1',term_name:q.includes('property_type')?'House':'San José'}],rpc:async(name,payload)=>{requests.push({name,payload});return name==='retain_csv_source_evidence'?'cccccccc-cccc-4ccc-8ccc-cccccccccccc':name==='ingest_canonical_source_observation_in_run'?{outcome:'conflict',listing_id:listing}:{status:'review_required'}}}
  const result=await ingestObservation(client,admissionRow,{runId:id,startedAt:'2026-10-01T00:00:00.000Z'})
  assert.equal(result.outcome,'conflict');assert.equal(result.advertiser_conflict_result.status,'review_required')
  assert.equal(requests.filter(x=>x.name==='record_source_advertiser_conflict').length,1)
  assert.equal(requests.some(x=>x.name==='apply_source_advertiser_name'||x.name==='apply_source_listing_agent'),false)
  console.log('PASS: source conflict invokes review-only attribution recording without accepted writes')
 }
 for(const transaction of ['sale','rent']) {
   const seen=[];const listing='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';const current={...admissionRow,transaction_type:transaction,monthly_price:transaction==='rent'?'100000':'',current_price:transaction==='sale'?'100000':''}
   const client={select:async(table,q)=>table==='listings'?[{id:listing,canonical_revision:'2',source_name:'encuentra24',source_listing_id:'42',transaction_type:transaction,listing_status:'active'}]:[{id:'1',official_code:q.includes('canton')?'101':'1',term_name:q.includes('property_type')?'House':'San José'}],rpc:async(name,payload)=>{seen.push({name,payload});return name==='retain_csv_source_evidence'?'cccccccc-cccc-4ccc-8ccc-cccccccccccc':name==='ingest_canonical_source_observation_in_run'?{outcome:'accepted',listing_id:listing}:{outcome:'succeeded'}}}
   const first=await ingestObservation(client,current,{runId:id,startedAt:'2026-10-01T00:00:00.000Z'});assert.equal(first.source_fact_result.outcome,'succeeded')
   const firstRequest=seen.find(x=>x.name==='admit_encuentra24_source_facts').payload;seen.length=0
   await ingestObservation(client,current,{runId:id,startedAt:'2026-10-01T00:00:00.000Z'});const secondRequest=seen.find(x=>x.name==='admit_encuentra24_source_facts').payload
   assert.equal(firstRequest.p_request,secondRequest.p_request);assert.equal(firstRequest.p_expected,'2');assert.deepEqual(firstRequest.p_facts,sourceCharacteristicFacts(row))
 }
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'e24-verify-'))
 try {
  const cycle=initializeCycle({root,cycleId:id,selections:['rent']}); const inv=openInventories(cycle.inventoryDirectory,id)
  inv.record('agencies','a',{whatsapp_status:'acquired',whatsapp:'+50688887777'})
  for(const [key,st,nt] of [['rent1','rent','rent'],['sale1','sale','sale'],['bad1','rent','sale'],['missing1','','rent']])inv.record('properties',key,{transaction_type:st,agency_id:'a',normalization_status:'complete',normalized_observation:{source_listing_id:key,transaction_type:nt,observed_at:'2026-11-02T00:00:00.000Z'}})
  const runDir=path.join(cycle.inventoryDirectory,'rent');fs.mkdirSync(runDir)
  let calls=[];let directProjections=0;const opts={client:{select:async()=>[{listing_status:'active'}]},ingestObservation:async(_,r)=>{calls.push(r.source_listing_id);return {admission:'ALLOW',listing_id:'l',source_fact_result:{outcome:'review_required'},characteristic_recovery_required:true,characteristic_recovery_candidate:{source_observation_id:'observation',authority:'unverified_local_journal',review_required:true}}},projectAttribution:async()=>{directProjections++;return {failed:[],unmatched:[],matched:1}}}
  let res=await ingest({runDir,inventoryDirectory:cycle.inventoryDirectory,cycleId:id,transaction:'rent',canonicalRunId:id,canonicalStartedAt:time},opts)
  assert.deepEqual(calls,['rent1']);assert.equal(res.outcomes.filter(x=>x.error==='transaction_or_source_identity_mismatch').length,2)
  assert.equal(directProjections,0,'Encuentra24 must not call the ungoverned shared projection');assert.equal(res.outcomes.find(item=>item.source_listing_id==='rent1').attribution_status,'pending_evidence')
  assert.equal(openInventories(cycle.inventoryDirectory,id).get('properties','rent1').characteristic_admission_status,'review_required')
  const retained=openInventories(cycle.inventoryDirectory,id).get('properties','rent1');assert.equal(retained.characteristic_recovery_status,'review_required');assert.equal(retained.characteristic_recovery_candidate.source_observation_id,'observation');assert.equal(retained.characteristic_recovery_candidate.authority,'unverified_local_journal')
  calls=[];await ingest({runDir,inventoryDirectory:cycle.inventoryDirectory,cycleId:id,transaction:'rent',canonicalRunId:id,canonicalStartedAt:time},opts);assert.deepEqual(calls,[])
  const recoveryInventory=openInventories(cycle.inventoryDirectory,id)
  recoveryInventory.record('properties','rent1',{canonical_status:'admitted',canonical_terminal:true,attribution_status:'failed',canonical_result:{listing_id:'l',retained_evidence_id:'evidence',advertiser_attribution_result:{status:'failed'},listing_agent_attribution_result:{status:'failed'}}})
  const attributionCalls=[]
  const retryClient={select:async(_table,query)=>query.includes('canonical_revision')?[{id:'l',canonical_revision:'3',source_name:'encuentra24',source_listing_id:'rent1'}]:[{listing_status:'active'}],rpc:async(name,args)=>{attributionCalls.push({name,args});return {status:name==='apply_source_advertiser_name'?'updated':name==='apply_source_listing_agent'?'no_agent_evidence':'no_agency_evidence'}}}
  const recovered=await ingest({runDir,inventoryDirectory:cycle.inventoryDirectory,cycleId:id,transaction:'rent',canonicalRunId:id,canonicalStartedAt:time},{...opts,client:retryClient})
  assert.deepEqual(attributionCalls.map(x=>x.name),['apply_source_advertiser_name','apply_source_listing_agent','review_source_agency_attribution'])
  assert.equal(recovered.outcomes.find(item=>item.source_listing_id==='rent1').attribution_status,'updated')
  assert.deepEqual(calls,[],'attribution retry must not re-ingest the property')
  assert.equal(directProjections,0)
  console.log('PASS: failed attribution retries from retained evidence without re-ingestion or direct projection')
  let order=[];let n=0;let result=await executeCycle(cycle,{configs:{rent:{}},run:async()=>{order.push('acquire');return {complete:false,reason:'runtime_cap',runDir}},ingest:async()=>{order.push('ingest');return {outcomes:[]}},notify:async()=>({state:'mocked'}),maxRuntimeMs:10000})
  assert.deepEqual(order,['ingest','acquire','ingest']);assert.equal(result.complete,false);assert.equal(result.inventory_complete,false)
  order=[];result=await executeCycle(cycle,{configs:{rent:{}},run:async()=>{order.push('acquire');return {}},ingest:async()=>{order.push('ingest');process.emit('SIGTERM');return {outcomes:[]}},notify:async()=>({state:'mocked'}),maxRuntimeMs:10000});assert.deepEqual(order,['ingest']);assert.equal(result.complete,false);assert.equal(result.status,'INTERRUPTED')
  console.log('PASS: transaction scope, mismatch handling, idempotent resume, pending-first order, interruption, incomplete inventory and source fact screening')
 } finally {fs.rmSync(root,{recursive:true,force:true})}
}
main().catch(e=>{console.error(e);process.exitCode=1})
