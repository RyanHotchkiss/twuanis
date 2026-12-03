import {getPublicListingCounts} from '@/lib/public-listings-server'
import {MethodologyDiscovery} from '@/app/components/methodology/Methodology'
import {loadAddonHomepage} from '@/lib/addon-homepage-server'
import {supabaseAdmin} from '@/lib/supabase-admin'
import {buildHomePageSchema} from '@/lib/schema/buildHomePageSchema'
import HomeMarketplace from '@/app/components/home-marketplace/HomeMarketplace'
export const metadata = { title: "Twuanis | Bienes Raíces e Inteligencia Inmobiliaria de Costa Rica", description: "Explore propiedades en venta y alquiler en Costa Rica. Analice precios con 17 motores de análisis inmobiliario. Publique sus propiedades gratis.", alternates: { canonical: 'https://twuanis.com/es', languages: { en: 'https://twuanis.com/en', es: 'https://twuanis.com/es' } } }

export default async function HomePage() {
  const [terms, relationships, addonHomepage, inventory] = await Promise.all([
    supabaseAdmin.from('ontology_terms').select('*'),
    supabaseAdmin.from('ontology_relationships').select('*'),
    loadAddonHomepage('es'),
    getPublicListingCounts()
  ])
  const ontologyTerms = terms.data || []
  const ontologyRelationships = relationships.data || []
  return <><HomeMarketplace inventory={inventory} language="es" addonHomepage={addonHomepage}
    ontologyTerms={ontologyTerms} ontologyRelationships={ontologyRelationships}
    homePageSchema={buildHomePageSchema({lang:'es',ontologyTerms,ontologyRelationships})} /><MethodologyDiscovery l="es"/></>
}
