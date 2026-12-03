import 'server-only'
import {convertCrcToUsd,convertUsdToCrc,type TwuanisCurrency} from './currency-conversion'

// Only format against an already-authorized rate; never acquire or infer one.
export function dualCurrencyPresentation(amount:number,currency:TwuanisCurrency,rate:number|null,language:'en'|'es') {
 if(!Number.isFinite(amount))return null
 const validRate=rate!==null&&Number.isFinite(rate)&&rate>0?rate:null
 const sign=amount<0?-1:1,absolute=Math.abs(amount)
 const usd=currency==='USD'?amount:validRate===null?null:sign*convertCrcToUsd(absolute,validRate)
 const crc=currency==='CRC'?amount:validRate===null?null:sign*convertUsdToCrc(absolute,validRate)
 const fmt=(value:number,c:TwuanisCurrency)=>new Intl.NumberFormat(language==='es'?'es-CR':'en-US',{style:'currency',currency:c,currencyDisplay:'narrowSymbol',minimumFractionDigits:2,maximumFractionDigits:2}).format(value)
 const values={USD:usd===null?null:fmt(usd,'USD'),CRC:crc===null?null:fmt(crc,'CRC')}
 const preferred=language==='es'?'CRC':'USD',other=preferred==='USD'?'CRC':'USD'
 return {primary:values[preferred]??values[other]!,secondary:values[preferred]&&values[other]?values[other]:null,conversionUnavailable:validRate===null}
}

export function analyticalMoneyDisplay(values:readonly (number|null|undefined)[],rate:number|null){
 const display:Record<'en'|'es',Record<string,NonNullable<ReturnType<typeof dualCurrencyPresentation>>>>={en:{},es:{}}
 for(const value of values){if(value===null||value===undefined||!Number.isFinite(value))continue;for(const language of ['en','es'] as const){const formatted=dualCurrencyPresentation(value,'CRC',rate,language);if(formatted)display[language][String(value)]=formatted}}
 return display
}

// Collect only monetary aggregates already exposed by the cross-dimensional result.
export function crossDimensionalMoneyDisplay(result:any,rate:number|null){
 const values:number[]=[]
 const keys=new Set(['selectedMarketMedianPricePerM2','medianPricePerM2','medianDifferenceFromSelectedMarket','normalizedPricePerM2','observedMedianDifferenceMinimum','observedMedianDifferenceMaximum','observedMedianDifferenceRange'])
 function visit(value:any){if(!value||typeof value!=='object')return;if(Array.isArray(value)){value.forEach(visit);return}for(const [key,item] of Object.entries(value)){if(keys.has(key)&&typeof item==='number')values.push(item);else visit(item)}}
 visit(result)
 for(const group of result.evidence?.evidence??[]){const points=group.kind==='geographic'?group.geographicStatistics.map((v:any)=>v.medianPricePerM2).filter((v:any)=>v!==null):group.coordinates.map((v:any)=>v.normalizedPricePerM2);values.push(Math.max(1,...points))}
 return analyticalMoneyDisplay(values,rate)
}

export function discoveryMoneyDisplay(analysis:any,rate:number|null){
 const values:(number|null|undefined)[]=[...Object.values(analysis.distribution??{}).filter((v):v is number=>typeof v==='number')]
 for(const row of analysis.results??[])values.push(row.pricePerM2,row.differenceFromMedian,row.strictTail?.thresholdPricePerM2,row.strictTail?.differenceFromThreshold)
 return analyticalMoneyDisplay(values,rate)
}
