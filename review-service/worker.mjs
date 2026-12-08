// T.Y.M.E. review service. Disabled unless explicitly configured; deployment requires separate approval.
const ORIGINS = new Set(['https://tymetobegin.com','https://www.tymetobegin.com']);
const HOSTS = new Set(['tymetobegin.com','www.tymetobegin.com']);
// Restrict both modes to the exact approved Worker hostname; previews and aliases fail closed.
function workerOrigin(value){
  if(typeof value!=='string')return null;
  try{const u=new URL(value);return u.origin===value&&u.protocol==='https:'&&/^tyme-reader-reviews\.[a-z0-9-]+\.workers\.dev$/.test(u.hostname)?u.origin:null}catch{return null}
}
const PAGE_SIZE = 2;
const MAX_BODY = 8192;
const SORT = Object.freeze({newest:'published_at DESC,id DESC',highest:'rating DESC,published_at DESC,id DESC',lowest:'rating ASC,published_at DESC,id DESC'});
const enc = new TextEncoder();
const base = {'Cache-Control':'no-store','X-Content-Type-Options':'nosniff','X-Robots-Tag':'noindex, nofollow','Referrer-Policy':'no-referrer'};
const json = (value,status=200,headers={}) => new Response(JSON.stringify(value),{status,headers:{...base,'Content-Type':'application/json; charset=utf-8',...headers}});
const fail = (code,status,headers={}) => json({error:code},status,headers);
const cors = origin => ORIGINS.has(origin)?{'Access-Control-Allow-Origin':origin,'Vary':'Origin'}:{'Vary':'Origin'};
const plain = (value,max) => typeof value==='string' && value.length<=max && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u.test(value);
async function body(req) {
  if(!/^application\/json(?:\s*;|$)/i.test(req.headers.get('content-type')||'')) throw new Error('content-type');
  const reader=req.body?.getReader(); if(!reader) throw new Error('body');
  let length=0; const parts=[];
  for(;;){const {done,value}=await reader.read(); if(done)break; length+=value.length; if(length>MAX_BODY){await reader.cancel();throw new Error('size')} parts.push(value);}
  const bytes=new Uint8Array(length);let at=0;for(const part of parts){bytes.set(part,at);at+=part.length;}
  const obj=JSON.parse(new TextDecoder('utf-8',{fatal:true,ignoreBOM:false}).decode(bytes));
  if(!obj||typeof obj!=='object'||Array.isArray(obj))throw new Error('shape'); return obj;
}
async function hash(secret,value){
  const key=await crypto.subtle.importKey('raw',enc.encode(secret),{name:'HMAC',hash:'SHA-256'},false,['sign']);
  return [...new Uint8Array(await crypto.subtle.sign('HMAC',key,enc.encode(value)))].map(x=>x.toString(16).padStart(2,'0')).join('');
}
function b64(value){return Uint8Array.from(atob(value.replace(/-/g,'+').replace(/_/g,'/')),c=>c.charCodeAt(0))}
async function adminAuthorized(req,env){
  try {
    const issuer=env.ACCESS_ISSUER;
    if(typeof issuer!=='string'||!/^https:\/\/[a-z0-9-]+\.cloudflareaccess\.com$/.test(issuer)||!env.ACCESS_AUDIENCE||!env.ADMIN_EMAIL)return false;
    const token=req.headers.get('Cf-Access-Jwt-Assertion')||'';if(token.length>10000)return false;
    const parts=token.split('.');if(parts.length!==3)return false;
    const [h,p,s]=parts;const header=JSON.parse(new TextDecoder().decode(b64(h)));const payload=JSON.parse(new TextDecoder().decode(b64(p)));
    const now=Math.floor(Date.now()/1000);
    if(header.alg!=='RS256'||typeof header.kid!=='string'||payload.iss!==issuer||!Array.isArray(payload.aud)||!payload.aud.includes(env.ACCESS_AUDIENCE)||!Number.isFinite(payload.exp)||payload.exp<=now||!Number.isFinite(payload.iat)||payload.iat>now+60||(payload.nbf!=null&&(!Number.isFinite(payload.nbf)||payload.nbf>now))||typeof payload.email!=='string'||payload.email.toLowerCase()!==env.ADMIN_EMAIL.toLowerCase())return false;
    const res=await fetch(issuer+'/cdn-cgi/access/certs',{redirect:'error',signal:AbortSignal.timeout(5000)});if(!res.ok)return false;
    const data=await res.json();const jwk=data.keys?.find(k=>k.kid===header.kid&&k.kty==='RSA');if(!jwk)return false;
    const key=await crypto.subtle.importKey('jwk',jwk,{name:'RSASSA-PKCS1-v1_5',hash:'SHA-256'},false,['verify']);
    return await crypto.subtle.verify('RSASSA-PKCS1-v1_5',key,b64(s),enc.encode(h+'.'+p));
  }catch{return false}
}
function pageNumber(url){const raw=url.searchParams.get('page')||'1';return /^\d{1,5}$/.test(raw)&&Number(raw)>=1&&Number(raw)<=10000?Number(raw):null}
async function list(req,env,headers){
  const url=new URL(req.url);const sort=url.searchParams.get('sort')||'newest';const page=pageNumber(url);
  if(!Object.hasOwn(SORT,sort)||page===null)return fail('invalid_query',400,headers);
  const agg=await env.DB.prepare("SELECT COUNT(*) AS count,AVG(rating) AS average FROM reviews WHERE status='published'").first();
  const total=Number(agg.count);const pages=Math.max(1,Math.ceil(total/PAGE_SIZE));const actual=Math.min(page,pages);
  const rows=await env.DB.prepare("SELECT id,rating,display_name,comment,published_at FROM reviews WHERE status='published' ORDER BY "+SORT[sort]+" LIMIT ? OFFSET ?").bind(PAGE_SIZE,(actual-1)*PAGE_SIZE).all();
  return json({total,average:total?Math.round(Number(agg.average)*10)/10:null,page:actual,pageSize:PAGE_SIZE,pages,reviews:rows.results},200,headers);
}
async function submit(req,env,headers,origin,allowedHosts){
  if(!origin)return fail('forbidden',403,headers);
  if(!env.TURNSTILE_SECRET||typeof env.REVIEW_HMAC_SECRET!=='string'||env.REVIEW_HMAC_SECRET.length<32)return fail('unavailable',503,headers);
  let x;try{x=await body(req)}catch{return fail('invalid_submission',400,headers)}
  if(!Number.isInteger(x.rating)||x.rating<1||x.rating>5||x.consent!==true||!plain(x.comment,1200)||!x.comment.trim()||!plain(x.displayName??'',40)||!plain(x.token,2048)||!x.token)return fail('invalid_submission',400,headers);
  if(Object.keys(x).some(k=>!['rating','comment','displayName','consent','token'].includes(k)))return fail('invalid_submission',400,headers);
  const ip=req.headers.get('CF-Connecting-IP');if(!ip)return fail('unavailable',503,headers);
  const stamp=new Date().toISOString();const day=stamp.slice(0,10);
  const bucket=await hash(env.REVIEW_HMAC_SECRET,'rate:'+day+':'+ip);
  const current=await env.DB.prepare('SELECT count FROM review_rate WHERE day=? AND bucket=?').bind(day,bucket).first();
  if(current&&Number(current.count)>=5)return fail('rate_limited',429,headers);
  const check=await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({secret:env.TURNSTILE_SECRET,response:x.token}),redirect:'error',signal:AbortSignal.timeout(8000)});
  if(!check.ok)return fail('unavailable',503,headers);
  const challenge=await check.json();
  if(challenge.success!==true||!allowedHosts.has(challenge.hostname)||challenge.hostname!==new URL(origin).hostname||challenge.action!=='reader_review')return fail('verification_failed',400,headers);
  const rate=await env.DB.prepare('INSERT INTO review_rate(day,bucket,count) VALUES(?,?,1) ON CONFLICT(day,bucket) DO UPDATE SET count=count+1 WHERE count<5').bind(day,bucket).run();
  if(!rate.meta?.changes)return fail('rate_limited',429,headers);
  await env.DB.prepare('DELETE FROM review_rate WHERE day<?').bind(day).run();
  const name=(x.displayName??'').normalize('NFC').trim()||'Anonymous';
  const comment=x.comment.normalize('NFC').trim();
  if(!plain(name,40)||!plain(comment,1200)||!comment)return fail('invalid_submission',400,headers);
  const dupe=await hash(env.REVIEW_HMAC_SECRET,'duplicate:'+JSON.stringify([x.rating,name.toLowerCase(),comment.toLowerCase().replace(/\s+/g,' ')]));
  const insert=await env.DB.prepare("INSERT INTO reviews(id,rating,display_name,comment,status,created_at,duplicate_key) VALUES(?,?,?,?,'pending',?,?) ON CONFLICT(duplicate_key) DO NOTHING").bind(crypto.randomUUID(),x.rating,name,comment,stamp,dupe).run();
  if(!insert.meta?.changes)return fail('duplicate',409,headers);
  return json({status:'pending'},201,headers);
}
const ADMIN_SCRIPT = `const status=document.querySelector('#status'),list=document.querySelector('#list'),filter=document.querySelector('#filter'),prev=document.querySelector('#prev'),next=document.querySelector('#next');let page=1,pages=1;function el(tag,text){const n=document.createElement(tag);n.textContent=text;return n}async function load(){try{const r=await fetch('/admin/reviews?status='+filter.value+'&page='+page,{cache:'no-store'});if(!r.ok)throw Error();const d=await r.json();page=d.page;pages=d.pages;list.replaceChildren();status.textContent=d.total+' reviews · page '+page+' of '+pages;prev.disabled=page===1;next.disabled=page===pages;for(const item of d.reviews){const box=el('article','');box.append(el('h2',item.rating+' / 5 · '+item.display_name),el('p',item.comment),el('p',item.created_at));for(const action of item.status==='pending'?['publish','remove']:['remove']){const b=el('button',action==='publish'?'Publish':'Remove permanently');b.addEventListener('click',async()=>{if(!confirm(action==='publish'?'Publish this review as written?':'Permanently remove this review?'))return;b.disabled=true;try{const res=await fetch('/admin/reviews/'+item.id,{method:'POST',headers:{'Content-Type':'application/json','X-TYME-Admin':'1'},body:JSON.stringify({action})});if(!res.ok)throw Error();await load()}catch{status.textContent='Action failed. No success confirmed.';b.disabled=false}});box.append(b)}list.append(box)}}catch{status.textContent='Unable to load the moderation queue.'}}filter.addEventListener('change',()=>{page=1;load()});prev.addEventListener('click',()=>{if(page>1){page--;load()}});next.addEventListener('click',()=>{if(page<pages){page++;load()}});load();`;
function adminPage(){
  const nonce=crypto.randomUUID().replaceAll('-','');
  const html='<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Private T.Y.M.E. review moderation</title><style nonce="'+nonce+'">body{font:1rem/1.55 system-ui;max-width:48rem;margin:2rem auto;padding:0 1rem;color:#123c3e}article{border:1px solid #8a9992;padding:1rem;margin:1rem 0;overflow-wrap:anywhere}button,select{min-height:44px;margin:.25rem}button:focus-visible,select:focus-visible{outline:3px solid #123c3e}p{white-space:pre-wrap}</style><h1>Private review moderation</h1><p>Apply the same privacy, relevance, authenticity and abuse rules to every rating. Do not publish private details or edit reader comments. Remove personal disclosures and abusive or fraudulent submissions, not criticism.</p><label for="filter">Review queue</label><select id="filter"><option value="pending">Pending</option><option value="published">Published</option></select><p id="status" role="status"></p><div id="list"></div><button id="prev">Previous</button><button id="next">Next</button><script nonce="'+nonce+'">'+ADMIN_SCRIPT+'</script></html>';
  return new Response(html,{headers:{...base,'Content-Type':'text/html; charset=utf-8','Content-Security-Policy':"default-src 'none'; script-src 'nonce-"+nonce+"'; style-src 'nonce-"+nonce+"'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",'X-Frame-Options':'DENY'}});
}
async function admin(req,env,url,authorized=false){
  if(!authorized&&!await adminAuthorized(req,env))return fail('forbidden',403);
  if(req.method==='GET'&&url.pathname==='/admin')return adminPage();
  if(req.method==='GET'&&url.pathname==='/admin/reviews'){
    const status=url.searchParams.get('status')||'pending';const page=pageNumber(url);
    if(!['pending','published'].includes(status)||!page)return fail('invalid_query',400);
    const count=await env.DB.prepare('SELECT COUNT(*) AS count FROM reviews WHERE status=?').bind(status).first();
    const total=Number(count.count),pages=Math.max(1,Math.ceil(total/10)),actual=Math.min(page,pages);
    const rows=await env.DB.prepare('SELECT id,rating,display_name,comment,status,created_at FROM reviews WHERE status=? ORDER BY created_at DESC,id DESC LIMIT 10 OFFSET ?').bind(status,(actual-1)*10).all();
    return json({total,pages,page:actual,reviews:rows.results});
  }
  const match=url.pathname.match(/^\/admin\/reviews\/([0-9a-f-]{36})$/);
  if(req.method==='POST'&&match){
    if(req.headers.get('origin')!==url.origin||req.headers.get('X-TYME-Admin')!=='1')return fail('forbidden',403);
    let x;try{x=await body(req)}catch{return fail('invalid_submission',400)}
    let result;
    if(x.action==='publish')result=await env.DB.prepare("UPDATE reviews SET status='published',published_at=? WHERE id=? AND status='pending'").bind(new Date().toISOString(),match[1]).run();
    else if(x.action==='remove')result=await env.DB.prepare('DELETE FROM reviews WHERE id=?').bind(match[1]).run();
    else return fail('invalid_action',400);
    return result.meta?.changes?json({ok:true}):fail('not_found_or_already_processed',404);
  }
  return fail('not_found',404);
}
// This harness is reachable only in authenticated private-test mode. It never uses the production DB.
function testPage(sitekey){
  if(typeof sitekey!=='string'||!/^[A-Za-z0-9_-]{10,100}$/.test(sitekey))return fail('unavailable',503);
  const nonce=crypto.randomUUID().replaceAll('-','');
  const script="let token='';const status=document.querySelector('#status'),send=document.querySelector('#send');window.tymeTestReady=()=>{turnstile.render('#challenge',{sitekey:"+JSON.stringify(sitekey)+",action:'reader_review',callback:t=>{token=t;send.disabled=false},'expired-callback':()=>{token='';send.disabled=true},'error-callback':()=>{token='';send.disabled=true;status.textContent='Verification unavailable'}})};send.addEventListener('click',async()=>{if(!token)return;send.disabled=true;try{const r=await fetch('/reviews',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({rating:3,comment:'Synthetic private test '+crypto.randomUUID(),displayName:'TEST ONLY',consent:true,token})});status.textContent='Test response: '+r.status+' '+(await r.json()).status}catch{status.textContent='Test failed; inspect configuration'}finally{token='';turnstile.reset()}});";
  const html='<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Private review service test</title><style nonce="'+nonce+'">body{font:1rem/1.5 system-ui;max-width:42rem;margin:2rem auto;padding:1rem}button{min-height:44px}button:focus-visible,a:focus-visible{outline:3px solid #123c3e}</style><h1>Private synthetic review test</h1><p>Test data only. Never enter real reader information. This uses an isolated test database.</p><div id="challenge"></div><button id="send" disabled>Submit synthetic review</button><p id="status" role="status"></p><p><a href="/admin">Open private moderation</a></p><p><a href="/reviews">Inspect private review listing</a></p><script nonce="'+nonce+'">'+script+'</script><script nonce="'+nonce+'" src="https://challenges.cloudflare.com/turnstile/v0/api.js?onload=tymeTestReady&amp;render=explicit" async defer></script></html>';
  return new Response(html,{headers:{...base,'Content-Type':'text/html; charset=utf-8','Content-Security-Policy':"default-src 'none'; script-src 'nonce-"+nonce+"' https://challenges.cloudflare.com; style-src 'nonce-"+nonce+"'; frame-src https://challenges.cloudflare.com; connect-src 'self' https://challenges.cloudflare.com; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",'X-Frame-Options':'DENY'}});
}
async function prune(db,now){
  const cutoff=new Date(now.getTime()-30*86400000).toISOString();
  await db.prepare("DELETE FROM reviews WHERE status='pending' AND created_at<?").bind(cutoff).run();
  await db.prepare('DELETE FROM review_rate WHERE day<?').bind(now.toISOString().slice(0,10)).run();
}
export default {
  async fetch(req,env){
    const url=new URL(req.url),origin=req.headers.get('origin'),mode=env.REVIEW_MODE;
    const headers=cors(origin);
    try{
      if(mode!=='public'&&mode!=='private_test')return fail('unavailable',503,headers);
      const privateTest=mode==='private_test';
      const expected=workerOrigin(privateTest?env.TEST_ORIGIN:env.REVIEW_API_ORIGIN);
      if(!expected||url.origin!==expected)return fail('forbidden',403);
      let active=env,allowedHosts=HOSTS,allowedOrigins=ORIGINS,replyHeaders=headers;
      if(privateTest){
        // All paths require Access, and test data must be physically isolated.
        if(!await adminAuthorized(req,env))return fail('forbidden',403);
        if(!env.TEST_DB||env.TEST_DB===env.DB||!env.TEST_TURNSTILE_SECRET||!env.TEST_HMAC_SECRET)return fail('unavailable',503);
        active={...env,DB:env.TEST_DB,TURNSTILE_SECRET:env.TEST_TURNSTILE_SECRET,REVIEW_HMAC_SECRET:env.TEST_HMAC_SECRET};
        allowedHosts=new Set([url.hostname]);allowedOrigins=new Set([expected]);replyHeaders={};
        if(origin&&!allowedOrigins.has(origin))return fail('forbidden',403);
        if(url.pathname==='/test'&&req.method==='GET')return testPage(env.TEST_TURNSTILE_SITE_KEY);
      }
      if(url.pathname==='/admin'||url.pathname.startsWith('/admin/'))return active.DB?await admin(req,active,url,privateTest):fail('unavailable',503);
      if(url.pathname!=='/reviews')return fail('not_found',404,replyHeaders);
      if(origin&&!allowedOrigins.has(origin))return fail('forbidden',403,replyHeaders);
      if(req.method==='OPTIONS'){
        if(!allowedOrigins.has(origin))return fail('forbidden',403,replyHeaders);
        return new Response(null,{status:204,headers:{...base,...replyHeaders,'Access-Control-Allow-Methods':'GET, POST, OPTIONS','Access-Control-Allow-Headers':'Content-Type','Access-Control-Max-Age':'600'}});
      }
      if(!active.DB)return fail('unavailable',503,replyHeaders);
      if(req.method==='GET')return await list(req,active,replyHeaders);
      if(req.method==='POST'){
        if(!privateTest&&env.REVIEW_SUBMISSIONS_ENABLED!=='true')return fail('unavailable',503,replyHeaders);
        if(!allowedOrigins.has(origin))return fail('forbidden',403,replyHeaders);
        return await submit(req,active,replyHeaders,origin,allowedHosts);
      }
      return fail('method_not_allowed',405,replyHeaders);
    }catch{return fail('unavailable',503,headers)}
  },
  async scheduled(controller,env){
    // No cron is installed in the repository config. Separate approval is required.
    if(env.REVIEW_MODE!=='public'||env.REVIEW_RETENTION_ENABLED!=='true'||!env.DB)return;
    await prune(env.DB,new Date(controller.scheduledTime));
  }
};
