import type { CanonicalEvidence } from '@/lib/canonical-listing-reader'

import { supabase } from '@/lib/supabase'

import {
  getPublicListingsByIds
} from '@/lib/public-listings-server'

import { createListingId } from '@/lib/createListingId'

import {
  resolveListingImages
} from '@/app/utils/resolveListingImages'

import {
  resolveMarketAnalyticalContext
} from '@/lib/market-analytical-context'

import {
  projectPublicListingMonetaryValues
} from '@/lib/public-listing-monetary-projection'

export type EntityType =
  | 'country'
  | 'province'
  | 'canton'
  | 'district'
  | 'property_type'
  | 'bedrooms'
  | 'bathrooms'
  | 'parking'
  | 'year_built'
  | 'construction_area'
  | 'property_area'
  | 'utility'
  | 'environment'
  | 'accessibility'
  | 'terrain'
  | 'legal_status'

export async function getEntity(
  entityType: EntityType,
  slug: string,
  existingEvidence?: ReadonlyMap<string,CanonicalEvidence>
) {
  const cleanSlug = decodeURIComponent(slug)

  const entityQuery = supabase.from('ontology_terms')
    .select('*,id::text,parent_id::text').eq('term_type',entityType)
  const geographicCode = ['province','canton','district'].includes(entityType) && /^\d+$/.test(cleanSlug)
  const { data: entity, error: entityError } = await (geographicCode
    ? entityQuery.eq('official_code',cleanSlug)
    : entityQuery.or(`slug.eq.${cleanSlug},slug_en.eq.${cleanSlug},slug_es.eq.${cleanSlug}`))
    .maybeSingle()

  if (entityError) {
        console.error(
            'ENTITY ERROR:',
            JSON.stringify(entityError, null, 2)
        )

        throw entityError
        }

  if (!entity) {

        console.log(
            'ENTITY NOT FOUND:',
            entityType,
            slug
        )

        return null

        }

  let parentEntity = null

        if (entity?.parent_id) {

        const { data } = await supabase
            .from('ontology_terms')
            .select('*')
            .eq('id', entity.parent_id)
            .maybeSingle()

        parentEntity = data

        }

  const { data: childEntities } = await supabase
    .from('ontology_terms')
    .select('*')
    .eq('parent_id', entity.id)
    .order('term_name', { ascending: true })

  // Read all membership pages in stable order instead of relying on the API row cap.
  const listingIds: string[] = []
  for(let offset=0;;offset+=500){
    const {data,error}=await supabase.from('listings_ontology_terms').select('listing_id')
      .eq('ontology_term_id',entity.id).order('listing_id',{ascending:true}).range(offset,offset+499)
    if(error||!Array.isArray(data))throw new Error(`Entity listing membership unavailable: ${error?.message||'incomplete response'}`)
    listingIds.push(...data.map(edge=>String(edge.listing_id)))
    if(data.length<500)break
  }
  const uniqueListingIds=[...new Set(listingIds)]

  let listings: any[] = []

    if (
    uniqueListingIds.length > 0
  ) {
    const listingData =
      await getPublicListingsByIds(
        uniqueListingIds, existingEvidence
      )

    const analyticalContext =
      await resolveMarketAnalyticalContext()

    const projectedListings =
      projectPublicListingMonetaryValues(
        listingData,
        analyticalContext
      )

    listings =
      projectedListings
        .map((listing: any) => ({
          ...listing,

          id:
            createListingId(
              listing
            ),

          images:
            resolveListingImages(
              listing.images
            )
        }))
        .sort(
          (left, right) =>
            String(right.id)
              .localeCompare(
                String(left.id)
              )
        )
  }

  let relatedEntities: any[] = []

  if (uniqueListingIds.length > 0) {
    const relatedIds = new Set<string>()
    for(let i=0;i<uniqueListingIds.length;i+=400){
      const batches=Array.from({length:4},(_,j)=>uniqueListingIds.slice(i+j*100,i+(j+1)*100)).filter(batch=>batch.length)
      await Promise.all(batches.map(async batch=>{
        for(let offset=0;;offset+=500){
          const {data,error}=await supabase.from('listings_ontology_terms').select('listing_id,ontology_term_id')
            .in('listing_id',batch).order('listing_id',{ascending:true}).order('ontology_term_id',{ascending:true}).range(offset,offset+499)
          if(error||!Array.isArray(data))throw new Error(`Entity related membership unavailable: ${error?.message||'incomplete response'}`)
          for(const edge of data)if(String(edge.ontology_term_id)!==String(entity.id))relatedIds.add(String(edge.ontology_term_id))
          if(data.length<500)break
        }
      }))
    }
    const ids=[...relatedIds]
    for(let i=0;i<ids.length;i+=100){
      const {data,error}=await supabase.from('ontology_terms').select('*').in('id',ids.slice(i,i+100))
      if(error||!Array.isArray(data))throw new Error(`Entity related terms unavailable: ${error?.message||'incomplete response'}`)
      relatedEntities.push(...data)
    }
    relatedEntities.sort((a,b)=>String(a.term_type).localeCompare(String(b.term_type)))
  }

  return {
    entity,
    parentEntity,
    childEntities: childEntities || [],
    relatedEntities,
    listings,
    listingCount: listings.length
  }
}
