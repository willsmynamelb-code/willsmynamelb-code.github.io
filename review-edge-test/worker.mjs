// Temporary synthetic test Worker only. No production binding, no moderation API.
import {list,submit} from '../review-service/worker.mjs';
const enc=new TextEncoder(), BASE={'Cache-Control':'no-store','X-Content-Type-Options':'nosniff','X-Robots-Tag':'noindex, nofollow','Referrer-Policy':'no-referrer','X-Frame-Options':'DENY'};
const json=(body,status=200,extra={})=>new Response(JSON.stringify(body),{status,headers:{...BASE,'Content-Type':'application/json; charset=utf-8',...extra}});
const deny=(status=403)=>json({error:status===503?'unavailable':'forbidden'},status);
const SITE=/^[A-Za-z0-9_-]{10,100}$/, HEX=/^[0-9a-f]{64}$/;
const HOST='https://tyme-reader-reviews-test.willsmynamelb.workers.dev';
async function authorized(req,secret){
  if(typeof secret!=='string'||!HEX.test(secret))return false;
  const raw=req.headers.get('Authorization')||'';
  if(!/^Basic [A-Za-z0-9+/=]{1,160}$/.test(raw))return false;
  let supplied;try{supplied=atob(raw.slice(6))}catch{return false}
  if(!/^tester:[0-9a-f]{64}$/.test(supplied))return false;
  const algorithm={name:'HMAC',hash:'SHA-256'},message=enc.encode('tyme-edge-test-auth-v1');
  const expected=await crypto.subtle.importKey('raw',enc.encode(secret),algorithm,false,['verify']);
  const candidate=await crypto.subtle.importKey('raw',enc.encode(supplied.slice(7)),algorithm,false,['sign']);
  return crypto.subtle.verify('HMAC',expected,await crypto.subtle.sign('HMAC',candidate,message),message);
}
async function bounded(req){
  if(!/^application\/json(?:\s*;|$)/i.test(req.headers.get('Content-Type')||''))throw Error('format');
  const reader=req.body?.getReader();if(!reader)throw Error('body');
  let n=0;const parts=[];for(;;){const {done,value}=await reader.read();if(done)break;n+=value.length;if(n>4096){await reader.cancel();throw Error('size')}parts.push(value)}
  const bytes=new Uint8Array(n);let at=0;for(const p of parts){bytes.set(p,at);at+=p.length}
  const value=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));
  if(!value||Array.isArray(value)||Object.keys(value).sort().join(',')!=='sample,token'||!Number.isInteger(value.sample)||value.sample<1||value.sample>6||typeof value.token!=='string'||value.token.length<1||value.token.length>2048)throw Error('shape');
  return value;
}
function page(key){
  const nonce=crypto.randomUUID().replaceAll('-','');
  const script="const status=document.querySelector('#status'),sample=document.querySelector('#sample'),send=document.querySelector('#send'),replay=document.querySelector('#replay'),invalid=document.querySelector('#invalid');let token='',previous='',busy=false,widget;function controls(){send.disabled=busy||!token;replay.disabled=busy||!previous;invalid.disabled=busy}window.tymeReady=()=>{widget=turnstile.render('#challenge',{sitekey:"+JSON.stringify(key)+",action:'reader_review',callback:t=>{token=t;controls()},'expired-callback':()=>{token='';controls()},'error-callback':()=>{token='';controls();status.textContent='Verification unavailable'}})};async function run(t,remember){if(busy||!t)return;busy=true;controls();status.textContent='Checking…';try{const r=await fetch('/reviews',{method:'POST',credentials:'same-origin',cache:'no-store',headers:{'Content-Type':'application/json'},body:JSON.stringify({sample:Number(sample.value),token:t})});const d=await r.json();status.textContent='HTTP '+r.status+' — '+(d.status||d.error||'unknown');if(remember&&r.status===201)previous=t}catch{status.textContent='Could not confirm the result. Check D1 Studio before retrying.'}finally{busy=false;if(remember){token='';if(widget!==undefined)turnstile.reset(widget)}controls()}}send.onclick=()=>run(token,true);replay.onclick=()=>run(previous,false);invalid.onclick=()=>run('invalid-synthetic-token',false);controls();";
  const options=[1,2,3,4,5,6].map(n=>'<option value="'+n+'">Synthetic sample '+n+'</option>').join('');
  const html='<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>T.Y.M.E. isolated review test</title><style nonce="'+nonce+'">body{font:1rem/1.5 system-ui;max-width:36rem;margin:1.5rem auto;padding:0 1rem;color:#153b3d;background:#fff}button,select,a{font:inherit;min-height:44px}button,select{max-width:100%;margin:.35rem 0}button{padding:.5rem}a:focus-visible,button:focus-visible,select:focus-visible{outline:3px solid #123c3e}#challenge{max-width:100%}#status{overflow-wrap:anywhere}</style><h1>Isolated reader review test</h1><p>Private synthetic records only. No real reader content can be entered. This is not the live website.</p><label for="sample">Fixed sample</label><br><select id="sample">'+options+'</select><div id="challenge"></div><p><button id="send" disabled>Submit verified sample</button> <button id="replay" disabled>Retry last accepted token</button> <button id="invalid">Test invalid token</button></p><p id="status" role="status" aria-live="polite">Waiting for verification.</p><p><a href="/reviews">Inspect published test records</a></p><p>Approve or remove samples only in the separate D1 Studio database. Close the test tab when finished.</p><script nonce="'+nonce+'">'+script+'</script><script nonce="'+nonce+'" src="https://challenges.cloudflare.com/turnstile/v0/api.js?onload=tymeReady&amp;render=explicit" async defer></script></html>';
  return new Response(html,{headers:{...BASE,'Content-Type':'text/html; charset=utf-8','Content-Security-Policy':"default-src 'none'; script-src 'nonce-"+nonce+"' https://challenges.cloudflare.com; style-src 'nonce-"+nonce+"'; frame-src https://challenges.cloudflare.com; connect-src 'self' https://challenges.cloudflare.com; frame-ancestors 'none'; base-uri 'none'; form-action 'none'"}});
}
export default {async fetch(req,env){
  try{
    const url=new URL(req.url),origin=req.headers.get('Origin');
    const now=Date.now(),expiry=Date.parse(env.TEST_EXPIRES_AT||'');
    if(env.TEST_ENABLED!=='true'||!Number.isFinite(expiry)||expiry<=now||expiry-now>86400000||env.DB||!env.TEST_DB)return deny(503);
    if(url.origin!==HOST||url.searchParams.has('password')||url.searchParams.has('token'))return deny();
    if(origin&&origin!==HOST)return deny();
    if(!await authorized(req,env.TEST_ACCESS_SECRET))return json({error:'authentication_required'},401,{'WWW-Authenticate':'Basic realm="TYME synthetic test", charset="UTF-8"'});
    if(typeof env.TEST_HMAC_SECRET!=='string'||!HEX.test(env.TEST_HMAC_SECRET)||env.TEST_HMAC_SECRET===env.TEST_ACCESS_SECRET||typeof env.TEST_TURNSTILE_SECRET!=='string'||!env.TEST_TURNSTILE_SECRET||typeof env.TEST_TURNSTILE_SITE_KEY!=='string'||!SITE.test(env.TEST_TURNSTILE_SITE_KEY))return deny(503);
    if(!['/','/reviews'].includes(url.pathname))return json({error:'not_found'},404);
    const marker=await env.TEST_DB.prepare('SELECT purpose FROM tyme_test_environment WHERE id=1').first();
    if(marker?.purpose!=='tyme-edge-synthetic-only-v1')return deny(503);
    const active={DB:env.TEST_DB,TURNSTILE_SECRET:env.TEST_TURNSTILE_SECRET,REVIEW_HMAC_SECRET:env.TEST_HMAC_SECRET};
    if(req.method==='GET'&&url.pathname==='/')return page(env.TEST_TURNSTILE_SITE_KEY);
    if(req.method==='GET'&&url.pathname==='/reviews')return await list(req,active,BASE);
    if(req.method!=='POST'||url.pathname!=='/reviews')return json({error:'method_not_allowed'},405);
    if(origin!==HOST)return deny();
    const ip=req.headers.get('CF-Connecting-IP');if(!ip)return deny(503);
    let x;try{x=await bounded(req)}catch{return json({error:'invalid_submission'},400)}
    const internal=new Request(HOST+'/reviews',{method:'POST',headers:{'Content-Type':'application/json','CF-Connecting-IP':ip},body:JSON.stringify({rating:x.sample===1?1:5,displayName:'TEST ONLY',comment:'Synthetic review sample '+x.sample,consent:true,token:x.token})});
    return await submit(internal,active,BASE,HOST,new Set([url.hostname]));
  }catch{return deny(503)}
}};
