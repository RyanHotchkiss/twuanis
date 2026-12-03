import PublicBreadcrumbs from '@/app/components/PublicBreadcrumbs'
import PackagesWorkspace from '@/app/components/PackagesWorkspace'
import {readAddOnDiscoverySections} from '@/app/components/AddOnDiscovery'
import IntelligencePackagesSurface from '@/app/components/IntelligencePackagesSurface'
import {getPublicListingCounts} from '@/lib/public-listings-server'
import TopBar from '@/app/components/TopBar'

import MarketIntelligencePackages from './MarketIntelligencePackages'

export const metadata = { title: "Real Estate Intelligence Packages | Twuanis", description: "Explore Twuanis packages for real estate analysis and property marketing.", alternates: { canonical: 'https://twuanis.com/en/market-intelligence/packages', languages: { en: 'https://twuanis.com/en/market-intelligence/packages', es: 'https://twuanis.com/es/inteligencia-de-mercado/paquetes' } } }

export default async function MarketIntelligencePackagesPage() {
  const [inventory,addOnSections]=await Promise.all([getPublicListingCounts(),readAddOnDiscoverySections({language:'en'})])
  return (
    <IntelligencePackagesSurface>
      <TopBar mobileFit />
      <PublicBreadcrumbs language="en" items={[{name:'Home',url:'/en'},{name:'Algorithms',url:'/en/market-intelligence'},{name:'Intelligence Packages',url:'/en/market-intelligence/packages'}]}/>

      <PackagesWorkspace language="en" intelligence={<MarketIntelligencePackages inventory={inventory} />} addOns={addOnSections.addOns} founding={addOnSections.founding} />
    </IntelligencePackagesSurface>
  )
}
