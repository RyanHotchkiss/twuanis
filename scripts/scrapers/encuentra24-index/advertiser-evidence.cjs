'use strict'
// Read names only from explicit offer seller fields, never infer an agency.
function advertiserFromJsonLd(value) {
  const names = new Map()
  function visit(node) {
    if (typeof node === 'string') { try { visit(JSON.parse(node)) } catch {} return }
    if (Array.isArray(node)) { for (const item of node) visit(item); return }
    if (!node || typeof node !== 'object') return
    if (node['@graph']) visit(node['@graph'])
    const offers = Array.isArray(node.offers) ? node.offers : [node.offers]
    for (const offer of offers) {
      if (!offer || typeof offer !== 'object') continue
      const sellers = Array.isArray(offer.seller) ? offer.seller : [offer.seller]
      for (const seller of sellers) {
        if (!seller || typeof seller !== 'object' || typeof seller.name !== 'string') continue
        const name = seller.name.trim().replace(/\s+/g, ' ')
        if (name) names.set(name.toLocaleLowerCase('es'), name)
      }
    }
  }
  visit(value)
  const candidates = [...names.values()]
  return { advertiser_name: candidates.length === 1 ? candidates[0] : '', advertiser_type: 'unknown', advertiser_name_candidates: candidates, advertiser_name_conflict: candidates.length > 1 }
}
function mergeAdvertiserCandidates(candidates, profileName) {
  const names = new Map()
  for (const value of [...(Array.isArray(candidates) ? candidates : []), profileName]) {
    if (typeof value !== 'string') continue
    const name = value.trim().replace(/\s+/g, ' ')
    if (name) names.set(name.toLocaleLowerCase('es'), name)
  }
  const values = [...names.values()]
  return { advertiser_name: values.length === 1 ? values[0] : '', advertiser_name_candidates: values, advertiser_name_conflict: values.length > 1 }
}
function attachLinkedProfileEvidence(raw, observation, profileUrl, profileName) {
  if (!raw || !observation || !Array.isArray(observation.advertiser_profiles) || !observation.advertiser_profiles.some(link => link?.url === profileUrl)) return null
  let sellerCandidates
  try {
    sellerCandidates = JSON.parse(raw.raw_advertiser_name_candidates || '[]')
    if (!Array.isArray(sellerCandidates)) return null
  } catch { return null }
  const names = mergeAdvertiserCandidates(sellerCandidates, profileName)
  return { ...raw, raw_advertiser_profile_links: JSON.stringify(observation.advertiser_profiles.map(({ url }) => ({ url }))), raw_advertiser_profile_name: String(profileName || ''), raw_advertiser_profile_url: profileUrl, advertiser_name: names.advertiser_name, raw_advertiser_name_candidates: JSON.stringify(names.advertiser_name_candidates) }
}
module.exports = { advertiserFromJsonLd, mergeAdvertiserCandidates, attachLinkedProfileEvidence }
