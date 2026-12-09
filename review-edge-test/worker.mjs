// Temporary synthetic test Worker only. No production binding, no moderation API.
import {list,submit} from '../review-service/worker.mjs';
const enc=new TextEncoder(), BASE={'Cache-Control':'no-store','X-Content-Type-Options':'nosniff','X-Robots-Tag':'noindex, nofollow','Referrer-Policy':'no-referrer','X-Frame-Options':'DENY'};
const json=(body,status=200,extra={})=>new Response(JSON.stringify(body),{status,headers:{...BASE,'Content-Type':'application/json; charset=utf-8',...extra}});
const deny=(status=403)=>json({error:status===503?'unavailable':'forbidden'},status);
const SITE=/^[A-Za-z0-9_-]{10,100}$/, HEX=/^[0-9a-f]{64}$/;
const HOST='https://tyme-reader-reviews-test.willsmynamelb.workers.dev';
const COOKIE='__Host-tyme-test', TTL=1800, ALG={name:'HMAC',hash:'SHA-256'};
const hex=bytes=>Array.from(new Uint8Array(bytes),x=>x.toString(16).padStart(2,'0')).join('');
const unhex=s=>Uint8Array.from(s.match(/../g),x=>parseInt(x,16));
const key=(secret,usage)=>crypto.subtle.importKey('raw',unhex(secret),ALG,false,usage);
const message=(window,until,nonce)=>enc.encode('tyme-edge-session-v2|'+HOST+'|'+window+'|'+until+'|'+nonce);
async function matches(supplied,secret){
  if(!HEX.test(supplied)||!HEX.test(secret))return false;
  const m=enc.encode('tyme-edge-login-v2');
  const signature=await crypto.subtle.sign('HMAC',await key(supplied,['sign']),m);
  return crypto.subtle.verify('HMAC',await key(secret,['verify']),signature,m);
}
async function mint(secret,expiry,now){
  const until=Math.min(Math.floor(expiry/1000),Math.floor(now/1000)+TTL);
  const nonce=hex(crypto.getRandomValues(new Uint8Array(16)));
  const sig=hex(await crypto.subtle.sign('HMAC',await key(secret,['sign']),message(expiry,until,nonce)));
  return COOKIE+'='+until+'.'+nonce+'.'+sig+'; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age='+Math.max(0,until-Math.floor(now/1000));
}
const clearCookie=COOKIE+'=; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=0';
async function authorized(req,secret,expiry,now){
  const raw=req.headers.get('Cookie')||'';
  if(raw.length>4096)return false;
  const matches=raw.split(';').map(x=>x.trim()).filter(x=>x.startsWith(COOKIE+'='));
  if(matches.length!==1)return false;
  const v=matches[0].slice(COOKIE.length+1).match(/^([0-9]{1,12})\.([0-9a-f]{32})\.([0-9a-f]{64})$/);
  if(!v)return false;
  const until=Number(v[1]),current=Math.floor(now/1000);
  if(!Number.isSafeInteger(until)||until<=current||until>Math.floor(expiry/1000)||until-current>TTL)return false;
  return crypto.subtle.verify('HMAC',await key(secret,['verify']),unhex(v[3]),message(expiry,until,v[2]));
}
async function readBody(req,limit){
  const reader=req.body?.getReader();if(!reader)throw Error('body');
  let n=0;const parts=[];for(;;){const {done,value}=await reader.read();if(done)break;n+=value.length;if(n>limit){await reader.cancel();throw Error('size')}parts.push(value)}
  const bytes=new Uint8Array(n);let at=0;for(const p of parts){bytes.set(p,at);at+=p.length}
  return new TextDecoder('utf-8',{fatal:true}).decode(bytes);
}
function loginPage(status=200,error=''){
  const nonce=crypto.randomUUID().replaceAll('-','');
  const content='<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>T.Y.M.E. private test sign-in</title><style nonce="'+nonce+'">*{box-sizing:border-box}body{font:1rem/1.55 system-ui;max-width:32rem;margin:2rem auto;padding:0 1rem;background:#fff;color:#153b3d}label{display:block;font-weight:600}input,button{font:inherit;min-height:48px;max-width:100%}input{width:100%;border:1px solid #526c6e;border-radius:.35rem;padding:.6rem;margin:.35rem 0}button{padding:.5rem 1rem;border:1px solid #153b3d;border-radius:.35rem;background:#153b3d;color:#fff;margin:.5rem 0}#toggle{background:#fff;color:#153b3d}input:focus-visible,button:focus-visible{outline:3px solid #245d60;outline-offset:2px}#error{color:#962a25;overflow-wrap:anywhere}</style><main><h1>Private T.Y.M.E. test</h1><p>Enter your temporary access key. No username is needed.</p><form method="post" action="/login" autocomplete="off"><label for="password">Temporary access key</label><input id="password" name="password" type="password" required maxlength="96" autocomplete="off" autocapitalize="none" autocorrect="off" spellcheck="false" aria-describedby="hint error"><p id="hint">Use the 64-character key installed as TEST_ACCESS_SECRET, not either Turnstile key.</p><button id="toggle" type="button" aria-pressed="false">Show key</button><p id="error" role="alert">'+error+'</p><button type="submit">Sign in</button></form></main><script nonce="'+nonce+'">const p=document.querySelector("#password"),b=document.querySelector("#toggle");b.onclick=()=>{const show=p.type==="password";p.type=show?"text":"password";b.textContent=show?"Hide key":"Show key";b.setAttribute("aria-pressed",String(show))};</script></html>';
  return new Response(content,{status,headers:{...BASE,'Content-Type':'text/html; charset=utf-8','Referrer-Policy':'same-origin','Content-Security-Policy':"default-src 'none'; script-src 'nonce-"+nonce+"'; style-src 'nonce-"+nonce+"'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'"}});
}
const redirect=(cookie)=>new Response(null,{status:303,headers:{...BASE,Location:'/', 'Set-Cookie':cookie}});
async function login(req,secret,expiry,now){
  if(!/^application\/x-www-form-urlencoded(?:\s*;|$)/i.test(req.headers.get('Content-Type')||''))return loginPage(400,'Sign-in request format is invalid. Open the sign-in page again.');
  let values;try{values=new URLSearchParams(await readBody(req,1024))}catch{return loginPage(400,'Sign-in request is invalid. Try pasting the key again.')}
  if([...values.keys()].length!==1||!values.has('password'))return loginPage(400,'Enter only your temporary access key.');
  const supplied=values.get('password').trim().toLowerCase();
  if(!HEX.test(supplied))return loginPage(400,'The access key must contain 64 hexadecimal characters (0–9 or A–F). Check that you copied the full key.');
  if(!await matches(supplied,secret))return loginPage(401,'The key does not match the installed access key. Verify that you selected the correct saved key.');
  return redirect(await mint(secret,expiry,now));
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
  const script="const status=document.querySelector('#status'),sample=document.querySelector('#sample'),send=document.querySelector('#send'),replay=document.querySelector('#replay'),invalid=document.querySelector('#invalid'),race=document.querySelector('#race');let token='',previous='',busy=false,widget;function controls(){send.disabled=busy||!token;replay.disabled=busy||!previous;invalid.disabled=busy;race.disabled=busy||!token}window.tymeReady=()=>{widget=turnstile.render('#challenge',{sitekey:"+JSON.stringify(key)+",action:'reader_review',callback:t=>{token=t;controls()},'expired-callback':()=>{token='';controls()},'error-callback':()=>{token='';controls();status.textContent='Verification unavailable'}})};async function run(t,remember){if(busy||!t)return;busy=true;controls();status.textContent='Checking…';try{const r=await fetch('/reviews',{method:'POST',credentials:'same-origin',cache:'no-store',headers:{'Content-Type':'application/json'},body:JSON.stringify({sample:Number(sample.value),token:t})});if(r.status===401){status.textContent='Your test session expired. Reload this page and sign in again.';return}const d=await r.json();status.textContent='HTTP '+r.status+' — '+(d.status||d.error||'unknown');if(remember&&r.status===201)previous=t}catch{status.textContent='Could not confirm the result. Check D1 Studio before retrying.'}finally{busy=false;if(remember){token='';if(widget!==undefined)turnstile.reset(widget)}controls()}}send.onclick=()=>run(token,true);replay.onclick=()=>run(previous,false);invalid.onclick=()=>run('invalid-synthetic-token',false);race.onclick=async()=>{if(busy||!token)return;busy=true;controls();status.textContent='Testing simultaneous submissions…';const t=token;try{const results=await Promise.all([5,6].map(async n=>{const r=await fetch('/reviews',{method:'POST',credentials:'same-origin',cache:'no-store',headers:{'Content-Type':'application/json'},body:JSON.stringify({sample:n,token:t})});const d=await r.json();return 'Sample '+n+': HTTP '+r.status+' — '+(d.status||d.error||'unknown')}));status.textContent=results.join(' | ')}catch{status.textContent='Could not confirm both results. Check D1 Studio before retrying.'}finally{busy=false;token='';if(widget!==undefined)turnstile.reset(widget);controls()}};controls();";
  const options=[1,2,3,4,5,6].map(n=>'<option value="'+n+'">Synthetic sample '+n+'</option>').join('');
  const html='<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>T.Y.M.E. isolated review test</title><style nonce="'+nonce+'">body{font:1rem/1.5 system-ui;max-width:36rem;margin:1.5rem auto;padding:0 1rem;color:#153b3d;background:#fff}button,select,a{font:inherit;min-height:44px}button,select{max-width:100%;margin:.35rem 0}button{padding:.5rem}a:focus-visible,button:focus-visible,select:focus-visible{outline:3px solid #123c3e}#challenge{max-width:100%}#status{overflow-wrap:anywhere}</style><h1>Isolated reader review test</h1><p>Private synthetic records only. No real reader content can be entered. This is not the live website.</p><label for="sample">Fixed sample</label><br><select id="sample">'+options+'</select><div id="challenge"></div><p><button id="send" disabled>Submit verified sample</button> <button id="replay" disabled>Retry last accepted token</button> <button id="invalid">Test invalid token</button> <button id="race" disabled>Test simultaneous token reuse (samples 5 and 6)</button></p><p id="status" role="status" aria-live="polite">Waiting for verification.</p><p><a href="/reviews">Inspect published test records</a></p><p>Approve or remove samples only in the separate D1 Studio database. Sign out when finished.</p><form method="post" action="/logout"><button type="submit">Sign out</button></form><script nonce="'+nonce+'">'+script+'</script><script nonce="'+nonce+'" src="https://challenges.cloudflare.com/turnstile/v0/api.js?onload=tymeReady&amp;render=explicit" async defer></script></html>';
  return new Response(html,{headers:{...BASE,'Content-Type':'text/html; charset=utf-8','Referrer-Policy':'same-origin','Content-Security-Policy':"default-src 'none'; script-src 'nonce-"+nonce+"' https://challenges.cloudflare.com; style-src 'nonce-"+nonce+"'; frame-src https://challenges.cloudflare.com; connect-src 'self' https://challenges.cloudflare.com; frame-ancestors 'none'; base-uri 'none'; form-action 'self'"}});
}
export default {async fetch(req,env){
  try{
    const url=new URL(req.url),origin=req.headers.get('Origin');
    const now=Date.now(),expiry=Date.parse(env.TEST_EXPIRES_AT||'');
    if(env.TEST_ENABLED!=='true'||!Number.isFinite(expiry)||expiry<=now||expiry-now>86400000||env.DB||!env.TEST_DB)return deny(503);
    if(url.origin!==HOST||url.searchParams.has('password')||url.searchParams.has('token'))return deny();
    if(origin&&origin!==HOST)return deny();
    if(typeof env.TEST_ACCESS_SECRET!=='string'||!HEX.test(env.TEST_ACCESS_SECRET))return loginPage(503,'Test access configuration is unavailable. Contact the project administrator.');
    if(req.method==='POST'&&origin!==HOST)return deny();
    if(url.pathname==='/login'&&req.method==='POST')return await login(req,env.TEST_ACCESS_SECRET,expiry,now);
    if(url.pathname==='/logout'&&req.method==='POST')return redirect(clearCookie);
    if(!await authorized(req,env.TEST_ACCESS_SECRET,expiry,now)){
      if(req.method==='GET'&&url.pathname==='/')return loginPage();
      return json({error:'authentication_required'},401);
    }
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
