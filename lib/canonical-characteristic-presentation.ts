import type {CanonicalFact} from '@/lib/canonical-listing-reader'

type Language = 'en'|'es'
type Dimension = 'bedrooms'|'bathrooms'|'parking'|'year_built'
type Presentation = {facts:CanonicalFact[];labels:Record<string,{en:string|null;es:string|null}>}

export function canonicalCharacteristic(listing:Record<string,any>, dimension:Dimension, language:Language): string|null {
 const presentation=listing.canonicalPresentation as Presentation|undefined
 const facts=presentation?.facts ?? listing.canonicalEvidence?.facts
 if(!Array.isArray(facts)) return null
 const fact=facts.find((entry:CanonicalFact)=>entry.dimension===dimension) as CanonicalFact|undefined
 if(!fact) return null
 const number=(value:string|null)=>value===null?null:(Number.isFinite(Number(value))?new Intl.NumberFormat(language==='es'?'es-CR':'en-US',{maximumFractionDigits:6,useGrouping:false}).format(Number(value)):null)
 if(fact.kind==='exact')return number(fact.exact_value)
 if(fact.kind==='category')return fact.category_term_id ? presentation?.labels?.[fact.category_term_id]?.[language] ?? null : null
 if(fact.kind==='range'){
  const lower=number(fact.range_lower),upper=number(fact.range_upper),parts:string[]=[]
  if(lower!==null)parts.push(language==='es'?(fact.lower_inclusive?`${lower} o más`:`más de ${lower}`):(fact.lower_inclusive?`${lower} or more`:`more than ${lower}`))
  if(upper!==null)parts.push(language==='es'?(fact.upper_inclusive?`${upper} o menos`:`menos de ${upper}`):(fact.upper_inclusive?`${upper} or less`:`less than ${upper}`))
  return parts.length?parts.join(language==='es'?' y ':' and '):null
 }
 return null
}

export function characteristicCardText(listing:Record<string,any>, dimension:Dimension, language:Language):string|null {
 const value=canonicalCharacteristic(listing,dimension,language)
 if(value===null)return null
 const fact=(listing.canonicalPresentation?.facts??listing.canonicalEvidence?.facts)?.find((entry:CanonicalFact)=>entry.dimension===dimension) as CanonicalFact|undefined
 if(fact?.kind==='category')return value
 const es=language==='es'
 if(dimension==='year_built')return `${es?'Año de construcción':'Year built'}: ${value}`
 const one=fact?.kind==='exact' && Number(fact.exact_value)===1
 const unit=dimension==='bedrooms'?(es?(one?'habitación':'habitaciones'):(one?'bedroom':'bedrooms')):dimension==='bathrooms'?(es?(one?'baño':'baños'):(one?'bathroom':'bathrooms')):(es?(one?'espacio de estacionamiento':'espacios de estacionamiento'):(one?'parking space':'parking spaces'))
 return `${value} ${unit}`
}
