'use server'
import {assertOwner} from '@/lib/administrative-control'
import {createServerSupabaseClient} from '@/lib/supabase-server'

export async function readPriceReviews() {
 try {
  await assertOwner()
  const db=await createServerSupabaseClient()
  const result=await db.rpc('read_owner_price_reviews')
  if(result.error) return {ok:false as const,error:result.error.message}
  return {ok:true as const,data:result.data}
 } catch(error) { return {ok:false as const,error:error instanceof Error?error.message:'Unable to read price reviews'} }
}
export async function decidePriceReview(listing:string,revision:number,decision:'APPROVE'|'REJECT') {
 try {
  await assertOwner()
  const db=await createServerSupabaseClient()
  const result=await db.rpc('command_owner_price_review',{p_listing:listing,p_revision:revision,p_decision:decision})
  if(result.error) return {ok:false as const,error:result.error.message}
  if(result.data?.ok!==true) return {ok:false as const,error:[result.data?.code,result.data?.error||'Decision was not completed'].filter(Boolean).map(String).join(': ')}
  const {invalidatePublicListingRepresentations}=await import('@/lib/semantic-invalidation')
  invalidatePublicListingRepresentations(listing)
  return {ok:true as const,data:result.data}
 } catch(error) {return {ok:false as const,error:error instanceof Error?error.message:'Unable to submit decision'}}
}

export async function readRejectedPriceReviews() {
 try {
  await assertOwner()
  const db=await createServerSupabaseClient()
  const result=await db.rpc('read_owner_rejected_price_reviews')
  if(result.error)return {ok:false as const,error:result.error.message}
  return {ok:true as const,data:result.data}
 } catch(error) {return {ok:false as const,error:error instanceof Error?error.message:'Unable to read rejected reviews'}}
}

export async function readApprovedPriceReviews() {
 try {
  await assertOwner()
  const db=await createServerSupabaseClient()
  const result=await db.rpc('read_owner_approved_price_reviews')
  if(result.error)return {ok:false as const,error:result.error.message}
  return {ok:true as const,data:result.data}
 } catch(error) {return {ok:false as const,error:error instanceof Error?error.message:'Unable to read approved reviews'}}
}

export async function reversePriceReview(listing:string,revision:number,decision:'APPROVE'|'REJECT',decidedAt:string) {
 try {
  await assertOwner()
  const db=await createServerSupabaseClient()
  const result=await db.rpc('command_owner_reverse_price_review',{p_listing:listing,p_revision:revision,p_decision:decision,p_decided_at:decidedAt})
  if(result.error)return {ok:false as const,error:result.error.message}
  if(result.data?.ok!==true)return {ok:false as const,error:'Reversal was not completed'}
  let invalidationWarning: string | undefined
  try {const {invalidatePublicListingRepresentations}=await import('@/lib/semantic-invalidation');if(!invalidatePublicListingRepresentations(listing))invalidationWarning='Public cache invalidation failed'} catch(error) {invalidationWarning=error instanceof Error?error.message:'Public cache invalidation failed'}
  return {ok:true as const,data:result.data,invalidationWarning}
 } catch(error) {return {ok:false as const,error:error instanceof Error?error.message:'Unable to reverse decision'}}
}

export async function previewOwnerPriceReset() {
 try {
  await assertOwner()
  const db=await createServerSupabaseClient()
  const result=await db.rpc('preview_owner_price_review_reset')
  if(result.error)return {ok:false as const,error:result.error.message}
  return {ok:true as const,data:result.data}
 } catch(error) {return {ok:false as const,error:error instanceof Error?error.message:'Unable to preview price reset'}}
}
export async function processOwnerPriceReset() {
 try {
  await assertOwner()
  const db=await createServerSupabaseClient()
  const result=await db.rpc('process_owner_price_review_reset',{p_limit:50})
  if(result.error)return {ok:false as const,error:result.error.message}
  const {invalidatePublicListingRepresentations}=await import('@/lib/semantic-invalidation')
  const failedInvalidations:string[]=[]
  for(const id of result.data?.withdrawn_ids||[]) {
   if(!invalidatePublicListingRepresentations(id)){failedInvalidations.push(id);continue}
   const ack=await db.rpc('ack_owner_price_reset_invalidation',{p_run:result.data.run_id,p_listing:id})
   if(ack.error)failedInvalidations.push(id)
  }
  return {ok:true as const,data:{...result.data,failed_invalidations:failedInvalidations}}
 } catch(error) {return {ok:false as const,error:error instanceof Error?error.message:'Unable to process price reset'}}
}
