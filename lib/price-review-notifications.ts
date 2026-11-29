import 'server-only'
import {supabaseAdmin} from './supabase-admin'
import {sendPriceReviewNotification} from './email'

// Uses the existing email worker and a lease on the price-review record.
export async function deliverPriceReviewNotification(caseId?:string) {
 if(caseId&&!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(caseId))throw Error('Invalid price review identity')
 if(!process.env.RESEND_API_KEY||!process.env.EMAIL_FROM){console.warn('price_review_email_unconfigured');return {state:'UNCONFIGURED'}}
 const claim=await supabaseAdmin.rpc('owner_price_review_notification_service',{p_operation:'claim',p_case:caseId||null,p_command:{}}).abortSignal(AbortSignal.timeout(3000))
 if(claim.error)throw Error('Price review notification claim unavailable')
 if(!claim.data)return {state:'EMPTY'}
 const batch=claim.data as {identity:string;group:string;token:string;sale:number;rent:number;listing?:{id:string;title:string;amount:string;currency:string}}
 let messageId:string|null=null;let timer:ReturnType<typeof setTimeout>|undefined
 try {
  messageId=await Promise.race([sendPriceReviewNotification(batch),new Promise<never>((_,reject)=>{timer=setTimeout(()=>reject(Error('notification_timeout')),5000)})])
 } catch(error) {console.warn('price_review_notification_delivery_failed',error instanceof Error?error.message:'unknown error')}
 finally {if(timer)clearTimeout(timer)}
 const finish=await supabaseAdmin.rpc('owner_price_review_notification_service',{p_operation:'finish',p_case:null,p_command:{group:batch.group,token:batch.token,messageId}}).abortSignal(AbortSignal.timeout(3000))
 if(finish.error)throw Error('Price review notification completion unavailable')
 return {state:messageId?'ACCEPTED':'RETRY'}
}
