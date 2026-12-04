import {cache} from 'react'
import type { CanonicalEvidence } from '@/lib/canonical-listing-reader'
import { hydrateCanonicalPopulation } from '@/lib/canonical-population'
import 'server-only'
import {canonicalAddonPlacementEnabled} from '@/lib/addon-placement-server'

import {
  supabaseAdmin
} from '@/lib/supabase-admin'

export const PUBLIC_LISTING_DISCOVERY_COLUMNS = `
  id,
  owner_id,
  listing_origin,
  listing_source_type,
  source_name,
  source_listing_id,
  title,
  province,
  canton,
  district,
  property_type,
  property_area,
  construction_area,
  bedrooms,
  bathrooms,
  parking,
  year_built_range,
  environment,
  terrain,
  utility,
  accessibility,
  legal_status,
  price_millions,
  monthly_price,
  current_price,
  canonical_domain_version,
  currency,
  transaction_type,
  images,
  agency_logo_url,
  agency_name,
  listing_agent_photo_url,
  listing_agent_name
`

export const PUBLIC_LISTING_DETAIL_COLUMNS = `
  id,
  owner_id,
  listing_origin,
  listing_source_type,
  source_name,
  source_listing_id,
  listing_status,
  canonical_revision::text,
  title,
  description,
  province,
  canton,
  district,
  property_type,
  property_area,
  construction_area,
  bedrooms,
  bathrooms,
  parking,
  year_built_range,
  environment,
  terrain,
  utility,
  accessibility,
  legal_status,
  price_millions,
  monthly_price,
  current_price,
  canonical_domain_version,
  currency,
  transaction_type,
  images,
  agency_logo_url,
  agency_name,
  listing_agent_photo_url,
  listing_agent_name
`

export type PublicListingTransaction =
  | 'sale'
  | 'rent'

export async function getPublicListingCounts() {
  const counts = await Promise.all((['sale', 'rent'] as const).map(async transaction => {
    const {count, error} = await supabaseAdmin.from('listings')
      .select('id', {count: 'exact', head: true})
      .eq('listing_status', 'active').eq('transaction_type', transaction)
    if (error || count === null) return null
    return count
  }))
  return {sale: counts[0], rent: counts[1]}
}

export async function getPublicListings(
  transactionType?: PublicListingTransaction
) {
  let query =
    supabaseAdmin
      .from('listings')
      .select(
        PUBLIC_LISTING_DISCOVERY_COLUMNS
      )
      .eq(
        'listing_status',
        'active'
      )

  if (transactionType) {
    query =
      query.eq(
        'transaction_type',
        transactionType
      )
  }

  const {
    data,
    error
  } = await query

  if (error) {
    throw new Error(
      `Public listing discovery failed: ${error.message}`
    )
  }

  return hydrateCanonicalPopulation(data || [],new Map(),undefined,['property_type','utility','environment','terrain','accessibility','legal_status'],true)
}

export const getPublicListingById=cache(async function getPublicListingById(
  listingId: string,
  includeSupplementary = true
) {
  const {
    data,
    error
  } =
    await supabaseAdmin
      .from('listings')
      .select(
        PUBLIC_LISTING_DETAIL_COLUMNS
      )
      .eq(
        'id',
        listingId
      )
      .eq(
        'listing_status',
        'active'
      )
      .maybeSingle()

  if (error) {
    throw new Error(
      `Public listing detail failed: ${error.message}`
    )
  }

  if(!data)return null
  const hydrated = (
  await hydrateCanonicalPopulation(
    [data],
    new Map(),
    [
      'bedrooms',
      'bathrooms',
      'parking',
      'year_built',
      'distance_to_paved_road'
    ],
    [
      'property_type',
      'utility',
      'environment',
      'terrain',
      'accessibility',
      'legal_status'
    ],
    true,
    includeSupplementary
  )
)[0]
  const {data:current,error:revisionError}=await supabaseAdmin.from('listings')
    .select('listing_status,canonical_revision::text,transaction_type').eq('id',listingId).maybeSingle()
  if(revisionError)throw new Error('Public listing verification unavailable.')
  if(!current||current.listing_status!=='active')return null
  if(String(current.canonical_revision)!==String(data.canonical_revision)||current.transaction_type!==data.transaction_type)throw new Error('Public listing changed during retrieval. Retry.')
  const {canonical_revision,...publicData}=hydrated
  void canonical_revision // Source coherence is verified server-side, never serialized as a private record.
  return publicData
})



export async function getPublicListingSitemapRows(transactionType?: PublicListingTransaction) {
  const pageSize = 500

  const listings: {
    id: string
    created_at: string
    transaction_type: string
  }[] = []

  let lastId: string | null = null

  while (true) {
    let query = supabaseAdmin
      .from('listings')
      .select(`
        id,
        created_at,
        transaction_type
      `)
      .eq('listing_status', 'active')
      .in('transaction_type', ['sale', 'rent'])
      .order('id', { ascending: true })
      .limit(pageSize)

    if (transactionType) {
      query = query.eq('transaction_type', transactionType)
    }

    if (lastId !== null) {
      query = query.gt('id', lastId)
    }

    const { data, error } = await query

    if (error) {
      throw new Error(
        `Public listing sitemap failed: ${error.message}`
      )
    }

    const batch = data || []

    if (batch.length === 0) {
      break
    }

    listings.push(...batch)

    lastId = batch[batch.length - 1].id

    if (batch.length < pageSize) {
      break
    }
  }

  return listings
}



export async function getPublicListingContact(
  listingId: string
) {
  const {
    data,
    error
  } =
    await supabaseAdmin
      .from('listings')
      .select(`
        id,
        whatsapp
      `)
      .eq(
        'id',
        listingId
      )
      .eq(
        'listing_status',
        'active'
      )
      .maybeSingle()

  if (error) {
    throw new Error(
      `Public listing contact failed: ${error.message}`
    )
  }

  return data
}

export async function getPublicListingsByIds(
  listingIds: string[],
  existingEvidence?: ReadonlyMap<string,CanonicalEvidence>
) {
  const uniqueListingIds =
    [...new Set(
      listingIds.filter(Boolean)
    )]

  if (
    uniqueListingIds.length === 0
  ) {
    return []
  }

  // Bound the REST request URI; preserve one hydration pass for the full result.
  const listings: any[] = []
  for (let offset=0; offset<uniqueListingIds.length; offset+=400) {
    const batches=Array.from({length:4},(_,i)=>uniqueListingIds.slice(offset+i*100,offset+(i+1)*100)).filter(batch=>batch.length)
    const responses=await Promise.all(batches.map(batch=>supabaseAdmin.from('listings').select(PUBLIC_LISTING_DISCOVERY_COLUMNS).in('id',batch).eq('listing_status','active')))
    for(const {data,error} of responses){
      if(error||!Array.isArray(data))throw new Error(`Public listing ID lookup failed: ${error?.message||'incomplete response'}`)
      listings.push(...data)
    }
  }
  return hydrateCanonicalPopulation(listings,existingEvidence,undefined,['property_type','utility','environment','terrain','accessibility','legal_status'],true,true,4)
}
export async function getPublicListingPage(transaction:PublicListingTransaction,filters:Record<string,unknown>,page:number,size:number,fx:number) {
 const {data,error}=await supabaseAdmin.rpc('read_marketplace_listing_page',{p_transaction:transaction,p_filters:filters,p_page:page-1,p_size:size,p_fx:fx,p_addon:canonicalAddonPlacementEnabled()})
 if(error||!data||!Number.isSafeInteger(data.count)||data.count<0||!Array.isArray(data.items)||data.items.length>size)throw new Error('Bounded listing page unavailable')
 const ids=data.items.map((item: {id?: unknown})=>typeof item.id==='string'?item.id:null).filter((id: string|null):id is string=>Boolean(id))
 const {data:attribution,error:attributionError}=ids.length?await supabaseAdmin.from('listings').select('id,agency_logo_url,listing_agent_photo_url,listing_origin,source_name,source_listing_id').in('id',ids).eq('listing_status','active'):{data:[],error:null}
 if(attributionError)throw new Error('Listing attribution lookup unavailable.')
 const byId=new Map((attribution||[]).map(item=>[item.id,item]))
 const items=data.items.map((item: {id:string})=>({...item,...(byId.get(item.id)||{})}))
 return {
  count: data.count,
  listings: await hydrateCanonicalPopulation(
    items,
    new Map(),
    undefined,
    [
      'property_type',
      'utility',
      'environment',
      'terrain',
      'accessibility',
      'legal_status'
    ],
    true
  )
}
}
