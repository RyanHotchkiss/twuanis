import Marketplace from '@/app/components/marketplace/RentMarketplaceES'
import {marketplaceCrawlMetadata, marketplaceCrawlPage, type MarketplaceSearch} from '@/lib/marketplace-crawl-server'

type Props = {searchParams: Promise<MarketplaceSearch>}
export async function generateMetadata({searchParams}:Props) { return marketplaceCrawlMetadata(await searchParams,'/en/rent-lease','/es/alquilar-arrendar','es') }
export default async function Page({searchParams}:Props) {
 const initialPage=await marketplaceCrawlPage('rent','es',await searchParams)
 return <Marketplace key={initialPage.page} initialPage={initialPage} />
}
