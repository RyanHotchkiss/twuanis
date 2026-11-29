import 'server-only'
import {headers} from 'next/headers'
import type {CanonicalEvidence} from '@/lib/canonical-listing-reader'
import {executePublicListingAskingSummary} from '@/lib/asking-price-engine'
import {getPositionConfiguration,executePropertyPositionWithWorkingEvidence} from '@/lib/price-meter-property-position-execution'
import {toPositionDTO} from '@/lib/price-meter-property-position-dto'

type Props={listingId:string;transaction:'sale'|'rent';actualTransaction:string|null|undefined;evidence:CanonicalEvidence|null;language:'en'|'es'}
type Geo='district'|'canton'

export default async function PublicListingMarketSummary({listingId,transaction,actualTransaction,evidence,language}:Props){
 const requestHeaders=await headers()
 if(requestHeaders.get('next-router-prefetch')==='1'||requestHeaders.get('purpose')?.toLowerCase().includes('prefetch')||requestHeaders.get('sec-purpose')?.toLowerCase().includes('prefetch')||actualTransaction!==transaction||!evidence||evidence.listing_id!==listingId)return null
 const property=evidence.selections.filter(s=>s.dimension==='property_type')
 if(property.length!==1)return null
 const geography=(level:Geo)=>evidence.geography.find(g=>g.term_type===level)
 const asking=async()=>{
  for(const level of ['district','canton'] as const){
   const geo=geography(level);if(!geo)continue
   const result=await executePublicListingAskingSummary({version:1,transaction,geography:{level,officialCode:geo.official_code},propertyType:property[0].ontology_term_id,filters:{semantics:{},facts:{}}},listingId)
   if(result.state==='failed')return null
   if(result.state==='ok')return result
  }
  return null
 }
 const position=async()=>{
  const config=await getPositionConfiguration(listingId)
  if(!('geographies' in config))return null
  for(const level of ['district','canton'] as const){
   if(!config.geographies[level])continue
   const execution=await executePropertyPositionWithWorkingEvidence({listingId,requestedGeographyLevel:level,requestedNormalizationBasis:config.defaultNormalization},true)
   if(execution.result.state==='ok'){
    const result=toPositionDTO(execution.result)
    return result.state==='ok'&&result.transactionType===transaction?result:null
   }
   if(['subject_unavailable','subject_ineligible','normalization_not_applicable','execution_unavailable','reference_evidence_incomplete'].includes(execution.result.state))return null
  }
  return null
 }
 const [a,p]=await Promise.all([asking().catch(()=>null),position().catch(()=>null)])
 if(!a&&!p)return null
 const es=language==='es',number=new Intl.NumberFormat(es?'es-CR':'en-US',{maximumFractionDigits:2}),money=(n:number)=>new Intl.NumberFormat(es?'es-CR':'en-US',{style:'currency',currency:'CRC',maximumFractionDigits:2}).format(n)
 const comparison=(difference:number)=>difference===0?(es?'igual a la mediana':'equal to the median'):`${number.format(Math.abs(difference))}% ${difference>0?(es?'por encima de la mediana':'above the median'):(es?'por debajo de la mediana':'below the median')}`
 const synthesis={color:'#ff3b00',fontStyle:'italic' as const}
 const period=transaction==='rent'?(es?' al mes':' per month'):''
 return <section aria-label={es?'Inteligencia de Mercado de Twuanis':'Twuanis Market Intelligence'}>
  <h2>{es?'Inteligencia de Mercado de Twuanis':'Twuanis Market Intelligence'}</h2>
  {a&&<div><p>{es?`Los precios de oferta de ${number.format(a.population)} anuncios elegibles de ${a.labels[a.question.propertyType!]?.es??property[0].term_name} en ${a.labels.geography.es} (${a.question.geography.level==='district'?'distrito':'cantón'}, ${transaction==='sale'?'venta':'alquiler'}) oscilan entre ${money(a.minimum)} y ${money(a.maximum)}${period}, con una mediana de ${money(a.median)}${period}.`:`Asking prices for ${number.format(a.population)} eligible ${a.labels[a.question.propertyType!]?.en??property[0].term_name} listings in ${a.labels.geography.en} (${a.question.geography.level}, ${transaction}) range from ${money(a.minimum)} to ${money(a.maximum)}${period}, with a median of ${money(a.median)}${period}.`}</p><p style={synthesis}>{es?`El precio de oferta analítico de esta propiedad es ${money(a.subject)}${period}, ${comparison((a.subject-a.median)/a.median*100)}.`:`This property's analytical asking price is ${money(a.subject)}${period}, ${comparison((a.subject-a.median)/a.median*100)}.`}</p><p>{es?'Fecha analítica':'Analytical date'}: {a.analyticalDate} · CRC · {number.format(a.population)} {es?'anuncios':'listings'}</p></div>}
  {p&&<div><p>{es?`El precio de oferta de la propiedad por m² de ${p.normalizationBasis==='construction'?'construcción':'terreno'} es ${money(p.subjectPricePerM2)}${period}, frente a una mediana de ${money(p.distribution.median!)} por m²${period} para ${number.format(p.n)} anuncios en ${p.reference.geography.labelEs||p.reference.geography.label} (${p.reference.geographyLevel==='district'?'distrito':'cantón'}).`:`The property's asking price per m² of ${p.normalizationBasis==='construction'?'construction':'land'} is ${money(p.subjectPricePerM2)}${period}, compared with a median of ${money(p.distribution.median!)} per m²${period} for ${number.format(p.n)} listings in ${p.reference.geography.labelEn||p.reference.geography.label} (${p.reference.geographyLevel}).`}</p><p style={synthesis}>{es?`El precio por m² está ${comparison(p.percentDifference)} y se sitúa en el percentil ${number.format(p.percentile)}.`:`The asking price per m² is ${comparison(p.percentDifference)}, at the ${number.format(p.percentile)} percentile.`}</p><p>{es?'Fecha analítica':'Analytical date'}: {p.analyticalDate} · {p.unit} · {number.format(p.n)} {es?'anuncios':'listings'}</p></div>}
  <p>{es?'Los precios de oferta no son precios de transacciones completadas.':'Asking prices are not completed transaction prices.'}</p>
 </section>
}
