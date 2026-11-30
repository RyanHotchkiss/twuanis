'use client'
import {gaConsent,gaIdentity} from '@/lib/measurement/ga4-client'
import {useEffect,useRef} from 'react'
import {context,once,state} from '@/lib/measurement/runtime'
export default function ReportMeasurement({id,locale}:{id:string;locale:'en'|'es'}){
 const ref=useRef<HTMLSpanElement>(null)
 useEffect(()=>{if(!/^[0-9a-f-]{36}$/i.test(id))return;const target=ref.current?.parentElement?.querySelector('h1,h2');if(!target)return;let visible=false,active=true
 const observe=()=>{if(!visible||document.visibilityState!=='visible'||(!gaConsent()&&(state().consent!=='granted'||state().mode==='off')))return;const snapshot=gaConsent()?gaIdentity():state();const {epoch,page}=snapshot;void crypto.subtle.digest('SHA-256',new TextEncoder().encode('tw-ka09:report:'+id)).then(b=>{if(!active||(gaConsent()?epoch!==gaIdentity().epoch||page!==gaIdentity().page:epoch!==state().epoch||page!==state().page)||(!gaConsent()&&state().consent!=='granted'))return;const key='m'+Array.from(new Uint8Array(b),x=>x.toString(16).padStart(2,'0')).join('');once('tw_report_view',{...context(locale),report_measurement_key:key,view_kind:'report'},'report-view:'+key)}).catch(()=>{})}
 const io=new IntersectionObserver(es=>{visible=es.some(e=>e.isIntersecting&&e.intersectionRatio>=.5);observe()},{threshold:[0,.5]});io.observe(target);let lastGa=gaConsent()?gaIdentity().epoch+':'+gaIdentity().page:'';const onConsent=()=>{const next=gaConsent()?gaIdentity().epoch+':'+gaIdentity().page:'';if(next&&next===lastGa)return;lastGa=next;observe()};window.addEventListener('tw-measurement-consent',onConsent);document.addEventListener('visibilitychange',observe);return()=>{active=false;io.disconnect();window.removeEventListener('tw-measurement-consent',onConsent);document.removeEventListener('visibilitychange',observe)}
 },[id,locale]);return <span hidden ref={ref}/>
}
