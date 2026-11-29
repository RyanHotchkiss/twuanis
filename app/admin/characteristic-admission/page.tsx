import {assertAdministrativePermission} from '@/lib/administrative-control'
import CharacteristicAdmission from './review-client'
export const dynamic='force-dynamic'
export const runtime='nodejs'
export default async function Page(){
  try { await assertAdministrativePermission('listings.manage') }
  catch { return <main><h1>Administrator access required</h1></main> }
  return <CharacteristicAdmission/>
}
