import 'server-only'
import type {CanonicalEvidence} from '@/lib/canonical-listing-reader'
import {getPublicListingMarketResults} from '@/lib/public-listing-market-results'
import PublicListingMarketWorkspaces from './PublicListingMarketWorkspaces'
export default async function PublicListingMarketWorkspaceServer({listingId,transaction,actualTransaction,evidence,language}:{listingId:string;transaction:'sale'|'rent';actualTransaction:string|null|undefined;evidence:CanonicalEvidence|null;language:'en'|'es'}){
 const data=await getPublicListingMarketResults(listingId,transaction,actualTransaction,evidence,language)
 if(!data)return null
 const p=data.position
 return <PublicListingMarketWorkspaces matching={data.matching} frequency={data.frequency} asking={data.asking?.result??null} position={p?{request:p.request,result:p.result,fx:p.fx?{rate:p.fx.rate,effectiveDate:p.fx.effectiveDate,source:p.fx.source,resolutionMode:p.fx.resolutionMode}:null}:null} language={language}/>
}
