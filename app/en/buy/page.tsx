import Marketplace from '@/app/components/marketplace/BuyMarketplaceEN'
import {marketplaceCrawlMetadata, marketplaceCrawlPage, type MarketplaceSearch} from '@/lib/marketplace-crawl-server'

type Props = {searchParams: Promise<MarketplaceSearch>}
export async function generateMetadata({searchParams}:Props) { return marketplaceCrawlMetadata(await searchParams,'/en/buy','/es/comprar','en') }
export default async function Page({searchParams}:Props) {
 const initialPage=await marketplaceCrawlPage('sale','en',await searchParams)
 return <Marketplace key={initialPage.page} initialPage={initialPage} />
}
