import 'server-only'
import {cache} from 'react'
import {headers} from 'next/headers'
import type {CanonicalEvidence} from '@/lib/canonical-listing-reader'
import {executePublicListingAskingSummary} from '@/lib/asking-price-engine'
import {getPositionConfiguration,executePropertyPositionWithWorkingEvidence} from '@/lib/price-meter-property-position-execution'
import {toPositionDTO} from '@/lib/price-meter-property-position-dto'
import {getHistoricalUsdToCrcRate} from '@/lib/fx/fx-service'
import {validateMarketplaceFx} from '@/lib/marketplace-fx-evidence'
import {analyticalMoneyDisplay} from '@/lib/dual-currency-presentation'
import type {Fx} from '@/lib/asking-price-contract'
import {bindQuestion,readRevision,requireLensQuestion} from './lpi-question'
import {calculateMarketMatches} from './market-matching-engine'
import {calculateMarketScarcity} from './market-scarcity-engine'
import {getExplorerOptions} from './explorer-options-engine'
import {summaryIdentity,summaryOptions,summaryOptionMatches,type SummaryKey} from '@/app/components/market-summary/contract'
import type {ExplorerOptions} from '@/app/components/market-filters/types'

// React cache is scoped to this server request; no result is persisted or shared across requests.
export const getPublicListingMarketResults=cache(async(listingId:string,transaction:'sale'|'rent',actualTransaction:string|null|undefined,evidence:CanonicalEvidence|null,language:'en'|'es')=>{
 const h=await headers()
 if(h.get('next-router-prefetch')==='1'||h.get('purpose')?.toLowerCase().includes('prefetch')||h.get('sec-purpose')?.toLowerCase().includes('prefetch')||actualTransaction!==transaction||!evidence||evidence.listing_id!==listingId)return null
 const property=evidence.selections.filter(s=>s.dimension==='property_type');if(property.length!==1)return null
 const asking=async()=>{for(const level of ['district','canton'] as const){const geo=evidence.geography.find(g=>g.term_type===level);if(!geo)continue;const result=await executePublicListingAskingSummary({version:1,transaction,geography:{level,officialCode:geo.official_code},propertyType:property[0].ontology_term_id,filters:{semantics:{},facts:{}}},listingId);if(result.state==='failed')return null;if(result.state==='ok')return result}return null}
 const position=async()=>{const config=await getPositionConfiguration(listingId);if(!('geographies' in config))return null;for(const level of ['district','canton'] as const){if(!config.geographies[level])continue;const request={listingId,requestedGeographyLevel:level,requestedNormalizationBasis:config.defaultNormalization};const execution=await executePropertyPositionWithWorkingEvidence(request,true);if(execution.result.state==='ok'){const result=toPositionDTO(execution.result);return result.state==='ok'&&result.transactionType===transaction?{result,request,fx:execution.result.fx}:null}if(['subject_unavailable','subject_ineligible','normalization_not_applicable','execution_unavailable','reference_evidence_incomplete'].includes(execution.result.state))return null}return null}
 const other=async()=>{
  const q=await bindQuestion({kind:'published',id:listingId,transaction})
  const filters=q.filters
  const presentation=async()=>{const all=await getExplorerOptions(),options:ExplorerOptions={};for(const [key,value] of Object.entries(filters)){if(!value||key==='transaction_type')continue;const k=key as keyof ExplorerOptions;options[k]=summaryOptions(key as SummaryKey,all,language).filter(o=>value.split(',').some(v=>summaryOptionMatches(key as SummaryKey,o,v)))}return {options,labels:summaryIdentity(filters,options,language)}}
  let display:ReturnType<typeof presentation>|undefined
  const run=async<T,>(lens:'matching'|'frequency',calculate:()=>Promise<T>)=>{try{requireLensQuestion(q,lens);const [value,info]=await Promise.all([calculate(),display??=presentation()]);if(await readRevision(listingId)!==q.revision)throw Error('Listing changed');return {filters,unsupported:q.unsupported,value,...info}}catch{return null}}
  return Promise.all([run('matching',()=>calculateMarketMatches(filters,language)),run('frequency',()=>calculateMarketScarcity(filters,language))])
 }
 const [askingResult,positionResult,otherResults]=await Promise.all([asking().catch(()=>null),position().catch(()=>null),other().catch(()=>[null,null] as const)])
 const [matching,frequency]=otherResults
 const fallbackRates=new Map<string,ReturnType<typeof getHistoricalUsdToCrcRate>>()
 const rateFor=async(date:string,existing:{rate:number}|null)=>{try{if(existing&&validateMarketplaceFx({...existing,usdToCrcRate:existing.rate},date))return existing as Fx;let pending=fallbackRates.get(date);if(!pending){pending=getHistoricalUsdToCrcRate(date);fallbackRates.set(date,pending)}const fx=await pending;return validateMarketplaceFx({...fx,usdToCrcRate:fx.rate},date)?fx as Fx:null}catch{return null}}
 const [askingFx,positionFx]=await Promise.all([askingResult?rateFor(askingResult.analyticalDate,askingResult.result.fx):null,positionResult?rateFor(positionResult.result.analyticalDate,positionResult.fx):null])
 const askingRate=askingFx?.rate??null,positionRate=positionFx?.rate??null
 const askingDisplay=askingResult&&askingRate?{...askingResult,result:{...askingResult.result,presentationFx:askingFx,moneyDisplay:analyticalMoneyDisplay([...Object.values(askingResult.result.statistics),askingResult.result.subjectAnalyticalPrice],askingRate)}}:askingResult
 const positionDisplay=positionResult&&positionRate?(()=>{const r=positionResult.result,d=r.distribution,t=r.tail;return {...positionResult,fx:positionFx,result:{...r,moneyDisplay:analyticalMoneyDisplay([r.subjectPricePerM2,d.minimum,d.p10,d.p25,d.median,d.p75,d.p90,d.maximum,d.iqr,r.difference,t?.thresholdPricePerM2,t?.difference],positionRate)}}})():positionResult
 return {asking:askingDisplay,position:positionDisplay,matching,frequency,rates:{asking:askingRate,position:positionRate},propertyName:property[0].term_name}
})
