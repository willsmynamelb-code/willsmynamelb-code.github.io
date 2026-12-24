import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import AxeBuilder from '@axe-core/playwright';
const browser=await chromium.launch({executablePath:process.env.CHROME_PATH||undefined});
const root='https://tymetobegin.com';
const url=root+'/resources/recovery-group-discussion-questions/feedback/';
try {
 for (const width of [320,360,390,430,768,1440]) {
  const context=await browser.newContext({viewport:{width,height:820}});
  const page=await context.newPage();
  const errors=[],posts=[];
  page.on('pageerror',e=>errors.push(e.message));
  let blocked=false;
  await context.route('**/*',async route=>{
    const req=route.request(),u=new URL(req.url());
    if(u.origin===root){
      const path=u.pathname.endsWith('/')?u.pathname+'index.html':u.pathname;
      if(path==='/favicon.ico')return route.abort();
      return route.fulfill({path:'.'+path});
    }
    if(u.href==='https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit'){
      if(blocked)return route.abort();
      return route.fulfill({contentType:'application/javascript',body:`window.turnstile={
        ready:f=>f(),render:(box,c)=>{if(c.action!=='workshop_feedback')throw Error('action');
        window.fixture=c;c.callback('synthetic');return 'mock'},reset:()=>fixture.callback('retry')}`});
    }
    if(u.href==='https://tyme-reader-reviews.willsmynamelb.workers.dev/workshop-feedback'){
      posts.push(req.postDataJSON());
      return route.fulfill({status:posts.length===1?503:201,headers:{'Access-Control-Allow-Origin':root},json:posts.length===1?{error:'unavailable'}:{status:'received'}});
    }
    errors.push(u.origin);return route.abort();
  });
  await page.goto(url);
  const send=page.locator('#send');
  assert.ok(await page.locator("#backup").isHidden());
  await send.click({timeout:3000});
  assert.equal(posts.length,0);
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  if(width===390||width===1440){
    const results=await new AxeBuilder({page}).analyze();
    assert.deepEqual(results.violations.map(v=>[v.id,v.nodes.map(n=>n.target)]),[]);
  }
  await page.locator('[value=facilitator]').check();
  await page.locator('[value="4"]').check();
  await page.locator('#clear').click();
  assert.equal(await page.locator('[name=helpful]:checked').count(),0);
  await page.locator('#valuable').fill('Synthetic response');
  await send.click();
  await page.getByText(/couldn’t confirm/).waitFor({timeout:3000});
  assert.equal(await page.locator('#valuable').inputValue(),'Synthetic response');
  await send.click();
  await page.getByText(/We received/).waitFor({timeout:3000});
  assert.equal(await page.locator('#valuable').inputValue(),'');
  assert.deepEqual(posts[1],{resource:'facilitator',helpful:null,valuable:'Synthetic response',improve:'',token:'retry'});
  blocked=true;
  await page.reload();
  assert.ok(await send.isDisabled());
  assert.ok(await page.locator('#backup a').isVisible());
  assert.deepEqual(errors,[]);
  console.log('PASS',width);
  await context.close();
 }
}finally{await browser.close()}
