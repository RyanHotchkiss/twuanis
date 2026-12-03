import PublicBreadcrumbs from '@/app/components/PublicBreadcrumbs'
import PackagesWorkspace from '@/app/components/PackagesWorkspace'
import {readAddOnDiscoverySections} from '@/app/components/AddOnDiscovery'
import IntelligencePackagesSurface from '@/app/components/IntelligencePackagesSurface'
import {getPublicListingCounts} from '@/lib/public-listings-server'
import TopBar from '@/app/components/TopBar'

import PaquetesInteligenciaMercado from './PaquetesInteligenciaMercado'

export const metadata = { title: "Paquetes de Inteligencia Inmobiliaria | Twuanis", description: "Explore los paquetes de Twuanis para análisis inmobiliario y promoción de propiedades.", alternates: { canonical: 'https://twuanis.com/es/inteligencia-de-mercado/paquetes', languages: { en: 'https://twuanis.com/en/market-intelligence/packages', es: 'https://twuanis.com/es/inteligencia-de-mercado/paquetes' } } }

export default async function PaquetesInteligenciaMercadoPage() {
  const [inventory,addOnSections]=await Promise.all([getPublicListingCounts(),readAddOnDiscoverySections({language:'es'})])
  return (
    <IntelligencePackagesSurface>
      <TopBar mobileFit />
      <PublicBreadcrumbs language="es" items={[{name:'Inicio',url:'/es'},{name:'Algoritmos',url:'/es/inteligencia-de-mercado'},{name:'Paquetes de inteligencia',url:'/es/inteligencia-de-mercado/paquetes'}]}/>
      <PackagesWorkspace language="es" intelligence={<PaquetesInteligenciaMercado inventory={inventory} />} addOns={addOnSections.addOns} founding={addOnSections.founding} />
    </IntelligencePackagesSurface>
  )
}
