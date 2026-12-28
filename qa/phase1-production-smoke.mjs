// Post-release audit of the actual deployed public website.
// Does not change the site, send analytics, collect reader data, or access user accounts.
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { chromium } from 'playwright';
import AxeBuilder from '@axe-core/playwright';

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

const BASE = 'https://tymetobegin.com/';
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
// Never request a live listing or a third-party tag during an automated check.
async function isolateRemote(ctx) {
  await ctx.route('**/*',route=>{
    const u=new URL(route.request().url());
    if(u.origin===new URL(BASE).origin)return route.continue();
    if(u.origin==='https://tyme-reader-reviews.willsmynamelb.workers.dev'&&u.pathname==='/reviews'&&route.request().method()==='GET')
      return route.fulfill({status:200,contentType:'application/json',headers:{'access-control-allow-origin':'*'},body:JSON.stringify({total:0,average:null,page:1,pageSize:2,pages:1,reviews:[]})});
    return route.abort();
  });
}
const report = { scope:'Actual GitHub Pages domain, separate from repository and local lab', base:BASE, checks:[], visual:[], axe:[], failures:[] };
function check(name, passed, details='') {
  const obj={name,passed:!!passed,details};
  report.checks.push(obj);
  console.log((passed?'PASS ':'FAIL ')+name+(details?' :: '+details:''));
}
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const files = ["resources/recovery-group-discussion-questions/TYME_Personal_Reflection_Workbook_2026-12-23.pdf", "resources/recovery-group-discussion-questions/TYME_Facilitator_Workshop_2026-12-24.pdf", "resources/recovery-group-discussion-questions/workshop-cover-2026-12-27.webp", "resources/recovery-group-discussion-questions/TYME_Facilitator_Workshop_2026-12-23.pdf", "resources/recovery-group-discussion-questions/TYME_Personal_Reflection_Workbook.pdf", "resources/recovery-group-discussion-questions/TYME_Workshop_Quick_Start_Approved.pdf", "index.html", "edition.css", "reader.js", "reader-reviews.css", "reader-reviews.js", "tyme-sober-companion-cover.webp", "fonts/inter-latin-variable.woff2", "analytics-off.html", "robots.txt", "sitemap.xml", "resources/recovery-group-discussion-questions/index.html", "resources/recovery-group-discussion-questions/TYME_Facilitator_Workshop_2026-12-27.pdf", "resources/recovery-group-discussion-questions/TYME_Recovery_Group_Discussion_Guide.pdf", "resources/recovery-group-discussion-questions/TYME_Personal_Reflection_Workbook_2026-12-27.pdf", "resources/recovery-group-discussion-questions/TYME_Personal_Reflection_Workbook_2026-12-22.pdf", "resources/recovery-group-discussion-questions/workshop-cover.webp", "plates/cover-small.webp", "plates/dawn-small.avif", "plates/dawn-small.webp", "plates/dawn.avif", "plates/dawn.webp", "plates/evening.avif", "plates/evening.webp", "plates/garamond-italic.woff2", "plates/garamond-normal.woff2", "plates/mark.svg"];
await mkdir('qa-results/postrelease',{recursive:true});
let browser;
try {
  browser=await chromium.launch({headless:true});
  const context=await browser.newContext({viewport:{width:390,height:844},reducedMotion:'reduce'});
  await context.route(/google-analytics\.com|googletagmanager\.com|doubleclick\.net|amazon\.com|facebook\.com/,route=>route.abort());
  // Wait for GitHub Pages to serve the new SHA. Success here means actual public
  // content matches the source. Retries only read public pages.
  let published=false,last='not started';
  for(let i=0;i<12;i++){
    try{
      const response=await context.request.get(BASE,{timeout:13000,headers:{'cache-control':'no-cache'}});
      const body=await response.body();
      const expected=await readFile('index.html');
      if(response.ok() && sha(body)===sha(expected)){
        // The homepage can precede a workshop-only release. Check the workshop too.
        const workshop='resources/recovery-group-discussion-questions/';
        const result=await context.request.get(BASE+workshop,{timeout:13000,headers:{'cache-control':'no-cache'}});
        if(result.ok() && sha(await result.body())===sha(await readFile(workshop+'index.html'))){
          published=true;
          last='HTTP '+response.status()+', SHA-256 '+sha(body);
          break;
        }
        last='Waiting for the latest workshop page';
        if(i<11)await sleep(10000);
        continue;
      }
      last='status '+response.status()+', expected sha '+sha(expected).slice(0,12)+', live sha '+sha(body).slice(0,12);
    }catch(e){last=String(e).slice(0,240);}
    if(i<11)await sleep(10000);
  }
  check('Public homepage matches merged repository HTML byte for byte',published,last);
  try {
    const alt=await context.request.get('https://www.tymetobegin.com/',{timeout:13000,headers:{'cache-control':'no-cache'}});
    check('WWW address resolves to current homepage',alt.ok() && alt.url()===BASE && sha(await alt.body())===sha(await readFile('index.html')), 'HTTP '+alt.status()+' final URL '+alt.url());
  }catch(e){check('WWW address resolves to current homepage',false,String(e).slice(0,240));}
  // Continue with diagnostics if bytes differ, but do not make success claims.
  for(const file of files){
    try{
      const r=await context.request.get(BASE+file.replace(/index[.]html$/,''),{timeout:13000});
      const actual=await r.body();
      const local=await readFile(file);
      check('Deployed asset matches source: '+file,r.ok() && sha(actual)===sha(local),
        'HTTP '+r.status()+' local '+sha(local).slice(0,12)+' live '+sha(actual).slice(0,12));
    }catch(e){check('Deployed asset matches source: '+file,false,String(e).slice(0,240));}
  }
  await isolateRemote(context);
  const visual=await readFile('qa/illustrated-checks.js','utf8');
  const page=await context.newPage();
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  for(const width of [320,390,768,1440]){
    await page.setViewportSize({width,height:900});
    const res=await page.goto(BASE,{waitUntil:'domcontentloaded',timeout:25000});
    await page.evaluate(async()=>{await document.fonts.ready;await document.querySelector('.scenery img')?.decode()});
    for(const selector of ['.outreach-hero .hero-cover']){
      const image=page.locator(selector);
      await image.scrollIntoViewIfNeeded({timeout:5000});
      await image.evaluate(img=>img.decode().catch(()=>{}),undefined,{timeout:5000});
    }
    await page.evaluate(()=>window.scrollTo(0,0));
    await page.addScriptTag({content:visual});
    const result=await page.evaluate(()=>illustratedChecks(document));
    report.visual.push({width,...result});
    check('Live responsive '+width+'px',res.ok()&&Object.values(result).every(Boolean),JSON.stringify(result));
    if(width===390||width===1440)
      await page.screenshot({path:'qa-results/postrelease/live-'+width+'.png',fullPage:true,animations:'disabled'});
  }
  await page.setViewportSize({width:390,height:844});
  await page.goto(BASE,{waitUntil:'domcontentloaded'});
  await page.locator('#menuButton').click();
  check('Live mobile navigation',await page.locator('#menuButton').getAttribute('aria-expanded')==='true');
  await page.keyboard.press('Escape');
  check('Live mobile Escape closes menu',await page.locator('#menuButton').getAttribute('aria-expanded')==='false');
  await page.locator('.mast-reviews').click();
  check('Live one-tap reviews below header',await page.evaluate(()=>{
    const top=document.querySelector('#reader-voice-title').getBoundingClientRect().top;
    return location.hash==='#reader-voice'&&top>=document.querySelector('.mast').getBoundingClientRect().bottom-1&&top<innerHeight;
  }));
  await page.locator('.choices .read').click();
  check('Live Read link opens the full first reflection',await page.locator('#readerDay1 .body').isVisible());
  for(let day=1;day<=7;day++){
    await page.locator('[data-reader-select="'+day+'"]').click();
    check('Live Jan '+day+' complete V38 wording',await reflectionFingerprint(page,day)===v38Fingerprints[day-1]);
    check('Live Jan '+day+' selection and prompts',await page.locator('#reader-page').textContent()===day+' / 7' &&
      await page.locator('[data-reader-day="'+day+'"]').isVisible() &&
      await page.locator('.reader-entry:visible').count()===1 &&
      await page.locator('[data-reader-select="'+day+'"]').getAttribute('aria-pressed')==='true' &&
      await page.locator('[data-reader-day="'+day+'"] .prompt-label').count()===3);
  }
  check('Live Jan 7 ends navigation without implying reading completion',await page.locator('#reader-next').isDisabled() &&
    (await page.locator('#reader-finish').textContent()).includes('January 7 selected'));
  await page.locator('#reader-prev').click();
  check('Live previous reflection control',await page.locator('#reader-page').textContent()==='6 / 7');
  await page.locator('#reader-next').click();
  check('Live next reflection control',await page.locator('#reader-page').textContent()==='7 / 7');
  await page.locator('[data-reader-select="4"]').focus();
  await page.keyboard.press('Home');
  check('Live keyboard Home selects first reflection',await page.locator('#reader-page').textContent()==='1 / 7');
  check('Live chapter explorer absent; legacy links retained inside editions',await page.locator('.journey-browser,.month-pick,.month-panel').count()===0&&await page.locator('#editions #journey,#editions #book').count()===2);
  const formats=await page.locator('#editions .book-purchase-actions a').evaluateAll(els=>els.map(a=>a.href));
  check('Live three direct Amazon format destinations',JSON.stringify(formats)===JSON.stringify(['https://www.amazon.com/dp/B0HQY8BFKL','https://www.amazon.com/dp/B0HT9XLVWG','https://www.amazon.com/dp/B0HQV7DYGN']));
  const mail=await page.locator('a[href^="mailto:"]').evaluateAll(els=>els.map(a=>a.getAttribute('href')));
  check('Live approved founder destinations',await page.locator('#mission .elegance-founder-actions a').evaluateAll(els=>JSON.stringify(els.map(a=>a.getAttribute('href')))===JSON.stringify(['https://www.linkedin.com/in/william-meyers-tyme/','https://www.amazon.com/author/williammeyerstyme'])));
  check('Live consolidated community and contact with legacy anchors',await page.evaluate(()=>['mission','about','connect','share','share-title','support','resources','contact'].every(id=>document.getElementById(id)?.getBoundingClientRect().height>0)&&!document.querySelector('.living-vision-invitation')&&document.querySelectorAll('#contact a').length===1&&document.querySelectorAll('#connect a[href="https://www.facebook.com/tyme.today.you.mean.everything"],footer a[href="https://www.facebook.com/tyme.today.you.mean.everything"]').length===2&&document.querySelector('#support').textContent.includes('Financial contributions are not being collected through this website at this time.')));
  check('Live protected reader completion Facebook action retained',await page.locator('.reader-finish-actions a[href="https://www.facebook.com/tyme.today.you.mean.everything"]').count()===1);
  check('Live exact seven resource URLs',JSON.stringify(await page.locator('#resources .resource a').evaluateAll(els=>els.map(a=>a.getAttribute('href'))))===JSON.stringify(['https://findtreatment.gov/','https://support.smartrecovery.org/find-a-smart-meeting','https://988lifeline.org/','https://dignityandpowernow.org/programs','https://antirecidivism.org/our-programs/supportive-services/','https://rescuealifefoundation.org/jsrap-rental-assistance-program/','https://www.dor.ca.gov/Home/EmploymentServices']));
  check('Live general contact subject and service safeguards',await page.locator('#contact a').getAttribute('href')==='mailto:tymeprojectorg@gmail.com?subject=T.Y.M.E.%20inquiry'&&await page.locator('#contact .elegance-contact-notice').textContent()==='Please do not include private medical or recovery details in email. T.Y.M.E. does not currently offer housing, treatment, clinical or emergency services.');
  check('Live contact links use approved mailbox',mail.length===2&&['inquiry','review%20removal'].every(s=>mail.includes('mailto:tymeprojectorg@gmail.com?subject=T.Y.M.E.%20'+s)));
  check('Live hero reflection and Vision links retain book and group paths',await page.locator('#home .outreach-primary').getAttribute('href')==='#development' && await page.locator('#home .outreach-secondary').getAttribute('href')==='#vision' && await page.locator('#home .outreach-secondary').isVisible() && await page.locator('#home .volume').getAttribute('href')==='#editions' && await page.locator('#navLinks .groups-nav').getAttribute('href')==='/resources/recovery-group-discussion-questions/#group-edition');
  check('Live homepage edition jump reaches the same section as the cover',await page.locator('.choices .edition-jump[href="#editions"]').isVisible() && await page.locator('#editions #ed-title').count()===1);
  check('Live book edition CTA links directly to the purchase section',await page.locator('#reader-finish a[href="#editions"]').count()===1);
  check('Live opening copy',await page.locator('.inscription .awakening-tagline').textContent()==='Your past does not define your future.'&&await page.locator('#home .outreach-description').textContent()==='Daily reflections for sobriety and addiction recovery. Try the first seven days, each with a question to sit with and one thing to practice.');
  check('Live purchase labels retain accessible Amazon names',await page.locator('#editions .book-purchase-actions a').evaluateAll(els=>els.length===3&&els.every(a=>a.getAttribute('aria-label')===a.textContent.trim().replace(' ↗','')+' on Amazon (opens in a new tab)')));
  check('Live duplicate book section absent; legacy anchor retained',await page.locator('.mission-first-book').count()===0&&await page.locator('#book').count()===1);
  // A clean browser context tests opt-out without writing data to the user's browser.
  const privacy=await browser.newContext({viewport:{width:390,height:844}});
  await privacy.route(/google-analytics\.com|googletagmanager\.com/,r=>r.abort());
  await isolateRemote(privacy);
  const privatePage=await privacy.newPage();
  privatePage.on('dialog',d=>d.dismiss());
  await privatePage.goto(BASE+'#tyme-analytics-off',{waitUntil:'domcontentloaded'});
  const opt=await privatePage.evaluate(()=>({
    flag:window['ga-disable-G-Y46CQ8WRY5'],
    storage:localStorage.getItem('tyme_analytics_opt_out_v1')
  }));
  check('Live analytics browser opt-out',opt.flag===true&&opt.storage==='1',JSON.stringify(opt));
  await privacy.close();
  const guideURL=BASE+'resources/recovery-group-discussion-questions/';
  check('Live home omits the former outreach section',await page.locator('main .outreach-institutions').count()===0);
  await page.locator('.mast-groups:visible,.groups-nav:visible').click();
  await page.waitForURL(guideURL+'#group-edition');
  check('Live Groups tab reaches the workshop and both editions',await page.locator('#group-edition-title').evaluate(e=>{
    const r=e.getBoundingClientRect();
    return r.top>=document.querySelector('header').getBoundingClientRect().bottom-1&&r.bottom<innerHeight;
  })&&await page.locator('#group-edition a[download]').getAttribute('href')==='TYME_Facilitator_Workshop_2026-12-27.pdf'&&
    await page.locator('#personal-edition a[download]').getAttribute('href')==='TYME_Personal_Reflection_Workbook_2026-12-27.pdf');
  check('Live workshop title and format',
    await page.locator('#guide-title').textContent() === '30 Reflections for Recovery' &&
    await page.locator('ul.workshop-components > li').count() === 3 &&
    (await page.locator('ul.workshop-components').innerText()).includes('Personal Reading Guide') &&
    await page.locator('#personal-use').isVisible());
  const facilitators = page.locator('#facilitators');
  check('Live facilitator links, contact and notices',
    await facilitators.locator('a[href="/#development"]').count() === 1 &&
    await facilitators.locator('a[href$="#page=3"]').getAttribute('href') === 'TYME_Facilitator_Workshop_2026-12-27.pdf#page=3' &&
    await facilitators.locator('a[href^="mailto:"]').getAttribute('href') === 'mailto:tymeprojectorg@gmail.com?subject=T.Y.M.E.%20institutional%20inquiry' &&
    (await facilitators.innerText()).includes('Please avoid including private medical or recovery details in email.') &&
    (await page.locator('.edition-disclaimer').innerText()).includes('Both editions support personal and group reflection. They do not replace professional treatment.'));
  await page.goto(BASE+'#institutions');
  await page.waitForURL(guideURL+'#institutions');
  check('Live legacy group bookmark retains both edition choices',
    await page.locator('#group-edition a[download]').isVisible() &&
    await page.locator('#personal-edition a[download]').isVisible());
  const guideResponse=await page.goto(guideURL,{waitUntil:'load'});
  check('Workshop canonical and both edition preview links',
    guideResponse.ok() &&
    await page.locator('#group-edition .workshop-preview').getAttribute('href') === 'TYME_Facilitator_Workshop_2026-12-27.pdf' &&
    await page.locator('#personal-edition .workshop-preview').getAttribute('href') === 'TYME_Personal_Reflection_Workbook_2026-12-27.pdf' &&
    await page.locator('link[rel=canonical]').getAttribute('href') === guideURL);
  check('Live workshop search metadata',
    await page.title()==='Free Recovery Reflections & Worksheets | T.Y.M.E.' &&
    await page.locator('meta[name=description]').getAttribute('content')==='30 free recovery reflections, worksheets and guides. Choose the Personal Reflection Workbook or Facilitator Workshop. No registration or purchase.');
  check('Live workshop has 30 paired topic destinations and retained HTML quick start',
    await page.locator('.session-finder ol > li').evaluateAll(topics=>topics.length===30&&topics.every((topic,i)=>
      topic.querySelectorAll('.session-links a').length===2 &&
      topic.querySelector('.session-links a[data-edition="personal"]')?.getAttribute('href')==='TYME_Personal_Reflection_Workbook_2026-12-27.pdf#page='+(4+3*i) &&
      topic.querySelector('.session-links a[data-edition="group"]')?.getAttribute('href')==='TYME_Facilitator_Workshop_2026-12-27.pdf#page='+(5+3*i))) &&
    await page.locator('#facilitators #quick-start tbody tr').count()===5);
  check('Live sample removal leaves two visible editions and no response fields',
    await page.locator('#sample,#sample-session,#sample-reflection,#sample-facilitator,#sample-worksheet,a[href^="#sample"]').count()===0 &&
    await page.locator('.workshop-editions > .workshop-edition:visible').count()===2 &&
    await page.locator('form,input,textarea,select,[contenteditable]').count()===0 &&
    await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
  await page.goto(BASE+'#readerDay7');
  await page.reload({waitUntil:'load'});
  check('Live copied Day 7 opens full text and one edition invitation',await page.locator('#readerDay7 .body').isVisible()&&await page.locator('#reader-finish').isVisible()&&!await page.locator('.reading-return a[href="#editions"]').isVisible());
  check('No uncaught live-page JavaScript exceptions',errors.length===0,JSON.stringify(errors));
  for(const width of [390,1440]){
    await page.setViewportSize({width,height:900});
    await page.goto(BASE,{waitUntil:'domcontentloaded'});
    const results=await new AxeBuilder({page}).withTags(['wcag2a','wcag2aa','wcag21aa','wcag22aa']).analyze();
    const violations=results.violations.map(v=>({id:v.id,impact:v.impact,count:v.nodes.length}));
    report.axe.push({width,violations});
    check('Live Axe accessibility '+width+'px: no serious or critical violations',
      violations.every(v=>v.impact!=='serious'&&v.impact!=='critical'),JSON.stringify(violations));
  }
}catch(e){check('Post-release browser QA execution',false,String(e.stack||e).slice(0,700));}
finally{
 if(browser) await browser.close();
 report.summary={passed:report.checks.filter(x=>x.passed).length,failed:report.checks.filter(x=>!x.passed).length};
 report.failures=report.checks.filter(x=>!x.passed);
 await writeFile('qa-results/postrelease/report.json',JSON.stringify(report,null,2));
 console.log('PRODUCTION SMOKE SUMMARY '+JSON.stringify(report.summary));
 if(report.summary.failed)process.exitCode=1;
}
