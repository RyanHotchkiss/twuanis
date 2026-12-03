import Link from 'next/link'
import JsonLd from './JsonLd'
import {buildBreadcrumbList} from '@/lib/schema-engine'

type Crumb={name:string;url:string}
export default function PublicBreadcrumbs({items,language}:{items:Crumb[];language:'en'|'es'}){
 const absolute=items.map(item=>({...item,url:`https://twuanis.com${item.url}`}))
 return <><nav aria-label={language==='es'?'Ruta de navegación':'Breadcrumb'}><ol style={{display:'flex',flexWrap:'wrap',gap:'.5rem',listStyle:'none',padding:0,margin:'1rem 0'}}>{items.map((item,index)=><li key={item.url}>{index>0&&<span aria-hidden="true">› </span>}{index===items.length-1?<span aria-current="page">{item.name}</span>:<Link href={item.url}>{item.name}</Link>}</li>)}</ol></nav><JsonLd data={{'@context':'https://schema.org',...buildBreadcrumbList(absolute)}}/></>
}
