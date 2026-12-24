// T.Y.M.E. review service. Disabled unless explicitly configured; deployment requires separate approval.
const ORIGINS = new Set(['https://tymetobegin.com','https://www.tymetobegin.com']);
const HOSTS = new Set(['tymetobegin.com','www.tymetobegin.com']);
// Restrict public operation to the exact approved Worker hostname; previews and aliases fail closed.
function workerOrigin(value){
  if(typeof value!=='string')return null;
  try{const u=new URL(value);return u.origin===value&&u.protocol==='https:'&&/^tyme-reader-reviews\.[a-z0-9-]+\.workers\.dev$/.test(u.hostname)?u.origin:null}catch{return null}
}
const PAGE_SIZE = 2;
const MAX_BODY = 8192;
// Turnstile tokens last five minutes. Retain the keyed claim for 15 minutes after verification.
const REPLAY_WINDOW_MS = 15 * 60 * 1000;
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
function pageNumber(url){const raw=url.searchParams.get('page')||'1';return /^\d{1,5}$/.test(raw)&&Number(raw)>=1&&Number(raw)<=10000?Number(raw):null}
export async function list(req,env,headers){
  const url=new URL(req.url);const sort=url.searchParams.get('sort')||'newest';const page=pageNumber(url);
  if(!Object.hasOwn(SORT,sort)||page===null)return fail('invalid_query',400,headers);
  const agg=await env.DB.prepare("SELECT COUNT(*) AS count,AVG(rating) AS average FROM reviews WHERE status='published' AND published_at IS NOT NULL AND strftime('%Y-%m-%dT%H:%M:%fZ',published_at)=published_at").first();
  const total=Number(agg.count);const pages=Math.max(1,Math.ceil(total/PAGE_SIZE));const actual=Math.min(page,pages);
  const rows=await env.DB.prepare("SELECT id,rating,display_name,comment,published_at FROM reviews WHERE status='published' AND published_at IS NOT NULL AND strftime('%Y-%m-%dT%H:%M:%fZ',published_at)=published_at ORDER BY "+SORT[sort]+" LIMIT ? OFFSET ?").bind(PAGE_SIZE,(actual-1)*PAGE_SIZE).all();
  return json({total,average:total?Math.round(Number(agg.average)*10)/10:null,page:actual,pageSize:PAGE_SIZE,pages,reviews:rows.results},200,headers);
}
export async function submit(req,env,headers,origin,allowedHosts,feedback=false){
  if(!origin)return fail('forbidden',403,headers);
  if(!env.TURNSTILE_SECRET||typeof env.REVIEW_HMAC_SECRET!=='string'||env.REVIEW_HMAC_SECRET.length<32)return fail('unavailable',503,headers);
  let x;try{x=await body(req)}catch{return fail('invalid_submission',400,headers)}
  if(feedback){
    if(Object.keys(x).some(k=>!['resource','helpful','valuable','improve','token'].includes(k)) ||
       !['personal','facilitator'].includes(x.resource) ||
       (x.helpful!==null && (!Number.isInteger(x.helpful)||x.helpful<1||x.helpful>5)) ||
       !plain(x.valuable,600)||!plain(x.improve,600)||!plain(x.token,2048)||!x.token)
      return fail('invalid_submission',400,headers);
  }else{
    if(!Number.isInteger(x.rating)||x.rating<1||x.rating>5||x.consent!==true||!plain(x.comment,1200)||!x.comment.trim()||!plain(x.displayName??'',40)||!plain(x.token,2048)||!x.token)return fail('invalid_submission',400,headers);
    if(Object.keys(x).some(k=>!['rating','comment','displayName','consent','token'].includes(k)))return fail('invalid_submission',400,headers);
  }
  const ip=req.headers.get('CF-Connecting-IP');if(!ip)return fail('unavailable',503,headers);
  const stamp=new Date().toISOString();const day=stamp.slice(0,10);
  const bucket=await hash(env.REVIEW_HMAC_SECRET,(feedback?'workshop-rate:':'rate:')+day+':'+ip);
  const current=await env.DB.prepare('SELECT count FROM review_rate WHERE day=? AND bucket=?').bind(day,bucket).first();
  if(current&&Number(current.count)>=5)return fail('rate_limited',429,headers);
  const check=await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({secret:env.TURNSTILE_SECRET,response:x.token}),redirect:'error',signal:AbortSignal.timeout(8000)});
  if(!check.ok)return fail('unavailable',503,headers);
  const challenge=await check.json();
  if(challenge.success!==true||!allowedHosts.has(challenge.hostname)||challenge.hostname!==new URL(origin).hostname||challenge.action!==(feedback?'workshop_feedback':'reader_review'))return fail('verification_failed',400,headers);
  // A UNIQUE primary key serializes claims across all IPs and review payloads.
  // Siteverify may accept concurrent reuse; only the winner may consume rate quota or insert.
  const claimedAt=Date.now();
  const fingerprint=await hash(env.REVIEW_HMAC_SECRET,'turnstile-replay-v1:'+x.token);
  const claim=await env.DB.prepare('INSERT INTO review_token_claims(fingerprint,expires_at) VALUES(?,?) ON CONFLICT(fingerprint) DO NOTHING').bind(fingerprint,claimedAt+REPLAY_WINDOW_MS).run();
  if(claim.meta?.changes===0)return fail('verification_failed',400,headers);
  if(claim.meta?.changes!==1)return fail('unavailable',503,headers);
  // Keep a successful claim even if a later write fails: fail closed on replay.
  await env.DB.prepare('DELETE FROM review_token_claims WHERE expires_at<=?').bind(claimedAt).run();
  const rate=await env.DB.prepare('INSERT INTO review_rate(day,bucket,count) VALUES(?,?,1) ON CONFLICT(day,bucket) DO UPDATE SET count=count+1 WHERE count<5').bind(day,bucket).run();
  if(!rate.meta?.changes)return fail('rate_limited',429,headers);
  await env.DB.prepare('DELETE FROM review_rate WHERE day<?').bind(day).run();
  if(feedback){
    const saved=await env.DB.prepare('INSERT INTO workshop_feedback(id,resource,helpful,valuable,improve,created_at) VALUES(?,?,?,?,?,?)')
      .bind(crypto.randomUUID(),x.resource,x.helpful,x.valuable.trim(),x.improve.trim(),stamp).run();
    if(saved.meta?.changes!==1)return fail('unavailable',503,headers);
    return json({status:'received'},201,headers);
  }
  const name=(x.displayName??'').normalize('NFC').trim()||'Anonymous';
  const comment=x.comment.normalize('NFC').trim();
  if(!plain(name,40)||!plain(comment,1200)||!comment)return fail('invalid_submission',400,headers);
  const dupe=await hash(env.REVIEW_HMAC_SECRET,'duplicate:'+JSON.stringify([x.rating,name.toLowerCase(),comment.toLowerCase().replace(/\s+/g,' ')]));
  const insert=await env.DB.prepare("INSERT INTO reviews(id,rating,display_name,comment,status,created_at,duplicate_key) VALUES(?,?,?,?,'pending',?,?) ON CONFLICT(duplicate_key) DO NOTHING").bind(crypto.randomUUID(),x.rating,name,comment,stamp,dupe).run();
  if(!insert.meta?.changes)return fail('duplicate',409,headers);
  return json({status:'pending'},201,headers);
}
async function prune(db,now){
  const cutoff=new Date(now.getTime()-30*86400000).toISOString();
  await db.prepare("DELETE FROM reviews WHERE status='pending' AND created_at<?").bind(cutoff).run();
  await db.prepare('DELETE FROM review_rate WHERE day<?').bind(now.toISOString().slice(0,10)).run();
  await db.prepare('DELETE FROM review_token_claims WHERE expires_at<=?').bind(now.getTime()).run();
}
export default {
  async fetch(req,env){
    const url=new URL(req.url),origin=req.headers.get('origin');
    const headers=cors(origin);
    try{
      // No administrator or test endpoint exists in the production Worker.
      if(env.REVIEW_MODE!=='public')return fail('unavailable',503,headers);
      const expected=workerOrigin(env.REVIEW_API_ORIGIN);
      if(!expected||url.origin!==expected)return fail('forbidden',403);
      const feedback=url.pathname==='/workshop-feedback'&&!url.search&&
        env.WORKSHOP_FEEDBACK_ENABLED==='true'&&env.WORKSHOP_RETENTION_ENABLED==='true';
      if(!feedback&&url.pathname!=='/reviews')return fail('not_found',404,headers);
      if(origin&&!ORIGINS.has(origin))return fail('forbidden',403,headers);
      if(req.method==='OPTIONS'){
        if(!ORIGINS.has(origin))return fail('forbidden',403,headers);
        return new Response(null,{status:204,headers:{...base,...headers,'Access-Control-Allow-Methods':feedback?'POST, OPTIONS':'GET, POST, OPTIONS','Access-Control-Allow-Headers':'Content-Type','Access-Control-Max-Age':'600'}});
      }
      if(!env.DB)return fail('unavailable',503,headers);
      if(feedback){
        if(!ORIGINS.has(origin))return fail('forbidden',403,headers);
        if(req.method!=='POST')return fail('method_not_allowed',405,headers);
        return await submit(req,env,headers,origin,HOSTS,true);
      }
      if(req.method==='GET')return await list(req,env,headers);
      if(req.method==='POST'){
        if(env.REVIEW_SUBMISSIONS_ENABLED!=='true')return fail('unavailable',503,headers);
        if(!ORIGINS.has(origin))return fail('forbidden',403,headers);
        return await submit(req,env,headers,origin,HOSTS);
      }
      return fail('method_not_allowed',405,headers);
    }catch{return fail('unavailable',503,headers)}
  },
  async scheduled(controller,env){
    // No cron is installed in the repository config. Separate approval is required.
    if(env.REVIEW_MODE!=='public'||!env.DB)return;
    const now=new Date(controller.scheduledTime);
    if(env.REVIEW_RETENTION_ENABLED==='true')await prune(env.DB,now);
    if(env.WORKSHOP_RETENTION_ENABLED==='true'){
      const cutoff=new Date(now.getTime()-30*86400000).toISOString();
      await env.DB.prepare('DELETE FROM workshop_feedback WHERE created_at<?').bind(cutoff).run();
    }
  }
};
