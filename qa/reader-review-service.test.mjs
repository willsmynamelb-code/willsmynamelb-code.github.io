import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import worker from '../review-service/worker.mjs';
const ORIGIN='https://tymetobegin.com',HOST='https://tyme-reader-reviews.example.workers.dev';
const schema=readFileSync(new URL('../review-service/schema.sql',import.meta.url),'utf8');
const sql=new DatabaseSync(':memory:');sql.exec(schema);
const adapter=database=>({prepare(query){let params=[];const wrapper={bind(...p){params=p;return wrapper},async first(){return database.prepare(query).get(...params)},async all(){return {results:database.prepare(query).all(...params)}},async run(){return {meta:{changes:Number(database.prepare(query).run(...params).changes)}}}};return wrapper}});
const DB=adapter(sql);
const env={DB,REVIEW_MODE:'public',REVIEW_API_ORIGIN:HOST,REVIEW_SUBMISSIONS_ENABLED:'true',TURNSTILE_SECRET:'synthetic-secret',REVIEW_HMAC_SECRET:'synthetic-key-for-local-test-not-real-12345'};
const seenTokens=new Set();
globalThis.fetch=async (url,options)=>{
  assert.equal(url,'https://challenges.cloudflare.com/turnstile/v0/siteverify');
  const payload=JSON.parse(options.body);assert.deepEqual(Object.keys(payload).sort(),['response','secret']);assert.ok([env.TURNSTILE_SECRET,'test-only-secret'].includes(payload.secret));
  const token=payload.response;
  if(token==='down')return new Response('',{status:503});
  if(seenTokens.has(token)&&!token.startsWith('race-'))return Response.json({success:false});
  seenTokens.add(token);
  return Response.json({success:token!=='bad',hostname:token==='wrong-host'?'other.test':payload.secret==='test-only-secret'?'localhost':'tymetobegin.com',action:token==='wrong-action'?'other':'reader_review'});
};
const call=(path,init={})=>worker.fetch(new Request(HOST+path,init),env);
let sequence=0;
const review=(patch={},ip='192.0.2.1',origin=ORIGIN)=>call('/reviews',{method:'POST',headers:{'content-type':'application/json','origin':origin,'CF-Connecting-IP':ip},body:JSON.stringify({rating:3,comment:'Synthetic test text '+(++sequence),displayName:'',consent:true,token:'token-'+sequence,...patch})});
const data=async(path='/reviews')=>(await call(path)).json();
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
test('all administrator and test routes are absent, including spoofed credentials and mutation attempts',async()=>{
  const before=sql.prepare("SELECT * FROM reviews ORDER BY id").all();
  for(const path of ['/admin','/admin/','/admin/reviews','/admin/reviews/00000000-0000-4000-8000-000000000000','/test','/Admin','/admin%2Freviews','/reviews/admin'])for(const method of ['GET','POST','DELETE','OPTIONS']){
    const r=await call(path,{method,headers:{'Cf-Access-Jwt-Assertion':'forged','Authorization':'Bearer fake','X-TYME-Admin':'1',origin:ORIGIN}});
    assert.equal(r.status,404,path+' '+method);
    assert.deepEqual(await r.json(),{error:'not_found'});
  }
  assert.deepEqual(sql.prepare("SELECT * FROM reviews ORDER BY id").all(),before);
  assert.equal((await data()).total,0);
});
const guide=readFileSync(new URL('../review-service/MODERATION.md',import.meta.url),'utf8');
const statements=[...guide.matchAll(/```sql\n([\s\S]*?)\n```/g)].map(m=>m[1]);
const [pending,publish,remove,verify]=statements;
const single=(query,id,status)=>query.replace('REPLACE_WITH_EXACT_REVIEW_ID',id).replace('REPLACE_WITH_CONFIRMED_STATUS',status??'pending');
test('documented D1 Studio SQL publishes atomically, preserves all ratings and removes exactly one row',async()=>{
  const queue=sql.prepare(pending).all();assert.equal(queue.length,4);
  for(const item of queue){
    const result=sql.prepare(single(publish,item.id)).all();assert.equal(result.length,1);
    assert.equal(result[0].status,'published');assert.equal(new Date(result[0].published_at).toISOString(),result[0].published_at);
    assert.equal(sql.prepare(single(publish,item.id)).all().length,0);
    assert.deepEqual(sql.prepare(single(verify,item.id)).get(),result[0]);
    assert.equal(sql.prepare('SELECT comment FROM reviews WHERE id=?').get(item.id).comment,item.comment);
  }
  assert.equal(sql.prepare(pending).all().length,0);
  const low=await data('/reviews?sort=lowest');assert.equal(low.total,4);assert.equal(low.average,2.8);assert.equal(low.reviews[0].rating,1);assert.equal(low.reviews.length,2);
  const high=await data('/reviews?sort=highest');assert.equal(high.reviews[0].rating,5);assert.equal(high.pages,2);assert.ok(high.reviews.every(r=>Object.keys(r).sort().join(',')==='comment,display_name,id,published_at,rating'));
  assert.equal((await data('/reviews?page=2')).reviews.length,2);
  const critic=queue.find(r=>r.rating===1);assert.equal(critic.display_name,'Anonymous');
  assert.equal(sql.prepare(single(remove,critic.id,'pending')).all().length,0);
  assert.equal(sql.prepare(single(remove,critic.id,'published')).all().length,1);
  assert.equal(sql.prepare(single(remove,critic.id,'published')).all().length,0);
  assert.equal(sql.prepare(single(verify,critic.id)).get(),undefined);
  assert.equal((await data()).total,3);assert.equal((await data('/reviews?sort=lowest')).reviews[0].rating,2);
});
test('incomplete or malformed publication timestamps are excluded consistently',async()=>{
  const insert=sql.prepare("INSERT INTO reviews(id,rating,display_name,comment,status,created_at,published_at,duplicate_key) VALUES(?,5,'Anonymous','Synthetic','published','2026-12-08T00:00:00.000Z',?,?)");
  for(const [id,stamp] of [['missing',null],['invalid','not-a-date'],['noncanonical','2026-12-08']])insert.run(id,stamp,id);
  assert.equal((await data()).total,3);
  sql.prepare("DELETE FROM reviews WHERE id IN ('missing','invalid','noncanonical')").run();
});
test('fail closed if credentials or DB missing; no review payload returned on faults',async()=>{
  const res=await worker.fetch(new Request(HOST+'/reviews'),{});assert.equal(res.status,503);assert.deepEqual(await res.json(),{error:'unavailable'});
  assert.equal((await worker.fetch(new Request(HOST+'/admin',{headers:{'Cf-Access-Jwt-Assertion':'forged'}}),{DB})).status,503);
});

test('configuration is consolidated and disabled by default',()=>{
  const config=JSON.parse(readFileSync(new URL('../review-service/wrangler.jsonc',import.meta.url),'utf8'));
  assert.deepEqual(config.compatibility_flags,['fetch_redirect_error']);assert.equal(config.compatibility_date,'2026-12-08');
  assert.equal(config.name,'tyme-reader-reviews');assert.equal(config.main,'worker.mjs');assert.equal(config.workers_dev,false);assert.equal(config.preview_urls,false);assert.deepEqual(config.routes,[]);
  assert.equal(config.observability.enabled,false);assert.equal(config.keep_vars,true);assert.equal(config.logpush,false);assert.equal(config.send_metrics,false);
  assert.deepEqual(config.d1_databases.map(x=>[x.binding,x.database_name]),[['DB','tyme-reader-reviews-db']]);
  assert.deepEqual(config.vars,{REVIEW_API_ORIGIN:'https://tyme-reader-reviews.willsmynamelb.workers.dev',REVIEW_MODE:'locked',REVIEW_SUBMISSIONS_ENABLED:'false',REVIEW_RETENTION_ENABLED:'false'});
  assert.equal(config.triggers,undefined,'no cron installed by branch preparation');
  assert.equal(config.triggers,undefined);assert.throws(()=>readFileSync(new URL('../review-service/wrangler.json',import.meta.url)),{code:'ENOENT'});
});
test('missing, locked, and unrecognized modes deny all paths even with credentials',async()=>{
  for(const mode of [undefined,'locked','PUBLIC','anything','private_test'])for(const path of ['/reviews','/admin','/test']){
    const r=await worker.fetch(new Request(HOST+path,{headers:{'Cf-Access-Jwt-Assertion':'forged'}}),{...env,REVIEW_MODE:mode});
    assert.equal(r.status,503);
  }
});
test('public mode rejects alternate hostnames and requires exact explicit submission flag',async()=>{
  for(const host of ['https://review.example.test','https://preview-tyme-reader-reviews.example.workers.dev','https://tyme-reader-reviews.other.workers.dev']){
    assert.equal((await worker.fetch(new Request(host+'/reviews'),env)).status,403);
    assert.equal((await worker.fetch(new Request(host+'/admin',{headers:{'Cf-Access-Jwt-Assertion':'forged'}}),env)).status,403);
  }
  for(const value of [undefined,'false','TRUE',true,'1']){
    const r=await worker.fetch(new Request(HOST+'/reviews',{method:'POST',headers:{origin:ORIGIN}}),{...env,REVIEW_SUBMISSIONS_ENABLED:value});
    assert.equal(r.status,503);
  }
  assert.equal((await worker.fetch(new Request(HOST+'/reviews'),{...env,REVIEW_SUBMISSIONS_ENABLED:'false'})).status,200);
  assert.equal((await call('/test',{headers:{'Cf-Access-Jwt-Assertion':'forged'}})).status,404);
});
test('local-only harness requires isolated binding and cannot submit caller content',async()=>{
  const {default:local}=await import('./reader-review-local.mjs');
  const localSql=new DatabaseSync(':memory:');localSql.exec(schema);
  const E={LOCAL_SYNTHETIC_TEST:'true',TEST_DB:adapter(localSql),TEST_TURNSTILE_SECRET:'test-only-secret',TEST_HMAC_SECRET:'test-only-hmac-secret-at-least-32-chars',TEST_TURNSTILE_SITE_KEY:'synthetic-site-key'};
  const localOrigin='http://localhost:8787',callLocal=(path,init={},overrides={})=>local.fetch(new Request(localOrigin+path,init),{...E,...overrides});
  const before=await data();
  assert.equal((await callLocal('/',{}, {DB})).status,403);
  assert.equal((await callLocal('/',{}, {TEST_DB:undefined})).status,403);
  assert.equal((await callLocal('/',{}, {LOCAL_SYNTHETIC_TEST:'false'})).status,403);
  assert.equal((await local.fetch(new Request(HOST+'/'),E)).status,403);
  const page=await callLocal('/');assert.equal(page.status,200);assert.match(await page.text(),/Local synthetic review test/);
  assert.equal((await callLocal('/admin')).status,404);
  const post=(body,origin=localOrigin)=>callLocal('/reviews',{method:'POST',headers:{origin,'content-type':'application/json'},body:JSON.stringify(body)});
  assert.equal((await post({token:'private-local-token',comment:'not allowed'})).status,400);
  assert.equal((await post({token:'private-local-token'},ORIGIN)).status,403);
  assert.equal((await post({token:'private-local-token'})).status,201);
  const rows=localSql.prepare(pending).all();assert.equal(rows.length,1);assert.equal(rows[0].display_name,'TEST ONLY');assert.match(rows[0].comment,/^Synthetic test /);
  assert.equal((await (await callLocal('/reviews')).json()).total,0);
  assert.equal(localSql.prepare(single(publish,rows[0].id)).all().length,1);
  assert.equal((await (await callLocal('/reviews')).json()).total,1);
  assert.equal(localSql.prepare(single(remove,rows[0].id,'published')).all().length,1);
  assert.equal((await (await callLocal('/reviews')).json()).total,0);
  assert.deepEqual(await data(),before);
  const cfg=JSON.parse(readFileSync(new URL('../review-service/local-test.example.json',import.meta.url),'utf8'));
  assert.deepEqual(cfg.compatibility_flags,['fetch_redirect_error']);assert.equal(cfg.workers_dev,false);assert.equal(cfg.preview_urls,false);assert.deepEqual(cfg.routes,[]);
  assert.equal(cfg.dev.ip,'127.0.0.1');assert.equal(cfg.d1_databases.length,1);assert.equal(cfg.d1_databases[0].binding,'TEST_DB');
  assert.equal(cfg.d1_databases[0].database_id,'REPLACE_WITH_VERIFIED_DISTINCT_TEST_DATABASE_ID');
  localSql.close();
});
test('retention is off by default; approved schedule removes only stale pending and old rate buckets',async()=>{
  const retentionSql=new DatabaseSync(':memory:');retentionSql.exec(schema);
  const add=retentionSql.prepare("INSERT INTO reviews(id,rating,display_name,comment,status,created_at,published_at,duplicate_key) VALUES(?,3,'Anonymous','Synthetic',?,?,?,?)");
  add.run('stale','pending','2026-10-01T00:00:00.000Z',null,'a');
  add.run('recent','pending','2026-12-01T00:00:00.000Z',null,'b');
  add.run('published','published','2026-10-01T00:00:00.000Z','2026-10-02T00:00:00.000Z','c');
  retentionSql.prepare("INSERT INTO review_rate VALUES('2026-12-07','old',1),('2026-12-08','today',1)").run();
  retentionSql.prepare('INSERT INTO review_token_claims VALUES(?,?),(?,?)').run('a'.repeat(64),Date.parse('2026-12-08T11:59:00Z'),'b'.repeat(64),Date.parse('2026-12-08T12:10:00Z'));
  const controller={scheduledTime:Date.parse('2026-12-08T12:00:00Z')};
  const re={...env,DB:adapter(retentionSql)};
  await worker.scheduled(controller,re);assert.equal(retentionSql.prepare('SELECT COUNT(*) AS n FROM reviews').get().n,3);
  await worker.scheduled(controller,{...re,REVIEW_MODE:'private_test',REVIEW_RETENTION_ENABLED:'true'});assert.equal(retentionSql.prepare('SELECT COUNT(*) AS n FROM reviews').get().n,3);
  await worker.scheduled(controller,{...re,REVIEW_RETENTION_ENABLED:'true'});
  assert.deepEqual(retentionSql.prepare('SELECT id FROM reviews ORDER BY id').all().map(x=>x.id),['published','recent']);
  assert.deepEqual(retentionSql.prepare('SELECT day FROM review_rate').all().map(x=>x.day),['2026-12-08']);
  assert.deepEqual(retentionSql.prepare('SELECT fingerprint FROM review_token_claims').all().map(x=>x.fingerprint),['b'.repeat(64)]);
  retentionSql.close();
});

test('atomic token claims survive concurrent Siteverify success, changed content/IP and removal',async()=>{
 const token='race-shared-unit';
 const results=await Promise.all([review({token,comment:'Concurrent alpha'},'192.0.2.21'),review({token,comment:'Concurrent beta'},'192.0.2.22')]);
 assert.deepEqual(results.map(r=>r.status).sort((a,b)=>a-b),[201,400]);
 assert.equal((await results.find(r=>r.status===400).json()).error,'verification_failed');
 const rows=sql.prepare("SELECT id FROM reviews WHERE comment IN ('Concurrent alpha','Concurrent beta')").all();assert.equal(rows.length,1);
 sql.prepare('DELETE FROM reviews WHERE id=?').run(rows[0].id);
 assert.equal((await review({token,comment:'After removal'},'192.0.2.23')).status,400);
 const claims=sql.prepare('SELECT * FROM review_token_claims').all();
 assert.ok(claims.length>0);assert.ok(claims.every(c=>/^[0-9a-f]{64}$/.test(c.fingerprint)&&Number.isInteger(c.expires_at)));
 assert.ok(!JSON.stringify(claims).includes(token));
});
test('additive migration is idempotent, preserves rows and fails closed if missing',async()=>{
 const old=new DatabaseSync(':memory:');old.exec(schema.split('-- Additive migration only.')[0]);
 old.prepare("INSERT INTO reviews(id,rating,display_name,comment,status,created_at,duplicate_key) VALUES('preserved',1,'Anonymous','Synthetic preserved','pending','2026-12-08T00:00:00.000Z','preserved')").run();
 old.prepare("INSERT INTO review_rate VALUES('2026-12-08','old',1)").run();
 const oldEnv={...env,DB:adapter(old)};
 const send=token=>worker.fetch(new Request(HOST+'/reviews',{method:'POST',headers:{origin:ORIGIN,'content-type':'application/json','CF-Connecting-IP':'192.0.2.25'},body:JSON.stringify({rating:5,comment:'Synthetic migration check',consent:true,token})}),oldEnv);
 assert.equal((await send('migration-before')).status,503);
 assert.equal(old.prepare('SELECT COUNT(*) n FROM reviews').get().n,1);
 const migration=readFileSync(new URL('../review-service/migrations/0001_token_claims.sql',import.meta.url),'utf8');
 old.exec(migration);old.exec(migration);
 assert.equal(old.prepare("SELECT comment FROM reviews WHERE id='preserved'").get().comment,'Synthetic preserved');
 assert.equal(old.prepare("SELECT count FROM review_rate WHERE bucket='old'").get().count,1);
 old.prepare('INSERT INTO review_token_claims VALUES(?,?)').run('e'.repeat(64),Date.now()-1000);
 assert.equal((await send('migration-after')).status,201);
 assert.equal(old.prepare("SELECT COUNT(*) n FROM review_token_claims WHERE fingerprint=?").get('e'.repeat(64)).n,0);
 assert.equal(old.prepare('SELECT COUNT(*) n FROM review_token_claims').get().n,1);
 old.close();
});
