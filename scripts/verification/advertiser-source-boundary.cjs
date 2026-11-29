'use strict'
const assert=require('node:assert/strict')
const {projectAttribution}=require('../scrapers/refresh-wasi-listing-attribution.js')
const oldFetch=global.fetch
const env={NEXT_PUBLIC_SUPABASE_URL:'https://example.invalid',SUPABASE_SERVICE_ROLE_KEY:'synthetic-test-key'}
async function main(){
 let calls=0
 global.fetch=async(_url,options)=>{calls++;assert.equal(options.method,'PATCH');return {ok:true,text:async()=>JSON.stringify([{id:'fixture'}])}}
 await assert.rejects(projectAttribution([{source_name:'encuentra24',source_listing_id:'42',agency:{name:'Fixture'}}],'encuentra24',env),/ENCUENTRA24_REQUIRES_ACCEPTED_EVIDENCE_ATTRIBUTION/)
 assert.equal(calls,0,'blocked Encuentra24 request must not invoke direct writer')
 const wasi=await projectAttribution([{source_name:'wasi-fixture',source_listing_id:'42',agency:{name:'Fixture'}}],'wasi-fixture',env)
 assert.equal(wasi.matched,1);assert.equal(wasi.updated_with_agency_name,1);assert.equal(calls,1)
 console.log('PASS: Encuentra24 direct writes are blocked; existing WASI writer behavior is unchanged in the mocked fixture')
}
main().catch(error=>{console.error(error);process.exitCode=1}).finally(()=>{global.fetch=oldFetch})
