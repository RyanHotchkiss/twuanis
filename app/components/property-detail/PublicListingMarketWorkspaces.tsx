'use client'
import {useRef} from 'react'
import {AskingPriceResult} from '@/app/components/AskingPriceResult'
import PositionResult from '@/app/components/price-meter-position/PositionResult'
import askingStyles from '@/app/components/AskingPriceDistribution.module.css'
import shared from '@/app/components/market-summary/workspace.module.css'
import type {Result} from '@/lib/asking-price-contract'
import type {PositionDTO} from '@/lib/price-meter-property-position-browser-contract'
import PropertyMatchingResult from '@/app/components/property-matching/PropertyMatchingResult'
import ConfigurationFrequencyResult from '@/app/components/configuration-frequency/ConfigurationFrequencyResult'
import CanonicalMarketIdentity from '@/app/components/CanonicalMarketIdentity'
import type {getPublicListingMarketResults} from '@/lib/public-listing-market-results'
import type {PositionRequest} from '@/lib/price-meter-property-position-request'

type PublicResults=NonNullable<Awaited<ReturnType<typeof getPublicListingMarketResults>>>
type FX={rate:number;effectiveDate:string;source:string;resolutionMode:string}
export default function PublicListingMarketWorkspaces({asking,position,matching,frequency,language}:{matching:PublicResults['matching'];frequency:PublicResults['frequency'];asking:Result|null;position:{result:Extract<PositionDTO,{state:'ok'}>;request:PositionRequest;fx:FX|null}|null;language:'en'|'es'}){
 const heading=useRef<HTMLHeadingElement>(null),es=language==='es'
 return <section aria-label={es?'Inteligencia de la propiedad':'Property intelligence'}>
  <h2>{es?'Inteligencia de la propiedad':'Property intelligence'}</h2>
  <section><h3>{es?'Distribución de Precios de Oferta del Mercado':'Market Asking Price Distribution'}</h3>{asking?<div className={askingStyles.engine}><AskingPriceResult result={asking} lang={language}/></div>:<p>{es?'Resultado no disponible.':'Result unavailable.'}</p>}</section>
  <section><h3>{es?'Coincidencia de Propiedades':'Property Matching'}</h3>{matching?<div className={shared.summary}><CanonicalMarketIdentity committed={{filters:matching.filters,labels:matching.labels}} engine="matching" options={matching.options} language={language}/>{matching.unsupported.length>0&&<p>{es?'Evidencia exacta/de intervalo no incluida en esta pregunta categórica':'Exact/range evidence not included in this categorical question'}: {matching.unsupported.join(' · ')}</p>}<PropertyMatchingResult committed={{filters:matching.filters,labels:matching.labels,result:matching.value}} heading={heading} id="public-matching" language={language} options={matching.options}/></div>:<p>{es?'Resultado no disponible.':'Result unavailable.'}</p>}</section>
  <section><h3>{es?'Frecuencia de Configuración de Propiedades':'Property Configuration Frequency'}</h3>{frequency?<div className={shared.summary}><CanonicalMarketIdentity committed={{filters:frequency.filters,labels:frequency.labels}} engine="configuration" options={frequency.options} language={language}/>{frequency.unsupported.length>0&&<p>{es?'Evidencia exacta/de intervalo no incluida en esta pregunta categórica':'Exact/range evidence not included in this categorical question'}: {frequency.unsupported.join(' · ')}</p>}<ConfigurationFrequencyResult committed={{filters:frequency.filters,labels:frequency.labels,result:{...frequency.value,state:frequency.value.marketSize?'ESTABLISHED':'EMPTY_BASE_MARKET'}}} heading={heading} id="public-frequency" language={language} options={frequency.options}/></div>:<p>{es?'Resultado no disponible.':'Result unavailable.'}</p>}</section>
  <section><h3>{es?'Posición del Precio por m² de la Propiedad':'Property Price / m² Position'}</h3>{position?<div className={shared.summary}><PositionResult committed={{request:position.request,response:{result:position.result,fx:position.fx}}} language={language} heading={heading} part="result"/><PositionResult committed={{request:position.request,response:{result:position.result,fx:position.fx}}} language={language} heading={heading} part="method"/></div>:<p>{es?'Resultado no disponible.':'Result unavailable.'}</p>}</section>
 </section>
}
