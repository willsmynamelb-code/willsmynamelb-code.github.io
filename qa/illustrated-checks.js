// Executed against an isolated document by both the preview and browser QA.
function illustratedChecks(d){
 const w=d.defaultView,width=w.innerWidth,$=s=>d.querySelector(s),all=s=>[...d.querySelectorAll(s)],style=x=>w.getComputedStyle(x);
 const r=x=>x.getBoundingClientRect(),fit=x=>r(x).width>0&&r(x).left>=-1&&r(x).right<=width+1&&x.scrollWidth<=x.clientWidth+1;
 const target=x=>fit(x)&&r(x).width>=43.9&&r(x).height>=43.9;
 const order=(...nodes)=>nodes.slice(1).every((x,i)=>Boolean($(nodes[i]).compareDocumentPosition($(x))&4));
 const show=s=>all(s).filter(a=>a.offsetWidth&&a.offsetHeight);
 const test={};
 test.reflow=d.documentElement.scrollWidth<=width+1&&all('h1,h2,.lede,.vision-copy,.reader-entry:not([hidden]) h3').filter(x=>x.offsetHeight).every(fit);
 test.order=order('#home','#development','#editions','#vision-intro','#vision','#mission','#connect','#resources','#contact');
 test.cover=all('#home .hero-cover').length===1&&$('.hero-cover').naturalWidth>0&&$('.scenery img').naturalWidth>0&&fit($('.hero-cover'))&&$('.hero-cover').getAttribute('src')==='tyme-sober-companion-cover.webp';
 test.art=!!$('.scenery source[type="image/avif"]')&&$('.scenery img').alt===''&&$('#vision img').alt.length>15;
 test.type=['EB','Inter'].every(f=>[...d.fonts].some(a=>a.family===f&&a.status==='loaded'));
 test.hero=target($('.choices .read'))&&target($('.choices .explore'))&&r($('.choices .read')).top+w.scrollY<Math.max(600,w.innerHeight)&&r($('.hero-cover')).top+w.scrollY>=r($('.mast')).height-1&&$('.choices .read').hash==='#development'&&$('.choices .explore').hash==='#vision'&&$('.volume').hash==='#editions';
 test.brand=$('.inscription p').textContent==='Your past does not define your future.'&&$('.outreach-description').textContent==='Daily reflections for sobriety and addiction recovery. Try the first seven days, each with a question to sit with and one thing to practice.';
 test.vision=$('.vision-copy').textContent.includes('passing a flashlight')&&$('.vision-copy').scrollHeight<=$('.vision-copy').clientHeight+1&&style($('.vision-copy')).color!==style(d.body).backgroundColor&&fit($('.vision-copy'));
 test.targets=show('.mast a,.reader-arrow,.book-purchase-actions a,#reader-review-shortcut,.mast-groups,.groups-nav,.resource a,.elegance-founder-actions a,.reading-return a').every(target);
 const topReviews=show('.mast [data-review-entry]');
 test.reviewAccess=topReviews.length===1&&target(topReviews[0])&&topReviews[0].hash==='#reader-voice';
 test.mobilePreview=width>740||(
   show('.more-copy').length===4&&show('.more-copy').every(target)&&
   show('.reader-entry .epigraph').length===1&&!show('.reader-entry .body,.vision-flashlight,.resource-grid--reentry').length&&
   show('.resource-grid:not(.resource-grid--reentry) .resource a').length===3);
 test.days=all('[data-reader-select]').length===7&&all('[data-reader-select]').every(x=>r(x).height>=44&&r(x).width>=32&&fit(x))&&all('.reader-entry:not([hidden])').length===1;
 test.noChapterExplorer=!$('.journey-browser')&&!$('.month-pick')&&$('#editions').contains($('#journey'))&&$('#editions').contains($('#book'));
 test.purchase=order('#editions','.book-purchase-actions','#retail-discovery')&&all('#editions .book-purchase-actions a').length===3&&!$('.mast a[href="#editions"]')&&$('.footer-nav a[href="#editions"]').hash==='#editions';
 test.links=all('a[href^="#"]').every(a=>d.getElementById(a.hash.slice(1)))&&all('a[target="_blank"]').every(a=>a.relList.contains('noopener')&&a.relList.contains('noreferrer'));
 test.mission=all('#resources .resource a').length===7&&all('#contact a').length===1&&all('#mission .elegance-founder-actions a').length===2&&$('#support').textContent.includes('Financial contributions are not being collected');
 const groupLink=show('.mast-groups,.groups-nav');
 test.groups=groupLink.length===1&&target(groupLink[0])&&all('.mast-groups,.groups-nav').every(a=>a.getAttribute('href')==='/resources/recovery-group-discussion-questions/'+(width<=740?'#group-edition':'#institutions'))&&$('.footer-nav #institutions').getAttribute('href')==='/resources/recovery-group-discussion-questions/#institutions'&&!$('main .outreach-institutions')&&$('.reader-tools a').getAttribute('href')==='/resources/recovery-group-discussion-questions/';
 const mast=show('.mast a,.mast button').map(r).sort((a,b)=>a.left-b.left);
 test.headerSpacing=mast.every((box,i)=>box.left>=-1&&box.right<=width+1&&(!i||mast[i-1].right<=box.left+1));
 test.notices=$('#contact .elegance-contact-notice').textContent.includes('private medical or recovery details');
 test.mail=JSON.stringify(all('a[href^="mailto:"]').map(a=>a.getAttribute('href')).sort())===JSON.stringify(['inquiry','review%20removal'].map(s=>'mailto:tymeprojectorg@gmail.com?subject=T.Y.M.E.%20'+s));
 const luminance=v=>v.match(/[0-9.]+/g).slice(0,3).reduce((sum,n,i)=>{const f=Number(n)/255;return sum+(f<=.04045?f/12.92:Math.pow((f+.055)/1.055,2.4))*[.2126,.7152,.0722][i]},0);
 test.contrast=show('.choices .read,.reader-day-btn.active,.elegance-gold-action,.book-purchase-actions a').every(x=>{
  const l=luminance(style(x).color),b=luminance(style(x).backgroundColor);
  return (Math.max(l,b)+.05)/(Math.min(l,b)+.05)>=4.5
 })&&style($('.choices .read')).color!==style($('.choices .read')).backgroundColor&&style($('.reader-day-btn.active')).color!==style($('.reader-day-btn.active')).backgroundColor;
 return test;
}
// Text fit at normal and enlarged browser defaults. Garamond descenders can
// overhang a line box with visible overflow. Check for clipping or overlap.
function illustratedTextFit(entry,size){
 const {innerWidth}=entry.ownerDocument.defaultView;

          const expectedSizes = [
            ['.body p', size],['.reader-prompts p:not(.entry-last)',size*.9],['.reader-prompts .entry-last',size],
            ['.prompt-label,.sample-date',size*.68],['.epigraph',size]
          ];
          const issues = [];
          for (const [selector, expected] of expectedSizes) {
            const items = [...entry.querySelectorAll(selector)];
            if (!items.length || items.some(el => parseFloat(entry.ownerDocument.defaultView.getComputedStyle(el).fontSize) + .1 < expected)) {
              issues.push(selector+' should be at least '+expected+'px');
            }
          }
          let bottom=-Infinity;
          const blocks = entry.querySelectorAll('h3, p, .prompt-label, .sample-date');
          for (const el of blocks) {
            const rect = el.getBoundingClientRect();
            if(rect.top<bottom-1)issues.push('Overlapping blocks '+el.tagName);
            bottom=rect.bottom;
            if (!rect.height || el.scrollWidth > el.clientWidth + 1 ||
                (entry.ownerDocument.defaultView.getComputedStyle(el).overflowY!=='visible' && el.scrollHeight > el.clientHeight + 1) ||
                rect.left < -1 || rect.right > innerWidth + 1) {
              issues.push('Text extends outside its box: '+el.textContent.trim().slice(0,40));
            }
          }
          return issues;
        }
