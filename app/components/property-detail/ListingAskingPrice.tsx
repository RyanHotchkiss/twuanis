import 'server-only'
import type {CanonicalEvidence} from '@/lib/canonical-listing-reader'
import type {ListingOriginalMonetaryValue} from '@/lib/listing-monetary-value'
import {dualCurrencyPresentation} from '@/lib/dual-currency-presentation'
import {getPublicListingMarketResults} from '@/lib/public-listing-market-results'

export default async function ListingAskingPrice({listingId,transaction,actualTransaction,evidence,language,money}:{listingId:string;transaction:'sale'|'rent';actualTransaction:string|null|undefined;evidence:CanonicalEvidence|null;language:'en'|'es';money:ListingOriginalMonetaryValue|null}){
 if(!money)return language==='es'?'Precio no disponible':'Price not available'
 const data=await getPublicListingMarketResults(listingId,transaction,actualTransaction,evidence,language).catch(()=>null)
 const rate=data?.rates.asking??data?.rates.position??null
 const display=dualCurrencyPresentation(money.amount,money.currency,rate,language)
 if(!display)return language==='es'?'Precio no disponible':'Price not available'
 const period=transaction==='rent'?(language==='es'?' / mes':' / month'):''
 return <><span>{display.primary}{period}</span>{display.secondary&&<small style={{display:'block',fontSize:'.7em'}}>{display.secondary}{period}</small>}{display.conversionUnavailable&&<small style={{display:'block',fontSize:'.6em'}}>{language==='es'?'Conversión no disponible':'Conversion unavailable'}</small>}</>
}
