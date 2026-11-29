import 'server-only'
import type {CanonicalEvidence} from '@/lib/canonical-listing-reader'
import {getPublicListingMarketResults} from '@/lib/public-listing-market-results'
import {convertCrcToUsd} from '@/lib/currency-conversion'

type Props={listingId:string;transaction:'sale'|'rent';actualTransaction:string|null|undefined;evidence:CanonicalEvidence|null;language:'en'|'es'}
export default async function PublicListingMarketSummary({listingId,transaction,actualTransaction,evidence,language}:Props){
 const data=await getPublicListingMarketResults(listingId,transaction,actualTransaction,evidence)
 if(!data)return null
 const a=data.asking&&data.rates.asking?data.asking:null
 const p=data.position&&data.rates.position?data.position.result:null
 if(!a&&!p)return null
 const es=language==='es',number=new Intl.NumberFormat(es?'es-CR':'en-US',{maximumFractionDigits:2})
 const money=(n:number,rate:number|null)=>{if(!rate)throw Error('FX evidence unavailable');const usd=new Intl.NumberFormat(es?'es-CR':'en-US',{style:'currency',currency:'USD',currencyDisplay:'narrowSymbol',minimumFractionDigits:2}).format(convertCrcToUsd(n,rate));const crc=new Intl.NumberFormat(es?'es-CR':'en-US',{style:'currency',currency:'CRC',currencyDisplay:'narrowSymbol',minimumFractionDigits:2,maximumFractionDigits:2}).format(n);return es?`${crc} (${usd})`:`${usd} (${crc})`}
 const comparison=(difference:number)=>difference===0?(es?'igual a la mediana':'equal to the median'):`${number.format(Math.abs(difference))}% ${difference>0?(es?'por encima de la mediana':'above the median'):(es?'por debajo de la mediana':'below the median')}`
 const synthesis={color:'#ff3b00',fontStyle:'italic' as const}
 const period=transaction==='rent'?(es?' al mes':' per month'):''
 return <section aria-label={es?'Inteligencia de Mercado de Twuanis':'Twuanis Market Intelligence'}>
  <h2>{es?'Inteligencia de Mercado de Twuanis':'Twuanis Market Intelligence'}</h2>
  {a&&<div><p>{es?`Los precios de oferta de ${number.format(a.population)} anuncios elegibles de ${a.labels[a.question.propertyType!]?.es??data.propertyName} en ${a.labels.geography.es} (${a.question.geography.level==='district'?'distrito':'cantón'}, ${transaction==='sale'?'venta':'alquiler'}) oscilan entre ${money(a.minimum,data.rates.asking)} y ${money(a.maximum,data.rates.asking)}${period}, con una mediana de ${money(a.median,data.rates.asking)}${period}.`:`Asking prices for ${number.format(a.population)} eligible ${a.labels[a.question.propertyType!]?.en??data.propertyName} listings in ${a.labels.geography.en} (${a.question.geography.level}, ${transaction}) range from ${money(a.minimum,data.rates.asking)} to ${money(a.maximum,data.rates.asking)}${period}, with a median of ${money(a.median,data.rates.asking)}${period}.`}</p><p style={synthesis}>{es?`El precio de oferta analítico de esta propiedad es ${money(a.subject,data.rates.asking)}${period}, ${comparison((a.subject-a.median)/a.median*100)}.`:`This property's analytical asking price is ${money(a.subject,data.rates.asking)}${period}, ${comparison((a.subject-a.median)/a.median*100)}.`}</p><p>{es?'Fecha analítica':'Analytical date'}: {a.analyticalDate} · CRC · {number.format(a.population)} {es?'anuncios':'listings'}</p></div>}
  {p&&<div><p>{es?`El precio de oferta de la propiedad por m² de ${p.normalizationBasis==='construction'?'construcción':'terreno'} es ${money(p.subjectPricePerM2,data.rates.position)}${period}, frente a una mediana de ${money(p.distribution.median!,data.rates.position)} por m²${period} para ${number.format(p.n)} anuncios en ${p.reference.geography.labelEs||p.reference.geography.label} (${p.reference.geographyLevel==='district'?'distrito':'cantón'}).`:`The property's asking price per m² of ${p.normalizationBasis==='construction'?'construction':'land'} is ${money(p.subjectPricePerM2,data.rates.position)}${period}, compared with a median of ${money(p.distribution.median!,data.rates.position)} per m²${period} for ${number.format(p.n)} listings in ${p.reference.geography.labelEn||p.reference.geography.label} (${p.reference.geographyLevel}).`}</p><p style={synthesis}>{es?`El precio por m² está ${comparison(p.percentDifference)} y se sitúa en el percentil ${number.format(p.percentile)}.`:`The asking price per m² is ${comparison(p.percentDifference)}, at the ${number.format(p.percentile)} percentile.`}</p><p>{es?'Fecha analítica':'Analytical date'}: {p.analyticalDate} · {p.unit} · {number.format(p.n)} {es?'anuncios':'listings'}</p></div>}
  <p>{es?'Los precios de oferta no son precios de transacciones completadas.':'Asking prices are not completed transaction prices.'}</p>
 </section>
}
