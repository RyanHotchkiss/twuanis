'use client'
import {useEffect,useRef,useState} from 'react'
import {supabase} from '@/lib/supabase'

const HASH='4495bac34311810f3b72784f36c9ef9d84333ae9a55bbf8e754b564ae2adc12b'
const KEY='twuanis-characteristic-admission-'+HASH
const dimensions=['bedrooms','bathrooms','parking','year_built'] as const
type Dimension=typeof dimensions[number]
type Fact={kind:'exact';value:string}
type Job={listing:string;evidence:string;facts:Partial<Record<Dimension,Fact>>;expected:string|null;request:string;status?:string;detail?:unknown}
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
export default function CharacteristicAdmission(){
 const [jobs,setJobs]=useState<Job[]>([]),[message,setMessage]=useState('Select the authorized retained evidence file.'),[busy,setBusy]=useState(false)
 const stop=useRef(false),state=useRef<Job[]>([])
 const persist=(next:Job[])=>{state.current=next;localStorage.setItem(KEY,JSON.stringify(next));setJobs([...next])}
 useEffect(()=>{try{if(localStorage.getItem(KEY))setMessage('Saved progress exists. Select the same authorized file to resume.')}catch{setMessage('Saved progress could not be read.')}},[])
 async function open(file:File){
  try {
   const bytes=await file.arrayBuffer();const digest=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes))).map(x=>x.toString(16).padStart(2,'0')).join('')
   if(digest!==HASH)throw Error('The file does not match the authorized evidence snapshot.')
   const lines=new TextDecoder().decode(bytes).split('\n').filter(Boolean);const counts:Record<string,number>={};const next:Job[]=[];const seen=new Set<string>()
   for(const line of lines){const row=JSON.parse(line);const facts:Job['facts']={};for(const d of dimensions){if(row.classification?.[d]!=='missing_candidate')continue;const value=row.configuration?.[d];if(typeof value!=='number'||!Number.isFinite(value)||value<0)throw Error('Unsupported candidate value.');facts[d]={kind:'exact',value:String(value)};counts[d]=(counts[d]||0)+1}if(!Object.keys(facts).length)continue;if(!uuid.test(row.listing_id)||!uuid.test(row.evidence_id)||seen.has(row.listing_id))throw Error('Invalid or repeated listing identity.');seen.add(row.listing_id);next.push({listing:row.listing_id,evidence:row.evidence_id,facts,expected:null,request:crypto.randomUUID()})}
   if(next.length!==3524||counts.bedrooms!==2303||counts.bathrooms!==2573||counts.parking!==1629||counts.year_built!==351)throw Error('Candidate counts do not match the authorized snapshot.')
   const saved=localStorage.getItem(KEY)
   if(saved){const old=JSON.parse(saved) as Job[];if(!Array.isArray(old)||old.length!==next.length)throw Error('Saved progress does not match the authorized snapshot.');const byListing=new Map(old.map(j=>[j.listing,j]));for(let i=0;i<next.length;i++){const j=next[i], prior=byListing.get(j.listing);if(!prior||prior.evidence!==j.evidence||JSON.stringify(prior.facts)!==JSON.stringify(j.facts)||!uuid.test(prior.request))throw Error('Saved progress does not match the authorized snapshot.');next[i]=prior}}
   persist(next);setMessage(saved?'Authorized file verified and saved progress restored.':'Authorized file verified: 3,524 listings and 6,856 missing facts. Existing facts are excluded.')
  } catch(e){setMessage(e instanceof Error?e.message:'Could not open evidence file.')}
 }
 async function run(){
  if(busy||!state.current.length)return;setBusy(true);stop.current=false
  try {
   const next=[...state.current];const unresolved=next.filter(j=>!j.status&&!j.expected)
   for(let i=0;i<unresolved.length;i+=100){if(stop.current)break;const part=unresolved.slice(i,i+100);const {data,error}=await supabase.from('listings').select('id,canonical_revision::text').in('id',part.map(j=>j.listing)).eq('listing_status','active');if(error)throw Error('Could not read current canonical revisions: '+error.message);const revisions=new Map((data||[]).map(x=>[x.id,String(x.canonical_revision)]));for(const j of part){const revision=revisions.get(j.listing);if(revision&&/^[1-9][0-9]*$/.test(revision))j.expected=revision;else{j.status='revision_unavailable';j.detail='Active listing or canonical revision unavailable.'}}persist(next);setMessage(`Preparing revisions: ${Math.min(i+100,unresolved.length)} / ${unresolved.length}`)}
   let cursor=0;const pending=next.filter(j=>!j.status&&j.expected)
   async function worker(){while(!stop.current){const index=cursor++;if(index>=pending.length)return;const j=pending[index];const {data,error}=await supabase.rpc('admit_reviewed_supplementary_facts',{p_listing:j.listing,p_evidence:j.evidence,p_expected:j.expected,p_request:j.request,p_facts:j.facts});if(error){j.status='error';j.detail={code:error.code,message:error.message,details:error.details,hint:error.hint}}else{j.status=typeof data?.outcome==='string'?data.outcome:'unconfirmed';j.detail=data}persist(next);setMessage(`Processed ${next.filter(x=>x.status).length} / ${next.length} listings.`)}}
   await Promise.all(Array.from({length:4},()=>worker()));setMessage(stop.current?'Stopped. Saved progress can be resumed.':'Finished. Download the results for accounting.')
  }catch(e){setMessage(e instanceof Error?e.message:'Processing stopped unexpectedly.')}finally{setBusy(false)}
 }
 function download(){const data=JSON.stringify({snapshot:HASH,created_at:new Date().toISOString(),jobs:state.current},null,2);const url=URL.createObjectURL(new Blob([data],{type:'application/json'}));const a=document.createElement('a');a.href=url;a.download='characteristic-admission-results.json';a.click();URL.revokeObjectURL(url)}
 const complete=jobs.filter(j=>j.status).length;const outcomes:Record<string,number>={};for(const j of jobs)if(j.status)outcomes[j.status]=(outcomes[j.status]||0)+1
 return <main style={{maxWidth:900,margin:'2rem auto',padding:'1rem'}}><h1>Authorized characteristic admission</h1><p>This uses the authenticated administrator account and the existing canonical admission function. Only the Owner-authorized missing facts in the retained snapshot are submitted.</p><label>Retained evidence file <input type="file" accept=".ndjson,application/x-ndjson" disabled={busy||jobs.length>0} onChange={e=>{const f=e.target.files?.[0];if(f)void open(f)}}/></label><p role="status">{message}</p><p>Processed: {complete} / {jobs.length}</p><p>{Object.entries(outcomes).map(([k,v])=>`${k}: ${v}`).join(' · ')}</p><button disabled={busy||!jobs.length||complete===jobs.length} onClick={()=>void run()}>Run authorized admission</button>{' '}<button disabled={!busy} onClick={()=>{stop.current=true}}>Stop after in-flight operations</button>{' '}<button disabled={!jobs.length} onClick={download}>Download results</button></main>
}
