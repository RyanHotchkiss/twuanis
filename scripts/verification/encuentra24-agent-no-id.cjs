'use strict'
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { normalizeInventoryProperty } = require('../scrapers/encuentra24-index/ingestion.cjs')
const directory = fs.mkdtempSync(path.join(process.cwd(), 'var', 'agent-no-id-'))
try {
 for (const transaction of ['sale','rent']) {
  const id = transaction === 'sale' ? '810001' : '810002'
  const property = { transaction_type: transaction, raw_observation: {
   source_name:'encuentra24', source_listing_id:id, observation_id:`fixture-${id}`, observed_at:'2026-11-29T00:00:00.000Z', source_url:`https://www.encuentra24.com/example/${id}`, transaction_type:transaction,
   title:'Fixture', description:'Fixture', province:'San José', canton:'Central', property_type:'Casa', currency:'USD', current_price:transaction==='sale'?'100000':'', monthly_price:transaction==='rent'?'800':'',
   agency_profile_id:'explicit-profile', agency_logo_url:'https://example.invalid/logo.jpg', listing_agent_name:'Explicit agent', listing_agent_photo_url:'https://example.invalid/agent.jpg', raw_property_agent_evidence:JSON.stringify({section:'Agente asignado',name:'Explicit agent',profile_url:'',photo_url:'https://example.invalid/agent.jpg'}), advertiser_name:'Source advertiser', advertiser_type:'unknown', raw_jsonld:'[]'
  } }
  const records = new Map([[id,property]])
  const inventory = { get:(kind,key)=>kind==='properties'?records.get(key):null, record:(kind,key,fields)=>{const value={...records.get(key),...fields};records.set(key,value);return value} }
  const result = normalizeInventoryProperty(inventory,id,directory)
  assert.equal(result.status,'complete',result.error)
  assert.equal(result.normalized.agency_profile_id,'explicit-profile')
  assert.equal(result.normalized.agency_logo_url,'https://example.invalid/logo.jpg')
  assert.equal(JSON.parse(result.normalized.raw_property_agent_evidence).name,'Explicit agent')
  assert.equal(JSON.parse(result.normalized.raw_property_agent_evidence).profile_url,'')
  assert.equal(result.normalized.listing_agent_name,'Explicit agent')
  assert.equal(result.normalized.listing_agent_photo_url,'https://example.invalid/agent.jpg')
  assert.equal(result.normalized.advertiser_name,'Source advertiser')
  assert.equal(result.normalized.agent_id,'')
  assert.equal(result.normalized.transaction_type,transaction)
 }
 const sectionKey='agency-section:999'
 let retained={agent_inventory_key:sectionKey,agent_id:'',raw_observation:{source_name:'encuentra24',source_listing_id:'810003',observation_id:'fixture-section',observed_at:'2026-11-29T00:00:00.000Z',source_url:'https://www.encuentra24.com/example/810003',transaction_type:'sale',title:'Fixture',description:'Fixture',province:'San José',canton:'Central',property_type:'Casa',currency:'USD',current_price:'100000',raw_jsonld:'[]',listing_agent_name:'Property Agent',listing_agent_photo_url:'https://example.invalid/property-agent.jpg'}}
 const sectionInventory={get:(kind,key)=>kind==='properties'?retained:kind==='agents'&&key===sectionKey?{name:'Assigned Agent',photo_url:'https://example.invalid/agent.jpg',whatsapp:'+50688881111'}:null,record:(kind,key,fields)=>{retained={...retained,...fields};return retained}}
 const sectionResult=normalizeInventoryProperty(sectionInventory,'810003',directory)
 assert.equal(sectionResult.status,'complete',sectionResult.error)
 assert.equal(sectionResult.normalized.agent_id,'')
 assert.equal(sectionResult.normalized.agent_inventory_key,sectionKey)
 assert.equal(sectionResult.normalized.listing_agent_name,'Property Agent')
 assert.equal(sectionResult.normalized.listing_agent_photo_url,'https://example.invalid/property-agent.jpg')
 assert.equal(sectionResult.normalized.agent_whatsapp,'+50688881111')
 console.log('PASS: section inventory key stays separate while associated WhatsApp is retained')
 console.log('PASS: Sale and Rent normalization retain explicit agent name and photograph without an agent ID')
} finally { fs.rmSync(directory,{recursive:true,force:true}) }
