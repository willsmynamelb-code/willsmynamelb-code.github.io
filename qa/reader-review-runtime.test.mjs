import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {resolve} from 'node:path';
const require=createRequire(import.meta.url);
const wranglerRequire=createRequire(require.resolve('wrangler'));
const {Miniflare,convertV4MiniflareOptions}=wranglerRequire('miniflare');
const config=JSON.parse(readFileSync(new URL('../review-service/wrangler.jsonc',import.meta.url),'utf8'));
const host='https://tyme-reader-reviews.example.workers.dev',origin='https://tymetobegin.com',secret='synthetic-runtime-secret';
const fullSchema=readFileSync(new URL('../review-service/schema.sql',import.meta.url),'utf8');
const migration=readFileSync(new URL('../review-service/migrations/0001_token_claims.sql',import.meta.url),'utf8');
const statements=s=>s.replace(/^--.*$/gm,'').split(';').map(s=>s.trim()).filter(Boolean);
const source='review-service/worker.mjs';
async function setup(flags=config.compatibility_flags,over={},old=false){
 const pending=new Map(),unexpected=[],calls=[];
 const outboundService=async req=>{
  if(req.url!=='https://challenges.cloudflare.com/turnstile/v0/siteverify'||req.method!=='POST'){unexpected.push('destination');return new Response(null,{status:502})}
  const body=await req.json(),entry=pending.get(body.response);
  if(!entry||body.secret!==secret||Object.keys(body).sort().join(',')!=='response,secret'){unexpected.push('payload');return new Response(null,{status:502})}
  calls.push(body.response);entry.remaining--;if(!entry.remaining)pending.delete(body.response);
  if(entry.barrier)await entry.barrier();
  return new Response(entry.body,{status:entry.status,headers:entry.headers});
 };
 const mf=new Miniflare(convertV4MiniflareOptions({
  modulesRoot:process.cwd(),modules:[{type:'ESModule',path:resolve(source),contents:readFileSync(source,'utf8')}],
  compatibilityDate:config.compatibility_date,compatibilityFlags:flags,cf:false,host:'127.0.0.1',port:0,
  d1Databases:{DB:'local-production-logic-only'},
  bindings:{REVIEW_MODE:'public',REVIEW_API_ORIGIN:host,REVIEW_SUBMISSIONS_ENABLED:'true',REVIEW_RETENTION_ENABLED:'false',TURNSTILE_SECRET:secret,REVIEW_HMAC_SECRET:'a'.repeat(64),...over},outboundService
 }));
 try{
  const db=await mf.getD1Database('DB'),apply=s=>db.batch(statements(s).map(q=>db.prepare(q)));
  await apply(old?fullSchema.split('-- Additive migration only.')[0]:fullSchema);
  const call=(p,opts={})=>mf.dispatchFetch(host+p,{...opts,redirect:'manual'});
  const post=(token,comment='Synthetic runtime',ip='192.0.2.10',o=origin)=>call('/reviews',{method:'POST',headers:{Origin:o,'Content-Type':'application/json','CF-Connecting-IP':ip},body:JSON.stringify({rating:1,comment,consent:true,token})});
  const verify=(token,{status=200,body={success:true,hostname:new URL(origin).hostname,action:'reader_review'},headers={'Content-Type':'application/json'},remaining=1,barrier}={})=>{
   assert.ok(!pending.has(token));pending.set(token,{status,body:typeof body==='string'?body:JSON.stringify(body),headers,remaining,barrier});
  };
  return {mf,db,apply,call,post,verify,pending,calls,unexpected};
 }catch(e){await mf.dispose();throw e}
}
const count=async(db,table)=>(await db.prepare('SELECT COUNT(*) AS n FROM '+table).first()).n;
async function expect(r,status,error){assert.equal(r.status,status,await r.clone().text());if(error)assert.equal((await r.json()).error,error)}
test('runtime comparison reproduces missing flag and corrected config refuses redirects',async()=>{
 const old=await setup([]);
 try{old.verify('old');await expect(await old.post('old'),503,'unavailable');assert.equal(old.calls.length,0);assert.equal(await count(old.db,'reviews'),0)}finally{await old.mf.dispose()}
 const x=await setup();
 try{
  for(const status of [301,302,303,307,308]){const token='redirect-'+status;x.verify(token,{status,body:'',headers:{Location:'https://blocked.invalid/'}});await expect(await x.post(token),503,'unavailable')}
  x.verify('invalid',{body:{success:false}});await expect(await x.post('invalid'),400,'verification_failed');
  x.verify('wrong-host',{body:{success:true,hostname:'example.test',action:'reader_review'}});await expect(await x.post('wrong-host'),400,'verification_failed');
  x.verify('wrong-action',{body:{success:true,hostname:new URL(origin).hostname,action:'other'}});await expect(await x.post('wrong-action'),400,'verification_failed');
  x.verify('down',{status:503,body:''});await expect(await x.post('down'),503,'unavailable');
  x.verify('bad-json',{body:'not-json'});await expect(await x.post('bad-json'),503,'unavailable');
  assert.equal(await count(x.db,'review_token_claims'),0);assert.equal(await count(x.db,'review_rate'),0);
  assert.equal(x.pending.size,0);assert.deepEqual(x.unexpected,[]);
 }finally{await x.mf.dispose()}
});
test('actual workerd concurrent successful Siteverify responses permit exactly one token claim across distinct IPs and payloads',async()=>{
 const x=await setup();
 try{
  let arrived=0,release;const both=new Promise(r=>release=r);let timer;
  const barrier=async()=>{if(++arrived===2){clearTimeout(timer);release()}else timer=setTimeout(release,2000);await both};
  const token='same-token-concurrency';
  x.verify(token,{remaining:2,barrier});
  const results=await Promise.all([x.post(token,'Synthetic race A','192.0.2.11'),x.post(token,'Synthetic race B','192.0.2.12')]);
  clearTimeout(timer);
  assert.equal(arrived,2);assert.deepEqual(results.map(r=>r.status).sort((a,b)=>a-b),[201,400]);
  assert.equal((await results.find(r=>r.status===400).json()).error,'verification_failed');
  assert.equal(x.calls.filter(t=>t===token).length,2);
  assert.equal(await count(x.db,'reviews'),1);assert.equal(await count(x.db,'review_token_claims'),1);
  assert.equal((await x.db.prepare('SELECT SUM(count) AS n FROM review_rate').first()).n,1);
  const claim=await x.db.prepare('SELECT * FROM review_token_claims').first();
  assert.match(claim.fingerprint,/^[0-9a-f]{64}$/);assert.ok(!JSON.stringify(claim).includes(token));
  assert.ok(claim.expires_at>Date.now()+14*60000&&claim.expires_at<=Date.now()+15*60000);
  const list=await x.call('/reviews',{headers:{Origin:origin}});assert.equal(list.headers.get('Access-Control-Allow-Origin'),origin);assert.equal((await list.json()).total,0);
  const row=await x.db.prepare('SELECT id FROM reviews').first();
  await x.db.prepare('DELETE FROM reviews WHERE id=?').bind(row.id).run();
  x.verify(token);await expect(await x.post(token,'Synthetic after removal','192.0.2.13'),400,'verification_failed');
  assert.equal(await count(x.db,'reviews'),0);assert.equal(await count(x.db,'review_token_claims'),1);
  x.verify('fresh');await expect(await x.post('fresh','Synthetic fresh'),201);
  x.verify('different-token');await expect(await x.post('different-token','Synthetic fresh'),409,'duplicate');
  assert.equal(await count(x.db,'review_token_claims'),3);assert.equal(await count(x.db,'reviews'),1);
  assert.equal(x.pending.size,0);assert.deepEqual(x.unexpected,[]);
 }finally{await x.mf.dispose()}
});
test('local D1 additive migration preserves data, missing migration fails closed, expiry cleanup and locked gates',async()=>{
 const x=await setup(config.compatibility_flags,{},true);
 try{
  await x.db.prepare("INSERT INTO reviews(id,rating,display_name,comment,status,created_at,duplicate_key) VALUES('preserved',1,'Anonymous','Synthetic preserved','pending','2026-12-08T00:00:00.000Z','preserved')").run();
  x.verify('before-migration');await expect(await x.post('before-migration'),503,'unavailable');assert.equal(await count(x.db,'reviews'),1);
  await x.apply(migration);await x.apply(migration);
  assert.equal((await x.db.prepare("SELECT comment FROM reviews WHERE id='preserved'").first()).comment,'Synthetic preserved');
  await x.db.prepare('INSERT INTO review_token_claims VALUES(?,?)').bind('e'.repeat(64),Date.now()-1000).run();
  x.verify('after-migration');await expect(await x.post('after-migration'),201);
  assert.equal(await count(x.db,'review_token_claims'),1);assert.equal(await count(x.db,'reviews'),2);
  for(let i=0;i<4;i++){x.verify('cap-'+i);await expect(await x.post('cap-'+i,'Synthetic cap '+i),201)}
  await expect(await x.post('over-cap','Synthetic cap extra'),429,'rate_limited');
  await expect(await x.call('/admin'),404,'not_found');await expect(await x.post('foreign','Synthetic','192.0.2.15','https://evil.test'),403,'forbidden');
  assert.equal(x.pending.size,0);assert.deepEqual(x.unexpected,[]);
 }finally{await x.mf.dispose()}
 for(const over of [{REVIEW_MODE:'locked'},{REVIEW_SUBMISSIONS_ENABLED:'false'}]){
  const y=await setup(config.compatibility_flags,over);
  try{await expect(await y.post('locked'),503,'unavailable');assert.equal(y.calls.length,0);assert.equal(await count(y.db,'review_token_claims'),0)}finally{await y.mf.dispose()}
 }
});
