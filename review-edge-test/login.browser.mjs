import {createServer} from 'node:https';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';
import {chromium} from 'playwright';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import edge from './worker.mjs';
const host='https://tyme-reader-reviews-test.willsmynamelb.workers.dev',password='a'.repeat(64);
const db=new DatabaseSync(':memory:');db.exec(readFileSync(new URL('./schema.sql',import.meta.url),'utf8'));
const DB={prepare(q){let p=[];const x={bind(...v){p=v;return x},async first(){return db.prepare(q).get(...p)},async all(){return {results:db.prepare(q).all(...p)}},async run(){return {meta:{changes:Number(db.prepare(q).run(...p).changes)}}}};return x}};
const env={TEST_ENABLED:'true',TEST_EXPIRES_AT:new Date(Date.now()+3600000).toISOString(),TEST_DB:DB,TEST_ACCESS_SECRET:password,TEST_HMAC_SECRET:'b'.repeat(64),TEST_TURNSTILE_SECRET:'mock-test-secret',TEST_TURNSTILE_SITE_KEY:'mock-test-sitekey'};
// Real local TLS transport for redirect and cookie behavior; never contact the deployed Worker.
const dir=mkdtempSync(join(tmpdir(),'tyme-local-tls-'));
const cert=join(dir,'cert.pem'),key=join(dir,'key.pem');
execFileSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-days','1','-subj','/CN=localhost','-addext','subjectAltName=DNS:localhost','-keyout',key,'-out',cert],{stdio:'ignore'});
let local;
const server=createServer({key:readFileSync(key),cert:readFileSync(cert)},async(req,res)=>{
 try{
  const parts=[];for await(const part of req)parts.push(part);
  const headers=new Headers();for(const [k,v] of Object.entries(req.headers))if(v!==undefined)headers.set(k,Array.isArray(v)?v.join(', '):v);
  // Translate only the known local test origin to the canonical Worker origin.
  if(headers.get('Origin')===local)headers.set('Origin',host);
  const result=await edge.fetch(new Request(host+req.url,{method:req.method,headers,...(['GET','HEAD'].includes(req.method)?{}:{body:Buffer.concat(parts)})}),env);
  console.log(req.method,new URL(req.url,local).pathname,'status:',result.status);
  res.writeHead(result.status,Object.fromEntries(result.headers));res.end(Buffer.from(await result.arrayBuffer()));
 }catch(e){console.error('Local test transport error',e.message);res.writeHead(500);res.end('Local test error')}
});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
local='https://localhost:'+server.address().port;
const browser=await chromium.launch({headless:true});
try{
 for(const width of [320,390,768]){
  const context=await browser.newContext({viewport:{width,height:800},isMobile:width<768,hasTouch:width<768,ignoreHTTPSErrors:true});
  await context.route('**/*',async route=>{
   const url=new URL(route.request().url());
   if(url.origin==='https://challenges.cloudflare.com')return route.fulfill({contentType:'application/javascript',body:'window.turnstile={render:()=>1,reset:()=>{}};window.tymeReady?.();'});
   if(url.origin!==local)return route.abort();
   return route.continue();
  });
  const page=await context.newPage();await page.goto(local);
  await page.getByLabel('Temporary access key').fill('wrong');
  await page.getByRole('button',{name:'Show key'}).click();assert.equal(await page.locator('#password').getAttribute('type'),'text');
  await page.getByRole('button',{name:'Hide key'}).click();assert.equal(await page.locator('#password').getAttribute('type'),'password');
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
  await page.getByRole('button',{name:'Sign in'}).click();await page.getByRole('alert').filter({hasText:'64 hexadecimal'}).waitFor();
  assert.equal(await page.locator('#password').inputValue(),'');
  await page.getByLabel('Temporary access key').fill('c'.repeat(64));await page.getByRole('button',{name:'Sign in'}).click();await page.getByRole('alert').filter({hasText:'does not match'}).waitFor();
  await page.getByLabel('Temporary access key').fill('  '+password.toUpperCase()+'  ');await page.getByRole('button',{name:'Sign in'}).click();await page.getByRole('heading',{name:'Isolated reader review test'}).waitFor();
  const c=(await context.cookies(local)).find(x=>x.name==='__Host-tyme-test');assert.ok(c?.httpOnly&&c.secure&&c.sameSite==='Strict');assert.equal(await page.evaluate(()=>document.cookie.includes('__Host-tyme-test')),false);
  await page.getByRole('button',{name:'Sign out'}).click();await page.getByRole('heading',{name:'Private T.Y.M.E. test'}).waitFor();assert.ok(!(await context.cookies(local)).some(x=>x.name==='__Host-tyme-test'));
  await context.close();console.log('PASS mobile sign-in, validation, secure session and logout at '+width+'px');
 }
}finally{await browser.close();await new Promise(resolve=>server.close(resolve));db.close();rmSync(dir,{recursive:true,force:true})}
