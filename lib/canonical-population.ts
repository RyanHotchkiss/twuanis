import 'server-only'
import { supabaseAdmin } from '@/lib/supabase-admin'
import { readCanonicalListingEvidence, type CanonicalEvidence } from '@/lib/canonical-listing-reader'
import { resolveDtaGeography } from '@/lib/geography/resolve-dta-geography'

export async function resolvePopulationGeography(filters: Record<string,string|undefined>) {
  const request: Record<string,string[]> = {}
  const legacy = {...filters}
  const displayLabels: Record<string,string> = {}
  // Exact old URL aliases are boundary compatibility only, never listing identity.
  for (const type of ['province','canton','district']) {
    if (!filters[type]) continue
    const values = filters[type]!.split(',')
    if (values.length > 25 || values.some(v => !v)) throw new Error('Invalid geographic selection.')
    const codes: string[] = [], slugs: string[] = [], labels: string[] = []
    for (const value of values) {
      const isCode = /^\d+$/.test(value)
      if (!isCode && !/^[a-z0-9-]+$/.test(value)) throw new Error('Invalid geographic identity.')
      const {data,error,count} = await supabaseAdmin.from('ontology_terms')
        .select('official_code,slug,term_name', {count:'exact'}).eq('term_type',type)
        .eq(isCode ? 'official_code' : 'slug',value).limit(2)
      if (error) throw error
      if (count !== 1 || data?.length !== 1 || !data[0].official_code || typeof data[0].slug !== 'string' || !data[0].slug) throw new Error('Unresolved geographic identity or legacy request mapping.')
      codes.push(data[0].official_code); slugs.push(data[0].slug); labels.push(data[0].term_name)
    }
    request[type]=codes; legacy[type]=slugs.join(','); displayLabels[type]=labels.join(', ')
  }
  const resolved = await resolveDtaGeography(request,async()=>supabaseAdmin)
  return {resolved,legacy,displayLabels}
}

// Read already-extracted advertiser claims in batches. Raw source text and
// observation identities remain server-side and are never included in output.
async function supplementaryLabels(listings: Array<{id:string; listing_origin?:unknown; source_name?:unknown; source_listing_id?:unknown}>, canonical: ReadonlyMap<string,CanonicalEvidence>): Promise<Map<string,{en:string[];es:string[]}>> {
  const out = new Map<string,{en:string[];es:string[]}>()
  const imported = listings.filter(l => l.listing_origin === 'imported' && typeof l.source_name === 'string' && typeof l.source_listing_id === 'string')
  const byId = new Map(imported.map(l => [l.id,l]))
  const allowed = new Set(['utility','environment','terrain','accessibility'])
  for (let offset=0; offset<imported.length; offset+=100) {
    const ids=imported.slice(offset,offset+100).map(l=>l.id)
    const {data,error}=await supabaseAdmin.rpc('read_supplementary_presentation_batch',{p_listing_ids:ids})
    if(error||!Array.isArray(data)) throw new Error('Supplementary presentation unavailable.')
    for(const e of data) {
      if(!byId.has(e.listing_id) || !Array.isArray(e.semantic_characteristics)) continue
      const value=out.get(e.listing_id) ?? {en:[],es:[]}
      for(const item of e.semantic_characteristics) {
        if(!item || !allowed.has(item.dimension) || canonical.get(e.listing_id)?.selections.some(selection=>selection.dimension===item.dimension) || typeof item.ontology_term_id!=='string' || !/^\d+$/.test(item.ontology_term_id) || typeof item.label_en!=='string' || typeof item.label_es!=='string') continue
        const en=item.label_en.trim(), es=item.label_es.trim()
        if(en && es && !value.en.includes(en)) {value.en.push(en); value.es.push(es)}
      }
      out.set(e.listing_id,value)
    }
  }
  return out
}

export async function hydrateCanonicalPopulation<T extends {id:string;canonical_domain_version?:number|null;transaction_type?:string|null}>(listings:T[], existingEvidence: ReadonlyMap<string,CanonicalEvidence> = new Map(), factDimensions: string[] = ['bedrooms','bathrooms','parking','year_built'], semanticDimensions: string[] = ['property_type'], includePresentation = false, includeSupplementary = true, evidenceConcurrency = 1) {
  const canonical = listings.filter(l=>l.canonical_domain_version===1)
  if (!canonical.length) return listings
  const acquired = await readCanonicalListingEvidence(canonical.filter(l=>!existingEvidence.has(l.id)).map(l=>l.id),{
    facts:factDimensions,
    semantics:semanticDimensions,
  },undefined,evidenceConcurrency)
  const evidence = new Map([...existingEvidence,...acquired])
  // Presentation labels are acquired once per listing batch, never per card.
  const presentationLabels: Record<string,{en:string|null;es:string|null}> = {}
  if (includePresentation) {
    const ids = [...new Set(canonical.flatMap(listing => {
      const e = evidence.get(listing.id)!
      return [...e.selections.map(term => term.ontology_term_id), ...e.facts.flatMap(fact => fact.kind === 'category' && fact.category_term_id ? [fact.category_term_id] : [])]
    }))]
    for (let offset=0;offset<ids.length;offset+=100) {
      const {data,error} = await supabaseAdmin.from('ontology_terms').select('id,term_name_en,term_name_es').in('id',ids.slice(offset,offset+100))
      if (error || !data || data.length !== ids.slice(offset,offset+100).length) throw new Error('Canonical presentation labels unavailable.')
      for (const term of data) presentationLabels[String(term.id)]={en:term.term_name_en,es:term.term_name_es}
    }
  }
  let supplementary = new Map<string,{en:string[];es:string[]}>()
  if (includePresentation && includeSupplementary) {
    try { supplementary = await supplementaryLabels(listings as Array<T & {listing_origin?:unknown;source_name?:unknown;source_listing_id?:unknown}>,evidence) }
    catch { console.warn('Supplementary presentation unavailable; displaying canonical information only.') }
  }
  return listings.map(listing=>{
    if (listing.canonical_domain_version!==1) return listing
    if (listing.transaction_type!=='sale' && listing.transaction_type!=='rent') {
      throw new Error('Invalid canonical transaction identity.')
    }
    const e=evidence.get(listing.id)!
    const province=e.geography.find(t=>t.term_type==='province')!
    const canton=e.geography.find(t=>t.term_type==='canton')!
    const district=e.geography.find(t=>t.term_type==='district')??null
    const facts=Object.fromEntries(e.facts.map(f=>[f.dimension,f]))
    const exact=(dimension:string)=>facts[dimension]?.kind==='exact' ? facts[dimension].exact_value : null
    const factProjection = Object.fromEntries(factDimensions.flatMap(dimension=>
      dimension==='year_built' ? [['year_built',exact(dimension)],['year_built_range',exact(dimension)]] :
      dimension==='distance_to_paved_road' ? [['distance_to_paved_road_range',exact(dimension)]] : [[dimension,exact(dimension)]]))
    return {...listing,
      // Compatibility labels are derived for output, never used to select canonical rows.
      province:province.term_name,canton:canton.term_name,district:district?.term_name??null,
      property_type:e.selections.find(s=>s.dimension==='property_type')?.slug??null,
      ...factProjection,
      ...(factDimensions.includes('bathrooms')?{bathroom_evidence:facts.bathrooms??null}:{}),
      canonicalEvidence:e,
      ...(includePresentation ? {canonicalPresentation:{facts:e.facts,labels:Object.fromEntries([...e.selections.map(term=>term.ontology_term_id),...e.facts.flatMap(fact=>fact.category_term_id?[fact.category_term_id]:[])].map(id=>[id,presentationLabels[id]]))}} : {}),
      ...(includePresentation && supplementary.has(listing.id) ? {supplementaryPresentation:supplementary.get(listing.id)} : {}),
      canonicalGeography:{source:{province:null,canton:null,district:null},province,canton,district,
        reasons:{province:'resolved',canton:'resolved',district:district?'resolved':'missing'},complete:true},
    }
  })
}

// Dictionary candidates only: legacy text remains compatibility authority.
export async function loadLegacyGeographyDictionary(listingIds:string[]) {
  const ids=[...new Set(listingIds)]
  const terms=new Map<string,any>()
  for(let offset=0;offset<ids.length;offset+=25) {
    const {data,error}=await supabaseAdmin.rpc('read_legacy_geography_dictionary',{
      p_listing_ids:ids.slice(offset,offset+25),
    })
    if(error) throw error
    if(!Array.isArray(data)||data.length>1000) throw new Error('Incomplete legacy dictionary evidence.')
    for(const term of data) {
      if(typeof term.id!=='string') throw new Error('Lossy legacy ontology identity.')
      terms.set(term.id,term)
    }
  }
  return [...terms.values()]
}
