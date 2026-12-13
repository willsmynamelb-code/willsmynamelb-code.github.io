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
const report = { scope:'Actual GitHub Pages domain, separate from repository and local lab', base:BASE, checks:[], visual:[], axe:[], failures:[] };
function check(name, passed, details='') {
  const obj={name,passed:!!passed,details};
  report.checks.push(obj);
  console.log((passed?'PASS ':'FAIL ')+name+(details?' :: '+details:''));
}
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const files = ['index.html','phase1-illuminated.css','illuminated-path-hero.svg','tyme-sober-companion-cover.webp','fonts/libre-baskerville-regular.woff2','fonts/inter-latin-variable.woff2','analytics-off.html'];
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
      if(response.ok() && sha(body)===sha(expected)){published=true;last='HTTP '+response.status()+', SHA-256 '+sha(body);break;}
      last='status '+response.status()+', expected sha '+sha(expected).slice(0,12)+', live sha '+sha(body).slice(0,12);
    }catch(e){last=String(e).slice(0,240);}
    if(i<11)await sleep(10000);
  }
  check('Public homepage matches merged repository HTML byte for byte',published,last);
  try {
    const alt=await context.request.get('https://www.tymetobegin.com/',{timeout:13000,headers:{'cache-control':'no-cache'}});
    check('WWW address resolves to current homepage',alt.ok() && sha(await alt.body())===sha(await readFile('index.html')), 'HTTP '+alt.status()+' final URL '+alt.url());
  }catch(e){check('WWW address resolves to current homepage',false,String(e).slice(0,240));}
  // Continue with diagnostics if bytes differ, but do not make success claims.
  for(const file of files.slice(1)){
    try{
      const r=await context.request.get(BASE+file,{timeout:13000});
      const actual=await r.body();
      const local=await readFile(file);
      check('Deployed asset matches source: '+file,r.ok() && sha(actual)===sha(local),
        'HTTP '+r.status()+' local '+sha(local).slice(0,12)+' live '+sha(actual).slice(0,12));
    }catch(e){check('Deployed asset matches source: '+file,false,String(e).slice(0,240));}
  }
  const page=await context.newPage();
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  for(const width of [320,390,768,1440]){
    await page.setViewportSize({width,height:900});
    const res=await page.goto(BASE,{waitUntil:'domcontentloaded',timeout:25000});
    await page.evaluate(()=>document.fonts.ready);
    for(const selector of ['.outreach-hero .hero-cover']){
      const image=page.locator(selector);
      await image.scrollIntoViewIfNeeded({timeout:5000});
      await image.evaluate(img=>img.decode().catch(()=>{}),undefined,{timeout:5000});
    }
    await page.evaluate(()=>window.scrollTo(0,0));
    const result=await page.evaluate(()=>({
      width:innerWidth,scroll:document.documentElement.scrollWidth,
      css:!![...document.styleSheets].find(s=>s.href?.includes('phase1-illuminated.css')),
      svg:[document.querySelector('#home'),document.querySelector('#home .mission-title')].some(el=>el&&getComputedStyle(el).backgroundImage.includes('illuminated-path-hero.svg')),
      cover:document.querySelector('.outreach-hero .hero-cover')?.naturalWidth>0&&document.querySelectorAll('img[src="tyme-sober-companion-cover.webp"]').length===1,
      missionOrder:['home','development','journey','institutions','vision-intro','vision'].every((id,i,ids)=>i===0||Boolean(document.getElementById(ids[i-1])?.compareDocumentPosition(document.getElementById(id)) & Node.DOCUMENT_POSITION_FOLLOWING)),
      days:document.querySelectorAll('[data-reader-day]').length,
      months:document.querySelectorAll('.month-pick').length
    }));
    report.visual.push(result);
    check('Live responsive '+width+'px',res.ok() && result.scroll<=width+1 && result.css && result.svg && result.cover && result.missionOrder && result.days===7 && result.months===12,JSON.stringify(result));
    if(width===390||width===1440)
      await page.screenshot({path:'qa-results/postrelease/live-'+width+'.png',fullPage:true,animations:'disabled'});
  }
  await page.setViewportSize({width:390,height:844});
  await page.goto(BASE,{waitUntil:'domcontentloaded'});
  await page.locator('#menuButton').click();
  check('Live mobile navigation',await page.locator('#menuButton').getAttribute('aria-expanded')==='true');
  await page.keyboard.press('Escape');
  check('Live mobile Escape closes menu',await page.locator('#menuButton').getAttribute('aria-expanded')==='false');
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
  await page.locator('.month-pick').last().click();
  check('Live December chapter navigation',await page.locator('#monthHeading').textContent()==='December');
  const formats=await page.locator('#journey .book-purchase-actions a').evaluateAll(els=>els.map(a=>a.href));
  check('Live three direct Amazon format destinations',JSON.stringify(formats)===JSON.stringify(['https://www.amazon.com/dp/B0HQY8BFKL','https://www.amazon.com/dp/B0HT9XLVWG','https://www.amazon.com/dp/B0HQV7DYGN']));
  const mail=await page.locator('a[href^="mailto:"]').evaluateAll(els=>els.map(a=>a.getAttribute('href')));
  check('Live approved founder destinations',await page.locator('#mission .elegance-founder-actions a').evaluateAll(els=>JSON.stringify(els.map(a=>a.getAttribute('href')))===JSON.stringify(['https://www.linkedin.com/in/william-meyers-tyme/','https://www.amazon.com/author/williammeyerstyme'])));
  check('Live consolidated community and contact with legacy anchors',await page.evaluate(()=>['mission','about','connect','share','share-title','support','resources','contact'].every(id=>document.getElementById(id)?.getBoundingClientRect().height>0)&&!document.querySelector('.living-vision-invitation')&&document.querySelectorAll('#contact a').length===1&&document.querySelectorAll('#connect a[href="https://www.facebook.com/tyme.today.you.mean.everything"],footer a[href="https://www.facebook.com/tyme.today.you.mean.everything"]').length===2&&document.querySelector('#support').textContent.includes('Financial contributions are not being collected through this website at this time.')));
  check('Live protected reader completion Facebook action retained',await page.locator('.reader-finish-actions a[href="https://www.facebook.com/tyme.today.you.mean.everything"]').count()===1);
  check('Live exact seven resource URLs',JSON.stringify(await page.locator('#resources .resource a').evaluateAll(els=>els.map(a=>a.getAttribute('href'))))===JSON.stringify(['https://findtreatment.gov/','https://support.smartrecovery.org/find-a-smart-meeting','https://988lifeline.org/','https://dignityandpowernow.org/programs','https://antirecidivism.org/our-programs/supportive-services/','https://rescuealifefoundation.org/jsrap-rental-assistance-program/','https://www.dor.ca.gov/Home/EmploymentServices']));
  check('Live general contact subject and service safeguards',await page.locator('#contact a').getAttribute('href')==='mailto:tymeprojectorg@gmail.com?subject=T.Y.M.E.%20inquiry'&&await page.locator('#contact .elegance-contact-notice').textContent()==='Please do not include private medical or recovery details in email. T.Y.M.E. does not currently offer housing, treatment, clinical or emergency services.');
  check('Live contact links use approved mailbox',mail.length===2&&mail.every(x=>x.split('?')[0]==='mailto:tymeprojectorg@gmail.com'));
  check('Live hero free sample, full book and institutional anchors',await page.locator('#home .outreach-primary').getAttribute('href')==='#development' && await page.locator('#home .outreach-secondary').getAttribute('href')==='#journey' && await page.locator('#home .outreach-institution-link').getAttribute('href')==='#institutions');
  check('Live institutional contact and privacy notice',await page.locator('#institutions a[href^="mailto:"]').getAttribute('href')==='mailto:tymeprojectorg@gmail.com?subject=T.Y.M.E.%20institutional%20inquiry' && (await page.locator('#institutions').textContent()).includes('Please avoid including private medical or recovery details in email.'));
  check('Live approved editorial introduction and institutional headline',await page.locator('#book .editorial-book-intro').textContent()==='Explore twelve chapter themes, each inspired by a Step of recovery.'&&await page.locator('#institutions-title').textContent()==='Reflection for yourself. Connection with others.');
  check('Live institutional approved copy and unchanged disclaimers',await page.locator('#institutions .editorial-institution-intro').textContent()==='Whether you are navigating your own recovery, pursuing personal growth or supporting others through a recovery program, T.Y.M.E. offers a meaningful resource for daily reflection and conversation.'&&JSON.stringify(await page.locator('#institutions .outreach-disclaimer').allTextContents())===JSON.stringify(['Designed to complement existing recovery support, not replace professional treatment.','Please avoid including private medical or recovery details in email.']));
  check('Live approved Golden Awakening hero and inclusive audience wording',await page.locator('#home .awakening-tagline').textContent()==='Your past does not define your future.'&&await page.locator('#home .outreach-description').textContent()==='Daily reflections for recovery, personal growth and the challenges of everyday life. Wherever you are in your journey, meaningful change can begin today.'&&await page.locator('#home .outreach-institution-link').textContent()==='For Individuals, Groups & Organizations'&&await page.locator('#institutions .eyebrow').textContent()==='For Individuals, Groups & Organizations');
  check('Live individual-first audience actions and institutional contact preserved',await page.locator('#institutions .outreach-primary').getAttribute('href')==='#development'&&await page.locator('#institutions .outreach-secondary').getAttribute('href')==='mailto:tymeprojectorg@gmail.com?subject=T.Y.M.E.%20institutional%20inquiry'&&await page.locator('#institutions .outreach-secondary').textContent()==='Contact Us About Group & Institutional Use');
  check('Live purchase labels retain accessible Amazon names',await page.locator('#journey .book-purchase-actions a').evaluateAll(els=>els.length===3&&els.every(a=>a.getAttribute('aria-label')===a.textContent.trim().replace(' ↗','')+' on Amazon (opens in a new tab)')));
  check('Live duplicate book section absent; legacy anchor retained',await page.locator('.mission-first-book').count()===0&&await page.locator('#book').count()===1);
  // A clean browser context tests opt-out without writing data to the user's browser.
  const privacy=await browser.newContext({viewport:{width:390,height:844}});
  await privacy.route(/google-analytics\.com|googletagmanager\.com/,r=>r.abort());
  const privatePage=await privacy.newPage();
  privatePage.on('dialog',d=>d.dismiss());
  await privatePage.goto(BASE+'#tyme-analytics-off',{waitUntil:'domcontentloaded'});
  const opt=await privatePage.evaluate(()=>({
    flag:window['ga-disable-G-Y46CQ8WRY5'],
    storage:localStorage.getItem('tyme_analytics_opt_out_v1')
  }));
  check('Live analytics browser opt-out',opt.flag===true&&opt.storage==='1',JSON.stringify(opt));
  await privacy.close();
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
