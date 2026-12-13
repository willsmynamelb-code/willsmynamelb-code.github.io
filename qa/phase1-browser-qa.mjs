// Branch-only, browser-based QA. Never contacts real analytics or makes a deployment.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile, readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright';
import AxeBuilder from '@axe-core/playwright';

const BASE = 'http://127.0.0.1:8765/';
const widths = [320, 360, 390, 768, 1024, 1440];
const REVIEW_API = 'https://tyme-reader-reviews.willsmynamelb.workers.dev/reviews';
const REVIEW_KEY = '0x4AAAAAAGmiqx9GwFx9rkhl';
const EMPTY_REVIEWS = JSON.stringify({total:0,average:null,page:1,pageSize:2,pages:1,reviews:[]});
// The real configured branch is tested using an intercepted, empty listing only.
const mockReviewListing = route => route.request().method()==='GET'
  ? route.fulfill({status:200,contentType:'application/json',headers:{'access-control-allow-origin':'*'},body:EMPTY_REVIEWS})
  : route.abort();
// Approved institutional outreach Figma 216:801 / 216:1174: check book-first order, reflow,
// cover loading, free-sample visibility and institutional contact without weakening reader tests.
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
const report = { baseline:'Golden Awakening (236:962 / 236:1031); preserved Editorial Journey, Vision and reader/portal', branch: process.env.GITHUB_REF_NAME || 'local', checks: [], viewports: [], axe: [], pageErrors: [], consoleErrors: [], notes: [] };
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
  for(const width of widths) {
    await page.setViewportSize({width,height:900});
    await page.goto(BASE,{waitUntil:'domcontentloaded'});
    await page.evaluate(() => document.fonts.ready);
    // The single authentic cover is in the hero; ensure it decodes.
    await page.locator('.outreach-hero .hero-cover').scrollIntoViewIfNeeded();
    await page.locator('.outreach-hero .hero-cover').evaluate(img=>img.decode().catch(()=>{}));
    await page.evaluate(()=>window.scrollTo(0,0));
    const metrics=await page.evaluate(()=>{
      const hero=document.querySelector('.hero');
      const btns=[...document.querySelectorAll('.outreach-hero .home-actions a, .outreach-institution-link, .outreach-org-actions a, .elegance-founder-actions a, .elegance-community-actions a, #resources .resource a, .elegance-contact-action a, .book-purchase-actions a, .reader-day-btn, .month-pick, #menuButton')]
        .filter(el=>el.getBoundingClientRect().width>0&&el.getBoundingClientRect().height>0)
        .map(el=>({name:el.getAttribute('aria-label')||el.textContent.trim().slice(0,25),w:Math.round(el.getBoundingClientRect().width),h:Math.round(el.getBoundingClientRect().height)}));
      return {
        width:innerWidth,scrollWidth:document.documentElement.scrollWidth,
        bodyWidth:document.body.scrollWidth,
        heroHeight:Math.round(hero.getBoundingClientRect().height),
        navHeight:Math.round(document.querySelector('.nav-wrap').getBoundingClientRect().height),
        heroCopy:(()=>{const r=document.querySelector('.hero-copy').getBoundingClientRect();return {x:Math.round(r.x),y:Math.round(r.y),w:Math.round(r.width)};})(),
        bookCover:(()=>{const r=document.querySelector('.outreach-hero .hero-cover').getBoundingClientRect();return {x:Math.round(r.x),y:Math.round(r.y),w:Math.round(r.width),h:Math.round(r.height)};})(),
        coverCount:document.querySelectorAll('img[src="tyme-sober-companion-cover.webp"]').length,
        missionOrder:['home','development','journey','institutions','vision-intro','vision'].every((id,i,ids)=>i===0||Boolean(document.getElementById(ids[i-1])?.compareDocumentPosition(document.getElementById(id)) & Node.DOCUMENT_POSITION_FOLLOWING)),
        headings:[...document.querySelectorAll('h1')].map(x=>x.textContent.trim()),
        coverLoaded:document.querySelector('.outreach-hero .hero-cover')?.naturalWidth>0,
        svgLoaded:[hero,hero.querySelector('.mission-title')].some(el=>el&&getComputedStyle(el).backgroundImage.includes('illuminated-path-hero.svg')),
        fontLibre:document.fonts.check('400 20px "Libre Baskerville"'),
        fontInter:document.fonts.check('400 20px "Inter"'),
        actionableMinSize:btns.reduce((min,x)=>Math.min(min,x.w,x.h),Infinity),
        smallControls:btns.filter(x=>x.w<44||x.h<44),
        navMenuVisible:getComputedStyle(document.querySelector('#menuButton')).display!=='none'
      };
    });
    report.viewports.push(metrics);
    console.log('VIEWPORT METRICS '+JSON.stringify(metrics));
    checks(width+'px horizontal reflow',metrics.scrollWidth<=width+1,'scrollWidth '+metrics.scrollWidth);
    checks(width+'px book-first institutional section order',metrics.missionOrder);
    const visionMetrics=await page.evaluate(()=>{
      const hero=document.querySelector('#home'), vision=document.querySelector('#vision'), invitation=document.querySelector('#connect'), book=document.querySelector('#book');
      const passage=vision.querySelector('.vision-copy'), heading=vision.querySelector('#vision-title'), closing=vision.querySelector('.vision-statement');
      const rect=e=>e.getBoundingClientRect();
      return {heroHeight:rect(hero).height,visionTop:rect(vision).top,visionColor:getComputedStyle(vision).backgroundColor,bodyColor:getComputedStyle(passage.querySelector('p')).color,headingColor:getComputedStyle(heading).color,
        heroActions:hero.querySelectorAll('.home-actions a').length,invitationActions:[...invitation.querySelectorAll('.elegance-community-actions a')].map(a=>a.textContent.trim()),reviewActions:[...invitation.querySelectorAll('#reader-voice [data-discovery-actions] a[data-discovery-event]')].map(a=>a.textContent.trim()),bookActions:document.querySelectorAll('#journey .book-purchase-actions a').length,
        order:!!(vision.compareDocumentPosition(invitation)&Node.DOCUMENT_POSITION_FOLLOWING)&&!!(book.compareDocumentPosition(document.querySelector('#institutions'))&Node.DOCUMENT_POSITION_FOLLOWING)&&!!(document.querySelector('#institutions').compareDocumentPosition(vision)&Node.DOCUMENT_POSITION_FOLLOWING)&&!!(document.querySelector('#development').compareDocumentPosition(book)&Node.DOCUMENT_POSITION_FOLLOWING),
        passageWidth:rect(passage).width,closingContained:rect(closing).bottom<=rect(vision).bottom,
        bodyFits:passage.scrollWidth<=passage.clientWidth+1,headerBottom:document.querySelector('.nav-wrap').getBoundingClientRect().bottom};
    });
    checks(width+'px dark Vision palette',visionMetrics.visionColor==='rgb(9, 45, 50)'&&visionMetrics.bodyColor==='rgb(247, 242, 228)'&&visionMetrics.headingColor==='rgb(233, 196, 138)',JSON.stringify(visionMetrics));
    checks(width+'px reader and book precede institutional section and preserved Vision and consolidated community actions',visionMetrics.order&&visionMetrics.heroActions===2&&visionMetrics.invitationActions.length===2&&visionMetrics.invitationActions[0].includes('Follow T.Y.M.E. on Facebook')&&visionMetrics.invitationActions[1].includes('Contact T.Y.M.E.')&&visionMetrics.reviewActions.length===1&&visionMetrics.reviewActions[0].includes('Leave an Amazon Review')&&visionMetrics.bookActions===3);
    checks(width+'px complete Vision fits without clipping',visionMetrics.bodyFits&&visionMetrics.closingContained&&visionMetrics.passageWidth<=658.5);
    const outreach=await page.evaluate(()=>{
      const c=document.querySelector('#home .hero-cover'), a=document.querySelector('#home .outreach-primary'), h=document.querySelector('#home h1'), org=document.querySelector('#home .outreach-institution-link');
      const r=e=>e.getBoundingClientRect();
      return {coverTop:r(c).top,coverBottom:r(c).bottom,ctaTop:r(a).top,ctaBottom:r(a).bottom,ctaText:a.textContent.trim(),ctaHref:a.getAttribute('href'),title:h.textContent.trim(),institutionHref:org.getAttribute('href'),heroBottom:r(document.querySelector('#home')).bottom,viewport:innerHeight,headerBottom:r(document.querySelector('.nav-wrap')).bottom};
    });
    checks(width+'px book cover and free-reading CTA are in the opening',outreach.coverTop>=outreach.headerBottom-1&&outreach.coverBottom<=outreach.heroBottom&&outreach.ctaTop>=outreach.headerBottom-1&&outreach.ctaBottom<=outreach.viewport&&outreach.ctaText==='Read 7 Free Daily Reflections'&&outreach.ctaHref==='#development'&&outreach.title==='A Sober Companion'&&outreach.institutionHref==='#institutions',JSON.stringify(outreach));
    checks(width+'px original SVG background',metrics.svgLoaded);
    checks(width+'px single authentic cover loaded',metrics.coverLoaded&&metrics.coverCount===1);
    checks(width+'px primary controls min 44px',metrics.smallControls.length===0,JSON.stringify(metrics.smallControls));
    const awakening=await page.evaluate(()=>{
      const h=document.querySelector('#home'),org=document.querySelector('#institutions'),gold=h.querySelector('.awakening-title-accent'),cover=h.querySelector('.hero-cover'),title=h.querySelector('.outreach-title');
      const rect=e=>e.getBoundingClientRect(),c=rect(cover),t=rect(title);
      const fits=e=>e.clientWidth>0&&e.scrollWidth<=e.clientWidth+3;
      const primary=org.querySelector('.outreach-primary'),secondary=org.querySelector('.outreach-secondary');
      return {tagline:h.querySelector('.awakening-tagline').textContent.trim(),description:h.querySelector('.outreach-description').textContent.trim(),audience:h.querySelector('.outreach-institution-link').textContent.trim(),orgAudience:org.querySelector('.eyebrow').textContent.trim(),gold:getComputedStyle(gold).color,overlay:getComputedStyle(h,'::before').backgroundImage,coverShadow:getComputedStyle(cover).boxShadow,
        fit:fits(title)&&fits(h.querySelector('h1'))&&fits(h.querySelector('.awakening-introduction')),overlap:c.left<t.right&&c.right>t.left&&c.top<t.bottom&&c.bottom>t.top,primary:primary.getAttribute('href'),secondary:secondary.getAttribute('href'),secondaryLabel:secondary.textContent.trim()};
    });
    checks(width+'px Golden Awakening inclusive hero wording',awakening.tagline==='Your past does not define your future.'&&awakening.description==='Daily reflections for recovery, personal growth and the challenges of everyday life. Wherever you are in your journey, meaningful change can begin today.'&&awakening.audience==='For Individuals, Groups & Organizations'&&awakening.orgAudience===awakening.audience,JSON.stringify(awakening));
    checks(width+'px Golden Awakening gold typography, illumination and fit',awakening.gold==='rgb(233, 196, 138)'&&awakening.overlay.includes('radial-gradient')&&awakening.coverShadow!=='none'&&awakening.fit&&!awakening.overlap,JSON.stringify(awakening));
    checks(width+'px individual-first audience actions and group contact',awakening.primary==='#development'&&awakening.secondary==='mailto:tymeprojectorg@gmail.com?subject=T.Y.M.E.%20institutional%20inquiry'&&awakening.secondaryLabel==='Contact Us About Group & Institutional Use');
    const editorial=await page.evaluate(()=>{
      const panel=document.querySelector('#journey .journey-browser'),grid=document.querySelector('#monthGrid'),buy=document.querySelector('#journey .book-purchase-row'),intro=document.querySelector('#book .editorial-book-intro'),org=document.querySelector('#institutions');
      const rect=e=>e.getBoundingClientRect(),p=rect(panel),b=rect(buy),h=rect(document.querySelector('#book'));
      const selected=grid.querySelector('[aria-pressed="true"]');
      const controls=[...grid.querySelectorAll('button'),...panel.querySelectorAll('.month-nav'),...buy.querySelectorAll('a:not(#reader-review-shortcut[hidden])'),...org.querySelectorAll('a')];
      // Configured reviews expose discovery even with an empty listing.
      const shortcut=document.getElementById('reader-review-shortcut');
      const shortcutsEnabled=[...document.querySelectorAll('[data-review-entry]')].length===3&&[...document.querySelectorAll('[data-review-entry]')].every(a=>!a.hidden&&a.getAttribute('href')==='#reader-voice');
      const sr=rect(shortcut);
      const shortcutTarget=shortcut.getAttribute('href')==='#reader-voice'&&sr.width>=44&&sr.height>=44&&sr.left>=-1&&sr.right<=innerWidth+1;
      // Concept B inserts one release-gated retail section at this exact point.
      // The actual branch retains Amazon first, then the two founder-confirmed retailers.
      const retail=document.getElementById('retail-discovery'),r=rect(retail);
      const formatsBeforeMonths = buy.previousElementSibling?.id === 'book'
        && buy.nextElementSibling === retail && retail.nextElementSibling === panel
        && !retail.hidden && r.height > 0 && retail.querySelectorAll('a[href]').length===2
        && h.bottom <= b.top && b.bottom <= r.top && r.bottom <= p.top;
      return {formatsBeforeMonths,shortcutsEnabled,shortcutTarget, columns:getComputedStyle(grid).gridTemplateColumns.split(' ').length,purchaseColumns:getComputedStyle(buy.querySelector('.book-purchase-actions')).gridTemplateColumns.split(' ').length,aligned:Math.abs(p.left-b.left)<=1&&Math.abs(p.right-b.right)<=1&&Math.abs(h.left-p.left)<=1,monthCount:grid.querySelectorAll('button').length,selectedColor:getComputedStyle(selected).backgroundColor,panelColor:getComputedStyle(panel).backgroundColor,orgColor:getComputedStyle(org).backgroundColor,small:controls.filter(e=>rect(e).width<44||rect(e).height<44).map(e=>e.textContent.trim()),intro:intro?.textContent.trim(),orgTitle:org.querySelector('h2').textContent.trim()};
    });
    checks(width+'px book formats follow the introduction and precede the chapter browser in reading and visual order',editorial.formatsBeforeMonths);
    checks(width+'px editorial responsive grid and purchase alignment',editorial.columns===(width<768?3:width<1024?4:6)&&editorial.purchaseColumns===(width<768?1:3)&&editorial.aligned,JSON.stringify(editorial));
    checks(width+'px editorial colors and touch targets',editorial.monthCount===12&&editorial.selectedColor==='rgb(233, 196, 138)'&&editorial.panelColor==='rgb(18, 60, 62)'&&editorial.orgColor==='rgb(242, 235, 220)'&&editorial.small.length===0,JSON.stringify(editorial));
    checks(width+'px configured review shortcuts are enabled and book shortcut has a 44px in-viewport target',editorial.shortcutsEnabled&&editorial.shortcutTarget,JSON.stringify({enabled:editorial.shortcutsEnabled,target:editorial.shortcutTarget}));
    checks(width+'px approved concise editorial copy',editorial.intro==='Explore twelve chapter themes, each inspired by a Step of recovery.'&&editorial.orgTitle==='Reflection for yourself. Connection with others.');
    const elegance=await page.evaluate(()=>{
      const f=document.querySelector('#mission .elegance-founder-grid'),resources=[...document.querySelectorAll('#resources .resource')],contact=document.querySelector('#contact'),community=document.querySelector('#connect');
      const columns=e=>getComputedStyle(e).gridTemplateColumns.split(' ').length;
      const actions=[...document.querySelectorAll('#mission a,#connect .elegance-community-actions a,#reader-voice [data-discovery-actions] a,#resources .resource a,#contact a')];
      return {founderColumns:columns(f),resourceColumns:resources.map(columns),bodySizes:resources.map(r=>parseFloat(getComputedStyle(r.querySelector('p')).fontSize)),touch:actions.map(e=>({label:e.textContent.trim(),w:e.getBoundingClientRect().width,h:e.getBoundingClientRect().height})),count:resources.length,facebook:[...document.querySelectorAll('#connect a[href="https://www.facebook.com/tyme.today.you.mean.everything"],footer a[href="https://www.facebook.com/tyme.today.you.mean.everything"]')].length,contactActions:contact.querySelectorAll('a').length,oldStrip:!!document.querySelector('.living-vision-invitation'),anchors:['mission','about','connect','share','share-title','support','resources','contact'].every(id=>document.getElementById(id)?.getBoundingClientRect().height>0),notice:community.textContent.includes('Financial contributions are not being collected through this website at this time.'),founderLinks:[...f.querySelectorAll('a')].map(a=>a.getAttribute('href'))};
    });
    checks(width+'px Elegance responsive founder and resource reading order',elegance.founderColumns===(width<1024?1:2)&&elegance.resourceColumns.every(n=>n===(width<1024?1:2))&&elegance.count===7&&elegance.bodySizes.every(n=>n>=16),JSON.stringify(elegance));
    checks(width+'px Elegance lower-page control targets',elegance.touch.every(t=>t.w>=44&&t.h>=44),JSON.stringify(elegance.touch));
    checks(width+'px Elegance consolidated actions, legacy anchors and notices',elegance.facebook===2&&elegance.contactActions===1&&!elegance.oldStrip&&elegance.anchors&&elegance.notice&&JSON.stringify(elegance.founderLinks)===JSON.stringify(['https://www.linkedin.com/in/william-meyers-tyme/','https://www.amazon.com/author/williammeyerstyme']),JSON.stringify(elegance));
    // Compare the unchanged baseline crop against the candidate using the real site assets.
    if([320,360,390,768,1440].includes(width)){
      const hero=page.locator('#home');
      const geometry=()=>hero.evaluate(el=>({height:el.getBoundingClientRect().height,boxes:[...el.querySelectorAll('.outreach-eyebrow,.outreach-title,.hero-cover,.awakening-introduction,.outreach-formats,.outreach-primary,.outreach-secondary,.outreach-note,.outreach-quick-links')].map(n=>{const r=n.getBoundingClientRect();return [r.x,r.y,r.width,r.height]})}));
      const props=()=>hero.evaluate(el=>({size:getComputedStyle(el).backgroundSize,position:getComputedStyle(el).backgroundPosition,overlay:getComputedStyle(el,'::before').backgroundImage}));
      const candidateProps=await props(),candidateGeometry=await geometry();
      const proposed=await hero.screenshot({path:'qa-results/mobile-hero-proposed-'+width+'.png',animations:'disabled',style:'.nav-wrap,.skip-link{visibility:hidden!important}'});
      const beforeStyle=await page.addStyleTag({content:"@media(max-width:740px){#home.outreach-hero{background-size:auto 1254px;background-position:-1330px -260px;}#home.outreach-hero::before{background:linear-gradient(180deg,rgba(9,45,50,.48) 0%,rgba(9,45,50,.78) 30%,rgba(9,45,50,.94) 55%,rgba(9,45,50,.98) 100%),radial-gradient(ellipse 58% 36% at 18% 12%,rgba(233,196,138,.35),transparent),linear-gradient(180deg,rgba(49,122,101,.20),rgba(233,196,138,.10));}#home .outreach-title{position:static;isolation:auto}#home .outreach-title::before{display:none}}"});
      const baselineProps=await props(),baselineGeometry=await geometry();
      const before=await hero.screenshot({path:'qa-results/mobile-hero-current-'+width+'.png',animations:'disabled',style:'.nav-wrap,.skip-link{visibility:hidden!important}'});
      await beforeStyle.evaluate(el=>el.remove());
      checks(width+'px hero content geometry unchanged',JSON.stringify(candidateGeometry)===JSON.stringify(baselineGeometry));
      checks(width+'px artwork crop isolated to mobile',width<=740?candidateProps.size!==baselineProps.size&&candidateProps.position!==baselineProps.position&&candidateProps.overlay!==baselineProps.overlay&&!proposed.equals(before):JSON.stringify(candidateProps)===JSON.stringify(baselineProps)&&proposed.equals(before),JSON.stringify({candidate:candidateProps,baseline:baselineProps}));
      if(width<=740){
        // Conservative sampled contrast over the actual rendered background, not a guessed flat color.
        const samples=await hero.evaluate(el=>{
          const h=el.getBoundingClientRect();
          return [...el.querySelectorAll('.outreach-eyebrow,h1,.awakening-title-accent,.outreach-author,.outreach-formats,.awakening-tagline,.outreach-description,.outreach-note,.outreach-quick-links a,.outreach-secondary')].filter(n=>n.getClientRects().length).flatMap(n=>{
            const cs=getComputedStyle(n),size=parseFloat(cs.fontSize),bold=parseInt(cs.fontWeight,10)>=700,threshold=size>=24||(bold&&size>=18.67)?3:4.5;
            return [...n.childNodes].filter(t=>t.nodeType===3&&t.textContent.trim()).flatMap(t=>{const range=document.createRange();range.selectNodeContents(t);return [...range.getClientRects()].map(r=>({name:n.className||n.tagName,color:cs.color,threshold,x:r.left-h.left,y:r.top-h.top,w:r.width,h:r.height}))});
          });
        });
        const backdrop=await hero.screenshot({animations:'disabled',style:'#home .hero-copy *{color:transparent!important;text-shadow:none!important;text-decoration-color:transparent!important} .nav-wrap,.skip-link{visibility:hidden!important}'});
        const contrast=await page.evaluate(async({png,samples})=>{
          const img=new Image();img.src='data:image/png;base64,'+png;await img.decode();const cv=document.createElement('canvas');cv.width=img.width;cv.height=img.height;const ctx=cv.getContext('2d');ctx.drawImage(img,0,0);const data=ctx.getImageData(0,0,cv.width,cv.height).data;
          const lum=rgb=>rgb.map(v=>{const s=v/255;return s<=.04045?s/12.92:((s+.055)/1.055)**2.4}).reduce((a,v,i)=>a+v*[.2126,.7152,.0722][i],0);
          return samples.map(s=>{const fg=lum(s.color.match(/[\d.]+/g).slice(0,3).map(Number));let min=Infinity;for(let y=Math.max(0,Math.ceil(s.y+1));y<Math.min(cv.height,Math.floor(s.y+s.h-1));y+=2)for(let x=Math.max(0,Math.ceil(s.x+1));x<Math.min(cv.width,Math.floor(s.x+s.w-1));x+=2){const i=(y*cv.width+x)*4,bg=lum([data[i],data[i+1],data[i+2]]);min=Math.min(min,(Math.max(fg,bg)+.05)/(Math.min(fg,bg)+.05))}return {name:s.name,minimum:Number(min.toFixed(2)),threshold:s.threshold,pass:min>=s.threshold}});
        },{png:backdrop.toString('base64'),samples});
        checks(width+'px mobile hero sampled text/background contrast',contrast.length>0&&contrast.every(s=>s.pass),JSON.stringify(contrast));
      }
    }
    if(width===390 || width===1440) {
      for(const id of ['mission','connect','resources','contact']) await page.locator('#'+id).screenshot({path:'qa-results/elegance-'+id+'-'+width+'.png',animations:'disabled'});
      await page.locator('footer').screenshot({path:'qa-results/elegance-footer-'+width+'.png',animations:'disabled'});
      await page.locator('#home').screenshot({path:'qa-results/golden-awakening-hero-'+width+'.png',animations:'disabled'});
      await page.locator('#institutions').screenshot({path:'qa-results/golden-awakening-audience-'+width+'.png',animations:'disabled'});
      await page.locator('.month-pick[data-month="2"]').click();
      await page.locator('#journey').screenshot({path:'qa-results/editorial-journey-'+width+'.png',animations:'disabled'});
      await page.locator('#institutions').screenshot({path:'qa-results/editorial-institutions-'+width+'.png',animations:'disabled'});
      await page.locator('.month-pick[data-month="0"]').click();
      await page.evaluate(()=>window.scrollTo(0,0));
      await page.screenshot({path:'qa-results/homepage-'+width+'.png',fullPage:true,animations:'disabled'});
    } else {
      await page.screenshot({path:'qa-results/opening-'+width+'.png',animations:'disabled'});
    }
  }
  checks('Approved literary display font available',report.viewports.every(x=>x.fontLibre));
  checks('Approved body font available',report.viewports.every(x=>x.fontInter));
  checks('Browser console has no uncaught JavaScript exceptions',report.pageErrors.length===0,JSON.stringify(report.pageErrors));

  await page.setViewportSize({width:390,height:844});
  await page.goto(BASE,{waitUntil:'domcontentloaded'});
  // Verify the existing navigation link and the newly restored hero free-sample shortcut.
  for(const width of [320,390,1440]) {
    await page.setViewportSize({width,height:900});
    await page.goto(BASE,{waitUntil:'domcontentloaded'});
    if(await page.locator('#menuButton').isVisible()) await page.locator('#menuButton').click();
    const jump=page.locator('#navLinks a[href="#development"]');
    checks(width+'px visible reader shortcut',await jump.count()===1 && await jump.isVisible());
    if(width===390){await jump.focus();await page.keyboard.press('Enter');}else{await jump.click();}
    const result=await page.evaluate(()=>{
      const el=document.getElementById('development');
      const heading=document.getElementById('reader-title');
      const root=document.scrollingElement;
      const top=el.getBoundingClientRect().top;
      const headerBottom=document.querySelector('.nav-wrap').getBoundingClientRect().bottom;
      // Native fragment scrolling adds root scroll-padding and target scroll-margin.
      // Derive the expected landing position from the current CSS, accounting for
      // the maximum document scroll, instead of using a former Vision CTA offset.
      const padding=parseFloat(getComputedStyle(root).scrollPaddingTop)||0;
      const margin=parseFloat(getComputedStyle(el).scrollMarginTop)||0;
      const targetY=top+root.scrollTop;
      const expectedScroll=Math.min(Math.max(0,targetY-padding-margin),Math.max(0,root.scrollHeight-root.clientHeight));
      const rect=heading.getBoundingClientRect();
      const hit=document.elementFromPoint(rect.left+rect.width/2,rect.top+rect.height/2);
      return {hash:location.hash,top,expectedTop:targetY-expectedScroll,padding,margin,headerBottom,
        headingTop:rect.top,headingBottom:rect.bottom,viewport:innerHeight,
        headingVisible:rect.width>0&&rect.height>0&&heading.contains(hit)};
    });
    checks(width+'px reader shortcut reaches CSS-defined target with unobstructed heading',
      result.hash==='#development' && Math.abs(result.top-result.expectedTop)<=3 &&
      result.top>=result.headerBottom-1 && result.headingTop>=result.headerBottom-1 &&
      result.headingBottom<=result.viewport && result.headingVisible,JSON.stringify(result));
  }
  await page.setViewportSize({width:390,height:844});
  await page.goto(BASE,{waitUntil:'domcontentloaded'});
  await page.locator('#home .outreach-primary').click();
  checks('Hero free-sample CTA navigates to reader',await page.evaluate(()=>location.hash==='#development'));
  for (const viewport of [{width:1440,height:900}, {width:390,height:844}]) {
    await page.setViewportSize(viewport);
    await page.goto(BASE,{waitUntil:'domcontentloaded'});
    await page.evaluate(() => document.fonts.ready);
    await page.locator('#home .outreach-secondary').click();
    const formatsInView = await page.locator('#journey .book-purchase-actions a').evaluateAll(links => {
      const headerBottom = document.querySelector('.nav-wrap').getBoundingClientRect().bottom;
      return location.hash === '#journey' && links.length === 3 && links.every(link => {
        const rect = link.getBoundingClientRect();
        return rect.height > 0 && rect.top >= headerBottom && rect.bottom <= innerHeight;
      });
    });
    checks(viewport.width+'px full-book shortcut lands with all three formats visible',formatsInView);
  }
  await page.goto(BASE,{waitUntil:'domcontentloaded'});
  await page.locator('#home .outreach-institution-link').click();
  checks('Hero institutional link navigates to program section',await page.evaluate(()=>location.hash==='#institutions'));
  await page.locator('#institutions a[href="#development"]').click();
  checks('Institutional sample link navigates to reader',await page.evaluate(()=>location.hash==='#development'));
  await page.goto(BASE,{waitUntil:'domcontentloaded'});
  await verify('Mobile menu begins collapsed',async()=>await page.locator('#menuButton').getAttribute('aria-expanded')==='false');
  await page.locator('#menuButton').click();
  await verify('Mobile menu opens and exposes links',async()=>await page.locator('#menuButton').getAttribute('aria-expanded')==='true' && await page.locator('#navLinks a[href="#resources"]').isVisible());
  await page.keyboard.press('Escape');
  await verify('Escape closes menu and restores focus',async()=>await page.locator('#menuButton').getAttribute('aria-expanded')==='false' && await page.locator('#menuButton').evaluate(el=>document.activeElement===el));
  await verify('Reader has exactly seven original day regions',async()=>await page.locator('[data-reader-day]').count()===7);
  await verify('Reader has exactly seven selectable day buttons',async()=>await page.locator('[data-reader-select]').count()===7);
  await verify('Reflection buttons include visible Jan X text in accessible name',async()=>await page.locator('.reader-day-btn').evaluateAll(btns=>btns.every(el=>el.getAttribute('aria-label')?.includes(el.textContent.trim()))));
  await verify('Day 1 initial state and disabled Previous',async()=>await page.locator('#reader-page').textContent()==='1 / 7' && await page.locator('#reader-prev').isDisabled());
  for(let day=1;day<=7;day++) {
    await page.locator('[data-reader-select="'+day+'"]').click();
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
  await page.locator('#reader-prev').click();
  await verify('Previous day navigation',async()=>await page.locator('#reader-page').textContent()==='6 / 7');
  await page.locator('[data-reader-select="3"]').focus();
  await page.keyboard.press('ArrowRight');
  await verify('Keyboard ArrowRight selects next reflection',async()=>await page.locator('#reader-page').textContent()==='4 / 7');
  await page.keyboard.press('Home');
  await verify('Keyboard Home selects Jan 1',async()=>await page.locator('#reader-page').textContent()==='1 / 7');

  await verify('Twelve original month controls retained',async()=>await page.locator('.month-pick').count()===12);
  const months=['January','February','March','April','May','June','July','August','September','October','November','December'];
  for(let i=0;i<12;i++) {
    await page.locator('.month-pick').nth(i).click();
    await verify(months[i]+' selection updates correct month panel',async()=>{
      return await page.locator('#monthHeading').textContent()===months[i]
        && await page.locator('.month-pick').nth(i).getAttribute('aria-pressed')==='true';
    });
  }
  await page.locator('#monthNext').click();
  await verify('December Next wraps to January',async()=>await page.locator('#monthHeading').textContent()==='January');
  await page.locator('#monthPrev').click();
  await verify('January Previous wraps to December',async()=>await page.locator('#monthHeading').textContent()==='December');
  await page.locator('.month-pick').nth(5).focus();
  await page.keyboard.press('Home');
  await verify('Keyboard Home returns to January month',async()=>await page.locator('#monthHeading').textContent()==='January');

  const anchors=await page.locator('a[href^="#"]').evaluateAll(els=>els.map(el=>({href:el.getAttribute('href'),exists:!!document.getElementById(el.getAttribute('href').slice(1))})));
  checks('Every internal anchor points to an existing element',anchors.every(x=>x.exists),JSON.stringify(anchors.filter(x=>!x.exists)));
  checks('Removed duplicate section and kept both book anchors',await page.locator('.mission-first-book').count()===0 && await page.locator('#book').count()===1 && await page.locator('#journey').count()===1);
  const formats=await page.locator('#journey .book-purchase-actions a').evaluateAll(els=>els.map(el=>({url:el.href,label:el.textContent.trim()})));
  const expectedFormats=[['Paperback','B0HQY8BFKL'],['Hardcover','B0HT9XLVWG'],['Kindle','B0HQV7DYGN']];
  checks('Simplified purchase labels retain descriptive accessible names',await page.locator('#journey .book-purchase-actions a').evaluateAll(els=>els.every(a=>a.getAttribute('aria-label')===a.textContent.trim().replace(' ↗','')+' on Amazon (opens in a new tab)')));
  checks('All three format buttons have exact Amazon URLs and labels',formats.length===3&&expectedFormats.every(([label,id],i)=>formats[i].label.startsWith(label)&&formats[i].url==='https://www.amazon.com/dp/'+id),JSON.stringify(formats));
  checks('Protected reader completion Facebook action remains intact',await page.locator('.reader-finish-actions a[href="https://www.facebook.com/tyme.today.you.mean.everything"]').count()===1);
  const resourceURLs=['https://findtreatment.gov/','https://support.smartrecovery.org/find-a-smart-meeting','https://988lifeline.org/','https://dignityandpowernow.org/programs','https://antirecidivism.org/our-programs/supportive-services/','https://rescuealifefoundation.org/jsrap-rental-assistance-program/','https://www.dor.ca.gov/Home/EmploymentServices'];
  checks('Exact seven independent resource destinations',JSON.stringify(await page.locator('#resources .resource a').evaluateAll(els=>els.map(e=>e.getAttribute('href'))))===JSON.stringify(resourceURLs));
  checks('Founder professional and Amazon links are exact and safe external destinations',await page.locator('#mission .elegance-founder-actions a').evaluateAll(els=>els.length===2&&els[0].getAttribute('href')==='https://www.linkedin.com/in/william-meyers-tyme/'&&els[1].getAttribute('href')==='https://www.amazon.com/author/williammeyerstyme'&&els.every(e=>e.target==='_blank'&&e.relList.contains('noopener')&&e.relList.contains('noreferrer'))));
  checks('General contact inquiry subject and consolidated service privacy safeguards',await page.locator('#contact a').getAttribute('href')==='mailto:tymeprojectorg@gmail.com?subject=T.Y.M.E.%20inquiry'&&await page.locator('#contact .elegance-contact-notice').textContent()==='Please do not include private medical or recovery details in email. T.Y.M.E. does not currently offer housing, treatment, clinical or emergency services.');
  const emails=await page.locator('a[href^="mailto:"]').evaluateAll(els=>els.map(el=>el.getAttribute('href')));
  checks('Institutional, general and review-removal contact links use exact approved mailbox and subjects',JSON.stringify(emails.slice().sort())===JSON.stringify(['mailto:tymeprojectorg@gmail.com?subject=T.Y.M.E.%20institutional%20inquiry','mailto:tymeprojectorg@gmail.com?subject=T.Y.M.E.%20inquiry','mailto:tymeprojectorg@gmail.com?subject=T.Y.M.E.%20review%20removal'].sort())&&await page.locator('.contact-link').textContent()==='tymeprojectorg@gmail.com',JSON.stringify(emails));
  checks('Institutional contact and privacy copy preserved',await page.locator('#institutions a[href^="mailto:"]').getAttribute('href')==='mailto:tymeprojectorg@gmail.com?subject=T.Y.M.E.%20institutional%20inquiry' && (await page.locator('#institutions').textContent()).includes('Please avoid including private medical or recovery details in email.') && (await page.locator('#institutions').textContent()).includes('not replace professional treatment.'));
  checks('Exact institutional copy and both protected disclaimers',await page.locator('#institutions .editorial-institution-intro').textContent()==='Whether you are navigating your own recovery, pursuing personal growth or supporting others through a recovery program, T.Y.M.E. offers a meaningful resource for daily reflection and conversation.'&&await page.locator('#institutions .outreach-disclaimer').allTextContents().then(a=>JSON.stringify(a)===JSON.stringify(['Designed to complement existing recovery support, not replace professional treatment.','Please avoid including private medical or recovery details in email.'])));
  const example = page.locator('#institutions .group-use-example');
  const approvedExample = 'For a voluntary group discussion, read one reflection together and invite anyone who wishes to share or pass.';
  checks('Voluntary group-use example appears once between the introduction and actions',
    await example.count() === 1 && await example.textContent() === approvedExample &&
    await page.locator('#institutions .editorial-institution-intro + .group-use-example + .outreach-org-actions').count() === 1);
  const events=await page.evaluate(()=>{
    // Intercept default navigation and inspect local gtag queue only; no external requests.
    const collected=[];
    for(const a of document.querySelectorAll('#journey .book-purchase-actions a')){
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
  await page.locator('.month-pick[data-month="8"]').click();
  await page.locator('#monthPanel').scrollIntoViewIfNeeded();
  await page.screenshot({path:'qa-results/interactive-month9-390.png',animations:'disabled'});
  for(const width of [320,390,768,1440]){
    await page.setViewportSize({width,height:900});
    await page.goto(BASE,{waitUntil:'domcontentloaded'});
    // Text-only resizing is a valuable regression signal but is not the same
    // as native browser zoom, platform text enlargement or assistive technology.
    const scalable=await page.evaluate(()=>{
      document.documentElement.style.fontSize='32px';
      const offenders=[...document.querySelectorAll('body *')].filter(el=>{
        const st=getComputedStyle(el),r=el.getBoundingClientRect();
        return st.display!=='none' && r.width>0 && r.height>0 &&
          (r.right>window.innerWidth+2 || r.left< -2);
      }).slice(0,20).map(el=>({tag:el.tagName,cl:String(el.className).slice(0,90),
        text:(el.textContent||'').trim().slice(0,35),left:Math.round(el.getBoundingClientRect().left),
        right:Math.round(el.getBoundingClientRect().right)}));
      const overflowContainers=[...document.querySelectorAll('html,body,body *')].filter(el=>
        el.scrollWidth>el.clientWidth+3 && el.clientWidth>0).slice(0,35).map(el=>({
        tag:el.tagName,cl:String(el.className).slice(0,80),
        id:el.id,scroll:el.scrollWidth,client:el.clientWidth,
        overflow:getComputedStyle(el).overflowX}));
      return {horizontal:document.documentElement.scrollWidth>window.innerWidth+1,
        display:getComputedStyle(document.querySelector('h1')).fontFamily,
        documentWidth:document.documentElement.scrollWidth,viewport:window.innerWidth,
        bodyWidth:document.body.scrollWidth,offenders,overflowContainers};
    });
    checks('Text-only font scaling has no horizontal page overflow at '+width+'px',
      !scalable.horizontal,JSON.stringify(scalable));
    const outreachReflow=await page.evaluate(()=>{
      const layout=document.querySelector('#journey .journey-layout');
      const book=document.querySelector('#book'), heading=document.querySelector('#book-title');
      const style=getComputedStyle(layout);
      const available=layout.clientWidth-parseFloat(style.paddingLeft)-parseFloat(style.paddingRight);
      const hero=document.querySelector('#home .hero-copy');
      const institution=document.querySelector('#institutions-title');
      const fits=el=>el.clientWidth>0 && el.scrollWidth<=el.clientWidth+3;
      return {available, bookWidth:book.clientWidth, bookFits:fits(book)&&fits(heading),
        heroFits:fits(hero), institutionFits:fits(institution)};
    });
    checks('Outreach and book sections retain full-width readable text at 200%, '+width+'px',
      outreachReflow.available>0&&outreachReflow.bookWidth>=outreachReflow.available-3&&
      outreachReflow.bookFits&&outreachReflow.heroFits&&outreachReflow.institutionFits,JSON.stringify(outreachReflow));
    const heroFit=await page.locator('#home .outreach-title,#home h1,#home .awakening-title-accent,#home .awakening-introduction,#home .awakening-tagline,#home .outreach-description,#home .outreach-formats,#home .outreach-actions a,#home .outreach-institution-link').evaluateAll(els=>els.filter(el=>el.clientWidth>0).map(el=>({text:el.textContent.trim().slice(0,40),width:el.clientWidth,scroll:el.scrollWidth})).filter(e=>e.scroll>e.width+3));
    checks('Golden Awakening title and opening copy fit at 200% text size, '+width+'px',heroFit.length===0,JSON.stringify(heroFit));
    const intactTitle=await page.locator('#home .awakening-title-accent').evaluate(el=>{
      const range=document.createRange();range.selectNodeContents(el);
      const rects=[...range.getClientRects()].filter(r=>r.width>0&&r.height>0);
      return {word:el.textContent.trim(),lines:new Set(rects.map(r=>Math.round(r.top))).size};
    });
    checks('Golden Awakening Companion remains an intact word at 200%, '+width+'px',intactTitle.word==='Companion'&&intactTitle.lines===1,JSON.stringify(intactTitle));
    const eleganceFit=await page.locator('#mission h2,#mission h3,#mission p,#mission a,#connect h2,#connect p,#connect a,#resources h2,#resources h3,#resources p,#resources a,#contact h2,#contact p,#contact a,footer p,footer nav a').evaluateAll(els=>els.filter(el=>el.clientWidth>0).map(el=>({text:el.textContent.trim().slice(0,40),width:el.clientWidth,scroll:el.scrollWidth})).filter(e=>e.scroll>e.width+3));
    checks('Editorial Elegance lower-page text reflow at 200%, '+width+'px',eleganceFit.length===0,JSON.stringify(eleganceFit));
    const editorialFit=await page.locator('#journey .month-pick,#journey .month-nav,#journey .book-purchase-actions a,#institutions .outreach-org-actions a,#journey .month-summary,#institutions .editorial-institution-intro,#institutions .group-use-example').evaluateAll(els=>els.map(el=>({text:el.textContent.trim().slice(0,30),width:el.clientWidth,scroll:el.scrollWidth})).filter(e=>e.scroll>e.width+3));
    checks('Editorial controls and copy fit at 200% text size, '+width+'px',editorialFit.length===0,JSON.stringify(editorialFit));
    const monthButtonsFit=await page.locator('.month-actions .month-nav').evaluateAll(els=>
      els.every(el=>el.scrollWidth<=el.clientWidth+2));
    checks('Month navigation labels fit buttons at 200% text size, '+width+'px',monthButtonsFit);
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
      const failures = [];
      for (let day = 1; day <= 7; day++) {
        await page.locator('[data-reader-select="'+day+'"]').click();
        const issues = await page.locator('#readerDay'+day).evaluate((entry, size) => {
          const expectedSizes = [
            ['.body p', size],
            ['.reader-prompts p:not(.entry-last)', size],
            ['.reader-prompts .entry-last', size * 1.375],
            ['.prompt-label, .sample-date', size * .6875],
            ['.epigraph', size * (innerWidth <= 740 ? 1.0625 : 1.125)]
          ];
          const issues = [];
          for (const [selector, expected] of expectedSizes) {
            const items = [...entry.querySelectorAll(selector)];
            if (!items.length || items.some(el => parseFloat(getComputedStyle(el).fontSize) !== expected)) {
              issues.push(selector+' should be '+expected+'px');
            }
          }
          const blocks = entry.querySelectorAll('h3, p, .prompt-label, .sample-date');
          for (const el of blocks) {
            const rect = el.getBoundingClientRect();
            if (!rect.height || el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1 ||
                rect.left < -1 || rect.right > innerWidth + 1) {
              issues.push('Text extends outside its box: '+el.textContent.trim().slice(0,40));
            }
          }
          return issues;
        }, fontSize);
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
      const activeNative='data-endpoint="'+REVIEW_API+'" data-sitekey="'+REVIEW_KEY+'"';
      if(!html.includes(activeNative))throw new Error('Unexpected native gate fixture');
      html=html.replace(activeNative,'data-endpoint="" data-sitekey=""');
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
  checks('Actual configured branch renders native empty listing with a visible review shortcut',await discoveryPage.locator('#native-reviews').isVisible()&&await discoveryPage.locator('#nr-write').isVisible()&&await discoveryPage.locator('#reader-review-shortcut').isVisible()&&await discoveryPage.locator('#home [data-review-entry]').isVisible());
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
      const purchase=document.querySelector('.book-purchase-row'),portal=document.querySelector('.journey-browser'),actions=document.querySelector('#connect .elegance-community-actions');
      return {width:innerWidth,count:a.length,reflow:document.documentElement.scrollWidth<=innerWidth+1,targets:a.every(x=>rect(x).width>=44&&rect(x).height>=44&&rect(x).left>=-1&&rect(x).right<=innerWidth+1),fit:[...a,...retail.querySelectorAll('h3,p'),...voice.querySelectorAll(':scope > h3,:scope > p')].every(fit),order:rect(purchase).bottom<=rect(retail).top&&rect(retail).bottom<=rect(portal).top&&rect(actions).bottom<=rect(voice).top,twoRetailersSameRow:Math.abs(rect(a[0]).top-rect(a[1]).top)<=1,reviewActionCount:voice.querySelectorAll('[data-discovery-actions] a').length};
    });
    checks('Concept B actual three-link visual hierarchy, targets and reflow at '+width+'px',visual.count===3&&visual.reflow&&visual.targets&&visual.fit&&visual.order&&visual.twoRetailersSameRow&&visual.reviewActionCount===1,JSON.stringify(visual));
    if(width===390||width===1440){
      // Section crops exclude fixed navigation overlays only; real full-page capture is also retained.
      await discoveryPage.screenshot({path:'qa-results/discovery-actual-full-'+width+'.png',fullPage:true,animations:'disabled'});
      const style='.nav-wrap,.skip-link{visibility:hidden!important}';
      await discoveryPage.locator('#journey').screenshot({path:'qa-results/discovery-actual-journey-'+width+'.png',animations:'disabled',style});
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
  fixture={amazon_review_click:'https://user:password@www.amazon.com/review/create-review?asin=B0HQY8BFKL',goodreads_review_click:'javascript:void(0)',thriftbooks_purchase_click:'https://www.thriftbooks.com:8443/w/tyme-today-you-mean-everything-a-sober-companion/60922799/',booksamillion_purchase_click:'https://www.booksamillion.com/p/QA/9798140007737#fragment',abebooks_purchase_click:'https://www.abebooks.com/products/isbn/9798140007737?tracking=identifier'};
  await discoveryPage.goto(BASE,{waitUntil:'domcontentloaded'});
  state=await gateStatus();
  checks('Concept B rejects credentials, non-HTTPS schemes, alternate ports, fragments and unneeded query strings',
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
          const purchase=document.querySelector('.book-purchase-row'),retail=document.getElementById('retail-discovery'),portal=document.querySelector('.journey-browser'),community=document.querySelector('#connect .elegance-community-actions'),voice=document.getElementById('reader-voice');
          return purchase.nextElementSibling===retail&&retail.nextElementSibling===portal&&follows(community,voice)
            &&purchase.getBoundingClientRect().bottom<=retail.getBoundingClientRect().top
            &&retail.getBoundingClientRect().bottom<=portal.getBoundingClientRect().top
            &&community.getBoundingClientRect().bottom<=voice.getBoundingClientRect().top;
        })(),
        reviewLinks:document.querySelectorAll('#reader-voice [data-discovery-actions] a').length,retailLinks:document.querySelectorAll('#retail-discovery [data-discovery-actions] a').length,
        footer:!document.getElementById('discovery-analytics-notice').hidden};
    });
    checks('Concept B all five fixture links are separated, safe and in approved order at '+width+'px',metrics.count===5&&metrics.safe&&metrics.order&&metrics.reviewLinks===2&&metrics.retailLinks===3&&metrics.footer,JSON.stringify(metrics));
    checks('Concept B fixture layout reflow, text containment and >=44px targets at '+width+'px',metrics.touch&&metrics.fit&&metrics.reflow,JSON.stringify(metrics));
    if(width===390||width===1440){
      await discoveryPage.locator('#journey').screenshot({path:'qa-results/discovery-fixture-journey-'+width+'.png',animations:'disabled'});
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
  // E02: approved guide, exact copy, real local navigation and privacy flags.
  // Dedicated isolated context: deny every nonlocal request, including Google tags.
  const guideContext=await browser.newContext({viewport:{width:390,height:900},reducedMotion:'reduce',acceptDownloads:true});
  await guideContext.route('**/*',r=>r.request().url().startsWith(BASE)?r.continue():r.abort());
  const guide=await guideContext.newPage();
  const guideErrors=[];
  guide.on('pageerror',e=>guideErrors.push(String(e.message)));
  guide.on('dialog',d=>d.dismiss());
  const guidePath='resources/recovery-group-discussion-questions/';
  const guideURL=BASE+guidePath;
  await guide.goto(BASE+'#institutions',{waitUntil:'domcontentloaded'});
  const guideLink=guide.locator('#institutions .group-guide-link a');
  checks('E02 one contextual crawlable home link, accessible touch target',await guideLink.count()===1&&await guideLink.getAttribute('href')==='/'+guidePath&&await guideLink.isVisible()&&await guideLink.evaluate(e=>e.getBoundingClientRect().height>=44));
  await guideLink.click();
  await guide.waitForURL(guideURL);
  checks('E02 homepage link opens correct resource',guide.url()===guideURL);
  const guideFields=await guide.locator('article h1,article h2,article h3,article p,article li').allTextContents();
  checks('E02 all 39 revised article fields match frozen draft',guideFields.length===39&&v38Fingerprint(guideFields.join(' '))==='cdddf4f6893f69e1');
  checks('E02 all twelve previously approved questions match exactly',v38Fingerprint((await guide.locator('.question-set ol li').allTextContents()).join(' '))==='e6b51f5f389b28f7');
  checks('E02 twelve questions numbered 1 through 12',await guide.locator('.question-set ol').evaluateAll(els=>JSON.stringify(els.map(e=>[e.start,e.children.length]))==='[[1,3],[4,3],[7,3],[10,3]]'));
  checks('E02 unique title, canonical, description, one H1 and indexable document',await guide.title()==='Recovery Group Discussion Questions | T.Y.M.E.'&&await guide.locator('link[rel=canonical]').getAttribute('href')==='https://tymetobegin.com/'+guidePath&&await guide.locator('meta[name=description]').getAttribute('content')==='Explore original reflection questions and a simple, voluntary group-reading format. Discover seven free readings from A Sober Companion by William Meyers.'&&await guide.locator('h1').count()===1&&await guide.locator('meta[name=robots][content*="noindex"]').count()===0);
  const mapResponse=await guideContext.request.get(BASE+'sitemap.xml');
  const mapText=await mapResponse.text();
  checks('E02 sitemap lists exactly the two public canonical URLs',mapResponse.ok()&&JSON.stringify([...mapText.matchAll(/<loc>([^<]+)<\/loc>/g)].map(m=>m[1]))===JSON.stringify(['https://tymetobegin.com/','https://tymetobegin.com/'+guidePath]));
  checks('E02 no collection fields or additional event code',await guide.locator('form,input,textarea,select,[contenteditable]').count()===0&&await guide.evaluate(()=>Array.from(document.scripts).every(s=>!s.textContent.includes("gtag('event'"))));
  // E02 revision: preserve exact approved questions, validate both schedules and the downloadable asset.
  const actualSchedule=await guide.locator('.session-plan .session-stage').evaluateAll(els=>els.map(e=>[e.querySelector('strong').textContent.trim(),...Array.from(e.querySelectorAll('.session-duration'),s=>Number(s.lastChild.textContent.trim().split(' ')[0]))]));
  checks('E02 revised 30/60 minute schedule uses exact stages and totals',JSON.stringify(actualSchedule)===JSON.stringify([['Welcome',5,5],['Read a reflection',5,10],['Group discussion',15,35],['Closing reflection',5,10]])&&actualSchedule.reduce((s,r)=>s+r[1],0)===30&&actualSchedule.reduce((s,r)=>s+r[2],0)===60,JSON.stringify(actualSchedule));
  const pdfFile='TYME_Recovery_Group_Discussion_Guide.pdf';
  const pdfLink=guide.locator('a.download-button[download]');
  checks('E02 PDF download is an accessible same-origin relative link',await pdfLink.count()===1&&await pdfLink.getAttribute('href')===pdfFile&&await pdfLink.isVisible()&&await pdfLink.evaluate(e=>e.getBoundingClientRect().height>=44));
  const pdfResponse=await guideContext.request.get(guideURL+pdfFile);
  const pdfBytes=await pdfResponse.body();
  const pdfHash=createHash('sha256').update(pdfBytes).digest('hex');
  checks('E02 PDF HTTP 200, PDF MIME, signature and exact preflighted bytes',pdfResponse.status()===200&&/application\/pdf/i.test(pdfResponse.headers()['content-type']||'')&&pdfBytes.subarray(0,5).toString()==='%PDF-'&&pdfHash==='3367444439b1a6d68161eeaa0aa4c90a034cf4a21006c871a3527275f8c63e96',pdfHash);
  const [download]=await Promise.all([guide.waitForEvent('download'),pdfLink.click()]);
  const downloaded=await readFile(await download.path());
  checks('E02 browser downloads correct PDF filename and exact bytes',download.suggestedFilename()===pdfFile&&createHash('sha256').update(downloaded).digest('hex')===pdfHash);
  await download.delete();
  for(const width of widths){
    await guide.setViewportSize({width,height:900});
    const resp=await guide.goto(guideURL,{waitUntil:'domcontentloaded'});
    await guide.evaluate(()=>document.fonts.ready);
    checks('E02 resource HTTP 200 and all questions visible at '+width+'px',resp?.status()===200&&await guide.locator('.question-set ol li:visible').count()===12);
    checks('E02 reflow at '+width+'px',await guide.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
    checks('E02 PDF control and both timing columns are usable at '+width+'px',await guide.evaluate(()=>{const b=document.querySelector('.download-button').getBoundingClientRect();return b.height>=44&&b.left>=-1&&b.right<=innerWidth+1&&Array.from(document.querySelectorAll('.session-duration')).every(e=>{const r=e.getBoundingClientRect();return r.width>0&&r.height>0&&r.left>=-1&&r.right<=innerWidth+1;});}));
    checks('E02 local fonts loaded at '+width+'px',await guide.evaluate(()=>[...document.fonts].filter(f=>f.family.includes('Libre Baskerville')||f.family.includes('Inter')).every(f=>f.status==='loaded')));
    await guide.evaluate(()=>document.documentElement.style.fontSize='32px');
    checks('E02 200% text scaling at '+width+'px',await guide.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
    await guide.evaluate(()=>document.documentElement.style.fontSize='');
    if(width===320||width===390||width===1440){
      const audit=await new AxeBuilder({page:guide}).withTags(['wcag2a','wcag2aa','wcag21aa','wcag22aa']).analyze();
      const violations=audit.violations.map(v=>({id:v.id,impact:v.impact,targets:v.nodes.map(n=>n.target)}));
      checks('E02 Axe no serious or critical violations at '+width+'px',!violations.some(v=>v.impact==='serious'||v.impact==='critical'),JSON.stringify(violations));
    }
    if(width===390||width===1440)await guide.screenshot({path:'qa-results/e02-guide-'+width+'.png',fullPage:true,animations:'disabled'});
  }
  await guide.setViewportSize({width:390,height:844});
  await guide.goto(guideURL,{waitUntil:'domcontentloaded'});
  await guide.keyboard.press('Tab');
  checks('E02 keyboard reaches visible skip link first',await guide.evaluate(()=>document.activeElement?.classList.contains('skip')&&document.activeElement.matches(':focus-visible')&&document.activeElement.getBoundingClientRect().top>=0));
  await guide.keyboard.press('Enter');
  checks('E02 skip link reaches main landmark',await guide.evaluate(()=>document.activeElement?.id==='main-content'));
  checks('E02 correct reader, group and opt-out destinations',await guide.locator('article a[href="/#development"]').count()===1&&await guide.locator('article a[href="/#institutions"]').count()===1&&await guide.locator('footer a[href="/analytics-off.html"]').count()===1);
  await guide.locator('article a[href="/#development"]').click();
  await guide.waitForURL(BASE+'#development');
  checks('E02 reader return opens existing seven reflections',await guide.locator('[data-reader-day]').count()===7);
  await guide.goto(guideURL,{waitUntil:'domcontentloaded'});
  await guide.locator('article a[href="/#institutions"]').click();
  await guide.waitForURL(BASE+'#institutions');
  checks('E02 group return retains contact and privacy notice',await guide.locator('#institutions a[href^="mailto:tymeprojectorg@gmail.com"]').count()===1&&(await guide.locator('#institutions').textContent()).includes('Please avoid including private medical or recovery details in email.'));
  await guide.evaluate(()=>localStorage.setItem('tyme_analytics_opt_out_v1','1'));
  await guide.goto(guideURL,{waitUntil:'domcontentloaded'});
  checks('E02 existing browser opt-out persists onto guide',await guide.evaluate(()=>window['ga-disable-G-Y46CQ8WRY5']===true));
  await guide.goto(BASE,{waitUntil:'domcontentloaded'});
  checks('E02 existing browser opt-out persists back to homepage',await guide.evaluate(()=>window['ga-disable-G-Y46CQ8WRY5']===true));
  checks('E02 no uncaught browser exceptions',guideErrors.length===0,JSON.stringify(guideErrors));
  await guideContext.close();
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
