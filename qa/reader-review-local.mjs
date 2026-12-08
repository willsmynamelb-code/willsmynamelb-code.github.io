// Local-only integration entry. Never deploy this file or expose the dev server.
import {list,submit} from '../review-service/worker.mjs';
const ORIGIN='http://localhost:8787';
const headers={'Cache-Control':'no-store','X-Content-Type-Options':'nosniff','X-Robots-Tag':'noindex, nofollow','Referrer-Policy':'no-referrer'};
const deny=(status=403)=>new Response(null,{status,headers});
function page(key){
  if(typeof key!=='string'||!/^[A-Za-z0-9_-]{10,100}$/.test(key))return deny(503);
  const nonce=crypto.randomUUID().replaceAll('-','');
  const script="let token='';const send=document.querySelector('#send'),status=document.querySelector('#status');window.ready=()=>{turnstile.render('#challenge',{sitekey:"+JSON.stringify(key)+",action:'reader_review',callback:t=>{token=t;send.disabled=false},'expired-callback':()=>{token='';send.disabled=true},'error-callback':()=>{token='';send.disabled=true;status.textContent='Challenge unavailable'}})};send.addEventListener('click',async()=>{if(!token)return;send.disabled=true;try{const r=await fetch('/reviews',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({token})});status.textContent='Test response: '+r.status+' '+JSON.stringify(await r.json())}catch{status.textContent='Test request failed'}finally{token='';turnstile.reset()}});";
  return new Response('<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Local synthetic review test</title><h1>Local synthetic review test</h1><p>Test database only. No personal information.</p><div id="challenge"></div><button id="send" disabled>Submit synthetic review</button><p id="status" role="status"></p><a href="/reviews">Inspect test listing</a><script nonce="'+nonce+'">'+script+'</script><script nonce="'+nonce+'" src="https://challenges.cloudflare.com/turnstile/v0/api.js?onload=ready&amp;render=explicit" async defer></script></html>',{headers:{...headers,'Content-Type':'text/html; charset=utf-8','Content-Security-Policy':"default-src 'none'; script-src 'nonce-"+nonce+"' https://challenges.cloudflare.com; frame-src https://challenges.cloudflare.com; connect-src 'self' https://challenges.cloudflare.com; frame-ancestors 'none'; base-uri 'none'; form-action 'none'"}});
}
export default {async fetch(req,env){
  try{
    const u=new URL(req.url);
    if(u.origin!==ORIGIN||env.LOCAL_SYNTHETIC_TEST!=='true'||env.DB||!env.TEST_DB||!env.TEST_TURNSTILE_SECRET||typeof env.TEST_HMAC_SECRET!=='string'||env.TEST_HMAC_SECRET.length<32)return deny();
    if(req.headers.has('origin')&&req.headers.get('origin')!==ORIGIN)return deny();
    const active={DB:env.TEST_DB,TURNSTILE_SECRET:env.TEST_TURNSTILE_SECRET,REVIEW_HMAC_SECRET:env.TEST_HMAC_SECRET};
    if(u.pathname==='/'&&req.method==='GET')return page(env.TEST_TURNSTILE_SITE_KEY);
    if(u.pathname!=='/reviews')return deny(404);
    if(req.method==='GET')return list(req,active,headers);
    if(req.method!=='POST'||req.headers.get('origin')!==ORIGIN||!/^application\/json(?:;|$)/i.test(req.headers.get('content-type')||''))return deny();
    // Bounded token-only input; never persist caller-provided review content.
    const reader=req.body?.getReader();if(!reader)return deny(400);
    let n=0,parts=[];for(;;){const {done,value}=await reader.read();if(done)break;n+=value.length;if(n>4096){await reader.cancel();return deny(400)}parts.push(value)}
    const bytes=new Uint8Array(n);let at=0;for(const part of parts){bytes.set(part,at);at+=part.length}
    const x=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));
    if(!x||Object.keys(x).join(',')!=='token'||typeof x.token!=='string')return deny(400);
    const synthetic=new Request(ORIGIN+'/reviews',{method:'POST',headers:{'Content-Type':'application/json','CF-Connecting-IP':'192.0.2.10'},body:JSON.stringify({rating:3,displayName:'TEST ONLY',comment:'Synthetic test '+crypto.randomUUID(),consent:true,token:x.token})});
    return await submit(synthetic,active,headers,ORIGIN,new Set(['localhost']));
  }catch{return deny(503)}
}};
