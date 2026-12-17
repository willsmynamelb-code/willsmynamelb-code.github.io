// Branch-only synthetic API fixture: no real reviews, Cloudflare traffic, or analytics.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdir,writeFile,readFile} from 'node:fs/promises';
import {setTimeout as delay} from 'node:timers/promises';
import {chromium} from 'playwright';
import AxeBuilder from '@axe-core/playwright';
const BASE='http://127.0.0.1:8766/',API='https://tyme-reader-reviews.willsmynamelb.workers.dev/reviews';
const server=spawn('python3',['-m','http.server','8766','--bind','127.0.0.1'],{stdio:'ignore'});
const report={checks:[],viewports:[],notes:['Synthetic review records and challenge only; no production data or external traffic.']};
const record=(name,pass,detail='')=>{report.checks.push({name,pass:!!pass,detail});console.log((pass?'PASS ':'FAIL ')+name+(detail?' :: '+detail:''))};
const verify=async(name,fn)=>{try{record(name,await fn())}catch(e){record(name,false,String(e.message))}};
const fixture=await readFile('index.html','utf8');
const SITE_KEY='0x4AAAAAAGmiqx9GwFx9rkhl';
const configured=fixture;
const activeAttributes='data-endpoint="'+API+'" data-sitekey="'+SITE_KEY+'"';
assert.equal(configured.split(activeAttributes).length,2,'actual release configuration must match verified endpoint and public key');
const disabled=fixture.replace(activeAttributes,'data-endpoint="" data-sitekey=""');
const stamp='2026-01-01T12:00:00.000Z';
const reviews=[
 {id:'1',rating:1,comment:'Synthetic critical review — all ratings are welcome.',display_name:'Anonymous',published_at:stamp},
 {id:'2',rating:5,comment:'<img src=x onerror=alert(1)> '+('Long synthetic excerpt. '.repeat(30)),display_name:'Synthetic reader',published_at:stamp},
 {id:'3',rating:3,comment:'Synthetic neutral review.',display_name:'Anonymous',published_at:stamp},
 {id:'4',rating:4,comment:'Synthetic fourth review.',display_name:'Anonymous',published_at:stamp},
 {id:'5',rating:2,comment:'Synthetic fifth review.',display_name:'Anonymous',published_at:stamp}
];
let mode='disabled',postMode='pending',posts=[],external=[],nonReviewRequests=[],challengeLoads=0;
const errors=[];let browser;
const cors={'access-control-allow-origin':'*','access-control-allow-methods':'GET, POST, OPTIONS','access-control-allow-headers':'content-type','content-type':'application/json'};
const waitText=(page,id,pattern)=>page.waitForFunction(({id,pattern})=>document.getElementById(id).textContent.includes(pattern),{id,pattern},{timeout:10000});
const button=(page,id)=>page.locator('#'+id);
try{
 await mkdir('qa-results',{recursive:true});await delay(800);browser=await chromium.launch({headless:true});
 const context=await browser.newContext({viewport:{width:390,height:900},reducedMotion:'reduce'});
 await context.route('**/*',async route=>{
  const req=route.request(),url=new URL(req.url());
  if(!(url.origin===new URL(API).origin&&url.pathname==='/reviews'&&req.method()==='POST'))nonReviewRequests.push({url:req.url(),body:req.postData()||''});
  if(url.origin===new URL(BASE).origin){
    if(url.pathname==='/'&&req.resourceType()==='document'&&mode==='disabled')return route.fulfill({status:200,contentType:'text/html',body:disabled});
    return route.continue();
  }
  if(url.href.startsWith('https://challenges.cloudflare.com/turnstile/v0/api.js')){
    challengeLoads++;
    return route.fulfill({status:200,contentType:'application/javascript',body:"window.fixtureRenderCount=0;window.fixtureRemoveCount=0;\nwindow.turnstile={\n render(sel,opts){\n  window.fixtureChallenge=opts;window.fixtureRenderCount++;\n  const node=document.querySelector(sel),host=document.createElement('div');\n  host.dataset.fixtureWidget=opts.size;host.style.cssText=opts.size==='compact'?'flex:none;width:150px;height:140px':'flex:none;width:100%;min-width:300px;height:65px';\n  const shadow=host.attachShadow({mode:'open'}),frame=document.createElement('iframe');\n  frame.title='Synthetic verification fixture';frame.style.cssText='display:block;border:0;width:100%;height:100%';frame.srcdoc='<body style=\"margin:0;background:#303030;color:white;font:14px sans-serif;display:grid;place-items:center;height:100vh\">Synthetic verification fixture</body>';\n  shadow.append(frame);node.replaceChildren(host);\n  if(!window.fixtureHoldNext)opts.callback('synthetic-token');\n  window.fixtureHoldNext=false;return 'fixture-widget-'+window.fixtureRenderCount;\n },\n reset(){window.fixtureChallenge.callback('synthetic-reset-token')},\n remove(){window.fixtureRemoveCount++;document.getElementById('nr-challenge').replaceChildren()}\n};"});
  }
  if(url.origin===new URL(API).origin&&url.pathname==='/reviews'){
    if(req.method()==='OPTIONS')return route.fulfill({status:204,headers:cors});
    if(req.method()==='POST'){posts.push(req.postDataJSON());return route.fulfill({status:postMode==='pending'?201:postMode==='duplicate'?409:503,headers:cors,body:JSON.stringify(postMode==='pending'?{status:'pending'}:{error:postMode})})}
    if(mode==='outage')return route.fulfill({status:503,headers:cors,body:'{}'});
    const list=mode==='empty'?[]:mode==='one'?[reviews[0]]:[...reviews];
    const order=url.searchParams.get('sort');if(order==='highest')list.sort((a,b)=>b.rating-a.rating);if(order==='lowest')list.sort((a,b)=>a.rating-b.rating);
    const total=list.length,pages=Math.max(1,Math.ceil(total/2)),page=Math.min(pages,Number(url.searchParams.get('page')||1));
    return route.fulfill({status:200,headers:cors,body:JSON.stringify({total,average:total?list.reduce((n,r)=>n+r.rating,0)/total:null,page,pages,pageSize:2,reviews:list.slice((page-1)*2,page*2)})});
  }
  external.push(req.url());return route.abort();
 });
 const page=await context.newPage();page.on('pageerror',e=>errors.push(e.message));page.on('dialog',d=>{errors.push('unexpected dialog');d.dismiss()});
 const load=async state=>{mode=state;await page.goto(BASE,{waitUntil:'domcontentloaded'});await page.evaluate(()=>document.fonts.ready)};
 const widgetFit=()=>page.evaluate(()=>{const box=document.getElementById('nr-challenge'),host=box.querySelector('[data-fixture-widget]'),frame=host?.shadowRoot?.querySelector('iframe'),b=box.getBoundingClientRect(),h=host?.getBoundingClientRect(),f=frame?.getBoundingClientRect();return {available:box.clientWidth,size:host?.dataset.fixtureWidget,hostWidth:h?.width,frameWidth:f?.width,fits:!!h&&!!f&&h.left>=b.left-1&&h.right<=b.right+1&&f.left>=b.left-1&&f.right<=b.right+1&&f.width>0&&f.height>0}});
 await load('disabled');
 await verify('Explicit unconfigured fixture does not activate native review service',async()=>!(await button(page,'native-reviews').isVisible())&&!(await button(page,'reader-review-shortcut').isVisible())&&await page.locator('[data-review-entry]:not([hidden])').count()===0&&challengeLoads===0&&await button(page,'native-reviews').getAttribute('data-endpoint')===''&&await button(page,'native-reviews').getAttribute('data-sitekey')===''&&await button(page,'native-reviews').getAttribute('data-release-endpoint')===API&&!!(await button(page,'native-reviews').getAttribute('data-release-sitekey'))&&!nonReviewRequests.some(x=>x.url.startsWith(API)));
 await verify('Existing Amazon review link preserved with feature gate closed',async()=>await page.locator('#reader-voice a[data-discovery-event="amazon_review_click"]').isVisible());
 await load('empty');await waitText(page,'nr-summary','No reviews published yet');
 await verify('Actual branch uses exact verified endpoint and public site key, with no challenge before interaction',async()=>await button(page,'native-reviews').getAttribute('data-endpoint')===API&&await button(page,'native-reviews').getAttribute('data-sitekey')===SITE_KEY&&await button(page,'native-reviews').isVisible()&&challengeLoads===0);
 await verify('Empty state contains no synthetic stars or cards and retains review discovery',async()=>await page.locator('#nr-cards .nr-card').count()===0&&!(await button(page,'nr-all').isVisible())&&await button(page,'reader-review-shortcut').isVisible()&&await button(page,'nr-write').isVisible()&&await page.locator('#nr-summary .nr-score-icon,#nr-summary .nr-stars').count()===0);
 await load('one');await waitText(page,'nr-summary','1 review');
 await verify('One real review displays one card without unnecessary pagination',async()=>await page.locator('#nr-cards .nr-card').count()===1&&!(await button(page,'nr-all').isVisible())&&await button(page,'reader-review-shortcut').isVisible());
 await load('outage');await waitText(page,'nr-summary','temporarily unavailable');
 await verify('Read outage retains existing Amazon pathway without fake count',async()=>await page.locator('#nr-cards .nr-card').count()===0&&await page.locator('#reader-voice a[data-discovery-event="amazon_review_click"]').isVisible()&&await button(page,'reader-review-shortcut').isVisible()&&await page.locator('#nr-summary .nr-score-icon,#nr-summary .nr-stars').count()===0);
 await load('populated');await waitText(page,'nr-summary','5 reviews');
 await verify('Exactly two newest cards including critical rating and accurate overall count',async()=>await page.locator('#nr-cards .nr-card').count()===2&&(await button(page,'nr-summary').textContent()).includes('3.0 out of 5')&&(await page.locator('#nr-cards .nr-card').first().textContent()).includes('1 out of 5 stars'));
 await verify('User-generated HTML is rendered as inert text, never markup',async()=>await page.locator('#nr-cards img').count()===0&&(await button(page,'nr-cards').textContent()).includes('<img src=x onerror=alert(1)>'));
 await verify('Long review expands and collapses independently',async()=>{const more=page.locator('#nr-cards .nr-more');await more.click();const yes=await more.getAttribute('aria-expanded')==='true'&&(await button(page,'nr-cards').textContent()).includes('Long synthetic excerpt. '.repeat(20));await more.click();return yes&&await more.getAttribute('aria-expanded')==='false'});
 await verify('Read all opens browser; pagination and sorting honor all reviews',async()=>{
   await button(page,'nr-all').click();await waitText(page,'nr-page','Page 1 of 3');
   assert.equal(await button(page,'nr-cards').isVisible(),false);assert.equal(await page.locator('#native-reviews .nr-card:visible').count(),2);
   assert.equal(await button(page,'nr-prev').isDisabled(),true);
   await button(page,'nr-next').click();await waitText(page,'nr-page','Page 2 of 3');
   await button(page,'nr-next').click();await waitText(page,'nr-page','Page 3 of 3');assert.equal(await button(page,'nr-next').isDisabled(),true);
   await button(page,'nr-sort').selectOption('highest');await waitText(page,'nr-page','Page 1 of 3');assert.match(await page.locator('#nr-browser-cards .nr-card').first().textContent(),/5 out of 5/);
   await button(page,'nr-sort').selectOption('lowest');await waitText(page,'nr-page','Page 1 of 3');assert.match(await page.locator('#nr-browser-cards .nr-card').first().textContent(),/1 out of 5/);
   await button(page,'nr-close-browser').click();return !(await button(page,'nr-browser').isVisible())&&await button(page,'nr-cards').isVisible()&&await button(page,'nr-all').evaluate(el=>document.activeElement===el);
 });
 await verify('Privacy guidelines are discoverable without opening a form or loading verification',async()=>{
  const details=button(page,'nr-policy'),summary=details.locator('summary');assert.equal(await details.getAttribute('open'),null);await summary.focus();await page.keyboard.press('Enter');
  const copy=await details.innerText();assert.match(copy,/All ratings and honest opinions are treated equally/);assert.match(copy,/eligible for deletion after 30 days/);assert.match(copy,/eligible for cleanup after 15 minutes/);assert.match(copy,/seven-day database recovery window/);assert.match(copy,/tymeprojectorg@gmail.com/);assert.ok(await summary.evaluate(el=>el.getBoundingClientRect().height>=44));await page.keyboard.press('Enter');return await details.getAttribute('open')===null&&challengeLoads===0;
 });
 await verify('Verification is not loaded before opening form',async()=>challengeLoads===0);
 await button(page,'nr-write').click();await page.waitForFunction(()=>!!window.fixtureChallenge);
 await verify('Actual public key and reader_review action passed to the intercepted challenge',async()=>page.evaluate(key=>window.fixtureChallenge.sitekey===key&&window.fixtureChallenge.action==='reader_review',SITE_KEY));
 await verify('Form opens with accessible focus, unselected rating and consent off',async()=>!(await button(page,'nr-cards').isVisible())&&await button(page,'nr-form-title').evaluate(el=>document.activeElement===el&&el.getBoundingClientRect().top>=0)&&await page.locator('#nr-form input[type=radio]:checked').count()===0&&!(await button(page,'nr-consent').isChecked()));
 await verify('Keyboard selects rating and exposes selected state',async()=>{
  const one=page.getByRole('radio',{name:'1 star',exact:true});await one.focus();await page.keyboard.press('Space');await page.keyboard.press('ArrowRight');await page.keyboard.press('ArrowRight');assert.equal(await page.getByRole('radio',{name:'3 stars',exact:true}).isChecked(),true);return (await button(page,'nr-rating-status').textContent()).includes('3 of 5')&&await page.locator('.nr-rating label[data-lit=true]').count()===3;
 });
 await button(page,'nr-comment').fill('Synthetic review privacy test');
 await button(page,'nr-name').fill('Synthetic Privacy Canary Name');
 await verify('Consent is required and invalid submissions are not sent',async()=>{await button(page,'nr-submit').click();return posts.length===0&&!await button(page,'nr-consent').isChecked()});
 await button(page,'nr-consent').check();postMode='unavailable';await button(page,'nr-submit').click();await waitText(page,'nr-form-status','draft is still here');
 await verify('Failed submission retains text, rating and consent',async()=>await button(page,'nr-comment').inputValue()==='Synthetic review privacy test'&&await page.getByRole('radio',{name:'3 stars',exact:true}).isChecked()&&await button(page,'nr-consent').isChecked());
 postMode='pending';await button(page,'nr-submit').click();await waitText(page,'nr-form-status','It will not appear immediately');
 await verify('Successful submission clears form, stays pending and never increases public review count',async()=>await button(page,'nr-comment').inputValue()===''&&!(await button(page,'nr-consent').isChecked())&&(await button(page,'nr-summary').textContent()).includes('5 reviews')&&posts.length===2&&posts.every(x=>x.rating===3&&x.consent===true&&x.comment==='Synthetic review privacy test'&&x.displayName==='Synthetic Privacy Canary Name'&&Object.keys(x).sort().join(',')==='comment,consent,displayName,rating,token'));
 await verify('No review payload or automatic review form event in queued analytics or browser storage (synthetic blocked-tag fixture)',async()=>page.evaluate(()=>{
   const values=JSON.stringify([window.dataLayer||[],localStorage,sessionStorage]);return !/Synthetic review privacy test|Synthetic Privacy Canary Name|synthetic-(?:reset-)?token|form_start|form_submit|nr-comment|nr-name|"rating"|"displayName"|"token"/i.test(values);
 }));
 await verify('No synthetic review fields or token in non-review network requests (blocked external traffic)',async()=>!nonReviewRequests.some(x=>/Synthetic(?:%20|\+| )review(?:%20|\+| )privacy(?:%20|\+| )test|Synthetic(?:%20|\+| )Privacy(?:%20|\+| )Canary(?:%20|\+| )Name|synthetic-(?:reset-)?token|(?:[?&]en=)(?:form_start|form_submit)/i.test(x.url+' '+x.body)));
 await button(page,'nr-close-form').click();
 await verify('Closing review form restores focus to launch control',async()=>!(await button(page,'nr-form-panel').isVisible())&&await button(page,'nr-write').evaluate(el=>document.activeElement===el));
 for(const width of [320,360,390,768,1024,1152,1280,1440]){
   await page.setViewportSize({width,height:900});await load('populated');await waitText(page,'nr-summary','5 reviews');
   const layout=async()=>page.evaluate(()=>{const root=document.getElementById('native-reviews'),visible=[...root.querySelectorAll('button,input,textarea,select,.nr-card,.nr-panel')].filter(el=>el.getClientRects().length&&getComputedStyle(el).visibility!=='hidden');return{page:document.documentElement.scrollWidth<=innerWidth+2,root:root.scrollWidth<=root.clientWidth+2,fit:visible.every(el=>{const r=el.getBoundingClientRect();return r.left>=-2&&r.right<=innerWidth+2}),targets:visible.filter(el=>el.matches('button:not(:disabled)')).every(el=>el.getBoundingClientRect().height>=44)}});
   const heroLink=page.locator('#editions [data-review-entry]');
   await verify('Edition review shortcut has visible 44px target and reaches review heading '+width+'px',async()=>{
     const fits=await heroLink.evaluate(el=>{const r=el.getBoundingClientRect();return r.width>=44&&r.height>=44&&r.left>=0&&r.right<=innerWidth+1});
     await heroLink.click();await page.waitForFunction(()=>location.hash==='#reader-voice');
     return fits&&await page.locator('#reader-voice-title').evaluate(el=>el.getBoundingClientRect().top>=document.querySelector('.mast').getBoundingClientRect().bottom-1);
   });
   await page.evaluate(()=>window.scrollTo(0,0));
   await verify('Navigation review link reaches section and preserves menu behavior '+width+'px',async()=>{
     const menu=button(page,'menuButton');const mobile=await menu.isVisible();
     if(mobile)await menu.click();
     const nav=page.locator('#navLinks [data-review-entry]');const visible=await nav.isVisible();
     const target=await nav.evaluate(el=>{const r=el.getBoundingClientRect();return r.width>=44&&r.height>=44&&r.left>=0&&r.right<=innerWidth+1});
     const audit=await new AxeBuilder({page}).include('#navLinks').withTags(['wcag2a','wcag2aa','wcag21aa','wcag22aa']).analyze();
     const violations=audit.violations.map(v=>({id:v.id,impact:v.impact,targets:v.nodes.map(n=>n.target)}));
     record('Visible navigation Axe no serious/critical issues '+width+'px',!violations.some(v=>['serious','critical'].includes(v.impact)),JSON.stringify(violations));
     if(width===1152)record('Intermediate-width menu exposes homepage and group paths',await page.locator('.mast a[href="#home"]').isVisible()&&await page.locator('#navLinks a[href="/resources/recovery-group-discussion-questions/#institutions"]').isVisible());
     await nav.click();return visible&&target&&await page.evaluate(()=>location.hash==='#reader-voice')&&(!mobile||await menu.getAttribute('aria-expanded')==='false');
   });
   const home=await layout();record('Default review layout fits '+width+'px',Object.values(home).every(Boolean),JSON.stringify(home));
   record('Populated actual review shortcut remains visible and has a 44px target at '+width+'px',await button(page,'reader-review-shortcut').evaluate(el=>{const r=el.getBoundingClientRect();return !el.hidden&&el.getAttribute('href')==='#reader-voice'&&r.width>=44&&r.height>=44&&r.left>=-1&&r.right<=innerWidth+1}));
   if(width===390||width===1440)await button(page,'reader-voice').screenshot({path:'qa-results/native-review-populated-'+width+'.png',animations:'disabled',style:'.mast,.skip-link{visibility:hidden!important}'});
   await button(page,'nr-write').click();await page.waitForFunction(()=>!!window.fixtureChallenge);
   const formLayout=await layout();record('Open review form fits '+width+'px',Object.values(formLayout).every(Boolean),JSON.stringify(formLayout));
   const starVisual=()=>page.evaluate(()=>{const labels=[...document.querySelectorAll('#nr-form .nr-rating label')],glyphs=labels.map(l=>l.querySelector('.nr-glyph')),boxes=labels.map(l=>l.getBoundingClientRect()),icons=glyphs.map(g=>g.getBoundingClientRect()),row=document.querySelector('#nr-form .nr-rating').getBoundingClientRect();return {count:labels.length,lit:labels.filter(l=>l.dataset.lit==='true').length,checked:labels.filter(l=>l.querySelector('input').checked).length,targets:boxes.every(b=>b.width>=44&&b.height>=44&&b.left>=row.left-1&&b.right<=row.right+1),graphic:icons.every((b,i)=>b.width>=30&&b.height>=30&&b.left>=boxes[i].left&&b.right<=boxes[i].right)&&glyphs.every(g=>getComputedStyle(g).backgroundImage.includes('data:image/svg+xml')),oneRow:boxes.every(b=>Math.abs(b.top-boxes[0].top)<1),different:getComputedStyle(glyphs[0]).backgroundImage!==getComputedStyle(glyphs[4]).backgroundImage,close:document.getElementById('nr-close-form').getBoundingClientRect().height>=44}});
   const initialStars=await starVisual();record('Graphic stars are neutral, contained and touchable '+width+'px',initialStars.count===5&&initialStars.lit===0&&initialStars.checked===0&&initialStars.targets&&initialStars.graphic&&initialStars.oneRow&&initialStars.close,JSON.stringify(initialStars));
   if(width===390||width===1440)await page.locator('#nr-form .nr-rating').screenshot({path:'qa-results/rating-neutral-'+width+'.png',animations:'disabled'});
   await page.getByRole('radio',{name:'3 stars',exact:true}).check();
   const selectedStars=await starVisual();record('Graphic stars show accurate selected range '+width+'px',selectedStars.lit===3&&selectedStars.checked===1&&selectedStars.different&&selectedStars.targets&&(await button(page,'nr-rating-status').textContent()).includes('3 of 5'),JSON.stringify(selectedStars));
   if(width===390||width===1440)await page.locator('#nr-form .nr-rating').screenshot({path:'qa-results/rating-selected-'+width+'.png',animations:'disabled'});
   const fit=await widgetFit();record('Turnstile documented dimensions fit form '+width+'px',fit.fits&&fit.size===(fit.available<300?'compact':'flexible'),JSON.stringify(fit));
   await button(page,'nr-policy').locator('summary').click();const policyLayout=await layout();record('Expanded privacy policy fits '+width+'px',policyLayout.page&&policyLayout.root&&policyLayout.fit&&await button(page,'nr-policy').locator('summary').evaluate(el=>el.getBoundingClientRect().height>=44),JSON.stringify(policyLayout));await button(page,'nr-policy').locator('summary').click();
   if(width===390||width===1440)await button(page,'reader-voice').screenshot({path:'qa-results/native-review-form-'+width+'.png',animations:'disabled',style:'.mast,.skip-link{visibility:hidden!important}'});
   await page.evaluate(()=>document.documentElement.style.fontSize='32px');const zoom=await layout();record('Review form 200% text reflow '+width+'px',zoom.page&&zoom.root&&zoom.fit,JSON.stringify(zoom));
   await page.waitForFunction(()=>{const b=document.getElementById('nr-challenge');return b.clientWidth>=300||b.querySelector('[data-fixture-widget=compact]')});const zoomFit=await widgetFit();record('Turnstile contained at 200% text '+width+'px',zoomFit.fits,JSON.stringify(zoomFit));const zoomStars=await starVisual();record('Graphic rating targets remain contained at 200% text '+width+'px',zoomStars.targets&&zoomStars.graphic&&zoomStars.lit===3&&zoomStars.checked===1,JSON.stringify(zoomStars));await page.evaluate(()=>document.documentElement.style.fontSize='');
   if(width===390){await page.emulateMedia({forcedColors:'active'});const fallback=await page.locator('#nr-form .nr-rating .nr-glyph').evaluateAll(g=>g.every(el=>parseFloat(getComputedStyle(el).fontSize)>0&&['★','☆'].includes(el.textContent)));record('Forced-colors retains real star glyphs',fallback);await page.emulateMedia({forcedColors:'none'});}
   if([320,390,1440].includes(width)){
     const audit=await new AxeBuilder({page}).include('#reader-voice').withTags(['wcag2a','wcag2aa','wcag21aa','wcag22aa']).analyze();const violations=audit.violations.map(v=>({id:v.id,impact:v.impact,targets:v.nodes.map(n=>n.target)}));record('Open review form Axe no serious/critical issues '+width+'px',!violations.some(v=>['serious','critical'].includes(v.impact)),JSON.stringify(violations));
   }
   await button(page,'nr-close-form').click();
   await button(page,'nr-all').click();await waitText(page,'nr-page','Page 1 of 3');
   const browse=await layout();record('Review browser fits '+width+'px',Object.values(browse).every(Boolean)&&!(await button(page,'nr-cards').isVisible())&&await page.locator('#native-reviews .nr-card:visible').count()===2,JSON.stringify(browse));
   if(width===390||width===1440)await button(page,'reader-voice').screenshot({path:'qa-results/native-review-browser-'+width+'.png',animations:'disabled',style:'.mast,.skip-link{visibility:hidden!important}'});
   report.viewports.push({width,home,formLayout,zoom,browse});
 }
 await page.setViewportSize({width:1440,height:900});await load('populated');await button(page,'nr-write').click();await page.waitForFunction(()=>window.fixtureChallenge?.size==='flexible');
 await button(page,'nr-comment').fill('Synthetic rotation draft');await button(page,'nr-name').fill('Synthetic rotation name');await page.getByRole('radio',{name:'3 stars',exact:true}).check();await button(page,'nr-consent').check();
 await page.evaluate(()=>{window.fixturePreviousChallenge=window.fixtureChallenge;window.fixtureHoldNext=true});
 // Check the 300 px field threshold on both sides with the new page margins.
 await page.setViewportSize({width:390,height:900});
 const phone=await widgetFit();
 record('390px phone retains the flexible challenge when at least 300px is available',phone.available>=300&&phone.size==='flexible'&&phone.fits&&await page.evaluate(()=>window.fixtureRenderCount===1),JSON.stringify(phone));
 await page.setViewportSize({width:320,height:900});
 await page.waitForFunction(()=>{const w=document.getElementById('nr-challenge').clientWidth;return w>0&&w<300&&window.fixtureChallenge?.size==='compact'});
 const resized=await widgetFit();record('Desktop-to-mobile resize replaces flexible challenge exactly once and contains compact widget',resized.fits&&await page.evaluate(()=>window.fixtureRenderCount===2&&window.fixtureRemoveCount===1),JSON.stringify(resized));
 await verify('Resize preserves draft, rating and consent',async()=>await button(page,'nr-comment').inputValue()==='Synthetic rotation draft'&&await button(page,'nr-name').inputValue()==='Synthetic rotation name'&&await page.getByRole('radio',{name:'3 stars',exact:true}).isChecked()&&await button(page,'nr-consent').isChecked());
 await page.evaluate(()=>window.fixturePreviousChallenge.callback('synthetic-token'));const beforeResizePost=posts.length;await button(page,'nr-submit').click();await waitText(page,'nr-form-status','Complete the spam verification');
 record('Removed widget callback cannot authorize a submission',posts.length===beforeResizePost);
 await page.evaluate(()=>window.fixtureChallenge.callback('synthetic-token'));
 await page.setViewportSize({width:1440,height:900});await page.waitForFunction(()=>document.getElementById('nr-challenge').clientWidth>=300);
 const widened=await widgetFit();record('Widening preserves valid compact challenge without replacement',widened.fits&&await page.evaluate(()=>window.fixtureRenderCount===2&&window.fixtureRemoveCount===1),JSON.stringify(widened));
 record('No uncaught browser exceptions or executable review markup',errors.length===0,JSON.stringify(errors));
 report.notes.push('External requests intercepted/blocked: '+external.length+'. Mocked challenge loads: '+challengeLoads+'.');
 await context.close();
}catch(e){record('Browser QA completes',false,String(e.stack||e))}finally{if(browser)await browser.close();server.kill('SIGTERM');const failures=report.checks.filter(c=>!c.pass);report.summary={total:report.checks.length,passed:report.checks.length-failures.length,failed:failures.length,failures};await mkdir('qa-results',{recursive:true});await writeFile('qa-results/native-reader-reviews.json',JSON.stringify(report,null,2));console.log('NATIVE REVIEW QA SUMMARY '+JSON.stringify(report.summary));if(failures.length)process.exitCode=1;}
