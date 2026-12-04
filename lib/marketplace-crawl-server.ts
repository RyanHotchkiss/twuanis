import 'server-only'
import {notFound} from 'next/navigation'
import {resolveMarketAnalyticalContext} from '@/lib/market-analytical-context'
import {getPublicListingPage, type PublicListingTransaction} from '@/lib/public-listings-server'
import {projectPublicListingMonetaryValues} from '@/lib/public-listing-monetary-projection'
import {resolveEnglishListingContent, resolveSpanishListingContent} from '@/lib/public-listing-english-content'
import {validateMarketplacePage} from '@/lib/marketplace-pagination'

export type MarketplaceSearch = Record<string,string|string[]|undefined>
export function crawlPageNumber(search: MarketplaceSearch) {
 const raw=search.page
 if(raw===undefined)return 1
 if(typeof raw!=='string'||!/^[1-9]\d*$/.test(raw))return null
 const page=Number(raw)
 try { validateMarketplacePage(page,100,{}) } catch { return null }
 return page
}
export async function marketplaceCrawlPage(transaction:PublicListingTransaction,language:'en'|'es',search:MarketplaceSearch) {
 const page=crawlPageNumber(search)
 if(page===null)notFound()
 const context=await resolveMarketAnalyticalContext()
 const result=await getPublicListingPage(transaction,{},page,100,context.fx.rate)
 if(page>Math.max(1,Math.ceil(result.count/100)))notFound()
 const projected=projectPublicListingMonetaryValues(result.listings,context)
 const listings=await Promise.all(projected.map(listing=>language==='es'?resolveSpanishListingContent(listing):resolveEnglishListingContent(listing)))
 return {page,count:result.count,listings}
}
export function marketplaceCrawlMetadata(search:MarketplaceSearch, enPath:string, esPath:string,language:'en'|'es') {
 const page=crawlPageNumber(search)
 const suffix=page&&page>1?`?page=${page}`:''
 const en=`https://twuanis.com${enPath}${suffix}`,es=`https://twuanis.com${esPath}${suffix}`
 return {alternates:{canonical:language==='en'?en:es,languages:{en,es}},...((page===null||Object.keys(search).some(key=>key!=='page'))?{robots:{index:false,follow:true}}:{})}
}
