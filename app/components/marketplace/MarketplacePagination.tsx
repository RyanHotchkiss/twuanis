'use client'
import Link from 'next/link'
import {marketplacePageNumbers,marketplacePageSizes} from '@/lib/marketplace-pagination'
export default function MarketplacePagination({page,pageSize,total,language,onPage,onSize,loading=false,crawlPath}:{page:number;pageSize:number;total:number;language:'en'|'es';onPage:(p:number)=>void;onSize:(n:number)=>void;loading?:boolean;crawlPath?:string}){
 const es=language==='es',last=Math.max(1,Math.ceil(total/pageSize));const style={border:'1px solid var(--border)',background:'var(--surface)',color:'var(--foreground)',borderRadius:999,padding:'10px 14px',cursor:'pointer'}
 const href=(n:number)=>crawlPath+(n===1?'':`?page=${n}`)
 const control=(n:number,label:React.ReactNode,disabled:boolean,active=false)=>crawlPath&&!disabled?<Link prefetch={false} href={href(n)} style={{...style,textDecoration:'none',borderColor:active?'#ff3b00':'var(--border)',color:active?'#ff3b00':'var(--foreground)'}} aria-label={(es?'Página ':'Page ')+n} aria-current={active?'page':undefined}>{label}</Link>:<button style={{...style,borderColor:active?'#ff3b00':'var(--border)',color:active?'#ff3b00':'var(--foreground)'}} aria-label={(es?'Página ':'Page ')+n} aria-current={active?'page':undefined} disabled={loading||disabled} onClick={()=>onPage(n)}>{label}</button>
 return <nav aria-label={es?'Paginación de propiedades':'Listing pagination'} style={{display:'flex',alignItems:'center',justifyContent:'center',gap:8,flexWrap:'wrap',marginTop:24}}>
 <label>{es?'Propiedades por página':'Listings per page'} <select aria-label={es?'Propiedades por página':'Listings per page'} value={pageSize} onChange={e=>onSize(Number(e.target.value))} style={style}>{marketplacePageSizes.map(n=><option key={n} value={n}>{n}</option>)}</select></label>
 {total>0&&<>
 {control(page-1,<>‹ {es?'Anterior':'Previous'}</>,page<=1)}
 {marketplacePageNumbers(page,total,pageSize).map(n=><span key={n}>{control(n,n,false,n===page)}</span>)}
 {control(page+1,<>{es?'Siguiente':'Next'} ›</>,page>=last)}
 </>}
 </nav>
}
