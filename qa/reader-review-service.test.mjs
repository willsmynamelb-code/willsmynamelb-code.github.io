import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import worker from '../review-service/worker.mjs';
const ORIGIN='https://tymetobegin.com',HOST='https://tyme-reader-reviews.example.workers.dev',issuer='https://example-team.cloudflareaccess.com';
const schema=readFileSync(new URL('../review-service/schema.sql',import.meta.url),'utf8');
const sql=new DatabaseSync(':memory:');sql.exec(schema);
const adapter=database=>({prepare(query){let params=[];const wrapper={bind(...p){params=p;return wrapper},async first(){return database.prepare(query).get(...params)},async all(){return {results:database.prepare(query).all(...params)}},async run(){return {meta:{changes:Number(database.prepare(query).run(...params).changes)}}}};return wrapper}});
const DB=adapter(sql);
const env={DB,REVIEW_MODE:'public',REVIEW_API_ORIGIN:HOST,REVIEW_SUBMISSIONS_ENABLED:'true',TURNSTILE_SECRET:'synthetic-secret',REVIEW_HMAC_SECRET:'synthetic-key-for-local-test-not-real-12345',ACCESS_ISSUER:issuer,ACCESS_AUDIENCE:'test-audience',ADMIN_EMAIL:'admin@example.test'};
const pair=await crypto.subtle.generateKey({name:'RSASSA-PKCS1-v1_5',modulusLength:2048,publicExponent:new Uint8Array([1,0,1]),hash:'SHA-256'},true,['sign','verify']);
const jwk={...await crypto.subtle.exportKey('jwk',pair.publicKey),kid:'test-key',alg:'RS256'};
const enc=value=>Buffer.from(JSON.stringify(value)).toString('base64url');
async function jwt(overrides={},headerOverrides={}){
  const now=Math.floor(Date.now()/1000),h=enc({alg:'RS256',kid:'test-key',...headerOverrides}),p=enc({iss:issuer,aud:[env.ACCESS_AUDIENCE],email:env.ADMIN_EMAIL,iat:now-1,exp:now+3600,...overrides});
  const sig=await crypto.subtle.sign('RSASSA-PKCS1-v1_5',pair.privateKey,new TextEncoder().encode(h+'.'+p));return h+'.'+p+'.'+Buffer.from(sig).toString('base64url')
}
const seenTokens=new Set();
globalThis.fetch=async (url,options)=>{
  if(url===issuer+'/cdn-cgi/access/certs')return Response.json({keys:[jwk]});
  assert.equal(url,'https://challenges.cloudflare.com/turnstile/v0/siteverify');
  const payload=JSON.parse(options.body);assert.deepEqual(Object.keys(payload).sort(),['response','secret']);assert.ok([env.TURNSTILE_SECRET,'test-only-secret'].includes(payload.secret));
  const token=payload.response;
  if(token==='down')return new Response('',{status:503});
  if(seenTokens.has(token))return Response.json({success:false});
  seenTokens.add(token);
  return Response.json({success:token!=='bad',hostname:token==='wrong-host'?'other.test':payload.secret==='test-only-secret'?new URL(HOST).hostname:'tymetobegin.com',action:token==='wrong-action'?'other':'reader_review'});
};
const call=(path,init={})=>worker.fetch(new Request(HOST+path,init),env);
let sequence=0;
const review=(patch={},ip='192.0.2.1',origin=ORIGIN)=>call('/reviews',{method:'POST',headers:{'content-type':'application/json','origin':origin,'CF-Connecting-IP':ip},body:JSON.stringify({rating:3,comment:'Synthetic test text '+(++sequence),displayName:'',consent:true,token:'token-'+sequence,...patch})});
const data=async(path='/reviews')=>(await call(path)).json();
const token=await jwt();
const admin=(path,init={})=>call(path,{...init,headers:{'Cf-Access-Jwt-Assertion':token,...init.headers}});
const action=(id,name,origin=HOST)=>admin('/admin/reviews/'+id,{method:'POST',headers:{'Content-Type':'application/json','X-TYME-Admin':'1',origin},body:JSON.stringify({action:name})});
test('empty public state and strict CORS',async()=>{
  assert.deepEqual(await data(),{total:0,average:null,page:1,pageSize:2,pages:1,reviews:[]});
  const r=await call('/reviews',{headers:{origin:ORIGIN}});assert.equal(r.headers.get('Access-Control-Allow-Origin'),ORIGIN);assert.equal(r.headers.get('Cache-Control'),'no-store');
  const evil=await call('/reviews',{headers:{origin:'https://evil.test'}});assert.equal(evil.status,403);assert.equal(evil.headers.get('Access-Control-Allow-Origin'),null);
  const pre=await call('/reviews',{method:'OPTIONS',headers:{origin:ORIGIN}});assert.equal(pre.status,204);assert.equal(pre.headers.get('Access-Control-Allow-Headers'),'Content-Type');
  assert.equal((await call('/reviews?sort=__proto__')).status,400);assert.equal((await call('/reviews?page=-1')).status,400);
});
test('server-side validation, consent, bounded body, Turnstile host and action',async()=>{
  for(const p of [{rating:0},{rating:6},{rating:'5'},{rating:2.5},{consent:false},{comment:'  '},{comment:'x'.repeat(1201)},{displayName:'x'.repeat(41)},{email:'private@example.test'},{token:'bad'},{token:'wrong-host'},{token:'wrong-action'},{comment:'\u202Ebad'}])assert.equal((await review(p)).status,400,JSON.stringify(p));
  assert.equal((await review({token:'down'})).status,503);
  assert.equal((await review({},'192.0.2.1','https://evil.test')).status,403);
  assert.equal((await call('/reviews',{method:'POST',headers:{origin:ORIGIN,'content-type':'text/plain'},body:'test'})).status,400);
  assert.equal((await call('/reviews',{method:'POST',headers:{origin:ORIGIN,'content-type':'application/json'},body:'x'.repeat(9000)})).status,400);
  assert.equal((await data()).total,0);
});
test('submission is pending, duplicate rejected and rate limit enforced',async()=>{
  const r=await review({rating:1,comment:'Synthetic critical review'});assert.equal(r.status,201);assert.deepEqual(await r.json(),{status:'pending'});
  assert.equal((await data()).total,0);
  assert.equal((await review({rating:1,comment:' Synthetic critical review '})).status,409);
  assert.equal((await review({rating:5,comment:'<img src=x onerror=alert(1)> synthetic'})).status,201);
  assert.equal((await review({rating:3})).status,201);
  assert.equal((await review({rating:2})).status,201);
  assert.equal((await review()).status,429);
  const buckets=sql.prepare('SELECT bucket,count FROM review_rate').all();assert.equal(buckets.length,1);assert.equal(buckets[0].count,5);assert.match(buckets[0].bucket,/^[a-f0-9]{64}$/);assert.ok(!JSON.stringify(buckets).includes('192.0.2.1'));
});
test('admin denied for absent/forged/expired/wrong audience/wrong identity tokens; queue protected',async()=>{
  assert.equal((await call('/admin')).status,403);assert.equal((await call('/admin/reviews')).status,403);
  const forged=token.slice(0,token.lastIndexOf('.')+1)+'AAAA';
  for(const t of [forged,await jwt({aud:['wrong']}),await jwt({email:'other@example.test'}),await jwt({iss:'https://wrong.cloudflareaccess.com'}),await jwt({exp:1}),await jwt({}, {alg:'none'})])assert.equal((await call('/admin/reviews',{headers:{'Cf-Access-Jwt-Assertion':t}})).status,403);
  const page=await admin('/admin');assert.equal(page.status,200);assert.match(page.headers.get('Content-Security-Policy'),/frame-ancestors 'none'/);
  const queue=await (await admin('/admin/reviews')).json();assert.equal(queue.total,4);
  assert.equal((await action(queue.reviews[0].id,'publish','https://evil.test')).status,403);
  assert.equal((await admin('/admin/reviews/'+queue.reviews[0].id,{method:'POST',headers:{origin:HOST,'Content-Type':'application/json'},body:'{"action":"publish"}'})).status,403);
  assert.equal((await data()).total,0);
});
test('fair publication, public projections, sorting and pagination, permanent removal',async()=>{
  const queue=await (await admin('/admin/reviews')).json();
  for(const item of queue.reviews)assert.equal((await action(item.id,'publish')).status,200);
  const low=await data('/reviews?sort=lowest');assert.equal(low.total,4);assert.equal(low.average,2.8);assert.equal(low.reviews[0].rating,1);assert.equal(low.reviews.length,2);
  const high=await data('/reviews?sort=highest');assert.equal(high.reviews[0].rating,5);assert.equal(high.pages,2);assert.ok(high.reviews.every(r=>Object.keys(r).sort().join(',')==='comment,display_name,id,published_at,rating'));
  assert.equal((await data('/reviews?page=2')).reviews.length,2);
  assert.equal((await action(queue.reviews[0].id,'publish')).status,404);
  const critic=queue.reviews.find(r=>r.rating===1);assert.equal(critic.display_name,'Anonymous');
  assert.equal((await action(critic.id,'remove')).status,200);assert.equal((await data()).total,3);assert.equal((await data('/reviews?sort=lowest')).reviews[0].rating,2);
  assert.equal((await (await admin('/admin/reviews')).json()).total,0);
});
test('fail closed if credentials or DB missing; no review payload returned on faults',async()=>{
  const res=await worker.fetch(new Request(HOST+'/reviews'),{});assert.equal(res.status,503);assert.deepEqual(await res.json(),{error:'unavailable'});
  assert.equal((await worker.fetch(new Request(HOST+'/admin',{headers:{'Cf-Access-Jwt-Assertion':token}}),{DB})).status,503);
});

test('configuration is consolidated and disabled by default',()=>{
  const config=JSON.parse(readFileSync(new URL('../review-service/wrangler.jsonc',import.meta.url),'utf8'));
  assert.equal(config.name,'tyme-reader-reviews');assert.equal(config.main,'worker.mjs');assert.equal(config.workers_dev,false);assert.equal(config.preview_urls,false);assert.deepEqual(config.routes,[]);
  assert.equal(config.observability.enabled,false);assert.equal(config.keep_vars,true);assert.equal(config.logpush,false);assert.equal(config.send_metrics,false);
  assert.deepEqual(config.d1_databases.map(x=>[x.binding,x.database_name]),[['DB','tyme-reader-reviews-db']]);
  assert.deepEqual(config.vars,{REVIEW_MODE:'locked',REVIEW_SUBMISSIONS_ENABLED:'false',REVIEW_RETENTION_ENABLED:'false'});
  assert.equal(config.triggers,undefined);assert.throws(()=>readFileSync(new URL('../review-service/wrangler.json',import.meta.url)),{code:'ENOENT'});
});
test('missing, locked, and unrecognized modes deny all paths even with credentials',async()=>{
  for(const mode of [undefined,'locked','PUBLIC','anything'])for(const path of ['/reviews','/admin','/test']){
    const r=await worker.fetch(new Request(HOST+path,{headers:{'Cf-Access-Jwt-Assertion':token}}),{...env,REVIEW_MODE:mode});
    assert.equal(r.status,503);
  }
});
test('public mode rejects alternate hostnames and requires exact explicit submission flag',async()=>{
  for(const host of ['https://review.example.test','https://preview-tyme-reader-reviews.example.workers.dev','https://tyme-reader-reviews.other.workers.dev']){
    assert.equal((await worker.fetch(new Request(host+'/reviews'),env)).status,403);
    assert.equal((await worker.fetch(new Request(host+'/admin',{headers:{'Cf-Access-Jwt-Assertion':token}}),env)).status,403);
  }
  for(const value of [undefined,'false','TRUE',true,'1']){
    const r=await worker.fetch(new Request(HOST+'/reviews',{method:'POST',headers:{origin:ORIGIN}}),{...env,REVIEW_SUBMISSIONS_ENABLED:value});
    assert.equal(r.status,503);
  }
  assert.equal((await worker.fetch(new Request(HOST+'/reviews'),{...env,REVIEW_SUBMISSIONS_ENABLED:'false'})).status,200);
  assert.equal((await call('/test',{headers:{'Cf-Access-Jwt-Assertion':token}})).status,404);
});
test('private test requires valid Access and dedicated test DB; never changes public data',async()=>{
  const testSql=new DatabaseSync(':memory:');testSql.exec(schema);
  const testEnv={...env,REVIEW_MODE:'private_test',REVIEW_SUBMISSIONS_ENABLED:'false',TEST_ORIGIN:HOST,TEST_DB:adapter(testSql),TEST_TURNSTILE_SECRET:'test-only-secret',TEST_HMAC_SECRET:'test-only-hmac-secret-at-least-32-chars',TEST_TURNSTILE_SITE_KEY:'synthetic-site-key'};
  const request=(path,init={},override={})=>worker.fetch(new Request(HOST+path,init),{...testEnv,...override});
  const auth={'Cf-Access-Jwt-Assertion':token};
  for(const path of ['/reviews','/admin','/admin/reviews','/test'])assert.equal((await request(path)).status,403);
  assert.equal((await request('/reviews',{headers:{'Cf-Access-Jwt-Assertion':'forged'}})).status,403);
  assert.equal((await request('/reviews',{headers:auth},{TEST_DB:undefined})).status,503);
  assert.equal((await request('/reviews',{headers:auth},{TEST_DB:DB})).status,503);
  assert.equal((await request('/reviews',{headers:{...auth,origin:ORIGIN}})).status,403);
  const publicBefore=await data();
  const harness=await request('/test',{headers:auth});assert.equal(harness.status,200);assert.match(harness.headers.get('Content-Security-Policy'),/frame-ancestors 'none'/);assert.match(await harness.text(),/Synthetic private test/);
  const body=JSON.stringify({rating:3,comment:'Private test only',displayName:'TEST ONLY',consent:true,token:'private-test-token'});
  const post={method:'POST',headers:{...auth,'content-type':'application/json',origin:HOST,'CF-Connecting-IP':'192.0.2.2'},body};
  assert.equal((await request('/reviews',post)).status,201);
  assert.equal((await (await request('/reviews',{headers:auth})).json()).total,0);
  const q=await (await request('/admin/reviews',{headers:auth})).json();assert.equal(q.total,1);
  assert.equal((await request('/admin/reviews/'+q.reviews[0].id,{method:'POST',headers:{...auth,origin:HOST,'Content-Type':'application/json','X-TYME-Admin':'1'},body:'{"action":"publish"}'})).status,200);
  assert.equal((await (await request('/reviews',{headers:auth})).json()).total,1);
  assert.deepEqual(await data(),publicBefore);
  assert.equal((await request('/admin/reviews/'+q.reviews[0].id,{method:'POST',headers:{...auth,origin:HOST,'Content-Type':'application/json','X-TYME-Admin':'1'},body:'{"action":"remove"}'})).status,200);
  assert.equal(testSql.prepare('SELECT COUNT(*) AS n FROM reviews').get().n,0);
  testSql.close();
});
test('retention is off by default; approved schedule removes only stale pending and old rate buckets',async()=>{
  const retentionSql=new DatabaseSync(':memory:');retentionSql.exec(schema);
  const add=retentionSql.prepare("INSERT INTO reviews(id,rating,display_name,comment,status,created_at,published_at,duplicate_key) VALUES(?,3,'Anonymous','Synthetic',?,?,?,?)");
  add.run('stale','pending','2026-10-01T00:00:00.000Z',null,'a');
  add.run('recent','pending','2026-12-01T00:00:00.000Z',null,'b');
  add.run('published','published','2026-10-01T00:00:00.000Z','2026-10-02T00:00:00.000Z','c');
  retentionSql.prepare("INSERT INTO review_rate VALUES('2026-12-07','old',1),('2026-12-08','today',1)").run();
  const controller={scheduledTime:Date.parse('2026-12-08T12:00:00Z')};
  const re={...env,DB:adapter(retentionSql)};
  await worker.scheduled(controller,re);assert.equal(retentionSql.prepare('SELECT COUNT(*) AS n FROM reviews').get().n,3);
  await worker.scheduled(controller,{...re,REVIEW_MODE:'private_test',REVIEW_RETENTION_ENABLED:'true'});assert.equal(retentionSql.prepare('SELECT COUNT(*) AS n FROM reviews').get().n,3);
  await worker.scheduled(controller,{...re,REVIEW_RETENTION_ENABLED:'true'});
  assert.deepEqual(retentionSql.prepare('SELECT id FROM reviews ORDER BY id').all().map(x=>x.id),['published','recent']);
  assert.deepEqual(retentionSql.prepare('SELECT day FROM review_rate').all().map(x=>x.day),['2026-12-08']);
  retentionSql.close();
});
