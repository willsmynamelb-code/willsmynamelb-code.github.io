// Explicit manual dispatch only. No credentials, no production review payloads, no analytics beacons transmitted.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile,writeFile,mkdir} from 'node:fs/promises';
import {chromium} from 'playwright';
const API='https://tyme-reader-reviews.willsmynamelb.workers.dev/reviews';
const SITE='https://tymetobegin.com';
const report={mode:process.argv[2],checks:[]};
function check(name,pass){report.checks.push({name,pass:!!pass});console.log((pass?'PASS ':'FAIL ')+name)}
const request=(path=API,options={})=>fetch(path,{...options,redirect:'error',signal:AbortSignal.timeout(12000)});
function protection(r){return /(?:^|,)\s*no-store(?:,|$)/i.test(r.headers.get('cache-control')||'')&&/noindex/i.test(r.headers.get('x-robots-tag')||'')&&r.headers.get('x-content-type-options')==='nosniff'}
async function hosted(){
  // No personal content is printed, including if published rows already exist.
  for(const origin of [null,SITE,'https://www.tymetobegin.com']){
    const r=await request(API,{headers:origin?{Origin:origin}:{}});
    const d=await r.json().catch(()=>null);
    check('GET listing '+(origin||'without Origin'),r.status===200&&Number.isSafeInteger(d?.total)&&Array.isArray(d?.reviews)&&d.pageSize===2&&protection(r)&&/Origin/i.test(r.headers.get('vary')||'')&&(origin?r.headers.get('access-control-allow-origin')===origin:!r.headers.has('access-control-allow-origin')));
  }
  for(const origin of [SITE,'https://www.tymetobegin.com','https://denied.example.invalid']){
    const allowed=origin!== 'https://denied.example.invalid';
    const r=await request(API,{method:'OPTIONS',headers:{Origin:origin,'Access-Control-Request-Method':'POST','Access-Control-Request-Headers':'content-type'}});
    check('OPTIONS '+(allowed?origin:'denied origin'),allowed?r.status===204&&r.headers.get('access-control-allow-origin')===origin&&/POST/i.test(r.headers.get('access-control-allow-methods')||'')&&/content-type/i.test(r.headers.get('access-control-allow-headers')||'')&&protection(r):r.status===403&&!r.headers.has('access-control-allow-origin'));
  }
  const denied=await request(API,{headers:{Origin:'https://denied.example.invalid'}});
  check('GET denied origin',denied.status===403&&!denied.headers.has('access-control-allow-origin')&&protection(denied));
  for(const path of ['/admin','/test','/reviews/admin']){
    const r=await request(new URL(path,API),{headers:{Origin:SITE}});
    check('Unavailable route '+path,r.status===404&&protection(r));
  }
  // Empty POST, no token or review fields, even if configuration is wrong.
  const rejected=await request(API,{method:'POST',headers:{Origin:SITE,'Content-Type':'application/json'},body:''});
  check('Disabled submission fails closed',rejected.status===503&&protection(rejected));
}
async function privacy(){
  const browser=await chromium.launch({headless:true});
  // Use genuine fetched tag JavaScript with a local, branch-accurate page under the approved origin.
  // Route all browser requests; only separately fetched allowlisted static tag scripts can leave the runner.
  // No review API, Google measurement, pixels, beacons, or challenge requests are transmitted.
  const tagId='G-Y46CQ8WRY5', containerId='GTM-NSPFPJ8P';
  const canary='tymeqaprivacycanary526', email=canary+'@example.invalid', name='Synthetic QA Canary', comment='Synthetic QA marker '+canary;
  const needles=[canary,email,name,comment,'synthetic-qa-token',...([email,name,canary].map(v=>createHash('sha256').update(v.toLowerCase().trim()).digest('hex')))];
  const staticTypes={'.html':'text/html; charset=utf-8','.js':'application/javascript','.css':'text/css','.svg':'image/svg+xml','.webp':'image/webp','.png':'image/png','.jpg':'image/jpeg','.woff2':'font/woff2','.ico':'image/x-icon'};
  async function run(optout){
    const ctx=await browser.newContext({viewport:{width:390,height:900},serviceWorkers:'block',reducedMotion:'reduce'});
    const observed=[];let scriptLoaded=false,scriptBlocked=false,reviewPosts=0;
    await ctx.route('**/*',async route=>{
      const req=route.request(),u=new URL(req.url()),body=req.postData()||'';
      if(u.origin===SITE){
        const p=u.pathname==='/'?'index.html':decodeURIComponent(u.pathname.slice(1));
        if(!/^[A-Za-z0-9_./-]+$/.test(p)||p.split('/').includes('..')||!staticTypes[p.slice(p.lastIndexOf('.'))])return route.abort();
        try{return route.fulfill({status:200,contentType:staticTypes[p.slice(p.lastIndexOf('.'))],body:await readFile(p)})}catch{return route.abort()}
      }
      if(u.origin===new URL(API).origin&&u.pathname==='/reviews'){
        if(req.method()==='POST'){reviewPosts++;return route.fulfill({status:503,headers:{'access-control-allow-origin':SITE},contentType:'application/json',body:'{}'})}
        if(req.method()==='OPTIONS')return route.fulfill({status:204,headers:{'access-control-allow-origin':SITE,'access-control-allow-methods':'GET, POST, OPTIONS','access-control-allow-headers':'Content-Type'}});
        return route.fulfill({status:200,headers:{'access-control-allow-origin':SITE},contentType:'application/json',body:'{"total":0,"average":null,"page":1,"pageSize":2,"pages":1,"reviews":[]}'});
      }
      if(u.href==='https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit'||(u.origin==='https://challenges.cloudflare.com'&&u.pathname==='/turnstile/v0/api.js')){
        return route.fulfill({status:200,contentType:'application/javascript',body:"window.turnstile={render(sel,o){o.callback('synthetic-qa-token');return 'fixture'},reset(){}};"});
      }
      const decoded=(v)=>{try{return decodeURIComponent(v.replace(/\+/g,' ')).toLowerCase()}catch{return v.toLowerCase()}};
      const inspected=decoded(u.href+' '+body);
      const sensitive=needles.some(n=>inspected.includes(n.toLowerCase()));
      // Fetch static code using a separate Node request, not browser cookies/referrers/headers.
      const tagScript=u.origin==='https://www.googletagmanager.com'&&['/gtag/js','/gtm.js'].includes(u.pathname)&&req.resourceType()==='script';
      if(tagScript&&!sensitive&&[tagId,containerId].includes(u.searchParams.get('id'))&&[...u.searchParams].every(([k,v])=>['id','l','cx','gtm'].includes(k)&&/^[A-Za-z0-9_.-]{1,100}$/.test(v))){
        try{const r=await request(u.href);if(!r.ok)throw Error('tag download');const js=await r.text();scriptLoaded=true;return route.fulfill({status:200,contentType:'application/javascript',body:js})}catch{scriptBlocked=true;return route.abort()}
      }
      if(tagScript)scriptBlocked=true;
      const parts=[u.searchParams,...body.split('\n').filter(Boolean).map(s=>new URLSearchParams(s))];
      const eventNames=parts.map(p=>p.get('en')).filter(Boolean);
      const userData=parts.some(p=>[...p.keys()].some(k=>/^(?:em|user_data|user_id|up\.|ep\.user_data)/i.test(k)));
      observed.push({sensitive,userData,eventNames,measurement:/\/(?:g\/)?collect(?:\/|$)/.test(u.pathname)});
      return route.abort();
    });
    try{
      const p=await ctx.newPage();
      p.on('dialog',d=>d.dismiss());
      await p.goto(SITE+'/'+(optout?'#tyme-analytics-off':''),{waitUntil:'domcontentloaded'});
      await p.locator('#nr-summary').getByText('No reviews published yet',{exact:false}).waitFor({timeout:12000}).catch(()=>p.waitForFunction(()=>document.getElementById('nr-summary').textContent.includes('No reviews published yet'),null,{timeout:12000}));
      // Allow genuine tag initialization; an observed baseline page_view is required to avoid false passes.
      if(!optout)for(let i=0;i<25&&!observed.some(x=>x.measurement&&x.eventNames.includes('page_view'));i++)await p.waitForTimeout(400);
      await p.locator('#nr-write').click();
      await p.locator('#nr-comment').fill(comment+' '+email);
      await p.locator('#nr-name').fill(name);
      await p.getByRole('radio',{name:'3 stars',exact:true}).check();
      await p.locator('#nr-consent').check();
      await p.locator('#nr-submit').click();
      for(let i=0;i<20&&reviewPosts===0;i++)await p.waitForTimeout(250);
      await p.waitForTimeout(2500);
      check((optout?'Opt-out':'Normal')+' actual tag script fetched',scriptLoaded&&!scriptBlocked);
      check((optout?'Opt-out':'Normal')+' synthetic submission intercepted locally',reviewPosts===1);
      check((optout?'Opt-out':'Normal')+' no sensitive or user-provided data in attempted outbound requests',!observed.some(x=>x.sensitive||x.userData));
      check((optout?'Opt-out':'Normal')+' no automatic form events attempted',!observed.some(x=>x.eventNames.some(e=>e==='form_start'||e==='form_submit')));
      check(optout?'Opt-out suppresses measurement attempts':'Normal tag attempted baseline page_view',optout?!observed.some(x=>x.measurement):observed.some(x=>x.measurement&&x.eventNames.includes('page_view')));
    }finally{await ctx.close()}
  }
  try{await run(false);await run(true)}finally{await browser.close()}
}
await mkdir('qa-results',{recursive:true});
try{
  if(report.mode==='hosted')await hosted();
  else if(report.mode==='privacy')await privacy();
  else throw Error('explicit hosted or privacy mode required');
}catch{check('Requested verification completed without runtime or transport failure',false)}
finally{await writeFile('qa-results/review-release-'+report.mode+'.json',JSON.stringify(report,null,2))}
assert.ok(report.checks.length>0&&report.checks.every(x=>x.pass),'Release verification incomplete or failed; see status-only report');
