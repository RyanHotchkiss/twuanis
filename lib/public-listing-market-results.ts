import 'server-only'
import {cache} from 'react'
import {headers} from 'next/headers'
import type {CanonicalEvidence} from '@/lib/canonical-listing-reader'
import {executePublicListingAskingSummary} from '@/lib/asking-price-engine'
import {getPositionConfiguration,executePropertyPositionWithWorkingEvidence} from '@/lib/price-meter-property-position-execution'
import {toPositionDTO} from '@/lib/price-meter-property-position-dto'
import {getHistoricalUsdToCrcRate} from '@/lib/fx/fx-service'
import {validateMarketplaceFx} from '@/lib/marketplace-fx-evidence'

// React cache is scoped to this server request; no result is persisted or shared across requests.
export const getPublicListingMarketResults=cache(async(listingId:string,transaction:'sale'|'rent',actualTransaction:string|null|undefined,evidence:CanonicalEvidence|null)=>{
 const h=await headers()
 if(h.get('next-router-prefetch')==='1'||h.get('purpose')?.toLowerCase().includes('prefetch')||h.get('sec-purpose')?.toLowerCase().includes('prefetch')||actualTransaction!==transaction||!evidence||evidence.listing_id!==listingId)return null
 const property=evidence.selections.filter(s=>s.dimension==='property_type');if(property.length!==1)return null
 const asking=async()=>{for(const level of ['district','canton'] as const){const geo=evidence.geography.find(g=>g.term_type===level);if(!geo)continue;const result=await executePublicListingAskingSummary({version:1,transaction,geography:{level,officialCode:geo.official_code},propertyType:property[0].ontology_term_id,filters:{semantics:{},facts:{}}},listingId);if(result.state==='failed')return null;if(result.state==='ok')return result}return null}
 const position=async()=>{const config=await getPositionConfiguration(listingId);if(!('geographies' in config))return null;for(const level of ['district','canton'] as const){if(!config.geographies[level])continue;const request={listingId,requestedGeographyLevel:level,requestedNormalizationBasis:config.defaultNormalization};const execution=await executePropertyPositionWithWorkingEvidence(request,true);if(execution.result.state==='ok'){const result=toPositionDTO(execution.result);return result.state==='ok'&&result.transactionType===transaction?{result,request,fx:execution.result.fx}:null}if(['subject_unavailable','subject_ineligible','normalization_not_applicable','execution_unavailable','reference_evidence_incomplete'].includes(execution.result.state))return null}return null}
 const [askingResult,positionResult]=await Promise.all([asking().catch(()=>null),position().catch(()=>null)])
 const fallbackRates=new Map<string,ReturnType<typeof getHistoricalUsdToCrcRate>>()
 const rateFor=async(date:string,existing:{rate:number}|null)=>{try{let fx=existing;if(!fx){let pending=fallbackRates.get(date);if(!pending){pending=getHistoricalUsdToCrcRate(date);fallbackRates.set(date,pending)}fx=await pending}return validateMarketplaceFx({...fx,usdToCrcRate:fx.rate},date)?fx.rate:null}catch{return null}}
 const [askingRate,positionRate]=await Promise.all([askingResult?rateFor(askingResult.analyticalDate,askingResult.result.fx):null,positionResult?rateFor(positionResult.result.analyticalDate,positionResult.fx):null])
 return {asking:askingResult,position:positionResult,rates:{asking:askingRate,position:positionRate},propertyName:property[0].term_name}
})
