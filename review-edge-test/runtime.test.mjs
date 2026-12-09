import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {resolve} from 'node:path';
const require=createRequire(import.meta.url);
const wranglerRequire=createRequire(require.resolve('wrangler'));
const {Miniflare,convertV4MiniflareOptions}=wranglerRequire('miniflare');
const config=JSON.parse(readFileSync(new URL('./wrangler.jsonc',import.meta.url),'utf8'));
const host='https://tyme-reader-reviews-test.willsmynamelb.workers.dev';
const password='a'.repeat(64), secret='synthetic-local-siteverify-secret';
const schema=readFileSync(new URL('./schema.sql',import.meta.url),'utf8').replace(/^--.*$/gm,'').split(';').map(s=>s.trim()).filter(Boolean);
const sourcePaths=['review-edge-test/worker.mjs','review-service/worker.mjs'];
async function setup(flags,over={},oldSchema=false){
  const pending=new Map(),unexpected=[],verified=[];
  const mock={
    pendingInterceptors:()=>[...pending.keys()],
    assertNoPendingInterceptors(){assert.equal(pending.size,0);assert.deepEqual(unexpected,[])},
    close:async()=>{}
  };
  // An explicit outbound service handles only registered synthetic requests.
  // Any other destination or request is rejected without a network fetch.
  const outboundService=async request=>{
    if(request.url!=='https://challenges.cloudflare.com/turnstile/v0/siteverify'||request.method!=='POST'){
      unexpected.push('unexpected outbound destination or method');return new Response(null,{status:502});
    }
    const payload=await request.json();const expected=pending.get(payload.response);
    if(!expected||payload.secret!==secret||Object.keys(payload).sort().join(',')!=='response,secret'){
      unexpected.push('unexpected outbound payload');return new Response(null,{status:502});
    }
    verified.push(payload.response);if(--expected.remaining===0)pending.delete(payload.response);
    if(expected.barrier)await expected.barrier();
    return new Response(expected.body,{status:expected.status,headers:expected.headers});
  };
  const mf=new Miniflare(convertV4MiniflareOptions({
    modulesRoot:process.cwd(),
    modules:sourcePaths.map(p=>({type:'ESModule',path:resolve(p),contents:readFileSync(p,'utf8')})),
    compatibilityDate:config.compatibility_date,compatibilityFlags:flags,
    cf:false,host:'127.0.0.1',port:0,
    d1Databases:{TEST_DB:'synthetic-runtime-db'},
    bindings:{TEST_ENABLED:'true',TEST_EXPIRES_AT:new Date(Date.now()+3600000).toISOString(),TEST_ACCESS_SECRET:password,TEST_HMAC_SECRET:'b'.repeat(64),TEST_TURNSTILE_SECRET:secret,TEST_TURNSTILE_SITE_KEY:'mock-test-sitekey',...over},
    outboundService
  }));
  try{
    const db=await mf.getD1Database('TEST_DB');
    await db.batch(schema.filter(s=>!oldSchema||!s.includes('review_token_claims')).map(s=>db.prepare(s)));
    const call=(p,opts={})=>mf.dispatchFetch(host+p,{...opts,redirect:'manual'});
    const login=await call('/login',{method:'POST',headers:{Origin:host,'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({password}).toString()});
    const cookie=login.headers.get('Set-Cookie')?.split(';')[0];
    const post=(sample,token,headers={})=>call('/reviews',{method:'POST',headers:{Cookie:cookie,Origin:host,'Content-Type':'application/json','CF-Connecting-IP':'192.0.2.9',...headers},body:JSON.stringify({sample,token})});
    const listing=()=>call('/reviews',{headers:{Cookie:cookie}});
    const verify=(token,status=200,body={success:true,hostname:new URL(host).hostname,action:'reader_review'},headers={'Content-Type':'application/json'},remaining=1,barrier)=>{
      assert.ok(!pending.has(token));pending.set(token,{status,body:typeof body==='string'?body:JSON.stringify(body),headers,remaining,barrier});
    };
    return {mf,mock,db,call,login,cookie,post,listing,verify,verified};
  }catch(e){await mf.dispose();await mock.close();throw e}
}
const count=async db=>(await db.prepare('SELECT COUNT(*) AS n FROM reviews').first()).n;
const attempts=async db=>(await db.prepare('SELECT COALESCE(SUM(count),0) AS n FROM review_rate').first()).n;
async function expect(r,status,error){assert.equal(r.status,status,await r.clone().text());if(error)assert.equal((await r.json()).error,error)}
test('old compatibility date without flag reproduces 503 before Siteverify request',async()=>{
 const x=await setup([]);
 try{
  assert.equal(x.login.status,303);x.verify('old-flag-missing');
  await expect(await x.post(1,'old-flag-missing'),503,'unavailable');
  assert.equal(x.mock.pendingInterceptors().length,1,'request must not reach mock');
  assert.equal(await count(x.db),0);assert.equal(await attempts(x.db),0);
 }finally{await x.mf.dispose();await x.mock.close()}
});
test('corrected workerd: authentication, outbound redirect refusal, Siteverify and actual local D1 lifecycle',async()=>{
 assert.deepEqual(config.compatibility_flags,['fetch_redirect_error']);
 const x=await setup(config.compatibility_flags);
 try{
  assert.equal(x.login.status,303);assert.match(x.login.headers.get('Set-Cookie'),/Secure; HttpOnly; SameSite=Strict/);
  assert.match(await (await x.call('/')).text(),/Temporary access key/);
  await expect(await x.call('/reviews'),401,'authentication_required');
  await expect(await x.call('/admin',{headers:{Cookie:x.cookie}}),404,'not_found');
  await expect(await x.post(1,'foreign',{Origin:'https://tymetobegin.com'}),403);
  await expect(await x.post(1,'bad-cookie',{Cookie:x.cookie+'x'}),401);
  await expect(await x.post(0,'bad-sample'),400,'invalid_submission');
  const page=await x.call('/',{headers:{Cookie:x.cookie}});assert.equal(page.status,200);assert.match(await page.text(),/Submit verified sample/);
  for(const status of [301,302,303,307,308]){
   const token='redirect-'+status;x.verify(token,status,'',{Location:'https://blocked.invalid/redirect'});
   await expect(await x.post(1,token),503,'unavailable');
   assert.equal(x.mock.pendingInterceptors().length,0,'initial redirect must be received');
  }
  x.verify('redirect-no-location',302,'',{});await expect(await x.post(1,'redirect-no-location'),503,'unavailable');
  x.verify('upstream-down',503,'');await expect(await x.post(1,'upstream-down'),503,'unavailable');
  x.verify('malformed-json',200,'not-json');await expect(await x.post(1,'malformed-json'),503,'unavailable');
  for(const [token,body] of [['invalid',{success:false}],['wrong-host',{success:true,hostname:'example.test',action:'reader_review'}],['wrong-action',{success:true,hostname:new URL(host).hostname,action:'other'}]]){
   x.verify(token,200,body);await expect(await x.post(1,token),400,'verification_failed');
  }
  assert.equal(await count(x.db),0);assert.equal(await attempts(x.db),0);
  x.verify('valid-1');const valid=await x.post(1,'valid-1');await expect(valid,201);assert.equal((await valid.json()).status,'pending');
  assert.equal(await count(x.db),1);assert.equal(await attempts(x.db),1);
  assert.equal((await (await x.listing()).json()).total,0);
  x.verify('valid-1',200,{success:false});await expect(await x.post(1,'valid-1'),400,'verification_failed');
  x.verify('duplicate');await expect(await x.post(1,'duplicate'),409,'duplicate');assert.equal(await attempts(x.db),2);
  const row=await x.db.prepare('SELECT id,rating,status,comment FROM reviews').first();assert.equal(row.rating,1);assert.equal(row.status,'pending');assert.equal(row.comment,'Synthetic review sample 1');
  const guide=readFileSync(new URL('../review-service/MODERATION.md',import.meta.url),'utf8');const fence=String.fromCharCode(96).repeat(3);const stmts=guide.split(fence+'sql\n').slice(1).map(s=>s.split('\n'+fence)[0]);
  const published=await x.db.prepare(stmts[1].replace('REPLACE_WITH_EXACT_REVIEW_ID',row.id)).all();assert.equal(published.results.length,1);
  const list=await (await x.listing()).json();assert.equal(list.total,1);assert.equal(list.reviews[0].rating,1);
  const deleted=await x.db.prepare(stmts[2].replace('REPLACE_WITH_EXACT_REVIEW_ID',row.id).replace('REPLACE_WITH_CONFIRMED_STATUS','published')).all();assert.equal(deleted.results.length,1);assert.equal((await (await x.listing()).json()).total,0);
  for(let i=2;i<=4;i++){x.verify('valid-'+i);await expect(await x.post(i,'valid-'+i),201)}
  assert.equal(await attempts(x.db),5);await expect(await x.post(5,'capped'),429,'rate_limited');assert.equal(await count(x.db),3);
  x.mock.assertNoPendingInterceptors();
  const out=await x.call('/logout',{method:'POST',headers:{Cookie:x.cookie,Origin:host}});assert.equal(out.status,303);assert.match(out.headers.get('Set-Cookie'),/Max-Age=0/);
 }finally{await x.mf.dispose();await x.mock.close()}
});
test('locked and expired configs deny before authentication or outbound calls',async()=>{
 for(const over of [{TEST_ENABLED:'false'},{TEST_EXPIRES_AT:'2000-01-01T00:00:00Z'}]){
  const x=await setup(config.compatibility_flags,over);
  try{await expect(x.login,503,'unavailable');await expect(await x.call('/reviews'),503,'unavailable');assert.equal(await count(x.db),0);x.mock.assertNoPendingInterceptors()}finally{await x.mf.dispose();await x.mock.close()}
 }
});

test('authenticated simultaneous replay: both Siteverify calls succeed, but one D1 claim and review survive',async()=>{
 const x=await setup(config.compatibility_flags);
 let arrived=0,release,timer;
 const both=new Promise(r=>release=r);
 const barrier=async()=>{if(++arrived===2){clearTimeout(timer);release()}else timer=setTimeout(release,2000);await both};
 try{
  const token='synthetic-race-token';
  x.verify(token,200,undefined,undefined,2,barrier);
  const rs=await Promise.all([x.post(5,token,{'CF-Connecting-IP':'192.0.2.11'}),x.post(6,token,{'CF-Connecting-IP':'192.0.2.12'})]);
  assert.equal(arrived,2);assert.equal(x.verified.filter(v=>v===token).length,2);
  assert.deepEqual(rs.map(r=>r.status).sort((a,b)=>a-b),[201,400]);
  assert.equal((await rs.find(r=>r.status===400).json()).error,'verification_failed');
  assert.equal(await count(x.db),1);assert.equal(await attempts(x.db),1);
  const claims=(await x.db.prepare('SELECT fingerprint,expires_at FROM review_token_claims').all()).results;
  assert.equal(claims.length,1);assert.match(claims[0].fingerprint,/^[0-9a-f]{64}$/);
  assert.ok(claims[0].expires_at>Date.now()+14*60000);assert.ok(!JSON.stringify(claims).includes(token));
  assert.equal((await (await x.listing()).json()).total,0);
  const row=await x.db.prepare('SELECT id,comment FROM reviews').first();
  assert.match(row.comment,/^Synthetic review sample [56]$/);
  await x.db.prepare('DELETE FROM reviews WHERE id=?').bind(row.id).run();
  x.verify(token);await expect(await x.post(1,token,{'CF-Connecting-IP':'192.0.2.13'}),400,'verification_failed');
  assert.equal(await count(x.db),0);assert.equal(await attempts(x.db),1);x.mock.assertNoPendingInterceptors();
 }finally{clearTimeout(timer);await x.mf.dispose();await x.mock.close()}
});
test('isolated additive migration is idempotent and missing schema fails closed',async()=>{
 const x=await setup(config.compatibility_flags,{},true);
 try{
  x.verify('before');await expect(await x.post(1,'before'),503,'unavailable');assert.equal(await count(x.db),0);assert.equal(await attempts(x.db),0);
  const migration=readFileSync(new URL('./migrations/0001_token_claims.sql',import.meta.url),'utf8').replace(/^--.*$/gm,'').split(';').map(s=>s.trim()).filter(Boolean);
  for(let i=0;i<2;i++)await x.db.batch(migration.map(s=>x.db.prepare(s)));
  const marker=await x.db.prepare('SELECT purpose FROM tyme_test_environment WHERE id=1').first();assert.equal(marker.purpose,'tyme-edge-synthetic-only-v1');
  await x.db.prepare('INSERT INTO review_token_claims VALUES(?,?)').bind('e'.repeat(64),Date.now()-1000).run();
  x.verify('after');await expect(await x.post(1,'after'),201);
  assert.equal((await x.db.prepare('SELECT COUNT(*) AS n FROM review_token_claims').first()).n,1);
  assert.equal((await x.db.prepare('SELECT COUNT(*) AS n FROM review_token_claims WHERE fingerprint=?').bind('e'.repeat(64)).first()).n,0);
  assert.equal(await count(x.db),1);x.mock.assertNoPendingInterceptors();
 }finally{await x.mf.dispose();await x.mock.close()}
});
