'use strict'
const assert = require('node:assert/strict')
const { advertiserFromJsonLd, mergeAdvertiserCandidates, attachLinkedProfileEvidence } = require('../scrapers/encuentra24-index/advertiser-evidence.cjs')
for (const value of [
  { offers: { seller: { name: 'Jabes Real Estate' } } },
  [{ offers: [{ seller: { name: 'Jabes Real Estate' } }] }],
  JSON.stringify({ '@graph': [{ offers: { seller: { name: 'Jabes Real Estate' } } }] })
]) {
  const result = advertiserFromJsonLd(value)
  assert.equal(result.advertiser_name, 'Jabes Real Estate')
  assert.equal(result.advertiser_type, 'unknown')
  assert.equal(result.advertiser_name_conflict, false)
}
const conflict = advertiserFromJsonLd([{ offers: { seller: { name: 'Jabes Real Estate' } } }, { offers: { seller: { name: 'Century 21 Occidente' } } }])
assert.equal(conflict.advertiser_name, '')
assert.deepEqual(conflict.advertiser_name_candidates, ['Jabes Real Estate', 'Century 21 Occidente'])
assert.equal(conflict.advertiser_name_conflict, true)
assert.equal(advertiserFromJsonLd({ seller: { name: 'Unrelated seller' } }).advertiser_name, '')
assert.equal(advertiserFromJsonLd('{broken').advertiser_name, '')
assert.equal(advertiserFromJsonLd({ offers: { seller: { '@type': 'Organization', name: 'Example' } } }).advertiser_type, 'unknown')
assert.equal(mergeAdvertiserCandidates(['Jabes Real Estate'],'Century 21 Occidente').advertiser_name,'')
assert.deepEqual(mergeAdvertiserCandidates(['Jabes Real Estate'],'Century 21 Occidente').advertiser_name_candidates,['Jabes Real Estate','Century 21 Occidente'])
const profile='https://www.encuentra24.com/costa-rica-es/user/profile/id/12345'
const raw={raw_advertiser_name_candidates:JSON.stringify(['Jabes Real Estate']),advertiser_name:'Jabes Real Estate'}
assert.equal(attachLinkedProfileEvidence(raw,{advertiser_profiles:[]},profile,'Century 21 Occidente'),null)
const linked=attachLinkedProfileEvidence(raw,{advertiser_profiles:[{url:profile}]},profile,'Century 21 Occidente')
assert.equal(linked.advertiser_name,'')
assert.deepEqual(JSON.parse(linked.raw_advertiser_profile_links),[{url:profile}])
assert.deepEqual(JSON.parse(linked.raw_advertiser_name_candidates),['Jabes Real Estate','Century 21 Occidente'])
console.log('PASS: explicit seller extraction, ambiguous identities and unknown classification')
