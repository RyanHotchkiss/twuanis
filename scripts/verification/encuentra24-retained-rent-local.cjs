'use strict'
// Runs only with a caller-provided disposable Unix-socket database and a
// private copy of the cycle journal. It never connects to production.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),{execFileSync}=require('node:child_process')
const {ingest}=require('../scrapers/encuentra24-index/ingestion.cjs')
const {executeCycle}=require('../scrapers/encuentra24-index/cycle.cjs')
const dir=process.env.FIXTURE_CYCLE_DIR,socket=process.env.FIXTURE_SOCKET,port=process.env.FIXTURE_PORT
if(!dir||!socket||!port||!dir.includes('.supplementary-admission-')||!socket.includes('.supplementary-admission-'))throw Error('Disposable fixture required')
const dbargs=['-X','-qAt','-h',socket,'-p',port,'-d','postgres','-v','ON_ERROR_STOP=1']
const quote=v=>"'"+String(v).replaceAll("'","''")+"'"
function sql(q){return execFileSync('psql',dbargs,{input:'SET ROLE service_role; '+q,encoding:'utf8',stdio:['pipe','pipe','pipe'],maxBuffer:8*1024*1024}).trim()}
const allowed=new Set(['retain_csv_source_evidence','ingest_canonical_source_observation_in_run','admit_encuentra24_source_facts'])
const specs={retain_csv_source_evidence:['p_raw','p_review'],ingest_canonical_source_observation_in_run:['p_evidence','p_input','p_run','p_started_at'],admit_encuentra24_source_facts:['p_listing','p_evidence','p_expected','p_request','p_facts']}
let legacyTarget='', legacyInput=null, legacyEvidenceId=null
const client={rpc:async(name,args)=>{if(!allowed.has(name))throw Error('Unexpected fixture RPC');if(name==='retain_csv_source_evidence'&&legacyTarget===String(args.p_raw.source_listing_id)&&!legacyInput){legacyInput=JSON.parse(JSON.stringify(args));for(const k of ['raw_bedrooms','raw_bathrooms','raw_parking','raw_year_built','raw_index_ad'])delete legacyInput.p_raw[k];const v=specs[name].map(k=>quote(JSON.stringify(legacyInput[k])));legacyEvidenceId=JSON.parse(sql(`SELECT to_jsonb(public.${name}(${v.join(',')}));`))}let values=specs[name].map(k=>quote(typeof args[k]==='object'?JSON.stringify(args[k]):args[k]));try{return JSON.parse(sql(`SELECT to_jsonb(public.${name}(${values.join(',')}));`))}catch(e){throw Error(String(e.stderr||e.message))}},select:async(table,q)=>{if(!['ontology_terms','listings'].includes(table))throw Error('Unexpected fixture table');const p=new URLSearchParams(q),clauses=[];for(const [key,value] of p){if(key==='select'||key==='limit')continue;if(key==='or'){let terms=value.slice(1,-1).split(',').map(x=>{const i=x.indexOf('.eq.');if(i<0)throw Error('Unsupported OR');return `${x.slice(0,i)}=${quote(x.slice(i+4))}`});clauses.push('('+terms.join(' OR ')+')')}else{if(!/^[a-z_]+$/.test(key)||!value.startsWith('eq.'))throw Error('Unsupported filter');clauses.push(key+'='+quote(value.slice(3)))}}const cols=table==='listings'?'id,canonical_revision,source_name,source_listing_id,transaction_type,listing_status':'id,official_code,term_name,term_name_en,term_name_es,term_type';const rows=JSON.parse(sql(`SELECT coalesce(jsonb_agg(to_jsonb(t)),'[]') FROM (SELECT ${cols} FROM public.${table} WHERE ${clauses.join(' AND ')||'true'} LIMIT 2)t;`));return rows}}
const original='var/encuentra24-weekly-runs/advertiser-cycles/5006873a-6671-4bbc-b8cf-4e84fcb65dc8',hash=f=>crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex')
function load(name){const m=new Map();for(const line of fs.readFileSync(path.join(dir,name+'.ndjson'),'utf8').split('\n').filter(Boolean)){const e=JSON.parse(line);m.set(e.id,{...m.get(e.id),...e.data})}return m}
;(async()=>{const before=['properties','agencies'].map(n=>hash(path.join(original,n+'.ndjson'))),properties=load('properties'),agencies=load('agencies'),ids=[]
 for(const [id,p] of properties){if(p.transaction_type==='rent'&&p.normalization_status==='complete'&&p.normalized_observation)ids.push(id)}
 if(!ids.length)throw Error('Retained observations unavailable')
 const prior=JSON.parse(fs.readFileSync('var/encuentra24-verification/rent-resumption-20261128T151919640532Z.json','utf8'));legacyTarget=String(prior.first_pass.find(x=>x.canonical_status==='admitted').source_listing_id);if(!ids.includes(legacyTarget))throw Error('Legacy fixture target not in retained inventory')
 const cycle={cycleId:'5006873a-6671-4bbc-b8cf-4e84fcb65dc8',inventoryDirectory:dir,selections:['rent'],startedAt:'2026-11-27T18:04:53.715Z'}
 const allowedIds=new Set(ids), calls=[]
 const executeIngest=async(result, options)=>{const out=await ingest(result,{...options,client,allowedIds,projectAttribution:async()=>({failed:[],unmatched:[],matched:0})});calls.push(out);return out}
 const common={ingest:executeIngest,configs:{rent:{}},maxRuntimeMs:69*60*1000,notify:async()=>({status:'mocked'})}
 const interrupted=await executeCycle(cycle,{...common,run:async()=>{process.emit('SIGTERM');return {status:'INTERRUPTED'}}})
 if(interrupted.status!=='INTERRUPTED'||interrupted.inventory_complete)throw Error('Interruption was not retained as incomplete')
 const first=calls[0], firstAdmitted=first.outcomes.filter(x=>x.canonical_status==='admitted').length
 const snapshot=sql(`SELECT coalesce(jsonb_object_agg(source_listing_id,canonical_revision),'{}'::jsonb) FROM public.listings WHERE source_name='encuentra24' AND source_listing_id IN (${ids.map(quote).join(',')});`)
 const resumed=await executeCycle(cycle,{...common,run:async()=>({complete:false,reason:'runtime_cap',runDir:path.join(dir,'rent'),inventoryDirectory:dir,cycleId:cycle.cycleId})})
 if(resumed.status!=='INCOMPLETE'||resumed.inventory_complete)throw Error('Incomplete acquisition was reported as complete')
 const snapshotAfter=sql(`SELECT coalesce(jsonb_object_agg(source_listing_id,canonical_revision),'{}'::jsonb) FROM public.listings WHERE source_name='encuentra24' AND source_listing_id IN (${ids.map(quote).join(',')});`)
 if(snapshot!==snapshotAfter)throw Error('Resume changed a completed listing revision')
 const legacyProperty=load('properties').get(legacyTarget),legacyCandidate=legacyProperty?.characteristic_recovery_candidate
 if(!legacyInput||!legacyEvidenceId||legacyProperty?.characteristic_recovery_status!=='review_required'||legacyCandidate?.retained_evidence_id!==legacyEvidenceId||legacyCandidate?.authority!=='unverified_local_journal')throw Error('Legacy evidence candidate was not retained for review')
 const replayedLegacy=await client.rpc('retain_csv_source_evidence',legacyInput);if(replayedLegacy!==legacyEvidenceId)throw Error('Original legacy evidence identity changed')
 const after=['properties','agencies'].map(n=>hash(path.join(original,n+'.ndjson')));if(JSON.stringify(before)!==JSON.stringify(after))throw Error('Original journal changed')
 const counts={tested:ids.length,outcomes:first.outcomes.length,admitted:0,rejected:0,review_required:0,failed:0,skipped:0,other:0}, errors={};for(const o of first.outcomes){counts[o.canonical_status in counts?o.canonical_status:'other']++;if(o.error){let raw=String(o.error);let match=raw.match(/ERROR:\s*([^\n]{1,150})/);let message=match?match[1]:raw.split('\n')[0].slice(0,150);errors[message]=(errors[message]||0)+1}}
 if(firstAdmitted!==counts.admitted)throw Error('Unexpected count')
 const report={created_at:new Date().toISOString(),cycle_id:cycle.cycleId,counts,errors,interrupted_status:interrupted.status,resumed_status:resumed.status,revisions_unchanged_on_resume:true,original_hashes_unchanged:true,legacy_original_evidence_replayed:true,legacy_candidate_requires_review:true,scope:'all normalized retained Rent observations, copied inventory, disposable DB; acquisition, attribution and notifications mocked',first_pass:first.outcomes,resumption_passes:calls.slice(1).map(x=>x.outcomes)}
 if(process.env.RENT_RESULTS_PATH){const target=path.resolve(process.env.RENT_RESULTS_PATH),root=path.resolve('var/encuentra24-verification');if(!target.startsWith(root+path.sep))throw Error('Private report path required');fs.mkdirSync(path.dirname(target),{recursive:true,mode:0o700});fs.writeFileSync(target,JSON.stringify(report,null,2),{mode:0o600,flag:'wx'})}
 const {first_pass,resumption_passes,...summary}=report;console.log(JSON.stringify(summary))
})().catch(e=>{console.error(e.stack||e);process.exitCode=1})
