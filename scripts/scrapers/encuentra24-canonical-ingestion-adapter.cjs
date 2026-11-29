'use strict'

// Service-only bridge. It contains no duplicate or lifecycle decision: those
// remain exclusively in the canonical SQL functions.
const crypto = require('node:crypto')
const { generateListingTitle, generateListingDescription } = require('../../app/utils/listing-content-generator.cjs')
const { normalizeEncuentra24RowGeography } = require('./encuentra24-sale-geography.cjs')

function required(name) {
  const value = process.env[name]
  if (!value) throw new Error(`Missing ${name}`)
  return value
}

function positive(value, name) {
  const text = String(value ?? '').trim().replace(/,/g, '')
  if (!/^\d+(?:\.\d+)?$/.test(text) || Number(text) <= 0) throw new Error(`Invalid ${name}`)
  return text
}

function positiveArea(value, name) {
  const text = String(value ?? '').trim()
  const match = text.match(/^(\d+(?:[.,]\d+)?)\s*m(?:²|2)$/iu)
  if (!match) throw new Error(`Invalid ${name}`)
  return positive(match[1], name)
}

function iso(value) {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) throw new Error('Invalid observed_at')
  return date.toISOString()
}

function first(rows, label) {
  if (!Array.isArray(rows) || rows.length !== 1) throw new Error(`Unresolved canonical ${label}`)
  return rows[0]
}

function authorizedDistrictAbsence(row) {
  return !String(row.district || '').trim()
    && !String(row.district_code || '').trim()
    && row.geography_admission === 'EXACT_PROVINCE_CANTON_DISTRICT_UNRESOLVED'
    && ['ABSENT', 'UNRESOLVED'].includes(row.district_resolution)
}

function sourcePropertyType(row) {
  const category = String(row.property_type || '').trim()
  const mapping = { Apartamento: 'Condo', Apartamentos: 'Condo', Casa: 'House', Casas: 'House', 'Lotes y Terrenos': 'Land', 'Fincas en Costa Rica': 'Farm', 'Locales comerciales y bodegas': 'Commercial Property', Oficina: 'Commercial Property' }
  if (mapping[category]) return mapping[category]
  const title = String(row.title || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
  if (category === 'Propiedades de playa') {
    const matches = [['House', /\b(casa|casas)\b/], ['Condo', /\b(apartamento|apartamentos|penthouse|pent-house)\b/], ['Land', /\b(lote|lotes|terreno|terrenos)\b/]].filter(([, pattern]) => pattern.test(title))
    if (matches.length === 1) return matches[0][0]
  }
  if (category === 'Edificio' && /\b(comercial|oficinas|consultorios|negocios|locales)\b/.test(`${title} ${String(row.description || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()}`)) return 'Commercial Property'
  return category
}

function createClient(fetchImpl = fetch) {
  const base = required('SUPABASE_URL').replace(/\/$/, '')
  const key = required('SUPABASE_SERVICE_ROLE_KEY')
  const request = async (path, options = {}) => {
    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), Number(process.env.TWUANIS_SCRAPER_CANONICAL_TIMEOUT_MS || 30000))
    let response
    try {
      response = await fetchImpl(`${base}${path}`, {
        ...options, signal: controller.signal,
        headers: { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json', ...(options.headers || {}) }
      })
    } catch (error) {
      throw new Error(error?.name === 'AbortError' ? `Canonical service request timed out: ${path}` : `Canonical service request failed: ${error.message || error}`)
    } finally { clearTimeout(timeout) }
    const body = await response.text()
    if (!response.ok) throw new Error(`Canonical service request failed (${response.status}): ${body}`)
    return body ? JSON.parse(body) : null
  }
  return {
    rpc(name, parameters) { return request(`/rest/v1/rpc/${name}`, { method: 'POST', body: JSON.stringify(parameters) }) },
    select(table, query) { return request(`/rest/v1/${table}?${query}`, { headers: { Accept: 'application/json' } }) }
  }
}

async function resolveOntology(client, row, { allowPartialDistrict = false } = {}) {
  // Reapply breadcrumb normalization when replaying retained Sale or Rent
  // evidence. This repairs source serialization, not canonical strictness.
  const sourceRow = normalizeEncuentra24RowGeography(row)
  const quote = value => encodeURIComponent(String(value))
  const exactTerm = async ({ type, parentId, code, name, label }) => {
    const parent = parentId ? `&parent_id=eq.${parentId}` : ''
    const canonicalCode = String(code || '').trim()
    if (canonicalCode) {
      return first(await client.select('ontology_terms', `select=id,official_code,term_name&term_type=eq.${type}${parent}&official_code=eq.${quote(canonicalCode)}`), label)
    }
    const canonicalName = String(name || '').trim()
    if (!canonicalName) throw new Error(`Missing canonical ${label}`)
    const candidates = await client.select('ontology_terms', `select=id,official_code,term_name&term_type=eq.${type}${parent}&or=(term_name.eq.${quote(canonicalName)},term_name_en.eq.${quote(canonicalName)},term_name_es.eq.${quote(canonicalName)})`)
    return first(candidates, label)
  }
  const province = await exactTerm({ type: 'province', code: sourceRow.province_code, name: sourceRow.province, label: 'province' })
  const canton = await exactTerm({ type: 'canton', parentId: province.id, code: sourceRow.canton_code, name: sourceRow.canton, label: 'canton' })
  const districtName = String(sourceRow.district || '').trim()
  let district = null
  if (districtName) {
    try {
      district = await exactTerm({ type: 'district', parentId: canton.id, code: sourceRow.district_code, name: districtName, label: 'district' })
    } catch (error) {
      // Encuentra24 preserves the observed district text in its source
      // evidence, but may publish through the existing P+C partial-geography
      // path when that text has no exact canonical district match.
      if (!allowPartialDistrict || error.message !== 'Unresolved canonical district') throw error
    }
  } else if (!allowPartialDistrict && !authorizedDistrictAbsence(sourceRow)) {
    throw new Error('District is not an authorized unresolved geography state')
  }
  // These are explicit Encuentra24 category labels, mapped to the existing
  // ontology terms. Ambiguous categories continue through exact resolution.
  const propertyType = await exactTerm({ type: 'property_type', name: sourcePropertyType(sourceRow), label: 'property type' })
  return { province, canton, district, propertyType }
}

// Promote only exact numeric values tied to the same retained index ad and
// field. Explicit bounds remain ranges; age is not a construction year and
// categories without verified ontology identity remain unresolved evidence.
function sourceCharacteristicFacts(row) {
  let ad
  try { ad = JSON.parse(row.raw_index_ad || '{}') } catch { return {} }
  if (String(ad.id || '') !== String(row.source_listing_id || '')) return {}
  const facts = {}
  for (const [dimension, field, rawField] of [['bedrooms','rooms','raw_bedrooms'],['bathrooms','bathrooms','raw_bathrooms'],['parking','parking','raw_parking'],['year_built','yearBuilt','raw_year_built']]) {
    const original = String(ad[field] ?? '').trim()
    const captured = String(row[rawField] ?? '').trim()
    if (!original || original !== captured) continue
    const observedYear = new Date(row.observed_at).getUTCFullYear()
    const valid = n => Number.isFinite(n) && n >= 0 && (dimension !== 'bathrooms' || n > 0) && (dimension === 'bathrooms' || Number.isSafeInteger(n)) && (dimension !== 'year_built' || (Number.isFinite(observedYear) && n >= 1800 && n <= observedYear))
    if (/^\d+(?:\.\d+)?$/.test(original)) {
      const n = Number(original)
      if (valid(n)) facts[dimension] = { kind: 'exact', value: String(n) }
      continue
    }
    const range = /^(\d+(?:\.\d+)?)\s*(?:-|–|—|to|a)\s*(\d+(?:\.\d+)?)$/i.exec(original)
    if (range) {
      const lower = Number(range[1]), upper = Number(range[2])
      if (valid(lower) && valid(upper) && lower <= upper) facts[dimension] = { kind: 'range', lower: String(lower), upper: String(upper), lower_inclusive: true, upper_inclusive: true }
      continue
    }
    const open = /^(\d+(?:\.\d+)?)\s*\+$/.exec(original)
    if (open && valid(Number(open[1]))) facts[dimension] = { kind: 'range', lower: String(Number(open[1])), upper: null, lower_inclusive: true, upper_inclusive: false }
  }
  return facts
}

async function sourceCharacteristicCategories(client, row, establishedFacts = {}) {
  let ad
  try { ad = JSON.parse(row.raw_index_ad || '{}') } catch { return {} }
  if (String(ad.id || '') !== String(row.source_listing_id || '')) return {}
  const categories = {}
  for (const [dimension, field, rawField] of [['bedrooms','rooms','raw_bedrooms'],['bathrooms','bathrooms','raw_bathrooms'],['parking','parking','raw_parking'],['year_built','yearBuilt','raw_year_built']]) {
    if (establishedFacts[dimension]) continue
    const label = String(ad[field] ?? '').trim()
    if (!label || label !== String(row[rawField] ?? '').trim()) continue
    // Numeric values and ambiguous free text are never interpreted as ontology labels.
    if (/^\d+(?:\.\d+)?$/.test(label) || label.length > 80 || /[,()]/.test(label)) continue
    const encoded = encodeURIComponent(label)
    const rows = await client.select('ontology_terms', `select=id,term_type,term_name,term_name_en,term_name_es&term_type=eq.${dimension}&or=(term_name.eq.${encoded},term_name_en.eq.${encoded},term_name_es.eq.${encoded})`)
    const exact = rows.filter(term => term.term_type === dimension && [term.term_name,term.term_name_en,term.term_name_es].some(value => typeof value === 'string' && value.trim() === label))
    if (exact.length === 1 && /^[1-9]\d*$/.test(String(exact[0].id))) categories[dimension] = { kind: 'category', term: String(exact[0].id) }
  }
  return categories
}

async function ingestObservation(client, row, { runId, startedAt }) {
  if (!/^[0-9a-f-]{36}$/i.test(runId)) throw new Error('A UUID ENCUENTRA24_RUN_ID is required')
  const transaction = String(row.transaction_type || '')
  if (!['sale', 'rent'].includes(transaction)) throw new Error('Invalid transaction_type')
  const moneyField = transaction === 'rent' ? 'monthly_price' : 'current_price'
  // This adapter is Encuentra24-only. Province and canton remain mandatory;
  // district is deliberately optional for this imported source alone.
  const ontology = await resolveOntology(client, row, { allowPartialDistrict: true })
  const type = ontology.propertyType.term_name
  const rawProperty = String(row.raw_property_area || '').trim()
  const requiredProperty = ['House', 'Land', 'Farm', 'Cabin'].includes(type)
  let propertyArea = ''
  if (rawProperty) { try { propertyArea = positiveArea(rawProperty, 'property_area') } catch (error) { if (requiredProperty) throw error } }
  if (['House', 'Land', 'Farm', 'Cabin'].includes(type) && !propertyArea) throw new Error('Invalid property_area')
  const rawConstruction = String(row.raw_construction_area || '').trim()
  const requiredConstruction = ['House', 'Condo', 'Cabin', 'Commercial Property'].includes(type)
  let construction = ''
  if (rawConstruction) { try { construction = positiveArea(rawConstruction, 'construction_area') } catch (error) { if (requiredConstruction) throw error } }
  if (['House', 'Condo', 'Cabin', 'Commercial Property'].includes(type) && !construction) throw new Error('Invalid construction_area')

  const observedAt = iso(row.observed_at)
  const agencyWhatsapp = String(row.agency_whatsapp || '').trim()
  const agentWhatsapp = String(row.agent_whatsapp || '').trim()
  // Agent contact is used only for an explicitly associated agent; the
  // advertiser's contact remains available independently as source evidence.
  const agentInventoryKey = String(row.agent_inventory_key || row.agent_id || '')
  const contact = (agentInventoryKey && agentWhatsapp) || (row.agency_profile_id && agencyWhatsapp) || ''
  if (contact && !/^\+[1-9][0-9]{7,14}$/.test(contact)) throw new Error('Invalid advertiser WhatsApp number')
  const raw = {
    source_name: 'encuentra24', source_listing_id: String(row.source_listing_id),
    observation_id: String(row.observation_id || crypto.randomUUID()), observed_at: observedAt,
    source_url: String(row.source_url), title: String(row.title || ''), description: String(row.description || ''),
    images: String(row.images || ''), whatsapp: contact,
    whatsapp_evidence_origin: contact ? (contact === agentWhatsapp && agentInventoryKey ? 'encuentra24_assigned_agent_profile' : 'encuentra24_agency_profile') : '', raw_property_area: propertyArea,
    raw_construction_area: construction, transaction, transaction_type: transaction,
    [moneyField]: String(row[moneyField] || ''), currency: String(row.currency || ''),
    raw_jsonld: String(row.raw_jsonld || ''), raw_price_evidence: String(row.raw_price_evidence || ''),
    raw_collected_price: String(row.raw_collected_price || row.raw_collected_monthly_price || ''),
    raw_collected_currency: String(row.raw_collected_currency || row.currency || ''),
    collection_eligibility: String(row.collection_eligibility || '')
  }
  // Only add supplied fields: existing immutable evidence must replay exactly.
  for (const field of ['agency_whatsapp', 'agent_whatsapp', 'agency_profile_id', 'agent_id', 'agency_name', 'agent_name', 'listing_agent_name', 'agency_profile_url', 'agent_profile_url', 'agency_logo_url', 'agent_photo_url', 'listing_agent_photo_url']) {
    if (row[field]) raw[field] = String(row[field])
  }
  const review = { status: 'unresolved', canonical_authority: false, values: {
    advertiser_contacts: { agency_whatsapp: agencyWhatsapp, agent_whatsapp: agentWhatsapp, agency_profile_id: String(row.agency_profile_id || ''), agent_id: String(row.agent_id || '') }
  } }
  // Existing observations are immutable. Only retry the exact legacy payload
  // on the database's specific immutable-evidence conflict, so old runs stay
  // replayable without changing or inventing their observation identity.
  const legacyRaw = { ...raw }
  if (agentInventoryKey && !row.agent_id) legacyRaw.agent_id = agentInventoryKey
  const legacyReview = { status: 'unresolved', canonical_authority: false, values: {
    advertiser_contacts: { agency_whatsapp: agencyWhatsapp, agent_whatsapp: agentWhatsapp, agency_profile_id: String(row.agency_profile_id || ''), agent_id: agentInventoryKey }
  } }
  const extendedRaw = { ...raw }
  for (const field of ['raw_bedrooms', 'raw_bathrooms', 'raw_parking', 'raw_year_built', 'raw_index_ad', 'advertiser_name', 'advertiser_type', 'raw_advertiser_name_candidates', 'raw_property_agent_evidence', 'agent_inventory_key', 'raw_advertiser_profile_links', 'raw_advertiser_profile_name', 'raw_advertiser_profile_url']) {
    if (row[field] !== undefined && row[field] !== null && row[field] !== '') extendedRaw[field] = String(row[field])
  }
  let evidence
  let legacyEvidence = false
  try { evidence = await client.rpc('retain_csv_source_evidence', { p_raw: extendedRaw, p_review: review }) }
  catch (error) {
    if (!String(error.message || '').includes('immutable source observation evidence conflict')) throw error
    evidence = await client.rpc('retain_csv_source_evidence', { p_raw: legacyRaw, p_review: legacyReview })
    legacyEvidence = true
  }
  const measurements = {}
  if (propertyArea) measurements.property_area = { value: propertyArea }
  if (construction) measurements.construction_area = { value: construction }
  // Preserve the publisher's prose in retained source evidence while using
  // Twuanis's shared deterministic generator for source-managed publication.
  const generated = {
    property_type: ontology.propertyType.term_name,
    province: ontology.province.term_name,
    canton: ontology.canton.term_name,
    district: ontology.district?.term_name,
    property_area: propertyArea,
    ...(construction ? { construction_area: construction } : {}),
  }
  const title = generateListingTitle(generated)
  const description = generateListingDescription(generated)
  const exactFacts = legacyEvidence ? {} : sourceCharacteristicFacts(row)
  const categoryFacts = legacyEvidence ? {} : await sourceCharacteristicCategories(client, row, exactFacts)
  const input = {
    transaction,
    geography: { province: String(ontology.province.official_code), canton: String(ontology.canton.official_code), district: ontology.district ? String(ontology.district.official_code) : null },
    semantics: { property_type: [String(ontology.propertyType.id)] }, facts: { ...exactFacts, ...categoryFacts }, measurements,
    money: { amount: positive(row[moneyField], moneyField), currency: String(row.currency) },
    content: { ...(title ? { title } : {}), ...(description ? { description } : {}), whatsapp: raw.whatsapp }
  }
  const result = await client.rpc('ingest_canonical_source_observation_in_run', {
    p_evidence: evidence, p_input: input, p_run: runId, p_started_at: iso(startedAt)
  })
  if (result && typeof result === 'object' && !Array.isArray(result)) result.retained_evidence_id = evidence
  // The database rechecks accepted observation, retained evidence, source
  // identity, ownership and revision; caller-provided names have no authority.
  // Attribution failure never changes the canonical ingestion outcome.
  const attributionAdmission = String(result?.admission || result?.outcome || '').toUpperCase()
  if (result?.listing_id && String(result?.outcome || '').toLowerCase() === 'conflict') {
    try {
      const matches = await client.select('listings', `select=id,canonical_revision,source_name,source_listing_id&id=eq.${encodeURIComponent(result.listing_id)}&limit=2`)
      if (matches.length !== 1 || matches[0].source_name !== raw.source_name || String(matches[0].source_listing_id) !== raw.source_listing_id || !/^[1-9]\d*$/.test(String(matches[0].canonical_revision))) throw new Error('Conflict listing identity or revision unavailable')
      result.advertiser_conflict_result = await client.rpc('record_source_advertiser_conflict', { p_listing: result.listing_id, p_evidence: evidence, p_expected: String(matches[0].canonical_revision) })
    } catch (error) {
      result.advertiser_conflict_result = { status: 'failed', error: String(error.message || error) }
    }
  }
  if (result?.listing_id && ['ALLOW', 'ACCEPTED', 'SUCCEEDED'].includes(attributionAdmission)) {
    try {
      const matches = await client.select('listings', `select=id,canonical_revision,source_name,source_listing_id&id=eq.${encodeURIComponent(result.listing_id)}&limit=2`)
      if (matches.length !== 1 || matches[0].source_name !== raw.source_name || String(matches[0].source_listing_id) !== raw.source_listing_id || !/^[1-9]\d*$/.test(String(matches[0].canonical_revision))) throw new Error('Attribution listing identity or revision unavailable')
      try {
        result.advertiser_attribution_result = await client.rpc('apply_source_advertiser_name', { p_listing: result.listing_id, p_evidence: evidence, p_expected: String(matches[0].canonical_revision) })
      } catch (error) {
        result.advertiser_attribution_result = { status: 'failed', error: String(error.message || error) }
      }
      try {
        result.listing_agent_attribution_result = await client.rpc('apply_source_listing_agent', { p_listing: result.listing_id, p_evidence: evidence, p_expected: String(matches[0].canonical_revision) })
      } catch (error) {
        result.listing_agent_attribution_result = { status: 'failed', error: String(error.message || error) }
      }
      try {
        result.agency_attribution_result = await client.rpc('review_source_agency_attribution', { p_listing: result.listing_id, p_evidence: evidence, p_expected: String(matches[0].canonical_revision) })
      } catch (error) {
        result.agency_attribution_result = { status: 'failed', error: String(error.message || error) }
      }
    } catch (error) {
      result.advertiser_attribution_result = { status: 'failed', error: String(error.message || error) }
    }
  }
  // Older immutable payloads cannot be extended by replay. Surface the need
  // for governed recovery instead of silently dropping characteristic evidence.
  if (legacyEvidence) {
    // Supplemental journal data cannot establish database provenance on its
    // own. Keep a traceable review candidate, never canonical source facts.
    const recoveryCandidate = {
      source_name: raw.source_name, source_listing_id: raw.source_listing_id,
      source_observation_id: raw.observation_id, observed_at: raw.observed_at,
      retained_evidence_id: evidence, listing_id: result?.listing_id || null,
      transaction_type: transaction, source_fields: Object.fromEntries(
        ['raw_bedrooms', 'raw_bathrooms', 'raw_parking', 'raw_year_built'].filter(field => extendedRaw[field] !== undefined).map(field => [field, extendedRaw[field]])
      ),
      raw_index_ad_sha256: extendedRaw.raw_index_ad ? crypto.createHash('sha256').update(extendedRaw.raw_index_ad).digest('hex') : null,
      authority: 'unverified_local_journal', review_required: true
    }
    return { ...result, characteristic_recovery_required: true, characteristic_recovery_candidate: recoveryCandidate }
  }
  const facts = input.facts
  const admission = String(result?.admission || result?.outcome || '').toUpperCase()
  if (!result?.listing_id || !['ALLOW', 'ACCEPTED', 'SUCCEEDED'].includes(admission) || !Object.keys(facts).length) return result
  // Only the service-only source-fact RPC may fill existing listings. It
  // independently verifies the accepted source observation and field values.
  const rows = await client.select('listings', `select=id,canonical_revision,source_name,source_listing_id,transaction_type,listing_status&id=eq.${encodeURIComponent(result.listing_id)}&limit=2`)
  if (rows.length !== 1 || rows[0].source_name !== 'encuentra24' || String(rows[0].source_listing_id) !== String(row.source_listing_id) || rows[0].transaction_type !== transaction || rows[0].listing_status !== 'active' || !/^[1-9]\d*$/.test(String(rows[0].canonical_revision))) throw new Error('Accepted listing identity or revision unavailable for source facts')
  const revision = String(rows[0].canonical_revision)
  const hex = crypto.createHash('sha256').update(JSON.stringify(['encuentra24-source-facts-v1', evidence, revision, facts])).digest('hex').slice(0,32)
  const request = `${hex.slice(0,8)}-${hex.slice(8,12)}-${hex.slice(12,16)}-${hex.slice(16,20)}-${hex.slice(20)}`
  const sourceFacts = await client.rpc('admit_encuentra24_source_facts', { p_listing: result.listing_id, p_evidence: evidence, p_expected: revision, p_request: request, p_facts: facts })
  return { ...result, source_fact_result: sourceFacts }
}

async function completeScopedSourceRun(client, { sourceName, transaction, runId, startedAt, completion, observedIds }) {
  return client.rpc('complete_canonical_source_run_scoped', { p_source: sourceName, p_transaction: transaction, p_run: runId, p_started_at: iso(startedAt), p_completion: completion, p_observed_ids: observedIds })
}

// Encuentra24 absence is a review signal only.  This records candidates after
// a scraper has proven a complete inventory; it never invokes reconciliation
// or a lifecycle transition.
async function recordRemovedListingCandidates(client, { transaction, runId, startedAt, completion, observedIds }) {
  return client.rpc('record_encuentra24_removed_listing_candidates', { p_transaction: transaction, p_run: runId, p_started_at: iso(startedAt), p_completion: completion, p_observed_ids: observedIds })
}

module.exports = { createClient, resolveOntology, ingestObservation, completeScopedSourceRun, recordRemovedListingCandidates, authorizedDistrictAbsence, sourcePropertyType, sourceCharacteristicFacts, sourceCharacteristicCategories }
