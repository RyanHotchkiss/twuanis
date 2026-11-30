'use client'
import {gaChoose,gaConsent,gaPage,gaSync} from '@/lib/measurement/ga4-client'
import {journeyDisclosure} from '@/lib/measurement/journey-disclosure'
import type {JourneyPolicy} from '@/lib/measurement/journey-contract'
import {navigationControl} from '@/lib/measurement/journey-contract'
import {flushJourney,leaveJourney,productAction} from '@/lib/measurement/journey-client'
import {resolvedMeasurementEligibility} from '@/lib/measurement/collection-eligibility'
import {measurementEligibility} from '@/app/measurement/identity-action'
import {setMeasurementEligibility} from '@/lib/measurement/runtime'
import styles from './MeasurementProvider.module.css'
import {reconcileSource} from '@/lib/measurement/source-consent-client'
import PrivacyRightsPanel from './PrivacyRightsPanel'
import {useEffect,useLayoutEffect,useRef,useState} from 'react'
import {grantDurable,reconcileDurable,withdrawDurable} from '@/lib/measurement/durable-consent-client'
import {acquisition,internalDiscovery,launchPageLocation} from '@/lib/measurement/attribution'
import {recordDiscovery as noteDiscovery} from '@/lib/measurement/runtime'
import {usePathname} from 'next/navigation'
import {supabase} from '@/lib/supabase'
import {configure,choose,dismissConsentPrompt,state,context,emit,bootstrapPageView,navigation,safePage,interactionKey,identity,measurementLocale,reconcileStoredRejection,reconcileJourneyExpiry,type MeasurementProfile,type Mode,type Consent} from '@/lib/measurement/runtime'
export default function MeasurementProvider({mode,sourceExcluded=false,privacyDraftVisible=false,profile='full',journeyEnabled=false,journeyPolicy=null,journeyRightsEnabled=false}:{mode:Mode;sourceExcluded?:boolean;journeyRightsEnabled?:boolean;journeyPolicy?:JourneyPolicy|null;privacyDraftVisible?:boolean;profile?:MeasurementProfile;journeyEnabled?:boolean}){
 const [collectionReady,setCollectionReady]=useState(false)
 const [noticeAcknowledged,setNoticeAcknowledged]=useState<boolean|null>(null)
 useLayoutEffect(()=>{const read=()=>{try{const acknowledged=localStorage.getItem('tw_privacy_notice_ack_v1')==='1'||gaConsent();if(acknowledged)localStorage.setItem('tw_privacy_notice_ack_v1','1');setNoticeAcknowledged(acknowledged)}catch{setNoticeAcknowledged(false)}};read();window.addEventListener('storage',read);return()=>window.removeEventListener('storage',read)},[])
 const noticeRef=useRef<HTMLElement|null>(null)
 const [durableStatus,setDurableStatus]=useState('')
 useEffect(()=>{if(profile==='basic'&&!journeyEnabled)return;const sync=()=>{void reconcileSource();void reconcileDurable().then(v=>{if(v!=='NONE')setDurableStatus(v)})};sync();window.addEventListener('tw-measurement-consent',sync);return()=>window.removeEventListener('tw-measurement-consent',sync)},[mode,profile,journeyEnabled])
 const configured=useRef<string|null>(null)
 const path=usePathname(),es=path?.startsWith('/es'),locale=es?'es':'en';const [choice,setChoice]=useState<Consent>('unknown'),[ready,setReady]=useState(false),[open,setOpen]=useState(false)
 useEffect(()=>{gaPage(path||'/');const sync=()=>{gaSync();gaPage(path||'/')};window.addEventListener('tw-measurement-consent',sync);window.addEventListener('storage',sync);return()=>{window.removeEventListener('tw-measurement-consent',sync);window.removeEventListener('storage',sync)}},[path])
 useLayoutEffect(()=>{if(configured.current!==mode+':'+profile+':'+journeyPolicy?.notice){configure(mode,undefined,profile,journeyEnabled,journeyPolicy?.notice);configured.current=mode+':'+profile+':'+journeyPolicy?.notice}else navigation();setChoice(state().consent);setReady(true);const update=()=>setChoice(state().consent);window.addEventListener('tw-measurement-consent',update);return()=>window.removeEventListener('tw-measurement-consent',update)},[mode,path,profile,journeyEnabled,journeyPolicy?.notice])
 useEffect(()=>{
  if(sourceExcluded){setMeasurementEligibility('excluded');setCollectionReady(false);return}
  if(mode==='off')return
  let alive=true,generation=0,lastVerification=0
  async function verify(){lastVerification=Date.now();const current=++generation;setCollectionReady(false);setMeasurementEligibility('pending');const result=await measurementEligibility();if(!alive||current!==generation)return;const decision=resolvedMeasurementEligibility(result);setMeasurementEligibility(decision);setCollectionReady(decision==='eligible')}
  const {data:{subscription}}=supabase.auth.onAuthStateChange((_event,session)=>{if(!alive)return;setMeasurementEligibility('pending');let boundary='';try{const claims=JSON.parse(atob(session?.access_token?.split('.')[1]?.replace(/-/g,'+').replace(/_/g,'/')||''));if(typeof claims.session_id==='string')boundary=claims.session_id}catch{}identity(session?.user?.id??null,!!session?.user,boundary);queueMicrotask(()=>void verify())})
  const recover=()=>{if(document.visibilityState==='visible'&&Date.now()-lastVerification>=30000)void verify()}
  window.addEventListener('focus',recover);document.addEventListener('visibilitychange',recover)
  void verify()
  return()=>{window.removeEventListener('focus',recover);document.removeEventListener('visibilitychange',recover);alive=false;generation++;subscription.unsubscribe();setMeasurementEligibility('pending')}
 },[mode,profile,journeyEnabled,sourceExcluded,path])
 useEffect(()=>{if(!ready||!collectionReady||choice!=='granted')return;if(profile!=='basic')(window as any).__twMeasurementAcquisition=acquisition(location.href,document.referrer);const pageAtStart=state().page;const send=()=>{if(state().page!==pageAtStart)return;const safe=safePage(path||'/');const payload={...context(measurementLocale(path||'/',location.search)),page_location:launchPageLocation(location.href,safe),page_title:measurementLocale(path||'/',location.search)==='es'?'Twuanis — página':'Twuanis — page',page_referrer:''};if(!bootstrapPageView(payload))emit('page_view',payload,'navigation:'+pageAtStart);window.dispatchEvent(new Event('tw-measurement-consent'))};if(mode==='google'&&profile!=='basic'){send();void reconcileSource().then(v=>{if(v==='GRANTED')send()})}else send()},[path,choice,ready,collectionReady,locale,mode,profile])
 useEffect(()=>{const surface=(path:string)=>/knowledge|conocimiento/.test(path)?'knowledge':/market-hub|centro-de-mercado|favoritos|favorites|saved/.test(path)?'market_hub':/market-intelligence|inteligencia-de-mercado/.test(path)?'intelligence_packages':/listing\/|anuncio\/|\/(?:bank-properties|remates)\/[^/]+/.test(path)?'listing':/buy|comprar|rent-lease|alquilar-arrendar|bank-properties|remates|foreclosures/.test(path)?'marketplace':/^\/(en|es)\/?$/.test(path)?'home':null
 const click=(event:MouseEvent)=>{const control=(event.target as Element)?.closest?.('[data-measure-control]')?.getAttribute('data-measure-control');if(control&&/^[a-z][a-z0-9_]{0,79}$/.test(control))productAction(control,'homepage');const target=(event.target as Element)?.closest?.('a[href]');if(!target)return;try{const u=new URL((target as HTMLAnchorElement).href);if(u.origin!==location.origin)return;const destination=surface(u.pathname),source=surface(path||'/');if(destination)productAction(navigationControl(u.pathname),'navigation');if(!destination||!source)return;const translatedListing=source==='listing'&&destination==='listing'&&path?.split('/')[1]!==u.pathname.split('/')[1]&&path?.split('/').at(-1)===u.pathname.split('/').at(-1)&&/bank-properties|remates/.test(path||'')===/bank-properties|remates/.test(u.pathname);const discovery=translatedListing?internalDiscovery():source==='marketplace'?'marketplace_search':source==='knowledge'?'knowledge':source==='market_hub'?'market_hub':source==='listing'&&destination==='listing'?'related_property':'unknown';noteDiscovery(discovery);emit('tw_navigation',{...context(measurementLocale(path||'/',location.search)),source_surface:source,destination_surface:destination,internal_discovery:discovery},'navigation-intent:'+interactionKey())}catch{}};document.addEventListener('click',click);return()=>document.removeEventListener('click',click)
 },[path,locale])
 useEffect(()=>{const show=()=>setOpen(true);window.addEventListener('tw-measurement-open',show);return()=>window.removeEventListener('tw-measurement-open',show)},[])
 useEffect(()=>{if(profile!=='basic')return;const sync=()=>reconcileStoredRejection();window.addEventListener('storage',sync);return()=>window.removeEventListener('storage',sync)},[profile])
 useEffect(()=>{if(!journeyEnabled)return;const recover=()=>{reconcileJourneyExpiry();if(document.visibilityState==='visible')void flushJourney()};window.addEventListener('pagehide',leaveJourney);window.addEventListener('online',recover);document.addEventListener('visibilitychange',recover);const timer=window.setInterval(()=>{reconcileJourneyExpiry();void flushJourney()},15000);return()=>{clearInterval(timer);window.removeEventListener('pagehide',leaveJourney);window.removeEventListener('online',recover);document.removeEventListener('visibilitychange',recover)}},[journeyEnabled])
 function select(c:Consent){try{if(c!=='unknown'){gaChoose(c);if(c==='granted')gaPage(path||'/')}}catch{}try{choose(c)}finally{setOpen(false)}}
 function close(){dismissConsentPrompt();setOpen(false)}
 const show=ready&&open
 useEffect(()=>{if(!show)return;const prior=document.activeElement as HTMLElement|null;noticeRef.current?.focus();return()=>{if(prior?.isConnected)prior.focus()}},[show])
 function acknowledgeNotice(){try{localStorage.setItem('tw_privacy_notice_ack_v1','1')}catch{}setNoticeAcknowledged(true);select('granted')}
 const notice=ready&&noticeAcknowledged===false&&!show?<PrivacyNotice es={!!es} onContinue={acknowledgeNotice} disabled={false}/>:null
 if(!show)return notice
 return <>{notice}<aside
  className={styles.notice}
  ref={noticeRef}
  tabIndex={-1}
  role="dialog"
  onKeyDown={event => {
    if (event.key === 'Escape') close()
  }}
  aria-label={es ? 'Preferencias de privacidad' : 'Privacy preferences'}
  style={{
    position: 'fixed',
    right: 12,
    zIndex: 10000,
    maxWidth: 560,
    maxHeight: '65vh',
    overflowY: 'auto',
    padding: 16,
    borderRadius: 12,
    background: 'var(--background,#fff)',
    color: 'var(--foreground,#111)',
    border: '1px solid currentColor',
    display: 'flex',
    flexDirection: 'column',
    gap: 12,
    bottom: 170,
    left: 12,
    fontFamily: 'sans-serif',
    fontSize: 14
  }}
>
  <div
    className={styles.choices}
    style={{
      width: '100%',
      flexShrink: 0
    }}
  >
    <button
      className={styles.allow}
      type="button"
      onClick={() => select('granted')}
      style={{
        background: '#ff3b00',
        color: '#111',
        borderColor: '#ff3b00'
      }}
    >
      {es ? 'Permitir estadísticas' : 'Allow analytics'}
    </button>

    <button
      type="button"
      onClick={() => select('denied')}
    >
      {es ? 'Rechazar estadísticas' : 'Decline analytics'}
    </button>
  </div>

  {mode === 'off' && (
    <p>
      {es
        ? 'La analítica opcional no está activa en esta versión.'
        : 'Optional analytics is not active in this version.'}
    </p>
  )}

  <p>
    {es
      ? 'Puede permitir estadísticas opcionales de uso. Rechazarlas no limita las funciones de Twuanis. La publicidad permanece desactivada.'
      : 'You may allow optional usage analytics. Declining does not limit Twuanis features. Advertising remains disabled.'}
  </p>

  {profile === 'full' ? (
    <>
      <p>
        {es
          ? 'Con tu consentimiento para analítica, Twuanis mide el uso del sitio y los resultados confirmados de pagos de Paquetes, acceso e informes analíticos para comprender el rendimiento del servicio. Un identificador autorizado de Google Analytics puede vincular resultados elegibles dentro de tu sesión actual. No transmitimos credenciales de pago, entradas analíticas privadas ni contenido de informes a Google Analytics. Puedes retirar tu consentimiento. La retirada impide nuevas mediciones autorizadas, pero no puede recuperar solicitudes ya transmitidas.'
          : 'With your analytics consent, Twuanis measures website use and confirmed Package payment, access, and analytical report outcomes to understand service performance. A consented Google Analytics identifier may connect eligible outcomes within your current session. We do not transmit payment credentials, private analytical inputs, or report contents to Google Analytics. You may withdraw consent. Withdrawal prevents newly authorized measurement, but cannot recall a request already transmitted.'}
      </p>

      <p>
        {es
          ? 'El permiso de resultados vence en un máximo de 24 horas, sin renovación automática. La elegibilidad termina al vencer el consentimiento o la sesión y nunca supera 72 horas. Los registros operativos del permiso de envío a Google se limitan a siete días; esto no limita el historial propio descrito por separado. Google Analytics tiene una retención configurada de 14 meses.'
          : 'Outcome permission expires within 24 hours, without automatic renewal. Eligibility ends when consent or the session expires and never exceeds 72 hours. Google-delivery permission records are limited to seven days; this does not limit the separately described first-party history. Google Analytics retention is configured to 14 months.'}
      </p>
    </>
  ) : (
    !journeyEnabled && (
      <p>
        {es
          ? 'Las estadísticas opcionales miden páginas, interacción con propiedades, selecciones controladas de búsqueda e interés en algoritmos, ejemplos y Paquetes. Los códigos de campañas de correo aprobados se conservan en esta pestaña hasta 30 minutos de inactividad. Google Analytics utiliza cookies e identificadores seudónimos tras su permiso. Esta opción no vincula su cuenta de Twuanis ni activa resultados comerciales o analíticos.'
          : 'Optional site statistics measure pages, property engagement, controlled search selections, algorithm/example interest and Package selections. Approved email campaign codes are retained for up to 30 minutes of inactivity in this tab. Google Analytics uses cookies and pseudonymous identifiers after your permission. This option does not link your Twuanis account or enable commercial or analytical outcomes.'}
      </p>
    )
  )}

  {journeyEnabled && journeyPolicy && (
    <p>{journeyDisclosure(journeyPolicy, !!es)}</p>
  )}

  {mode === 'local' && (
    <p>
      {es
        ? 'Vista previa local: no se envían datos a Google.'
        : 'Local preview: no data is sent to Google.'}
    </p>
  )}

  {(profile === 'full' || journeyEnabled) &&
    mode !== 'off' &&
    choice === 'granted' &&
    state().auth === 'authenticated' && (
      <div>
        <p>
          {es
            ? mode === 'local'
              ? 'Prueba local opcional: asociar esta cuenta y el identificador de Analytics ya consentido con resultados oficiales durante un máximo de 24 horas. No se envían datos a Google.'
              : 'Permitir la asociación de esta cuenta y su identificador de Analytics autorizado con resultados oficiales durante un máximo de 24 horas, sin renovación automática.'
            : mode === 'local'
              ? 'Optional local test: associate this account and an already consented Analytics identifier with official outcomes for up to 24 hours. No data is sent to Google.'
              : 'Allow this account and its consented Analytics identifier to be associated with official outcomes for up to 24 hours, without automatic renewal.'}
        </p>

        <button
          type="button"
          onClick={() => {
            void grantDurable().then(setDurableStatus)
          }}
        >
          {es
            ? mode === 'local'
              ? 'Permitir prueba local de resultados'
              : 'Permitir medición de resultados'
            : mode === 'local'
              ? 'Allow local outcome test'
              : 'Allow outcome measurement'}
        </button>
      </div>
    )}

  {mode !== 'off' && durableStatus && (
    <p role="status">
      {durableStatus === 'PENDING' ||
      durableStatus === 'REVOCATION_PENDING'
        ? es
          ? 'La retirada está pendiente. Reintente cuando tenga conexión.'
          : 'Withdrawal is pending. Retry when connected.'
        : durableStatus === 'GRANTED'
          ? es
            ? 'La medición de resultados está permitida hasta que venza este permiso.'
            : 'Outcome measurement is allowed until this permission expires.'
          : durableStatus === 'REVOKED'
            ? es
              ? 'Permiso de medición de resultados retirado.'
              : 'Outcome measurement permission withdrawn.'
            : durableStatus === 'MISSING_CONSENTED_CLIENT_ID'
              ? es
                ? 'Analytics se está iniciando. Vuelva a intentarlo en un momento.'
                : 'Analytics is still starting. Try again shortly.'
              : es
                ? 'La medición de resultados no está disponible. Las funciones de Twuanis siguen disponibles.'
                : 'Outcome measurement is unavailable. Twuanis functions remain available.'}
    </p>
  )}

  {mode !== 'off' &&
    (durableStatus === 'PENDING' ||
      durableStatus === 'REVOCATION_PENDING') && (
      <button
        type="button"
        onClick={() => {
          void withdrawDurable().then(setDurableStatus)
        }}
      >
        {es ? 'Reintentar retiro' : 'Retry withdrawal'}
      </button>
    )}

  {choice === 'granted' && (
    <button
      type="button"
      onClick={() => select('denied')}
    >
      {es ? 'Retirar consentimiento' : 'Withdraw consent'}
    </button>
  )}

  {privacyDraftVisible && (
    <a href={es ? '/es/privacidad' : '/en/privacy'}>
      {es ? 'Aviso de privacidad' : 'Privacy notice'}
    </a>
  )}

  {(profile === 'full' ||
    journeyEnabled ||
    journeyRightsEnabled) && (
      <PrivacyRightsPanel es={!!es} />
    )}

  <a href={es ? '/soporte/ayuda' : '/support/help'}>
    {es ? 'Ayuda y soporte' : 'Help and support'}
  </a>

  <button type="button" onClick={close}>
    {es ? 'Cerrar' : 'Close'}
  </button>
</aside></>
}

function PrivacyNotice({es,onContinue,disabled}:{es:boolean;onContinue:()=>void;disabled:boolean}) {
 return <aside className={styles.information} aria-label={es?'Datos y privacidad':'Data & Privacy'}>
  <strong>{es?'Datos y privacidad':'Data & Privacy'}</strong>
  <p>{es?'Twuanis es una empresa de datos, análisis y algoritmos inmobiliarios. Los datos son esenciales para nuestra actividad.':'Twuanis is a real estate data, analytics and algorithm company. Data is essential to our business.'}</p>
  <p>{es?'Recopilamos información sobre tu actividad en nuestro sitio web y tu ubicación general.':'We collect information about your activity on our website and your general location.'}</p>
  <p>{es?'Al hacer clic en Continuar, aceptas esta recopilación de datos.':'By clicking Continue, you agree to this data collection.'}</p>
  <a href={es?'/es/privacidad':'/en/privacy'}>{es?'Más información':'More information'}</a>
  <button className={styles.continue} type="button" disabled={disabled} onClick={onContinue}>{es?'Continuar':'Continue'}</button>
 </aside>
}
