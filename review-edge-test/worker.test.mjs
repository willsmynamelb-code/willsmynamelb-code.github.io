import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import edge from './worker.mjs';
import production from '../review-service/worker.mjs';
const schema=readFileSync(new URL('./schema.sql',import.meta.url),'utf8');
const prodSchema=readFileSync(new URL('../review-service/schema.sql',import.meta.url),'utf8');
const sql=new DatabaseSync(':memory:');sql.exec(schema);
const prod=new DatabaseSync(':memory:');prod.exec(prodSchema);
let reads=0;
const adapter=db=>({prepare(query){reads++;let params=[];const s={bind(...p){params=p;return s},async first(){return db.prepare(query).get(...params)},async all(){return {results:db.prepare(query).all(...params)}},async run(){return {meta:{changes:Number(db.prepare(query).run(...params).changes)}}}};return s}});
const HOST='https://tyme-reader-reviews-test.willsmynamelb.workers.dev',password='a'.repeat(64);

const env={TEST_ENABLED:'true',TEST_EXPIRES_AT:new Date(Date.now()+3600000).toISOString(),TEST_DB:adapter(sql),TEST_ACCESS_SECRET:password,TEST_HMAC_SECRET:'b'.repeat(64),TEST_TURNSTILE_SECRET:'mock-test-only-secret',TEST_TURNSTILE_SITE_KEY:'mock-test-sitekey'};
const call=(path,init={},over={})=>edge.fetch(new Request(HOST+path,init),{...env,...over});
const login=(value,over={},origin=HOST)=>call('/login',{method:'POST',headers:{Origin:origin,'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({password:value})},over);
const signed=await login(password);
assert.equal(signed.status,303);
const cookie=signed.headers.get('Set-Cookie').split(';')[0];
const headers={Cookie:cookie};
const post=(sample,token,over={})=>call('/reviews',{method:'POST',headers:{...headers,Origin:HOST,'Content-Type':'application/json','CF-Connecting-IP':'192.0.2.9'},body:JSON.stringify({sample,token})},over);
const seen=new Set();let verifies=0;
globalThis.fetch=async(url,opts)=>{assert.equal(url,'https://challenges.cloudflare.com/turnstile/v0/siteverify');const x=JSON.parse(opts.body);assert.equal(x.secret,env.TEST_TURNSTILE_SECRET);verifies++;if(x.response==='down')return new Response('',{status:503});if(x.response==='invalid'||seen.has(x.response))return Response.json({success:false});seen.add(x.response);return Response.json({success:true,hostname:x.response==='wrong-host'?'example.test':new URL(HOST).hostname,action:x.response==='wrong-action'?'other':'reader_review'})};
test('configuration is inert with the distinct test database identifier',()=>{
  const c=JSON.parse(readFileSync(new URL('./wrangler.jsonc',import.meta.url),'utf8'));
  assert.deepEqual(c.compatibility_flags,['fetch_redirect_error']);assert.equal(c.compatibility_date,'2026-12-08');assert.equal(c.name,'tyme-reader-reviews-test');assert.equal(c.workers_dev,false);assert.equal(c.preview_urls,false);assert.deepEqual(c.routes,[]);assert.equal(c.vars.TEST_ENABLED,'false');assert.equal(c.d1_databases[0].binding,'TEST_DB');assert.equal(c.d1_databases[0].database_id,'738f1089-eabb-4648-99e2-c668cd4f7e6e');assert.notEqual(c.d1_databases[0].database_id,JSON.parse(readFileSync(new URL('../review-service/wrangler.jsonc',import.meta.url),'utf8')).d1_databases[0].database_id);assert.equal(c.d1_databases.length,1);assert.equal(c.observability.enabled,false);assert.equal(c.triggers,undefined);
});
test('locked, expired, excessive lifetime, wrong host, missing or wrong authorization deny before DB or external fetch',async()=>{
  const before=reads;
  for(const e of [{TEST_ENABLED:'false'},{TEST_ENABLED:true},{TEST_EXPIRES_AT:'invalid'},{TEST_EXPIRES_AT:new Date(Date.now()-1000).toISOString()},{TEST_EXPIRES_AT:new Date(Date.now()+90000000).toISOString()},{DB:adapter(prod)},{TEST_DB:undefined}])assert.equal((await call('/',{headers},e)).status,503);
  assert.equal((await edge.fetch(new Request('https://alias.example.test/',{headers}),env)).status,403);
  const page=await call('/');assert.equal(page.status,200);assert.match(await page.text(),/Temporary access key/);assert.equal(page.headers.get('WWW-Authenticate'),null);assert.equal(page.headers.get('Referrer-Policy'),'same-origin');
  for(const path of ['/reviews','/admin']){const r=await call(path);assert.equal(r.status,401);assert.equal(r.headers.get('WWW-Authenticate'),null)}
  assert.equal((await call('/reviews',{headers:{Cookie:cookie.slice(0,-1)+(cookie.endsWith('0')?'1':'0')}})).status,401);
  assert.equal((await call('/reviews',{headers:{Authorization:'Basic '+Buffer.from('tester:'+password).toString('base64')}})).status,401);
  assert.equal((await call('/reviews',{headers:{...headers,Origin:'https://tymetobegin.com'}})).status,403);
  assert.equal((await call('/?token=secret',{headers})).status,403);assert.equal(reads,before);assert.equal(verifies,0);
});

test('mobile sign-in validates format, normalizes paste, never echoes key, and issues a bounded secure cookie',async()=>{
  const before=reads;
  const bad=await login('not-a-key');assert.equal(bad.status,400);const body=await bad.text();assert.match(body,/64 hexadecimal/);assert.ok(!body.includes('not-a-key'));assert.equal(bad.headers.get('Set-Cookie'),null);
  const wrong=await login('c'.repeat(64));assert.equal(wrong.status,401);const text=await wrong.text();assert.match(text,/does not match/);assert.ok(!text.includes('c'.repeat(64)));assert.equal(wrong.headers.get('Set-Cookie'),null);
  assert.equal((await login(password,{},'https://tymetobegin.com')).status,403);
  assert.equal((await call('/login',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:'password='+password})).status,403);
  assert.equal((await call('/login',{method:'POST',headers:{Origin:HOST,'Content-Type':'application/x-www-form-urlencoded'},body:'password='+password+'&password='+password})).status,400);
  assert.equal((await login('x'.repeat(2000))).status,400);
  const ok=await login('  '+password.toUpperCase()+'  ');assert.equal(ok.status,303);assert.equal(ok.headers.get('Location'),'/');
  const h=ok.headers.get('Set-Cookie');assert.match(h,/^__Host-tyme-test=\d+\.[0-9a-f]{32}\.[0-9a-f]{64}; Path=\/; Secure; HttpOnly; SameSite=Strict; Max-Age=\d+$/);assert.ok(!h.includes(password));assert.ok(Number(h.match(/Max-Age=(\d+)/)[1])<=1800);
  const short=await login(password,{TEST_EXPIRES_AT:new Date(Date.now()+60000).toISOString()});assert.equal(short.status,303);assert.ok(Number(short.headers.get('Set-Cookie').match(/Max-Age=(\d+)/)[1])<=60);
  assert.equal((await login(password,{TEST_ACCESS_SECRET:'invalid'})).status,503);
  assert.equal(reads,before);assert.equal(verifies,0);
});
test('session rejects tampering, duplicate cookies, changed key or window; logout clears cookie',async()=>{
  const before=reads;
  for(const bad of [cookie+'; '+cookie,cookie.replace(/\d+\./,'9999999999.'),cookie+'x'])assert.equal((await call('/reviews',{headers:{Cookie:bad}})).status,401);
  assert.equal((await call('/reviews',{headers},{TEST_ACCESS_SECRET:'c'.repeat(64)})).status,401);
  assert.equal((await call('/reviews',{headers},{TEST_EXPIRES_AT:new Date(Date.now()+3700000).toISOString()})).status,401);
  assert.equal((await call('/logout',{method:'POST',headers:{...headers,Origin:'https://evil.test'}})).status,403);
  const out=await call('/logout',{method:'POST',headers:{...headers,Origin:HOST}});assert.equal(out.status,303);assert.match(out.headers.get('Set-Cookie'),/Max-Age=0/);assert.equal(reads,before);
});

test('rejects accidental production DB even if binding named TEST_DB; distinct credentials required',async()=>{
  assert.equal((await call('/',{headers},{TEST_DB:adapter(prod)})).status,503);
  assert.equal(prod.prepare('SELECT COUNT(*) n FROM reviews').get().n,0);
  assert.equal((await call('/',{headers},{TEST_HMAC_SECRET:password})).status,503);
});
test('authenticated browser page contains no secrets, no admin, no cross-origin API, bounded fixed-content input',async()=>{
  const p=await call('/',{headers});assert.equal(p.status,200);assert.match(p.headers.get('Content-Security-Policy'),/frame-ancestors 'none'/);assert.equal(p.headers.get('Referrer-Policy'),'same-origin');const html=await p.text();assert.match(html,/Submit verified sample/);assert.match(html,/Test simultaneous token reuse/);assert.ok(!html.includes(password)&&!html.includes(env.TEST_TURNSTILE_SECRET));
  for(const path of ['/admin','/admin/reviews','/test'])assert.equal((await call(path,{headers})).status,404);
  assert.equal((await call('/reviews',{method:'OPTIONS',headers})).status,405);
  assert.equal((await call('/reviews',{method:'POST',headers:{...headers,'Content-Type':'application/json'},body:'{}'})).status,403);
  assert.equal((await post(0,'valid')).status,400);
  assert.equal((await call('/reviews',{method:'POST',headers:{...headers,Origin:HOST,'Content-Type':'application/json','CF-Connecting-IP':'192.0.2.9'},body:JSON.stringify({sample:1,token:'valid',comment:'caller text'})})).status,400);
  assert.equal((await post(1,'x'.repeat(5000))).status,400);
});
test('shared submission logic, mocked Siteverify, serial replay, duplicate, rate, moderation',async()=>{
  for(const t of ['invalid','wrong-host','wrong-action'])assert.equal((await post(1,t)).status,400);
  assert.equal((await post(1,'down')).status,503);
  assert.equal((await post(1,'valid-1')).status,201);
  assert.equal((await post(1,'valid-1')).status,400);
  assert.equal((await post(1,'valid-duplicate')).status,409);
  const row=sql.prepare('SELECT * FROM reviews').get();assert.equal(row.status,'pending');assert.equal(row.comment,'Synthetic review sample 1');assert.equal(row.rating,1);
  const get=async()=>(await (await call('/reviews',{headers})).json());
  assert.equal((await get()).total,0);
  const guide=readFileSync(new URL('../review-service/MODERATION.md',import.meta.url),'utf8');
  const fence=String.fromCharCode(96).repeat(3);
  const statements=guide.split(fence+'sql\n').slice(1).map(x=>x.split('\n'+fence)[0]);
  const publish=statements[1].replace('REPLACE_WITH_EXACT_REVIEW_ID',row.id);
  assert.equal(sql.prepare(publish).all().length,1);assert.equal((await get()).total,1);assert.equal((await get()).reviews[0].rating,1);
  assert.equal(sql.prepare(statements[2].replace('REPLACE_WITH_EXACT_REVIEW_ID',row.id).replace('REPLACE_WITH_CONFIRMED_STATUS','published')).all().length,1);
  assert.equal((await get()).total,0);
  for(let i=2;i<=4;i++)assert.equal((await post(i,'valid-'+i)).status,201);
  assert.equal((await post(5,'valid-5')).status,429);assert.equal(prod.prepare('SELECT COUNT(*) n FROM reviews').get().n,0);
  const prodResp=await production.fetch(new Request('https://tyme-reader-reviews.willsmynamelb.workers.dev/reviews'),{REVIEW_MODE:'locked',DB:adapter(prod)});assert.equal(prodResp.status,503);
});
