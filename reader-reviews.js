// The public feature fails closed until the separately approved backend is configured.
// No review content is placed in analytics, browser storage or URLs. Turnstile is lazy-loaded.
(() => {
  'use strict';
  const root=document.querySelector('#native-reviews');
  const shortcut=document.querySelector('#reader-review-shortcut');
  if(!root||!shortcut)return;
  const raw=root.dataset.endpoint,sitekey=root.dataset.sitekey;
  let endpoint;
  try{endpoint=new URL(raw);if(endpoint.protocol!=='https:'||endpoint.username||endpoint.password||endpoint.port||endpoint.search||endpoint.hash||endpoint.pathname!=='/reviews'||!sitekey)return;}catch{return}
  const $=id=>document.getElementById(id);
  const q=(tag,text,cls)=>{const n=document.createElement(tag);if(text!==undefined)n.textContent=text;if(cls)n.className=cls;return n};
  const summary=$('nr-summary'),cards=$('nr-cards'),browse=$('nr-browser'),formPanel=$('nr-form-panel'),browseCards=$('nr-browser-cards'),sort=$('nr-sort'),pageInfo=$('nr-page'),prev=$('nr-prev'),next=$('nr-next'),form=$('nr-form'),status=$('nr-status'),formStatus=$('nr-form-status'),write=$('nr-write'),all=$('nr-all'),send=$('nr-submit'),ratingStatus=$('nr-rating-status'),closeForm=$('nr-close-form'),closeBrowse=$('nr-close-browser');
  const ratingInputs=[...form.querySelectorAll('input[type=radio]')];
  const challengeBox=$('nr-challenge');
  let token='',widget=null,challengeLoad=null,currentPage=1,pages=1,listingSequence=0,submitting=false,formOpened=false;
  let widgetSize='',challengeGeneration=0;
  function stars(rating){const v=Math.max(0,Math.min(5,Math.round(rating)));return '★'.repeat(v)+'☆'.repeat(5-v)}
  function summaryText(d){
    summary.replaceChildren();
    if(!d.total){summary.dataset.state='empty';summary.append(q('span','No reviews published yet.','nr-empty-title'),q('span',' Be among the first to share your experience.','nr-summary-detail'));return}
    summary.dataset.state='populated';
    const s=q('span','★','nr-score-icon');s.setAttribute('aria-hidden','true');
    const score=q('span',d.average.toFixed(1)+' out of 5','nr-score');
    const count=q('span',' · '+d.total+' '+(d.total===1?'review':'reviews'),'nr-summary-detail');
    summary.append(s,score,count);
  }
  function validate(d){
    if(!d||!Number.isSafeInteger(d.total)||d.total<0||!Number.isSafeInteger(d.page)||d.page<1||!Number.isSafeInteger(d.pages)||d.pages<1||d.page>d.pages||d.pageSize!==2||d.pages!==Math.max(1,Math.ceil(d.total/2))||!Array.isArray(d.reviews)||d.reviews.length>2||(d.total===0?d.average!==null:typeof d.average!=='number'||!Number.isFinite(d.average)||d.average<1||d.average>5))throw Error('invalid response');
    if(d.reviews.length!==Math.min(2,Math.max(0,d.total-(d.page-1)*2)))throw Error('invalid result count');
    for(const r of d.reviews){if(!r||!Number.isInteger(r.rating)||r.rating<1||r.rating>5||typeof r.comment!=='string'||r.comment.length>1200||typeof r.display_name!=='string'||r.display_name.length>40||typeof r.published_at!=='string'||!Number.isFinite(Date.parse(r.published_at)))throw Error('invalid review')}
    return d;
  }
  async function get(page=1,order='newest'){
    const u=new URL(endpoint);u.searchParams.set('page',String(page));u.searchParams.set('sort',order);
    const r=await fetch(u,{credentials:'omit',cache:'no-store',referrerPolicy:'no-referrer',signal:AbortSignal.timeout(10000)});
    if(!r.ok)throw Error('request failed');return validate(await r.json());
  }
  function render(target,items){target.replaceChildren();for(const r of items){
    const article=q('article',undefined,'nr-card'),rating=q('p');const s=q('span',stars(r.rating),'nr-stars');s.setAttribute('aria-hidden','true');rating.append(s,document.createTextNode(' '+r.rating+' out of 5 stars'));
    const full=r.comment,points=Array.from(full);const isLong=points.length>220;const excerpt=isLong?points.slice(0,220).join('').trimEnd()+'…':full;
    const comment=q('p',excerpt);article.append(rating,comment);
    if(isLong){const b=q('button','Read more','nr-more');b.type='button';b.setAttribute('aria-expanded','false');b.addEventListener('click',()=>{const expanded=b.getAttribute('aria-expanded')==='true';comment.textContent=expanded?excerpt:full;b.textContent=expanded?'Read more':'Read less';b.setAttribute('aria-expanded',String(!expanded))});article.append(b)}
    const date=new Intl.DateTimeFormat('en-US',{year:'numeric',month:'short',day:'numeric',timeZone:'UTC'}).format(new Date(r.published_at));
    article.append(q('p',r.display_name+' · '+date,'nr-meta'));target.append(article)
  }}
  function showHome(d){summaryText(d);render(cards,d.reviews);syncCards();all.hidden=d.total<=2;status.textContent=''}
  async function refresh(){try{showHome(await get())}catch{summary.dataset.state='unavailable';summary.textContent='Reader reviews are temporarily unavailable.';cards.replaceChildren();syncCards();all.hidden=true;status.textContent='You can still leave a review on Amazon.'}}
  async function loadBrowse(page=1){
    const seq=++listingSequence;pageInfo.textContent='Loading reviews…';prev.disabled=true;next.disabled=true;browseCards.replaceChildren();
    try{const d=await get(page,sort.value);if(seq!==listingSequence||browse.hidden)return;currentPage=d.page;pages=d.pages;render(browseCards,d.reviews);pageInfo.textContent='Page '+currentPage+' of '+pages+' · '+d.total+' published reviews';prev.disabled=currentPage<=1;next.disabled=currentPage>=pages;}
    catch{if(seq===listingSequence&&!browse.hidden)pageInfo.textContent='Unable to load reviews. Change sorting or close and try again.'}
  }
  function syncCards(){cards.hidden=!browse.hidden||!formPanel.hidden||!cards.childElementCount}
  function focusPanel(id){const heading=$(id);heading.focus({preventScroll:true});heading.scrollIntoView({block:'start',behavior:'instant'})}
  function hideBrowse(focus=false){listingSequence++;browse.hidden=true;syncCards();all.setAttribute('aria-expanded','false');if(focus&&!all.hidden)all.focus()}
  function hideForm(focus=false){if(submitting)return;formPanel.hidden=true;syncCards();write.setAttribute('aria-expanded','false');if(focus)write.focus()}
  all.addEventListener('click',()=>{if(!browse.hidden){hideBrowse(true);return}if(submitting)return;hideForm();browse.hidden=false;syncCards();all.setAttribute('aria-expanded','true');sort.value='newest';loadBrowse(1);focusPanel('nr-browser-title')});
  closeBrowse.addEventListener('click',()=>hideBrowse(true));
  sort.addEventListener('change',()=>loadBrowse(1));prev.addEventListener('click',()=>{if(currentPage>1)loadBrowse(currentPage-1)});next.addEventListener('click',()=>{if(currentPage<pages)loadBrowse(currentPage+1)});
  function paintRating(){const value=Number(form.querySelector('input[type=radio]:checked')?.value||0);for(const input of ratingInputs){const lit=Number(input.value)<=value;input.closest('label').dataset.lit=String(lit);input.closest('label').querySelector('.nr-glyph').textContent=lit?'★':'☆'}ratingStatus.textContent=value?value+' of 5 stars selected':'Select 1–5 stars.'}
  ratingInputs.forEach(input=>input.addEventListener('change',paintRating));
  function challenge(){
    if(widget!==null)return Promise.resolve();
    if(!challengeLoad)challengeLoad=new Promise((resolve,reject)=>{
      if(window.turnstile){resolve();return}
      const script=document.createElement('script');script.src='https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';script.async=true;script.referrerPolicy='no-referrer';script.onload=resolve;script.onerror=()=>{script.remove();reject(Error('challenge load'))};document.head.append(script);
    }).catch(error=>{challengeLoad=null;throw error});
    return challengeLoad.then(()=>{if(widget!==null||formPanel.hidden)return;renderChallenge()});
  }
  // Flexible Turnstile requires 300 CSS px. Compact requires only 150.
  // Downgrade on narrowing, but do not replace a valid compact challenge on widening.
  function renderChallenge(){
    widgetSize=challengeBox.clientWidth<300?'compact':'flexible';
    const generation=++challengeGeneration;
    widget=window.turnstile.render('#nr-challenge',{sitekey,action:'reader_review',size:widgetSize,theme:'dark',
      callback:value=>{if(generation!==challengeGeneration)return;token=value;if(/^(Complete the spam verification|Verification expired|Verification is unavailable|Spam verification is unavailable)/.test(formStatus.textContent))formStatus.textContent=''},
      'expired-callback':()=>{if(generation!==challengeGeneration)return;token='';formStatus.textContent='Verification expired. Please verify again.'},
      'error-callback':()=>{if(generation!==challengeGeneration)return;token='';formStatus.textContent='Verification is unavailable. Close and reopen the form to try again.'}});
  }
  function fitChallenge(){
    if(widget===null||widgetSize!=='flexible'||formPanel.hidden||submitting||!challengeBox.clientWidth||challengeBox.clientWidth>=300)return false;
    // Never carry the old widget token into a newly rendered challenge.
    token='';challengeGeneration++;window.turnstile.remove(widget);widget=null;renderChallenge();return true;
  }
  function onChallengeResize(){
    try{fitChallenge()}catch{formStatus.textContent='Verification is unavailable. Close and reopen the form to try again.'}
  }
  if(typeof ResizeObserver==='function')new ResizeObserver(onChallengeResize).observe(challengeBox);
  else window.addEventListener('resize',onChallengeResize);
  function resetChallenge(){token='';if(widget!==null)try{if(!fitChallenge())window.turnstile.reset(widget)}catch{formStatus.textContent='Verification is unavailable. Close and reopen the form to try again.'}}
  write.addEventListener('click',()=>{if(!formPanel.hidden){hideForm(true);return}hideBrowse();formPanel.hidden=false;syncCards();write.setAttribute('aria-expanded','true');focusPanel('nr-form-title');formStatus.textContent='';if(formOpened)resetChallenge();formOpened=true;challenge().catch(()=>{formStatus.textContent='Spam verification is unavailable. Your review has not been sent.'})});
  closeForm.addEventListener('click',()=>hideForm(true));
  form.addEventListener('submit',async e=>{
    e.preventDefault();if(submitting||!form.reportValidity())return;
    if(!token){formStatus.textContent='Complete the spam verification before submitting.';await challenge().catch(()=>{});return}
    const comment=$('nr-comment').value.trim(),displayName=$('nr-name').value.trim(),rating=Number(form.querySelector('input[type=radio]:checked')?.value||0),consent=$('nr-consent').checked;
    if(!comment||!rating||!consent){formStatus.textContent='Please enter a rating, a review and public-display consent.';return}
    submitting=true;send.disabled=true;closeForm.disabled=true;write.disabled=true;formStatus.textContent='Submitting review…';
    try{
      const r=await fetch(endpoint,{method:'POST',headers:{'Content-Type':'application/json'},credentials:'omit',cache:'no-store',referrerPolicy:'no-referrer',body:JSON.stringify({rating,comment,displayName,consent,token}),signal:AbortSignal.timeout(15000)});
      const d=await r.json().catch(()=>({}));
      if(r.status===201&&d.status==='pending'){
        form.reset();paintRating();formStatus.textContent='Thank you. Your review has been received. It will not appear immediately.';
      }else{formStatus.textContent=d.error==='duplicate'?'A matching review has already been received.':r.status===429?'The submission limit has been reached. Please try another day.':'We couldn’t submit your review. Your draft is still here. Please try again.'}
    }catch{formStatus.textContent='We couldn’t confirm your submission. Your draft is still here. Please try again.'}
    finally{submitting=false;send.disabled=false;closeForm.disabled=false;write.disabled=false;resetChallenge()}
  });
  paintRating();root.hidden=false;root.closest('#reader-voice').hidden=false;root.closest('#reader-voice').classList.add('nr-enabled');document.querySelectorAll('[data-review-entry]').forEach(link=>{link.hidden=false});refresh();
})();
