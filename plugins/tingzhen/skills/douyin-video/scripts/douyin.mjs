// On-demand public Douyin share importer. Node 20+. No browser data or credentials.
import fs from 'node:fs';
import {readPlayer,interval} from './browser.mjs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {randomUUID} from 'node:crypto';
import {Readable,Transform} from 'node:stream';
import {pipeline} from 'node:stream/promises';
const PAGES = new Set(['jingxuan.douyin.com','v.douyin.com','www.douyin.com','douyin.com','m.douyin.com',
 'www.iesdouyin.com','iesdouyin.com','m.iesdouyin.com','v.iesdouyin.com']);
const CDNS = ['douyinvod.com','douyinpic.com','douyincdn.com','bytecdn.cn','byteimg.com','douyinstatic.com'];
const LIMIT = 512*1024*1024, HTML_LIMIT=8*1024*1024;
const idRE=/^\d{10,24}$/;
const decoded=s=>String(s||'').replace(/&amp;/gi,'&').replace(/&#(?:x2f|47);/ig,'/').replace(/&quot;/gi,'"').replace(/&#39;/g,"'").replace(/&lt;/gi,'<').replace(/&gt;/gi,'>');
const clean=(s,n=200)=>typeof s==='string'?decoded(s).replace(/[\u0000-\u001F\u007F]/g,' ').replace(/\s+/g,' ').trim().slice(0,n):'';
export function safeURL(raw, media=false, base=undefined){
  let u;try{u=new URL(raw,base)}catch{return null}
  if(u.protocol!=='https:'||u.username||u.password||u.port||u.href.length>8192)return null;
  if(PAGES.has(u.hostname)||(media&&CDNS.some(h=>h===u.hostname||u.hostname.endsWith('.'+h))))return u;
  return null;
}
function getId(u){
 const k=u?.pathname.match(/^\/(?:(?:share|m)\/)?(?:video|note)\/(\d{10,24})(?:\/|$)/)?.[1]||u?.searchParams.get('modal_id')||u?.searchParams.get('aweme_id');
 return idRE.test(k)?k:null;
}
function canonical(id){return 'https://www.douyin.com/video/'+id}
export function parseShares(text){
 const items=new Map();
 for(const raw of decoded(text).match(/https?:\/\/[A-Za-z0-9._~:/?#@!$&'()*+,;=%\[\]-]+/gi)||[]){
  const s=raw.replace(/[.,;!')\]]+$/,'').replace(/^http:\/\//i,'https://');
  const u=safeURL(s);if(!u)continue;
  const id=getId(u),note=/^\/(?:(?:share|m)\/)?note\//.test(u.pathname);
  if(id){
    const url=note?'https://www.douyin.com/note/'+id:canonical(id);
    items.set(url,{url,id,kind:note?'note':'video'});
  }else if(u.hostname.startsWith('v.')&&/^\/[a-zA-Z0-9_-]{2,160}\/?$/.test(u.pathname)){
    const url=u.origin+u.pathname;items.set(url,{url,id:null,kind:'short'});
  }
 }
 return [...items.values()];
}
function attrs(tag){
 const a=Object.create(null);
 for(const m of tag.matchAll(/([a-zA-Z0-9:_-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g))a[m[1].toLowerCase()]=decoded(m[2]??m[3]??m[4]);
 return a;
}
function parseJson(s){try{return JSON.parse(s)}catch{return null}}
function unpack(s){
 s=s.trim();
 if(s.startsWith('%7B')||s.startsWith('%5B')){try{s=decodeURIComponent(s)}catch{return null}}
 // Keep long numeric work IDs as strings. Never evaluate page scripts.
 return parseJson(s.replace(/("(?:aweme_id|awemeId|item_id|itemId)"\s*:\s*)(\d{10,24})(?=[,}\s])/g,'$1"$2"'));
}
export function inspectPage(html,page,id){
 const meta=Object.create(null);let blocked=false;
 for(const m of html.matchAll(/<meta\b[^>]{1,20000}>/gi)){
   const a=attrs(m[0]); if(a.content)meta[(a.property||a.name||'').toLowerCase()]=a.content;
 }
 let title=clean(meta['og:title']||html.match(/<title\b[^>]*>([^<]*)<\/title>/i)?.[1]),author=clean(meta.author,80),seconds=null;
 const sources=new Set();
 const offer=(x)=>{if(typeof x!=='string'||!x.trim())return;const u=safeURL(decoded(x),true,page);
   if(u&&!PAGES.has(u.hostname))sources.add(u.href);
   else if(u&&(/\.(mp4|webm)$/i.test(u.pathname)||/\/(?:play|video\/play)\//.test(u.pathname)))sources.add(u.href)};
 const declared=safeURL(meta['og:url']||'',false,page);if(id&&getId(declared)&&getId(declared)!==id)return {title:'',author:'',seconds,sources:[],blocked:true};
 for(const f of ['og:video:secure_url','og:video:url','og:video','twitter:player:stream'])offer(meta[f]);
 const tags=[...html.matchAll(/<video\b[^>]*>/gi)];if(tags.length===1){offer(attrs(tags[0][0]).src);
   const fragment=html.slice(tags[0].index).split(/<\/video\s*>/i,1)[0];for(const m of fragment.matchAll(/<source\b[^>]*>/ig))offer(attrs(m[0]).src)}
 const roots=[];
 for(const m of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)){
  const a=attrs(m[1]);let data=m[2].trim();
  if(/^(application\/(ld\+)?json)$/i.test(a.type)||/^(RENDER_DATA|__NEXT_DATA__|__UNIVERSAL_DATA_FOR_REHYDRATION__)$/i.test(a.id)){
    roots.push(unpack(data));continue
  }
  const r=data.match(/^(?:window\.)?_(?:ROUTER_DATA|_INITIAL_STATE__)\s*=\s*([\s\S]*?)\s*;?$/);
  if(r)roots.push(unpack(r[1]));
 }
 let count=0;
 function walk(o,depth){
   if(!o||typeof o!=='object'||depth>18||++count>35000)return;
   if(o['@type']==='VideoObject'&&depth<=3){
     let declaredId=getId(safeURL(o.url||'',false,page));if(declaredId&&id&&declaredId!==id)return;
     title=title||clean(o.name);author=author||clean(o.author?.name,80);offer(o.contentUrl);
   }
   const aid=o.aweme_id??o.awemeId??o.item_id??o.itemId;
   if(aid!=null&&id&&String(aid)!==id)return;
   if(id&&String(aid)===id){
     const v=o.video;title=clean(o.desc)||title;author=clean(o.author?.nickname,80)||author;
     if(o.status?.is_private===true||o.status?.is_delete===true||o.is_prohibited||o.video_control?.allow_download===false||o.videoControl?.allowDownload===false)blocked=true;
     if(v){
       if(typeof v.duration==='number'&&v.duration>0)seconds=v.duration/1000;
       for(const a of [v.download_addr,v.downloadAddr,v.play_addr,v.playAddr]){
         if(typeof a==='string')offer(a);
         const list=a?.url_list||a?.urlList;if(Array.isArray(list))for(const entry of list.slice(0,3))offer(entry)
       }
     }
     return
   }
   for(const v of Object.values(o))if(v&&typeof v==='object')walk(v,depth+1);
 }
 for(const root of roots)walk(root,0);
 if(/^(安全验证|登录|访问验证|验证中心)/.test(title)||/验证码|安全验证/.test(title))blocked=true;
 return {title,author,seconds,sources:blocked?[]:[...sources].slice(0,3),blocked};
}
async function get(raw,media,request){
 let cur=safeURL(raw,media);const signal=AbortSignal.timeout(media?120000:18000);
 for(let i=0;i<7&&cur;i++){
  const resp=await request(cur,{signal,redirect:'manual',credentials:'omit',headers:{accept:media?'video/mp4,video/webm,application/octet-stream':'text/html,application/xhtml+xml','accept-language':'zh-CN,zh;q=0.9'}});
  if([301,302,303,307,308].includes(resp.status)){
    const next=resp.headers.get('location');await resp.body?.cancel();cur=next?safeURL(next,media,cur):null;continue
  }
  if(resp.status!==200||!resp.body){await resp.body?.cancel();throw Error([401,403,429].includes(resp.status)?'restricted':'unavailable')}
  return {u:cur,resp}
 }
 throw Error('unsupported_redirect')
}
async function htmlText(resp){
 let total=0,arr=[];
 for await (const chunk of resp.body){total+=chunk.length;if(total>HTML_LIMIT)throw Error('large_page');arr.push(chunk)}
 return Buffer.concat(arr).toString('utf8');
}
function videoKind(buf){
 if(buf.length>=12&&buf.subarray(4,8).toString()==='ftyp'&&!/^(avif|heic|mif1)/.test(buf.subarray(8,12).toString()))return 'mp4';
 if(buf.length>=8&&buf.readUInt32BE(0)===0x1a45dfa3&&buf.subarray(0,256).includes(Buffer.from('webm')))return 'webm';
 return null;
}
export function localFile(file){
 const abs=path.resolve(file);if(!fs.statSync(abs).isFile())throw Error('not a file');
 const fd=fs.openSync(abs,'r'),buf=Buffer.alloc(256);let n;
 try{n=fs.readSync(fd,buf,0,buf.length,0)}finally{fs.closeSync(fd)}
 if(!videoKind(buf.subarray(0,n))||!/\.(mp4|webm)$/i.test(file))return {status:'unsupported_file'};
 return {status:'ready',path:abs}
}
async function save(resp,out,id){
 const size=Number(resp.headers.get('content-length')||0);
 if(size>LIMIT||/^(text\/|application\/(?:json|xml))/i.test(resp.headers.get('content-type')||'')){await resp.body.cancel();throw Error('unsupported')}
 const folder=path.resolve(out);fs.mkdirSync(folder,{recursive:true});
 const base=path.join(folder,(id||'clip')+'-'+randomUUID());const tmp=base+'.part';
 let total=0,head=Buffer.alloc(0);
 try{
   await pipeline(Readable.fromWeb(resp.body),new Transform({transform(data,enc,done){
     total+=data.length;if(total>LIMIT)return done(Error('limit'));
     if(head.length<256)head=Buffer.concat([head,data.subarray(0,256-head.length)]);
     if(head.length>=256&&!videoKind(head))return done(Error('no media'));
     done(null,data)
   }}),fs.createWriteStream(tmp,{flags:'wx'}));
   const type=videoKind(head);
   if(!type||total<1024||(size&&!resp.headers.get('content-encoding')&&total!==size))throw Error('truncated');
   const abs=base+'.'+type;fs.renameSync(tmp,abs);
   return abs
 }finally{fs.rmSync(tmp,{force:true})}
}
async function direct(item,{request=fetch,out='work/douyin-video',info=false,window=null}={}){
 let {url,id,kind}=item;
 if(kind==='note')return {status:'photo_post',url,id};
 const result={status:'needs_file',url,id};
 try{
   const {u,resp}=await get(url,false,request);
   if(/\/note\//.test(u.pathname)){await resp.body.cancel();return {status:'photo_post',url:u.origin+u.pathname,id:getId(u)}}
   const finalId=getId(u);if(id&&finalId!==id){await resp.body.cancel();return result}
   id=finalId||id;
   if(!id){await resp.body.cancel();return result}
   result.url=canonical(id);result.id=id;
   let html=await htmlText(resp),details=inspectPage(html,u,id);
   if(!details.blocked&&!details.sources.length&&u.hostname==='www.douyin.com'&&!info&&!window){
      try{
        const alt=await get('https://www.iesdouyin.com/share/video/'+id+'/',false,request);
        if(getId(alt.u)===id){
          const other=inspectPage(await htmlText(alt.resp),alt.u,id);
          if(other.sources.length||other.blocked||!details.title)details=other;
        }else await alt.resp.body.cancel();
      }catch(e){if(e.message==='restricted')return {...result,reason:'access_or_download_restricted'}}
   }
   if(details.blocked)return {...result,reason:'access_or_download_restricted'};
   for(const k of ['title','author','seconds'])if(details[k])result[k]=details[k];
   if(info)return {...result,status:'metadata_only',has_media_candidate:details.sources.length>0};
   if(window)return {...result,reason:'selected_interval'};
   for(const src of details.sources){
     try{
       const media=await get(src,true,request);
       const local=await save(media.resp,out,id);
       return {...result,path:local,status:'ready',via:'direct',startSeconds:0};
     }catch(e){if(e.message==='restricted')return {...result,reason:'access_or_download_restricted'}}
   }
   return {...result,reason:details.sources.length?'media_unavailable':'no_public_media'};
 }catch(e){return {...result,reason:e.message==='restricted'?'access_or_download_restricted':'page_unavailable'}}
}
export async function resolveOne(item,options={}){
 const original=await direct(item,options);
 const {browser=readPlayer,info=false}=options;
 if(!browser||!original.id||original.status==='ready'||original.status==='photo_post')return original;
 if(original.reason==='access_or_download_restricted')return original;
 if(info&&(original.status!=='metadata_only'||(original.title&&original.author&&original.seconds)))return original;
 if(!info&&!['no_public_media','selected_interval','media_unavailable'].includes(original.reason))return original;
 const result=await browser(original.id,options);
 const {error,...metadata}=result;
 const {reason,status,...source}=original;
 const data={...source,...metadata,via:'browser'};
 if(error)return {...data,status:info?'metadata_only':'needs_file',reason:error,initialReason:reason};
 if(info)return {...data,status:'metadata_only',has_media_candidate:true};
 return {...data,status:'ready'};
}

async function main(){
 let args=process.argv.slice(2);
 if(args[0]==='--local'&&args[1])return localFile(args[1]);
 const parse=args.includes('--parse'),info=args.includes('--info'),noBrowser=args.includes('--no-browser');
 const pos=args.indexOf('--window');let window=null;
 if(pos!==-1){
   window=interval(args[pos+1]||'');
   if(!window||info||parse||noBrowser)return {status:'invalid_window',format:'--window START:END',maxSeconds:600};
   args.splice(pos,2);
 }
 args=args.filter(s=>!['--parse','--info','--no-browser'].includes(s));
 let t=args.join(' ');
 if(!t){if(process.stdin.isTTY)return {status:'no_input'};t=fs.readFileSync(0,'utf8')}
 const found=parseShares(t);
 if(parse||found.length!==1)return {status:!found.length?'no_share':found.length>1?'select_one':'parsed',items:found};
 return await resolveOne(found[0],{info,window,browser:noBrowser?false:readPlayer})
}
if(process.argv[1]&&pathToFileURL(path.resolve(process.argv[1])).href===import.meta.url){
 main().then(x=>console.log(JSON.stringify(x))).catch(()=>{console.log(JSON.stringify({status:'input_or_file_error'}));process.exitCode=1})
}
