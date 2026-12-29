// Branch-only, browser-based QA. Never contacts real analytics or makes a deployment.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile, readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright';
import AxeBuilder from '@axe-core/playwright';

const BASE = 'http://127.0.0.1:8765/';
const widths = [320, 360, 390, 740, 768, 820, 1024, 1152, 1440];
const REVIEW_API = 'https://tyme-reader-reviews.willsmynamelb.workers.dev/reviews';
const EMPTY_REVIEWS = JSON.stringify({total:0,average:null,page:1,pageSize:2,pages:1,reviews:[]});
// The real configured branch is tested using an intercepted, empty listing only.
const mockReviewListing = route => route.request().method()==='GET'
  ? route.fulfill({status:200,contentType:'application/json',headers:{'access-control-allow-origin':'*'},body:EMPTY_REVIEWS})
  : route.abort();
// Frozen fingerprints of all seven approved V38 web reflections, checked against the Dec 12 revised first-week EPUB.
// FNV-1a over NFC Unicode code points with whitespace normalized; detects accidental wording drift.
// Includes date, title, opening, all body paragraphs, and all three labels and prompts.
const v38Fingerprints = ["2c75a85cd0558bf5","0df3d274e8feb3fb","a2a7a29deda3c960","746f284792289f1a","ed4072d7430d87bc","188242d85a3e43b5","3908164a7b12a3e6"];
const v38Fingerprint = text => {
  let hash = 0xcbf29ce484222325n;
  for (const c of text.normalize('NFC').replace(/\s+/g,' ').trim()) {
    hash = BigInt.asUintN(64,(hash ^ BigInt(c.codePointAt(0))) * 0x100000001b3n);
  }
  return hash.toString(16).padStart(16,'0');
};
const reflectionFingerprint = async (page, day) => {
  const entry = page.locator('[data-reader-day="'+day+'"]');
  const fields = await entry.locator('.sample-date,h3,.epigraph,.body p,.prompt-label,.prompt-label + p').allTextContents();
  return v38Fingerprint(fields.join(' '));
};
const report = { baseline:'Illustrated edition • V38 and group guide v2 with retained short format', branch: process.env.GITHUB_REF_NAME || 'local', checks: [], viewports: [], axe: [], pageErrors: [], consoleErrors: [], notes: [] };
const checks = (name, condition, details = '') => {
  report.checks.push({ name, pass: Boolean(condition), details });
  console.log((condition ? 'PASS' : 'FAIL') + ' ' + name + (details ? ' :: ' + details : ''));
};
const verify = async (name, task) => {
  try { const value = await task(); checks(name, Boolean(value), value === false ? 'false' : ''); }
  catch (error) { checks(name, false, String(error?.message || error)); }
};
await mkdir('qa-results', { recursive:true });
const server = spawn('python3', ['-m','http.server','8765','--bind','127.0.0.1'], { stdio:'ignore' });
let browser;
try {
  // Node's undici may intermittently assert when a server closes a readiness
  // socket. Let Chromium itself load the local page instead of using fetch.
  await delay(800);
  browser = await chromium.launch({ headless:true });
  const context = await browser.newContext({ viewport:{width:1440,height:900}, reducedMotion:'reduce' });
  // Avoid real third-party analytics requests during QA; leave application code unchanged.
  await context.route(/google-analytics\.com|googletagmanager\.com|facebook\.com|amazon\.com|doubleclick\.net/, route => route.abort());
  await context.route(REVIEW_API+'*',mockReviewListing);
  await context.route('https://challenges.cloudflare.com/**',route=>route.abort());
  const page = await context.newPage();
  page.on('pageerror',error=>report.pageErrors.push(String(error.message)));
  page.on('console',msg=>{if(msg.type()==='error' && !/ERR_FAILED|google-analytics|googletagmanager/i.test(msg.text()))report.consoleErrors.push(msg.text());});
  page.on('dialog',dialog=>dialog.dismiss());
  const visual = await readFile('qa/illustrated-checks.js','utf8');
  for(const width of widths) {
    await page.setViewportSize({width,height:900});
    await page.goto(BASE,{waitUntil:'load'});
    await page.evaluate(async()=>{scrollTo(0,0);await document.fonts.ready;await document.querySelector('.hero-cover').decode()});
    await page.addScriptTag({content:visual});
    const metrics=await page.evaluate(()=>illustratedChecks(document));
    report.viewports.push({width,...metrics});
    for(const [label,pass] of Object.entries(metrics))checks(width+'px '+label,pass);
    checks('Local site verification, single title and linked book schema '+width,await page.evaluate(()=>{
      const data=JSON.parse(document.querySelector('script[type="application/ld+json"]').textContent)['@graph'];
      return document.querySelectorAll('title').length===1&&document.querySelector('[name="google-site-verification"]')?.content==='Q0JXhoE1F8M22vj-tkuUU8DXQn4P7_MRL0kgPdAnFzM'&&data.some(n=>n['@type']==='Book'&&n.workExample?.length===3)&&document.querySelector('link[rel=canonical]').href==='https://tymetobegin.com/';
    }));
    if([320,390,768,1440].includes(width))await page.screenshot({path:'qa-results/illustrated-'+width+'.png',fullPage:true,animations:'disabled'});
    if(width<=740){
      for(const [id,content] of [['reader-article','#readerDay1 .body'],['more-vision-story','.vision-flashlight'],['more-purpose','.elegance-purpose'],['more-reentry','.resource-grid--reentry a:first-of-type']]){
        const toggle=page.locator('.more-copy[aria-controls="'+id+'"]'),copy=page.locator(content).first();
        await toggle.click();
        checks(width+'px opens '+id,await copy.isVisible()&&await toggle.getAttribute('aria-expanded')==='true');
        await toggle.click();
        checks(width+'px closes '+id,!await copy.isVisible()&&await toggle.getAttribute('aria-expanded')==='false');
      }
    }
    for(const [link,destination,heading] of [
      ['.mast [data-review-entry]:visible','#reader-voice','#reader-voice-title'],
      ['.choices .read','#development','#reader-title'],
      ['.footer-nav a[href="#editions"]','#editions','#ed-title'],
      ['.choices .edition-jump','#editions','#ed-title'],
      ['.volume','#editions','#ed-title'],
      ['.choices .explore','#vision','#vision-title'],
      ['#navLinks a[href="#vision"]','#vision','#vision-title'],
      ['#navLinks a[href="#mission"]','#mission','#about'],
      ['#navLinks a[href="#reader-voice"]','#reader-voice','#reader-voice-title']
    ]){
      if(link.startsWith('.footer-nav') && !await page.locator(link).isVisible())await page.locator('.footer-nav summary').click();
      if(!await page.locator(link).isVisible())await page.locator('#menuButton').click();
      await page.locator(link).click();
      await page.waitForURL(BASE+destination);
      checks(width+'px visible anchor '+destination,await page.locator(heading).evaluate(x=>{
        const box=x.getBoundingClientRect();
        return box.top>=document.querySelector('.mast').getBoundingClientRect().bottom-1&&box.top<innerHeight&&box.height>0
      }));
      if(destination==='#development')checks('Direct reading opens text '+width,await page.locator('#readerDay1 .body').isVisible());
      if(destination==='#vision')checks('Direct Vision opens text '+width,await page.locator('.vision-flashlight').isVisible());
      if(destination==='#editions')checks('All formats in view '+width,await page.locator('.book-purchase-actions a').evaluateAll(links=>links.length===3&&links.every(x=>x.getBoundingClientRect().bottom<=innerHeight)));
    }
    if(width<=900){
      await page.locator('#titles').click();
      checks('Full contents visible '+width,await page.locator('#week button span+span:visible').count()===7);
      await page.locator('[data-reader-select="3"]').click();
      checks('Day picker closes and focuses third title '+width,await page.evaluate(()=>document.activeElement===document.querySelector('#readerDay3 h3')&&document.querySelector('#titles').getAttribute('aria-expanded')==='false'));
    }
  }
  checks('Responsive tests have no page exceptions',report.pageErrors.length===0,JSON.stringify(report.pageErrors));
  await page.setViewportSize({width:390,height:844});
  await page.goto(BASE,{waitUntil:'domcontentloaded'});
  await verify('Mobile menu begins collapsed',async()=>await page.locator('#menuButton').getAttribute('aria-expanded')==='false');
  await page.locator('#menuButton').click();
  await verify('Mobile menu opens and exposes links',async()=>await page.locator('#menuButton').getAttribute('aria-expanded')==='true' && await page.locator('#navLinks a[href="#resources"]').isVisible());
  await page.keyboard.press('Escape');
  await verify('Escape closes menu and restores focus',async()=>await page.locator('#menuButton').getAttribute('aria-expanded')==='false' && await page.locator('#menuButton').evaluate(el=>document.activeElement===el));
  await verify('Reader has exactly seven original day regions',async()=>await page.locator('[data-reader-day]').count()===7);
  await verify('Reader has exactly seven selectable day buttons',async()=>await page.locator('[data-reader-select]').count()===7);
  await verify('Day accessible names contain number and full title',async()=>await page.locator('.reader-day-btn').evaluateAll(btns=>btns.every(el=>[...el.children].every(s=>el.getAttribute('aria-label').includes(s.textContent.trim())))));
  await verify('Day 1 initial state and disabled Previous',async()=>await page.locator('#reader-page').textContent()==='1 / 7' && await page.locator('#reader-prev').isDisabled());
  for(let day=1;day<=7;day++) {
    await page.locator('[data-reader-select="'+day+'"]').click();
    checks('Day '+day+' updates bookmark',new URL(page.url()).hash==='#readerDay'+day);
    await verify('Jan '+day+' complete V38 wording',async()=>await reflectionFingerprint(page,day)===v38Fingerprints[day-1]);
    await verify('Day '+day+' selects only its own full reflection',async()=>{
      return await page.locator('#reader-page').textContent()===day+' / 7'
        && await page.locator('[data-reader-day="'+day+'"]').isVisible()
        && await page.locator('.reader-entry:visible').count()===1
        && await page.locator('[data-reader-select="'+day+'"]').getAttribute('aria-pressed')==='true'
        && await page.locator('[data-reader-day="'+day+'"] .prompt-label').count()===3;
    });
  }
  await verify('Day 7 does not claim completion from page selection',async()=>{
    const finish=await page.locator('#reader-finish').textContent();
    return await page.locator('#reader-next').isDisabled() && /January 7 selected/.test(finish) && !/week is complete/i.test(finish);
  });
  checks('One Day 7 editions invitation',await page.locator('.reading-return a[href="#editions"]:visible,#reader-finish a[href="#editions"]:visible').count()===1);
  const copy=await context.newPage();
  for(const width of [390,1440]){
    await copy.setViewportSize({width,height:844});
    for(let day=1;day<=7;day++){
      await copy.goto(BASE+'#readerDay'+day);
      await copy.reload({waitUntil:'load'});
      await copy.evaluate(async()=>{await document.fonts.ready;await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));});
      const restored=await copy.waitForFunction(n=>{
        const active=document.querySelector('#readerDay'+n);
        const title=active.querySelector('h3').getBoundingClientRect();
        return active.querySelector('.body').getBoundingClientRect().height>0 &&
          document.querySelector('[data-reader-select="'+n+'"]').getAttribute('aria-pressed')==='true' &&
          title.top>=document.querySelector('.mast').getBoundingClientRect().bottom-1 && title.bottom<innerHeight &&
          !dataLayer.some(e=>e[1]==='tyme_reader_open') &&
          dataLayer.some(e=>e[0]==='config'&&!e[2].page_location.includes('#'));
      },day,{timeout:3000}).then(()=>true,()=>false);
      checks('Copied link and reload '+width+' Day '+day,restored);
    }
  }
  await copy.close();
  await page.goBack();
  await page.waitForSelector('#readerDay6 .body');
  await page.goForward();
  await page.waitForSelector('#readerDay7 .body');
  checks('History restores days without new counted opens',await page.evaluate(()=>dataLayer.filter(e=>e[1]==='tyme_reader_open').length===7));
  await page.locator('#reader-prev').click();
  await verify('Previous day navigation',async()=>await page.locator('#reader-page').textContent()==='6 / 7');
  await page.locator('[data-reader-select="3"]').focus();
  await page.keyboard.press('ArrowRight');
  await verify('Keyboard ArrowRight selects next reflection',async()=>await page.locator('#reader-page').textContent()==='4 / 7');
  await page.keyboard.press('Home');
  await verify('Keyboard Home selects Jan 1',async()=>await page.locator('#reader-page').textContent()==='1 / 7');

  await verify('Chapter explorer is absent and older book links lead to editions',async()=>await page.locator('.journey-browser,.month-pick,.month-panel').count()===0 && await page.locator('#editions #book,#editions #journey').count()===2);
  for(const hash of ['#book','#journey','#book-title']){
    await page.goto(BASE+hash,{waitUntil:'domcontentloaded'});
    checks('Legacy book bookmark '+hash,await page.locator('#ed-title').evaluate(e=>e.getBoundingClientRect().top>=0&&e.getBoundingClientRect().top<innerHeight));
  }
  await page.goto(BASE,{waitUntil:'domcontentloaded'});

  const anchors=await page.locator('a[href^="#"]').evaluateAll(els=>els.map(el=>({href:el.getAttribute('href'),exists:!!document.getElementById(el.getAttribute('href').slice(1))})));
  checks('Every internal anchor points to an existing element',anchors.every(x=>x.exists),JSON.stringify(anchors.filter(x=>!x.exists)));
  checks('Removed duplicate section and kept both book anchors',await page.locator('.mission-first-book').count()===0 && await page.locator('#book').count()===1 && await page.locator('#journey').count()===1);
  const formats=await page.locator('#editions .book-purchase-actions a').evaluateAll(els=>els.map(el=>({url:el.href,label:el.textContent.trim()})));
  const expectedFormats=[['Paperback','B0HQY8BFKL'],['Hardcover','B0HT9XLVWG'],['Kindle','B0HQV7DYGN']];
  checks('Simplified purchase labels retain descriptive accessible names',await page.locator('#editions .book-purchase-actions a').evaluateAll(els=>els.every(a=>a.getAttribute('aria-label')===a.textContent.trim().replace(' ↗','')+' on Amazon (opens in a new tab)')));
  checks('All three format buttons have exact Amazon URLs and labels',formats.length===3&&expectedFormats.every(([label,id],i)=>formats[i].label.startsWith(label)&&formats[i].url==='https://www.amazon.com/dp/'+id),JSON.stringify(formats));
  checks('Protected reader completion Facebook action remains intact',await page.locator('.reader-finish-actions a[href="https://www.facebook.com/tyme.today.you.mean.everything"]').count()===1);
  const resourceURLs=['https://findtreatment.gov/','https://support.smartrecovery.org/find-a-smart-meeting','https://988lifeline.org/','https://dignityandpowernow.org/programs','https://antirecidivism.org/our-programs/supportive-services/','https://rescuealifefoundation.org/jsrap-rental-assistance-program/','https://www.dor.ca.gov/Home/EmploymentServices'];
  checks('Exact seven independent resource destinations',JSON.stringify(await page.locator('#resources .resource a').evaluateAll(els=>els.map(e=>e.getAttribute('href'))))===JSON.stringify(resourceURLs));
  checks('Founder professional and Amazon links are exact and safe external destinations',await page.locator('#mission .elegance-founder-actions a').evaluateAll(els=>els.length===2&&els[0].getAttribute('href')==='https://www.linkedin.com/in/william-meyers-tyme/'&&els[1].getAttribute('href')==='https://www.amazon.com/author/williammeyerstyme'&&els.every(e=>e.target==='_blank'&&e.relList.contains('noopener')&&e.relList.contains('noreferrer'))));
  checks('General contact inquiry subject and consolidated service privacy safeguards',await page.locator('#contact a').getAttribute('href')==='mailto:tymeprojectorg@gmail.com?subject=T.Y.M.E.%20inquiry'&&await page.locator('#contact .elegance-contact-notice').textContent()==='Please do not include private medical or recovery details in email. T.Y.M.E. does not currently offer housing, treatment, clinical or emergency services.');
  const emails=await page.locator('a[href^="mailto:"]').evaluateAll(els=>els.map(el=>el.getAttribute('href')));
  checks('Homepage general and review-removal contact links use exact approved mailbox and subjects',JSON.stringify(emails.slice().sort())===JSON.stringify(['mailto:tymeprojectorg@gmail.com?subject=T.Y.M.E.%20inquiry','mailto:tymeprojectorg@gmail.com?subject=T.Y.M.E.%20review%20removal'].sort())&&await page.locator('.contact-link').textContent()==='tymeprojectorg@gmail.com',JSON.stringify(emails));
  const events=await page.evaluate(()=>{
    // Intercept default navigation and inspect local gtag queue only; no external requests.
    const collected=[];
    for(const a of document.querySelectorAll('#editions .book-purchase-actions a')){
      a.addEventListener('click',e=>e.preventDefault(),{once:true});
      a.click();
      collected.push(Array.from(window.dataLayer.at(-1)).slice(0,2));
    }
    return collected;
  });
  checks('Format buttons queue distinct outbound analytics events locally',JSON.stringify(events)===JSON.stringify([['event','amazon_paperback_click'],['event','amazon_hardcover_click'],['event','amazon_kindle_click']]),JSON.stringify(events));
  const links=await page.locator('a[target="_blank"]').evaluateAll(els=>els.map(el=>({href:el.href,rel:el.rel})));
  checks('External new-tab links protect opener',links.every(x=>x.rel.includes('noopener')),JSON.stringify(links.filter(x=>!x.rel.includes('noopener'))));
  const preserved=await page.evaluate(()=>({
    original7:[...document.querySelectorAll('[data-reader-day]')].every(x=>x.querySelector('.body')&&x.querySelectorAll('.prompt-label + p').length===3),
    noPromptInputs:document.querySelectorAll('.reader-entry input,.reader-entry textarea').length===0,
    analyticsFlagInScript:document.documentElement.outerHTML.includes('tyme_analytics_opt_out_v1'),
    vision:document.querySelector('#vision')?.textContent.includes('My vision for'),
    resources:document.querySelector('#resources')?.querySelectorAll('a').length>=7,
    headings:document.querySelectorAll('h1').length===1
  }));
  for(const [k,v] of Object.entries(preserved)) checks('Preserve '+k,Boolean(v));

  // Isolated preview checks: keyboard reachability, reading-order integrity, and
  // larger text. These simulations are supplementary, not manual AT certification.
  await page.setViewportSize({width:390,height:844});
  await page.goto(BASE,{waitUntil:'domcontentloaded'});
  await page.keyboard.press('Tab');
  const skipState=await page.locator('.skip-link').evaluate(el=>({
    focused:document.activeElement===el,
    visible:el.getBoundingClientRect().top>=0,
    focusVisible:el.matches(':focus-visible')
  }));
  checks('Keyboard first Tab exposes usable Skip to main content link',
    skipState.focused&&skipState.visible&&skipState.focusVisible,JSON.stringify(skipState));
  await page.keyboard.press('Enter');
  checks('Skip to main content actually moves focus to main',
    await page.locator('#main-content').evaluate(el=>document.activeElement===el));
  // The prompts must remain behind their approved reflection in DOM order;
  // never send any answers, and do not infer reading or completion from viewing.
  const readingOrder=await page.evaluate(()=>{
    const entries=[...document.querySelectorAll('[data-reader-day]')];
    return entries.every(entry=>{
      const body=entry.querySelector('.body');
      const prompts=[...entry.querySelectorAll('.prompt-label')];
      const labels=prompts.map(x=>x.textContent.trim());
      return !!body&&prompts.length===3&&prompts.every(p=>Boolean(body.compareDocumentPosition(p)&Node.DOCUMENT_POSITION_FOLLOWING)&&p.nextElementSibling?.tagName==='P')
        && labels.length===3 && labels[0].includes('Practice')
        && labels[1].includes('Ask Yourself')
        && labels[2].includes('Carry This');
    });
  });
  checks('All seven reflection prompts follow full reflection text in reading order',Boolean(readingOrder));
  await page.locator('#menuButton').click();
  await page.screenshot({path:'qa-results/interactive-menu-open-390.png',animations:'disabled'});
  await page.keyboard.press('Escape');
  await page.locator('[data-reader-select="4"]').click();
  await page.locator('#readerDay4').scrollIntoViewIfNeeded();
  await page.screenshot({path:'qa-results/interactive-day4-390.png',animations:'disabled'});
  await page.locator('#editions').scrollIntoViewIfNeeded();
  await page.screenshot({path:'qa-results/interactive-editions-390.png',animations:'disabled'});
  for(const width of [320,390,768,1440]){
    await page.setViewportSize({width,height:900});
    await page.goto(BASE,{waitUntil:'domcontentloaded'});

    await page.evaluate(async()=>{document.documentElement.style.fontSize='32px';await document.fonts.ready});
    const overflow=await page.evaluate(()=>[...document.querySelectorAll('h1,h2,h3,.reader-entry:not([hidden]) p,.book-purchase-actions a,.vision-copy,.elegance-founder-grid,.resource,.lede,.reader-arrow,.outreach-org-actions a')].filter(x=>x.offsetWidth>0&&(x.getBoundingClientRect().left< -1||x.getBoundingClientRect().right>innerWidth+1||x.scrollWidth>x.clientWidth+2)).map(x=>x.id||x.className||x.tagName));
    checks('200% text, headings, literary copy and controls fit '+width,!overflow.length&&await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),JSON.stringify(overflow));
    const editionButtonsFit=await page.locator('.book-purchase-actions a').evaluateAll(els=>
      els.every(el=>el.scrollWidth<=el.clientWidth+2));
    checks('Book edition labels fit buttons at 200% text size, '+width+'px',editionButtonsFit);
    if(width===320 || width===390) await page.screenshot({path:'qa-results/text-scale-200-percent-'+width+'.png',
      fullPage:false,animations:'disabled'});
  }
  await page.evaluate(()=>document.documentElement.style.fontSize='');
  checks('Reduced-motion mode disables reader progress animation',
    await page.locator('#reader-progress-fill').evaluate(el=>
      parseFloat(getComputedStyle(el).transitionDuration)<=0.02));

  // One specific browser, no persistent account data or analytics traffic.
  const optoutContext=await browser.newContext({viewport:{width:390,height:844}});
  await optoutContext.route(/google-analytics\.com|googletagmanager\.com/,route=>route.abort());
  await optoutContext.route(REVIEW_API+'*',mockReviewListing);
  await optoutContext.route('https://challenges.cloudflare.com/**',route=>route.abort());
  const optPage=await optoutContext.newPage();
  optPage.on('dialog',dialog=>dialog.dismiss());
  await optPage.goto(BASE+'#tyme-analytics-off',{waitUntil:'domcontentloaded'});
  const opted=await optPage.evaluate(()=>({flag:window['ga-disable-G-Y46CQ8WRY5'],saved:localStorage.getItem('tyme_analytics_opt_out_v1')}));
  checks('Analytics opt-out blocks tracking in browser',opted.flag===true && opted.saved==='1',JSON.stringify(opted));
  // The public opt-out page's re-enable link navigates to the homepage.
  // Test that real cross-document flow, not a same-document fragment jump.
  await optPage.evaluate(()=>document.querySelector('[data-reader-select="4"]').click());
  checks('Reader intent respects opt-out',await optPage.evaluate(()=>!dataLayer.some(e=>e[1]==='tyme_reader_open')));
  await optPage.goto(BASE+'analytics-off.html',{waitUntil:'domcontentloaded'});
  await optPage.goto(BASE+'#tyme-analytics-on',{waitUntil:'domcontentloaded'});
  const optedBack=await optPage.evaluate(()=>({flag:window['ga-disable-G-Y46CQ8WRY5'],saved:localStorage.getItem('tyme_analytics_opt_out_v1')}));
  checks('Analytics re-enable reverses browser flag',optedBack.flag===false && optedBack.saved===null,JSON.stringify(optedBack));
  await optoutContext.close();

  // Audit a representative mobile and desktop page. Axe is a supplementary
  // signal, not WCAG certification; report both existing and introduced risks.
  for(const width of [320,390,768,1440]) {
    await page.setViewportSize({width,height:900});
    await page.goto(BASE,{waitUntil:'domcontentloaded'});
    const scan=await new AxeBuilder({page}).withTags(['wcag2a','wcag2aa','wcag21aa','wcag22aa']).analyze();
    const violations=scan.violations.map(v=>({id:v.id,impact:v.impact,count:v.nodes.length,description:v.help,targets:v.nodes.slice(0,5).map(n=>n.target.join(' '))}));
    report.axe.push({width,violations,incomplete:scan.incomplete.length,passes:scan.passes.length});
    console.log('AXE '+width+' '+JSON.stringify(violations));
    checks('Axe '+width+'px no serious or critical violations',!violations.some(v=>v.impact==='critical'||v.impact==='serious'));
  }

  // Set Chromium's user preference before loading the page, independently of browser zoom.
  const fontSession = await context.newCDPSession(page);
  for (const fontSize of [16, 32]) {
    await fontSession.send('Page.setFontSizes', {fontSizes: {standard: fontSize}});
    for (const width of widths) {
      await page.setViewportSize({width, height:900});
      await page.goto(BASE, {waitUntil:'load'});
      await page.evaluate(() => document.fonts.ready);
      await page.addScriptTag({content:visual});
      const failures = [];
      for (let day = 1; day <= 7; day++) {
        await page.locator('[data-reader-select="'+day+'"]').click();
        const issues=await page.locator('#readerDay'+day).evaluate((entry,size)=>illustratedTextFit(entry,size),fontSize);
        if (issues.length) failures.push({day, issues});
      }
      checks(width+'px, '+fontSize+'px browser default: all seven readings scale and fit',
        failures.length === 0, JSON.stringify(failures));
    }
  }
  await fontSession.detach();

  // Concept B: three founder-confirmed destinations are active in actual branch HTML. This test
  // context never visits real retailer/review pages or transmits analytics.
  const discoveryContext=await browser.newContext({viewport:{width:1440,height:900},reducedMotion:'reduce'});
  const discoveryPage=await discoveryContext.newPage();
  const discoveryErrors=[];
  discoveryPage.on('pageerror',e=>discoveryErrors.push(e.message));
  let fixture=null;
  let blockedExternal=0;
  const testOnlyDestinations={
    amazon_review_click:'https://www.amazon.com/review/create-review?asin=B0HQY8BFKL',
    goodreads_review_click:'https://www.goodreads.com/book/show/999999999999999',
    thriftbooks_purchase_click:'https://www.thriftbooks.com/w/tyme-today-you-mean-everything-a-sober-companion/60922799/',
    booksamillion_purchase_click:'https://www.booksamillion.com/p/QA-ONLY/9798140007737',
    abebooks_purchase_click:'https://www.abebooks.com/products/isbn/9798140007737'
  };
  // These URLs are test fixtures, not destination-verification evidence.
  // Goodreads and BAM paths are intentionally synthetic; never publish them.
  await discoveryContext.route('**/*',async route=>{
    const u=new URL(route.request().url());
    if(u.href.startsWith(REVIEW_API+'?')||u.href===REVIEW_API)return mockReviewListing(route);
    if(u.origin!=='http://127.0.0.1:8765'){blockedExternal++;return route.abort();}
    if(u.pathname==='/' && route.request().isNavigationRequest() && fixture!==null){
      const response=await route.fetch();
      let html=await response.text();
      // Discovery-only fixtures explicitly close the native gate; the actual branch above stays active.
      const activeNative = html.match(/data-endpoint="[^"]+" data-sitekey="[^"]+"/)?.[0];
      if(!activeNative)throw new Error('Unexpected native gate fixture');
      html=html.replace(activeNative,'data-endpoint="" data-sitekey=""');
      return route.fulfill({response,body:html});
    }
    if(u.pathname==='/reader.js'&&fixture!==null){
      const response=await route.fetch();
      let html=await response.text();
      for(const key of Object.keys(testOnlyDestinations)){
        const target=new RegExp('(^\\s*'+key+': )(null|"[^"\\n]*")(?=,?$)','m');
        if(!target.test(html))throw new Error('Unexpected release gate fixture: '+key);
        html=html.replace(target,(_match,prefix)=>prefix+JSON.stringify(fixture[key]??null));
      }
      return route.fulfill({response,body:html});
    }
    return route.continue();
  });
  const gateStatus=async()=>discoveryPage.evaluate(()=>({
    retailHidden:document.getElementById('retail-discovery').hidden,
    reviewHidden:document.getElementById('reader-voice').hidden,
    noticeHidden:document.getElementById('discovery-analytics-notice').hidden,
    actualHidden:['retail-discovery','reader-voice','discovery-analytics-notice'].map(id=>getComputedStyle(document.getElementById(id)).display==='none'),
    events:[...document.querySelectorAll('a[data-discovery-event]')].map(a=>a.dataset.discoveryEvent),
    count:document.querySelectorAll('#retail-discovery [data-discovery-actions] a,#reader-voice [data-discovery-actions] a').length,
    nativeHidden:document.getElementById('native-reviews').hidden&&getComputedStyle(document.getElementById('native-reviews')).display==='none',
    removalPresent:document.querySelector('#nr-policy a')?.getAttribute('href')==='mailto:tymeprojectorg@gmail.com?subject=T.Y.M.E.%20review%20removal',
    removalInvisible:document.querySelector('#nr-policy a')?.getClientRects().length===0
  }));
  await discoveryPage.goto(BASE,{waitUntil:'domcontentloaded'});
  await discoveryPage.waitForFunction(()=>document.getElementById('nr-summary').textContent.includes('No reviews published yet'));
  checks('Actual configured branch renders native empty listing with a visible review shortcut',await discoveryPage.locator('#native-reviews').isVisible()&&await discoveryPage.locator('#nr-write').isVisible()&&await discoveryPage.locator('#reader-review-shortcut').isVisible()&&await discoveryPage.locator('#navLinks [data-review-entry]').count()===1&&await discoveryPage.locator('#navLinks [data-review-entry]').getAttribute('hidden')===null);
  let state=await gateStatus();
  const expectedActual=['thriftbooks_purchase_click','abebooks_purchase_click','amazon_review_click'];
  checks('Concept B actual branch: exactly three founder-confirmed destinations active; two unresolved withheld',
    !state.retailHidden&&!state.reviewHidden&&!state.noticeHidden&&state.actualHidden.every(v=>!v)&&state.count===3&&JSON.stringify(state.events)===JSON.stringify(expectedActual),JSON.stringify(state));
  const actualUrls=await discoveryPage.locator('a[data-discovery-event]').evaluateAll(els=>Object.fromEntries(els.map(a=>[a.dataset.discoveryEvent,a.getAttribute('href')])));
  checks('Concept B actual branch exact confirmed URLs, no substitute links',
    expectedActual.every(key=>actualUrls[key]===testOnlyDestinations[key])&&Object.keys(actualUrls).length===3,JSON.stringify(actualUrls));
  for(const width of widths){
    await discoveryPage.setViewportSize({width,height:900});
    await discoveryPage.goto(BASE,{waitUntil:'domcontentloaded'});
    await discoveryPage.evaluate(()=>document.fonts.ready);
    const visual=await discoveryPage.evaluate(()=>{
      const retail=document.getElementById('retail-discovery'),voice=document.getElementById('reader-voice');
      const a=[...document.querySelectorAll('a[data-discovery-event]')],rect=x=>x.getBoundingClientRect();
      const fit=x=>x.clientWidth>0&&x.scrollWidth<=x.clientWidth+3;
      const purchase=document.querySelector('.book-purchase-row'),portal=document.querySelector('#development'),actions=document.querySelector('#connect .elegance-community-actions');
      return {width:innerWidth,count:a.length,reflow:document.documentElement.scrollWidth<=innerWidth+1,targets:a.every(x=>rect(x).width>=44&&rect(x).height>=44&&rect(x).left>=-1&&rect(x).right<=innerWidth+1),fit:[...a,...retail.querySelectorAll('h3,p'),...voice.querySelectorAll(':scope > h3,:scope > p')].every(fit),order:rect(purchase.querySelector(".book-purchase-actions")).bottom<=rect(retail).top+1&&rect(portal).bottom<=rect(purchase).top+1&&rect(actions).bottom<=rect(voice).top,twoRetailersSameRow:Math.abs(rect(a[0]).top-rect(a[1]).top)<=1,reviewActionCount:voice.querySelectorAll('[data-discovery-actions] a').length};
    });
    checks('Concept B actual three-link visual hierarchy, targets and reflow at '+width+'px',visual.count===3&&visual.reflow&&visual.targets&&visual.fit&&visual.order&&visual.twoRetailersSameRow&&visual.reviewActionCount===1,JSON.stringify(visual));
    if(width===390||width===1440){
      // Section crops exclude fixed navigation overlays only; real full-page capture is also retained.
      await discoveryPage.screenshot({path:'qa-results/discovery-actual-full-'+width+'.png',fullPage:true,animations:'disabled'});
      const style='.mast,.skip-link{visibility:hidden!important}';
      await discoveryPage.locator('#editions').screenshot({path:'qa-results/discovery-actual-editions-'+width+'.png',animations:'disabled',style});
      await discoveryPage.locator('#connect').screenshot({path:'qa-results/discovery-actual-community-'+width+'.png',animations:'disabled',style});
    }
  }
  fixture={};
  await discoveryPage.goto(BASE,{waitUntil:'domcontentloaded'});
  state=await gateStatus();
  checks('Concept B all-withheld fixture: no visible empty sections or links',state.retailHidden&&state.reviewHidden&&state.noticeHidden&&state.actualHidden.every(Boolean)&&state.count===0&&state.nativeHidden&&state.removalPresent&&state.removalInvisible,JSON.stringify(state));
  checks('Native review removal link remains in gated policy without activating discovery or analytics disclosure',state.nativeHidden&&state.removalPresent&&state.removalInvisible&&state.events.length===0&&state.noticeHidden,JSON.stringify(state));
  checks('Concept B exact approved section copy present in dormant markup',
    await discoveryPage.locator('#reader-voice-title').textContent()==='Every Reader Has a Voice' &&
    await discoveryPage.locator('.reader-voice-invitation').textContent()==='Your honest perspective matters. Whether positive, critical or somewhere in between, we welcome your thoughts about T.Y.M.E.' &&
    await discoveryPage.locator('.reader-voice-voluntary').textContent()==='All feedback is welcome. Reviews are entirely voluntary.' &&
    await discoveryPage.locator('.reader-voice-privacy').textContent()==='Share only what you feel comfortable making public.' &&
    await discoveryPage.locator('#retail-discovery-title').textContent()==='Explore other booksellers');
  fixture={
    amazon_review_click:'http://www.amazon.com/review/create-review?asin=B0HQY8BFKL',
    goodreads_review_click:'https://www.goodreads.com/author/list/1397151.William_Meyers',
    thriftbooks_purchase_click:'https://www.thriftbooks.com.evil.invalid/w/tyme-today-you-mean-everything-a-sober-companion/60922799/',
    booksamillion_purchase_click:'https://www.booksamillion.com/search2?query=9798140007737',
    abebooks_purchase_click:'https://www.abebooks.com/products/isbn/0000000000000'
  };
  await discoveryPage.goto(BASE,{waitUntil:'domcontentloaded'});
  state=await gateStatus();
  checks('Concept B rejects HTTP, mixed author profile, host spoof, catalog search and wrong ISBN',
    state.count===0&&state.actualHidden.every(Boolean),JSON.stringify(state));
  fixture={amazon_review_click:testOnlyDestinations.amazon_review_click+'#unexpected',goodreads_review_click:'javascript:void(0)',thriftbooks_purchase_click:'https://www.thriftbooks.com:8443/w/tyme-today-you-mean-everything-a-sober-companion/60922799/',booksamillion_purchase_click:'https://www.booksamillion.com/p/QA/9798140007737#fragment',abebooks_purchase_click:'https://www.abebooks.com/products/isbn/9798140007737?tracking=identifier'};
  await discoveryPage.goto(BASE,{waitUntil:'domcontentloaded'});
  state=await gateStatus();
  checks('Discovery validator retains both URL user information guards',
    (await readFile('reader.js','utf8')).includes('url.username || url.password'));
  checks('Concept B rejects non-HTTPS schemes, alternate ports, fragments and unneeded query strings',
    state.count===0&&state.actualHidden.every(Boolean),JSON.stringify(state));
  fixture={amazon_review_click:testOnlyDestinations.amazon_review_click};
  await discoveryPage.goto(BASE,{waitUntil:'domcontentloaded'});
  state=await gateStatus();
  checks('Concept B one verified-review fixture reveals only review section and disclosure',
    state.retailHidden&&!state.reviewHidden&&!state.noticeHidden&&state.count===1&&state.events[0]==='amazon_review_click',JSON.stringify(state));
  fixture={thriftbooks_purchase_click:testOnlyDestinations.thriftbooks_purchase_click};
  await discoveryPage.goto(BASE,{waitUntil:'domcontentloaded'});
  state=await gateStatus();
  checks('Concept B one verified-retailer fixture reveals only retail section and disclosure',
    !state.retailHidden&&state.reviewHidden&&!state.noticeHidden&&state.count===1&&state.events[0]==='thriftbooks_purchase_click',JSON.stringify(state));
  fixture=testOnlyDestinations;
  for(const width of widths){
    await discoveryPage.setViewportSize({width,height:900});
    await discoveryPage.goto(BASE,{waitUntil:'domcontentloaded'});
    await discoveryPage.evaluate(()=>document.fonts.ready);
    const metrics=await discoveryPage.evaluate(()=>{
      const links=[...document.querySelectorAll('a[data-discovery-event]')];
      const fits=el=>el.clientWidth>0&&el.scrollWidth<=el.clientWidth+2;
      const within=el=>{const r=el.getBoundingClientRect();return r.left>=-1&&r.right<=innerWidth+1&&r.width>=44&&r.height>=44};
      const follows=(a,b)=>!!(a.compareDocumentPosition(b)&Node.DOCUMENT_POSITION_FOLLOWING);
      return {count:links.length,safe:links.every(a=>a.protocol==='https:'&&a.target==='_blank'&&a.relList.contains('noopener')&&a.relList.contains('noreferrer')&&a.getAttribute('aria-label')?.includes('opens in a new tab')),
        touch:links.every(within),fit:links.every(fits)&&[...document.querySelectorAll('#reader-voice > h3,#reader-voice > p,#retail-discovery h3,#retail-discovery p')].every(fits),
        reflow:document.documentElement.scrollWidth<=innerWidth+1,
        order:(()=>{
          const purchase=document.querySelector('.book-purchase-row'),retail=document.getElementById('retail-discovery'),portal=document.querySelector('#development'),community=document.querySelector('#connect .elegance-community-actions'),voice=document.getElementById('reader-voice');
          return purchase.contains(retail)&&follows(portal,purchase)&&follows(community,voice)
            &&purchase.querySelector('.book-purchase-actions').getBoundingClientRect().bottom<=retail.getBoundingClientRect().top+1
            &&portal.getBoundingClientRect().bottom<=purchase.getBoundingClientRect().top+1
            &&community.getBoundingClientRect().bottom<=voice.getBoundingClientRect().top;
        })(),
        reviewLinks:document.querySelectorAll('#reader-voice [data-discovery-actions] a').length,retailLinks:document.querySelectorAll('#retail-discovery [data-discovery-actions] a').length,
        footer:!document.getElementById('discovery-analytics-notice').hidden};
    });
    checks('Concept B all five fixture links are separated, safe and in approved order at '+width+'px',metrics.count===5&&metrics.safe&&metrics.order&&metrics.reviewLinks===2&&metrics.retailLinks===3&&metrics.footer,JSON.stringify(metrics));
    checks('Concept B fixture layout reflow, text containment and >=44px targets at '+width+'px',metrics.touch&&metrics.fit&&metrics.reflow,JSON.stringify(metrics));
    if(width===390||width===1440){
      await discoveryPage.locator('#editions').screenshot({path:'qa-results/discovery-fixture-editions-'+width+'.png',animations:'disabled'});
      await discoveryPage.locator('#connect').screenshot({path:'qa-results/discovery-fixture-community-'+width+'.png',animations:'disabled'});
    }
    const focus=await discoveryPage.evaluate(()=>{
      const links=[...document.querySelectorAll('a[data-discovery-event]')];
      links[0].focus();return document.activeElement===links[0];
    });
    await discoveryPage.keyboard.press('Tab');
    const nextFocus=await discoveryPage.evaluate(()=>{
      const links=[...document.querySelectorAll('a[data-discovery-event]')];
      return document.activeElement===links[1]&&links[1].matches(':focus-visible')&&parseFloat(getComputedStyle(links[1]).outlineWidth)>=3;
    });
    checks('Concept B native link keyboard navigation and visible focus at '+width+'px',focus&&nextFocus);
    const scaling=await discoveryPage.evaluate(()=>{
      document.documentElement.style.fontSize='32px';
      const nodes=[...document.querySelectorAll('#retail-discovery [data-discovery-actions] a,#retail-discovery h3,#retail-discovery p,#reader-voice [data-discovery-actions] a,#reader-voice > h3,#reader-voice > p')];
      return document.documentElement.scrollWidth<=innerWidth+1&&nodes.every(el=>el.clientWidth>0&&el.scrollWidth<=el.clientWidth+3);
    });
    checks('Concept B fixture 200% text scaling at '+width+'px',scaling);
    await discoveryPage.evaluate(()=>document.documentElement.style.fontSize='');
    if(width===320||width===390||width===1440){
      const audit=await new AxeBuilder({page:discoveryPage}).include('#retail-discovery').include('#reader-voice').withTags(['wcag2a','wcag2aa','wcag21aa','wcag22aa']).analyze();
      const violations=audit.violations.map(v=>({id:v.id,impact:v.impact,targets:v.nodes.map(n=>n.target)}));
      checks('Concept B active fixture Axe no serious or critical violations at '+width+'px',!violations.some(v=>v.impact==='serious'||v.impact==='critical'),JSON.stringify(violations));
    }
  }
  const expectedEvents=['thriftbooks_purchase_click','booksamillion_purchase_click','abebooks_purchase_click','amazon_review_click','goodreads_review_click'];
  const eventResult=await discoveryPage.evaluate(()=>{
    const links=[...document.querySelectorAll('a[data-discovery-event]')];
    const before=window.dataLayer.length;
    links.forEach(a=>{a.addEventListener('click',e=>e.preventDefault(),{once:true});a.click();});
    return window.dataLayer.slice(before).map(x=>Array.from(x));
  });
  checks('Concept B fixture clicks queue exactly one distinct event each, without personal data or URL parameters',
    JSON.stringify(eventResult)===JSON.stringify(expectedEvents.map(e=>['event',e])),JSON.stringify(eventResult));
  await discoveryPage.evaluate(()=>{localStorage.setItem('tyme_analytics_opt_out_v1','1')});
  await discoveryPage.reload({waitUntil:'domcontentloaded'});
  const privateResult=await discoveryPage.evaluate(()=>{
    const before=window.dataLayer.length;
    document.querySelectorAll('a[data-discovery-event],.book-purchase-actions a').forEach(a=>{a.addEventListener('click',e=>e.preventDefault(),{once:true});a.click();});
    return {flag:window['ga-disable-G-Y46CQ8WRY5'],delta:window.dataLayer.length-before};
  });
  checks('Concept B existing and new purchase/review custom events honor opt-out',privateResult.flag===true&&privateResult.delta===0,JSON.stringify(privateResult));
  checks('Concept B browser has no uncaught JavaScript exceptions',discoveryErrors.length===0,JSON.stringify(discoveryErrors));
  report.notes.push('Concept B actual branch and isolated fixture tests block external requests. Founder navigation confirmation is separate; no completed sales/reviews inferred. All external requests blocked ('+blockedExternal+' attempted).');
  await discoveryContext.close();
  // Approved workshop asset, local navigation, accessibility and privacy flags.
  // Dedicated isolated context: deny every nonlocal request, including Google tags.
  const guideContext=await browser.newContext({viewport:{width:390,height:900},reducedMotion:'reduce',acceptDownloads:true});
  await guideContext.route('**/*',r=>r.request().url().startsWith(BASE)?r.continue():r.abort());
  await guideContext.route(REVIEW_API+'*',mockReviewListing);
  const guide=await guideContext.newPage();
  const guideErrors=[];
  guide.on('pageerror',e=>guideErrors.push(String(e.message)));
  guide.on('dialog',d=>d.dismiss());
  const guidePath='resources/recovery-group-discussion-questions/';
  const guideURL=BASE+guidePath;
  // The previous approved 94-page source was 1,721,300 bytes, SHA-256
  // 8f737fb2c469f15f503066b0c103e3ae8c5bbb22e50e1d372b8d9954ff44753e.
  // Pin each reviewed export below; rebuilding a file does not approve its content.
  const editionFiles=[
    {kind:'personal',file:'TYME_Personal_Reflection_Workbook_2026-12-27.pdf',pages:94,bytes:2375335,sha256:'ee9979dddef63036ac0fe7edfc6ed1159bc90c9c98de749444129e513f47bf2c',label:'94 pages · PDF · 2.38 MB\nEdition dated December 27, 2026',details:'#personal-file-details'},
    {kind:'group',file:'TYME_Facilitator_Workshop_2026-12-27.pdf',pages:96,bytes:2590320,sha256:'58ffbae8cd08f835ed9a6b321e372b32d1aceb016e0ac3bcb9b0603788be757e',label:'96 pages · PDF · 2.59 MB\nEdition dated December 27, 2026',details:'#workshop-file-details'}
  ];
  await guide.goto(BASE,{waitUntil:'load'});
  checks('Separate edition, workshop and reader actions without parameters',await guide.evaluate(()=>{
    const names=['tyme_editions_open','tyme_workshop_open','tyme_reader_open'];
    for(const css of ['.volume','.reader-tools a','.choices .read']){
      const link=document.querySelector(css);
      link.addEventListener('click',e=>e.preventDefault(),{once:true});
      link.click();
    }
    const hits=dataLayer.filter(e=>names.includes(e[1]));
    return hits.length===3&&hits.every((e,i)=>e[1]===names[i]&&e.length===2);
  }));
  const guideLink=guide.locator('.reader-tools a');
  checks('E02 one contextual crawlable home link, accessible touch target',await guideLink.count()===1&&await guideLink.getAttribute('href')==='/'+guidePath&&await guideLink.isVisible()&&await guideLink.evaluate(e=>e.getBoundingClientRect().height>=44));
  await guideLink.click();
  await guide.waitForURL(guideURL);
  checks('E02 homepage link opens correct resource',guide.url()===guideURL);
  const facilitators = guide.locator('#facilitators');
  checks('Personal-use guidance, workshop components, session lengths and voluntary participation',
    await guide.locator('#personal-use').isVisible() &&
    await guide.locator('ul.workshop-components > li').count() === 3 &&
    (await guide.locator('ul.workshop-components').innerText()).includes('Personal Reading Guide') &&
    (await facilitators.innerText()).includes('30-, 45- or 60-minute') &&
    (await facilitators.innerText()).includes('Keep participation voluntary.'));
  checks('Institutional contact, confidentiality and treatment disclaimer',
    await facilitators.locator('a[href^="mailto:"]').getAttribute('href') === 'mailto:tymeprojectorg@gmail.com?subject=T.Y.M.E.%20institutional%20inquiry' &&
    (await facilitators.innerText()).includes('Please avoid including private medical or recovery details in email.') &&
    (await guide.locator('.edition-disclaimer').innerText()).includes('Both editions support personal and group reflection. They do not replace professional treatment.'));
  checks('Workshop indexability and metadata',
    await guide.title() === 'Free Recovery Reflections & Worksheets | T.Y.M.E.' &&
    await guide.locator('link[rel=canonical]').getAttribute('href') === 'https://tymetobegin.com/' + guidePath &&
    await guide.locator('meta[name=description]').getAttribute('content') === '30 free recovery reflections, worksheets and guides. Choose the Personal Reflection Workbook or Facilitator Workshop. No registration or purchase.' &&
    await guide.locator('h1').count() === 1 && await guide.locator('meta[name=robots][content*="noindex"]').count() === 0);
  checks('Standalone sample removed without leaving dead sample links',
    await guide.locator('#sample,#sample-session,#sample-reflection,#sample-facilitator,#sample-worksheet,a[href^="#sample"]').count()===0);
  checks('Separate personal and group edition cards remain visible',
    await guide.locator('.workshop-editions > .workshop-edition').count()===2 &&
    await guide.locator('#personal-edition[data-edition="personal"]').isVisible() &&
    await guide.locator('#group-edition[data-edition="group"]').isVisible());
  const mapResponse=await guideContext.request.get(BASE+'sitemap.xml');
  const mapText=await mapResponse.text();
  checks('E02 sitemap lists exactly the two public canonical URLs',mapResponse.ok()&&JSON.stringify([...mapText.matchAll(/<loc>([^<]+)<\/loc>/g)].map(m=>m[1]))===JSON.stringify(['https://tymetobegin.com/','https://tymetobegin.com/'+guidePath]));
  checks('Workshop has no fields collecting personal data',await guide.locator('form,input,textarea,select,[contenteditable]').count()===0);
  checks('Aggregate inquiry click only, opt-out honored',await guide.evaluate(()=>{
    const mail=document.querySelector('#facilitators a[href^="mailto:"]');
    mail.addEventListener('click',event=>event.preventDefault());
    mail.click();
    window['ga-disable-G-Y46CQ8WRY5']=true;
    mail.click();
    const events=dataLayer.filter(e=>e[0]==='event');
    return events.length===1&&events[0][1]==='tyme_workshop_inquiry'&&events[0].length===2;
  }));
  const pdfFile = 'TYME_Facilitator_Workshop_2026-12-27.pdf';
  checks('Group edition and Quick Start preview links retain the master',
    await guide.locator('#group-edition .workshop-preview').getAttribute('href') === pdfFile &&
    await facilitators.locator('a[href$="#page=3"]').getAttribute('href') === pdfFile + '#page=3');
  checks('All facilitator PDF controls and metadata reference the engagement edition',
    await guide.evaluate(file=>{
      const urls=[...document.querySelectorAll('a[href*=".pdf"]')].filter(a=>a.closest('#group-edition,#facilitators')||a.dataset.edition==='group');
      return urls.length===34 && urls.every(a=>a.getAttribute('href').split('#')[0]===file) &&
        document.querySelector('#facilitators a[href$="#page=4"]').getAttribute('href')===file+'#page=4' &&
        document.querySelector('script[type="application/ld+json"]').textContent.includes('/'+file) &&
        !document.querySelector('#participation-title').textContent.includes('Turning in a worksheet is optional');
    },pdfFile));
  const editionBytes=new Map();
  for(const edition of editionFiles){
    const card=guide.locator('#'+edition.kind+'-edition');
    const pdfLink=card.locator('a.download-button[download]');
    checks(edition.kind+' PDF controls identify the correct same-origin edition',
      await pdfLink.count()===1 && await pdfLink.getAttribute('href')===edition.file &&
      await pdfLink.getAttribute('aria-describedby')===edition.details.slice(1) &&
      await card.locator('a.workshop-preview').getAttribute('href')===edition.file &&
      await pdfLink.isVisible() && await pdfLink.evaluate(e=>e.getBoundingClientRect().height>=44));
    const response=await guideContext.request.get(guideURL+edition.file);
    const bytes=await response.body();
    const hash=createHash('sha256').update(bytes).digest('hex');
    editionBytes.set(edition.kind,bytes);
    checks(edition.kind+' PDF HTTP 200, MIME, signature and exact reviewed bytes',
      response.status()===200 && /application\/pdf/i.test(response.headers()['content-type']||'') &&
      bytes.subarray(0,5).toString()==='%PDF-' && bytes.length===edition.bytes && hash===edition.sha256 &&
      (await guide.locator(edition.details).innerText()).trim()===edition.label &&
      edition.label.startsWith(edition.pages+' pages'),hash);
    const previewHref=await card.locator('a.workshop-preview').getAttribute('href');
    const previewResponse=await guideContext.request.get(guideURL+previewHref);
    checks(edition.kind+' preview returns the exact reviewed PDF bytes', previewResponse.ok() && /application\/pdf/i.test(previewResponse.headers()['content-type']||'') && (await previewResponse.body()).equals(bytes));
    const [download]=await Promise.all([guide.waitForEvent('download'),pdfLink.click()]);
    const downloaded=await readFile(await download.path());
    checks(edition.kind+' browser download has the reviewed filename and bytes',
      download.suggestedFilename()===edition.file && downloaded.equals(bytes));
    await download.delete();
  }
  const release=JSON.parse(await readFile('_workshop-source/release-manifest.json','utf8'));
  for(const edition of editionFiles){
    const record=release.editions.find(e=>e.filename===edition.file);
    checks(edition.kind+' release record matches the approved PDF',
      record?.sha256===edition.sha256 && record.bytes===edition.bytes && record.pages===edition.pages &&
      await guide.locator(edition.details+' time').getAttribute('datetime')===record.edition_date);
    const aliases=edition.kind==='personal'
      ? ['TYME_Personal_Reflection_Workbook.pdf','TYME_Personal_Reflection_Workbook_2026-12-22.pdf','TYME_Personal_Reflection_Workbook_2026-12-23.pdf']
      : ['TYME_Facilitator_Workshop_2026-12-23.pdf','TYME_Workshop_Quick_Start_Approved.pdf','TYME_Recovery_Group_Discussion_Guide.pdf','TYME_Facilitator_Workshop_2026-12-24.pdf'];
    for(const alias of aliases){
      const res=await guideContext.request.get(guideURL+alias);
      checks('Preserved PDF address '+alias,record.aliases.includes(alias) && res.status()===200 &&
        /application\/pdf/i.test(res.headers()['content-type']||'') && (await res.body()).equals(editionBytes.get(edition.kind)));
    }
  }
  const choice = 'Participants may keep their worksheets private or voluntarily turn them in. Explain who will review submitted worksheets and why. Sharing is always optional.';
  checks('Workshop guidance protects voluntary sharing and explains review',
    (await facilitators.locator('#participation-title').textContent()).includes(choice) &&
    (await facilitators.locator('.plan').textContent()).includes(choice) &&
    (await guide.locator('#group-edition').textContent()).includes('Invite participants to share a thought or pass.'));
  for(const width of widths){
    await guide.setViewportSize({width,height:900});
    await guide.goto(BASE,{waitUntil:'load'});
    await guide.locator('.mast-groups:visible,.groups-nav:visible').click();
    await guide.waitForURL(guideURL+(width<=740?'#group-edition':'#institutions'));
    await guide.evaluate(()=>document.fonts.ready);
    checks('Groups opens the new section clear of the header '+width,await guide.evaluate(()=>{
      const r=document.querySelector(innerWidth<=740?'#group-edition-title':'#guide-title').getBoundingClientRect();
      return r.top>=document.querySelector('header').getBoundingClientRect().bottom-1&&r.bottom<innerHeight;
    }));
    checks('Guidance links match each mobile edition '+width,await guide.locator('.workshop-editions .edition-help').evaluateAll(links=>
      innerWidth<=740 ? links.length===2 && links[0].hash==='#personal-use' && links[1].hash==='#facilitators' : links.length===0));
    checks('Both editions expose exact download and preview targets that fit '+width,await guide.locator('.workshop-editions a').evaluateAll(els=>{
      const expected=['TYME_Personal_Reflection_Workbook_2026-12-27.pdf','TYME_Personal_Reflection_Workbook_2026-12-27.pdf','TYME_Facilitator_Workshop_2026-12-27.pdf','TYME_Facilitator_Workshop_2026-12-27.pdf'];
      if(innerWidth<=740) expected.push('#personal-use','#facilitators');
      return JSON.stringify(els.map(a=>a.getAttribute('href')).sort())===JSON.stringify(expected.sort())&&els.every(a=>{
        const r=a.getBoundingClientRect();
        return r.height>=44&&r.width>=44&&r.left>=-1&&r.right<=innerWidth+1&&(!a.getAttribute('href').startsWith('#')||document.getElementById(a.hash.slice(1)));
      });
    }));
    await guide.goto(guideURL);
    const resp=await guide.reload({waitUntil:'domcontentloaded'});
    await guide.evaluate(()=>document.fonts.ready);
    checks('E02 resource HTTP 200 with both editions and clear resource components '+width+'px',
      resp?.status()===200 && await guide.locator('.workshop-edition:visible').count()===2 &&
      await guide.locator('ul.workshop-components > li:visible').count()===3);
    await guide.locator('.session-finder summary,#quick-start > summary').evaluateAll(items=>items.forEach(item=>item.click()));
    checks('All 30 topics link to matching personal and group pages '+width,await guide.locator('.session-finder ol > li').evaluateAll((topics,groupFile)=>topics.length===30&&topics.every((topic,i)=>{
      const personal=topic.querySelector('.session-links a[data-edition="personal"]');
      const group=topic.querySelector('.session-links a[data-edition="group"]');
      return topic.querySelectorAll('.session-links a').length===2 && personal && group &&
        personal.getAttribute('href')==='TYME_Personal_Reflection_Workbook_2026-12-27.pdf#page='+(4+3*i) &&
        group.getAttribute('href')===groupFile+'#page='+(5+3*i) &&
        [personal,group].every(link=>{
          const r=link.getBoundingClientRect();
          return r.height>=44&&r.left>=-1&&r.right<=innerWidth+1;
        });
    }),pdfFile));
    checks('Quick start timings and privacy '+width,await guide.evaluate(()=>{
      const rows=[...document.querySelectorAll('.plan tbody tr')];
      const times=rows.map(row=>Array.from(row.cells).slice(1).map(cell=>cell.textContent));
      const expected=[
        ['5 min','6 min','8 min'],
        ['Up to 12 min','Up to 26 min','Up to 39 min'],
        Array(3).fill('10+ min'), Array(3).fill('If time'), Array(3).fill('3 min')
      ];
      return JSON.stringify(times)===JSON.stringify(expected)&&
       document.querySelector('.plan').innerText.includes('keep their worksheets private');
    }));
    checks('E02 reflow at '+width+'px',await guide.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
    checks('Workshop PDF controls fit at '+width+'px',await guide.locator('.workshop-pdf-actions a').evaluateAll(els=>els.every(e=>{
      const r=e.getBoundingClientRect();
      return r.height>=44&&r.left>=-1&&r.right<=innerWidth+1;
    })));
    checks('Guide local display and sans fonts '+width,await guide.evaluate(()=>['EB','Inter'].every(name=>[...document.fonts].some(f=>f.family===name&&f.status==='loaded'))));
    await guide.evaluate(()=>document.documentElement.style.fontSize='32px');
    checks('E02 200% text scaling at '+width+'px',await guide.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
    await guide.evaluate(()=>document.documentElement.style.fontSize='');
    if(width===320||width===390||width===1440){
      const audit=await new AxeBuilder({page:guide}).withTags(['wcag2a','wcag2aa','wcag21aa','wcag22aa']).analyze();
      const violations=audit.violations.map(v=>({id:v.id,impact:v.impact,targets:v.nodes.map(n=>n.target)}));
      checks('E02 Axe no serious or critical violations at '+width+'px',!violations.some(v=>v.impact==='serious'||v.impact==='critical'),JSON.stringify(violations));
    }
    if(width===390||width===1440){
      await guide.screenshot({path:'qa-results/e02-guide-'+width+'.png',fullPage:true,animations:'disabled'});
      await guide.locator('.workshop-intro').screenshot({path:'qa-results/e02-guide-intro-'+width+'.png',animations:'disabled'});
    }
  }
  await guide.setViewportSize({width:390,height:844});
  await guide.goto(guideURL,{waitUntil:'domcontentloaded'});
  await guide.keyboard.press('Tab');
  checks('E02 keyboard reaches visible skip link first',await guide.evaluate(()=>document.activeElement?.classList.contains('skip')&&document.activeElement.matches(':focus-visible')&&document.activeElement.getBoundingClientRect().top>=0));
  await guide.keyboard.press('Enter');
  checks('E02 skip link reaches main landmark',await guide.evaluate(()=>document.activeElement?.id==='main-content'));
  checks('Workshop opt-out destination',await guide.locator('footer a[href="/analytics-off.html"]').count()===1);
  await guide.locator('header a[href="#personal-edition"]').click();
  await guide.waitForURL(guideURL+'#personal-edition');
  await guide.locator('#personal-edition .edition-help').click();
  await guide.waitForURL(guideURL+'#personal-use');
  await guide.locator('header a[href="#group-edition"]').click();
  await guide.waitForURL(guideURL+'#group-edition');
  await guide.locator('#group-edition .edition-help').click();
  await guide.waitForURL(guideURL+'#facilitators');
  checks('Group link reaches facilitator information',await facilitators.locator('h2').isVisible());
  await facilitators.locator('a[href="/#development"]').click();
  await guide.waitForURL(BASE+'#development');
  checks('Group reading opens the full first day',await guide.locator('[data-reader-day]').count()===7&&await guide.locator('#readerDay1 .body').isVisible());
  await guide.goto(BASE+'#institutions');
  await guide.waitForURL(guideURL+'#institutions');
  checks('Old institutional bookmark retains both edition downloads',
    await guide.locator('#personal-edition a[download]').isVisible() &&
    await guide.locator('#group-edition a[download]').isVisible());
  await guide.evaluate(()=>localStorage.setItem('tyme_analytics_opt_out_v1','1'));
  await guide.goto(guideURL,{waitUntil:'domcontentloaded'});
  checks('E02 existing browser opt-out persists onto guide',await guide.evaluate(()=>window['ga-disable-G-Y46CQ8WRY5']===true));
  await guide.goto(BASE,{waitUntil:'domcontentloaded'});
  checks('E02 existing browser opt-out persists back to homepage',await guide.evaluate(()=>window['ga-disable-G-Y46CQ8WRY5']===true));
  checks('E02 no uncaught browser exceptions',guideErrors.length===0,JSON.stringify(guideErrors));
  await guideContext.close();
  checks('No uncaught errors in reader or portal',report.pageErrors.length===0,JSON.stringify(report.pageErrors));
} catch(error) {
  report.notes.push('Browser QA fatal: '+String(error.stack||error));
  checks('Browser QA execution completes',false,String(error.message||error));
} finally {
  if(browser) await browser.close();
  server.kill('SIGTERM');
  const passed=report.checks.filter(x=>x.pass).length;
  const failed=report.checks.filter(x=>!x.pass);
  report.summary={passed,failed:failed.length,total:report.checks.length,failures:failed};
  await writeFile('qa-results/report.json',JSON.stringify(report,null,2));
  console.log('QA SUMMARY '+JSON.stringify(report.summary));
  if(failed.length) process.exitCode=1;
}
