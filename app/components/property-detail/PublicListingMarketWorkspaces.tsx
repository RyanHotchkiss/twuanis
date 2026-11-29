'use client'
import {useRef} from 'react'
import {AskingPriceResult} from '@/app/components/AskingPriceResult'
import PositionResult from '@/app/components/price-meter-position/PositionResult'
import askingStyles from '@/app/components/AskingPriceDistribution.module.css'
import shared from '@/app/components/market-summary/workspace.module.css'
import type {Result} from '@/lib/asking-price-contract'
import type {PositionDTO} from '@/lib/price-meter-property-position-browser-contract'
import type {PositionRequest} from '@/lib/price-meter-property-position-request'

type FX={rate:number;effectiveDate:string;source:string;resolutionMode:string}
export default function PublicListingMarketWorkspaces({asking,position,language}:{asking:Result|null;position:{result:Extract<PositionDTO,{state:'ok'}>;request:PositionRequest;fx:FX|null}|null;language:'en'|'es'}){
 const heading=useRef<HTMLHeadingElement>(null),es=language==='es'
 return <section aria-label={es?'Inteligencia de la propiedad':'Property intelligence'}>
  <h2>{es?'Inteligencia de la propiedad':'Property intelligence'}</h2>
  <section><h3>{es?'Distribución de Precios de Oferta del Mercado':'Market Asking Price Distribution'}</h3>{asking?<div className={askingStyles.engine}><AskingPriceResult result={asking} lang={language}/></div>:<p>{es?'Resultado no disponible.':'Result unavailable.'}</p>}</section>
  <section><h3>{es?'Posición del Precio por m² de la Propiedad':'Property Price / m² Position'}</h3>{position?<div className={shared.summary}><PositionResult committed={{request:position.request,response:{result:position.result,fx:position.fx}}} language={language} heading={heading} part="result"/><PositionResult committed={{request:position.request,response:{result:position.result,fx:position.fx}}} language={language} heading={heading} part="method"/></div>:<p>{es?'Resultado no disponible.':'Result unavailable.'}</p>}</section>
 </section>
}
