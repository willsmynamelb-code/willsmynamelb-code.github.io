(()=>{
'use strict';
    // Keep older bookmarks and printed links to the former home section useful.
    // Without scripts the fragment still lands on the group link in the footer.
    function followOldGroupLink(){
      if(location.hash==='#institutions'||location.hash==='#institutions-title'){
        location.replace('/resources/recovery-group-discussion-questions/#institutions');
      }
    }
    window.addEventListener('hashchange',followOldGroupLink);
    followOldGroupLink();

    /* First-week reader: one complete reflection at a time, including keyboard navigation. */
    const readingButtons=Array.from(document.querySelectorAll('[data-reader-select]'));
    const readingEntries=Array.from(document.querySelectorAll('[data-reader-day]'));
    // Arrange existing, approved prompts into a panel for the printed page
    // layout. Text is moved, never rewritten, captured, stored, or transmitted.
    readingEntries.forEach(entry=>{
      if(entry.querySelector('.reader-prompts')) return;
      const labels=Array.from(entry.children).filter(child=>child.classList.contains('prompt-label'));
      if(!labels.length) return;
      const panel=document.createElement('aside');
      panel.className='reader-prompts';
      panel.setAttribute('aria-label','Practice and reflection prompts');
      labels.forEach(label=>{
        const paragraph=label.nextElementSibling;
        panel.appendChild(label);
        if(paragraph && paragraph.tagName==='P') panel.appendChild(paragraph);
      });
      entry.appendChild(panel);
    });
    const readerPrev=document.getElementById('reader-prev');
    const readerNext=document.getElementById('reader-next');
    const readerArticle=document.getElementById('reader-article');
    // Programmatic focus announces the newly displayed reflection to keyboard
    // and screen-reader users; headings do not enter the normal Tab order.
    readingEntries.forEach(entry=>{
      const heading=entry.querySelector('h3');
      if(heading) heading.tabIndex=-1;
    });
    let selectedReadingDay=1;
    // Aggregate reader-use signals only. Do not send day numbers, responses,
    // reflection text, account data, or identifiers in custom event parameters.
    // Honor the existing per-browser Analytics exclusion before every event.
    function trackReaderEvent(eventName) {
      if (window['ga-disable-G-Y46CQ8WRY5'] === true || typeof window.gtag !== 'function') return;
      window.gtag('event', eventName);
    }
    // A section view is counted only when the reader toolbar becomes visible.
    // This is an exposure signal, not evidence that a reflection was read.
    const readerToolbar=document.querySelector('.reader-toolbar');
    if(readerToolbar && 'IntersectionObserver' in window){
      const readerViewObserver=new IntersectionObserver((entries,observer)=>{
        if(entries.some(entry=>entry.isIntersecting && entry.intersectionRatio>=0.5)){
          trackReaderEvent('tyme_reader_view');
          observer.disconnect();
        }
      },{threshold:0.5});
      readerViewObserver.observe(readerToolbar);
    }
    function showReadingDay(day, options={}) {
      openReading();
      selectedReadingDay=Math.max(1,Math.min(7,day));
      readingEntries.forEach(entry=>{entry.hidden=Number(entry.dataset.readerDay)!==selectedReadingDay;});
      readingButtons.forEach(button=>{
        const active=Number(button.dataset.readerSelect)===selectedReadingDay;
        button.classList.toggle('active',active);
        button.setAttribute('aria-pressed',String(active));
      });
      readerPrev.disabled=selectedReadingDay===1;
      readerNext.disabled=selectedReadingDay===7;
      document.getElementById('reader-page').textContent=selectedReadingDay+' / 7';
      document.getElementById('reader-count').textContent='DAY '+selectedReadingDay+' OF 7';
      document.getElementById('reader-progress-fill').style.width=(selectedReadingDay/7*100)+'%';
      document.getElementById('reader-finish').hidden=selectedReadingDay!==7;
      if(options.focusButton){readingButtons[selectedReadingDay-1].focus();}
      if(options.focusHeading){
        const heading=readingEntries[selectedReadingDay-1].querySelector('h3');
        if(heading) heading.focus({preventScroll:true});
      }
      if(options.reposition){
        readerArticle.scrollIntoView({behavior:window.matchMedia('(prefers-reduced-motion: reduce)').matches?'auto':'smooth',block:'start'});
      }
    }
    readingButtons.forEach(button=>{
      button.addEventListener('click',()=>{
        const expanded = smallReader.matches && titles.getAttribute('aria-expanded')==='true';
        if(expanded)toggleTitles(false);
        showReadingDay(Number(button.dataset.readerSelect),{reposition:expanded,focusHeading:expanded});
      });
      button.addEventListener('keydown',event=>{
        const index=Number(button.dataset.readerSelect);
        if(event.key==='ArrowRight'||event.key==='ArrowLeft'||event.key==='Home'||event.key==='End'){
          event.preventDefault();
          const day=event.key==='Home'?1:event.key==='End'?7:event.key==='ArrowRight'?Math.min(7,index+1):Math.max(1,index-1);
          showReadingDay(day,{focusButton:true});
        }
      });
    });
    readerPrev.addEventListener('click',()=>showReadingDay(selectedReadingDay-1,{reposition:true,focusHeading:true}));
    readerNext.addEventListener('click',()=>{
      showReadingDay(selectedReadingDay+1,{reposition:true,focusHeading:true});
      trackReaderEvent('tyme_reader_next');
    });
    const readerExploreBook=document.querySelector('#reader-finish a[href="#journey"]');
    if(readerExploreBook){
      readerExploreBook.addEventListener('click',()=>trackReaderEvent('tyme_reader_explore_book'));
    }

    const chapters=[["January","The Courage to Begin"],["February","Trusting What We Cannot Control"],["March","The Choice to Let Go"],["April","Looking Without Looking Away"],["May","The Courage to Be Known"],["June","Making Room for Change"],["July","Strength With Open Hands"],["August","The Lives Our Choices Touch"],["September","Repair, One Choice at a Time"],["October","The Practice of Returning"],["November","Listening Beyond the Noise"],["December","A Life Given Back"]];
    const chapterSummaries=["Begin with honesty about where you are, and the possibility of a different next step.","Consider what it means to seek support without needing to control every outcome.","Explore how letting go can become an act of courage rather than defeat.","Make room for a clearer look at yourself, with compassion alongside responsibility.","Reflect on the freedom that can come from being known and telling the truth.","Notice what you are ready to change, and what patience might make possible.","Approach growth with humility, asking for help when strength alone is not enough.","Consider how your choices affect others, and how connection can guide repair.","Take responsibility where you can, one meaningful choice at a time.","Practice returning to awareness when life becomes difficult or distracting.","Listen for the quieter wisdom beyond fear, urgency, and familiar noise.","Reflect on what it means to carry recovery into service, connection, and daily life."];
    const steps=["One","Two","Three","Four","Five","Six","Seven","Eight","Nine","Ten","Eleven","Twelve"];
    const monthButtons=Array.from(document.querySelectorAll('.month-pick'));
    let currentMonth=0;
    function showMonth(index,focusButton=false){
      currentMonth=(index+12)%12;
      monthButtons.forEach((button,i)=>{const selected=i===currentMonth;button.classList.toggle('active',selected);button.setAttribute('aria-pressed',String(selected));});
      document.getElementById('monthHeading').textContent=chapters[currentMonth][0];
      document.getElementById('monthStep').textContent='Step '+steps[currentMonth]+' of Twelve';
      document.getElementById('monthDescription').textContent=chapters[currentMonth][1];
      document.getElementById('monthSummary').textContent=chapterSummaries[currentMonth];
      const monthIndex=document.getElementById('monthIndex');
      const currentNumber=String(currentMonth+1).padStart(2,'0');
      monthIndex.innerHTML=currentNumber+' <span aria-hidden="true">/</span> 12';
      monthIndex.setAttribute('aria-label','Month '+(currentMonth+1)+' of 12');
      if(focusButton) monthButtons[currentMonth].focus();
    }
    monthButtons.forEach((button,i)=>{button.addEventListener('click',()=>showMonth(i));button.addEventListener('keydown',event=>{if(event.key==='ArrowRight'||event.key==='ArrowDown'){event.preventDefault();showMonth(i+1,true);}else if(event.key==='ArrowLeft'||event.key==='ArrowUp'){event.preventDefault();showMonth(i-1,true);}else if(event.key==='Home'){event.preventDefault();showMonth(0,true);}else if(event.key==='End'){event.preventDefault();showMonth(11,true);}});});
    document.getElementById('monthPrev').addEventListener('click',()=>showMonth(currentMonth-1));
    document.getElementById('monthNext').addEventListener('click',()=>showMonth(currentMonth+1));
    const menu=document.getElementById('menuButton'),nav=document.getElementById('navLinks');
    function setMenu(open){
      nav.classList.toggle('open',open);
      menu.setAttribute('aria-expanded',String(open));
      menu.setAttribute('aria-label',open?'Close navigation':'Open navigation');
    }
    menu.addEventListener('click',()=>setMenu(!nav.classList.contains('open')));
    document.addEventListener('click',event=>{
      if(!menu.contains(event.target)&&nav.classList.contains('open'))setMenu(false);
    });
    document.addEventListener('keydown',event=>{
      if(event.key==='Escape'&&nav.classList.contains('open')){setMenu(false);menu.focus()}
    });
    document.addEventListener('focusin',event=>{
      if(!nav.contains(event.target)&&!menu.contains(event.target))setMenu(false)
    });
    // The same seven controls serve the numbered strip and full contents list.
    const titles=document.getElementById('titles'),week=document.getElementById('week');
    const smallReader=matchMedia('(max-width:900px)');
    function toggleTitles(open){
      week.classList.toggle('expanded',open);
      titles.setAttribute('aria-expanded',String(open));
      titles.lastElementChild.textContent=open?'Hide titles':'Show titles';
    }
    titles.addEventListener('click',()=>toggleTitles(titles.getAttribute('aria-expanded')!=='true'));
    week.addEventListener('keydown',event=>{
      if(event.key==='Escape'&&week.classList.contains('expanded')){
        toggleTitles(false);
        titles.focus();
      }
    });
    smallReader.addEventListener?.('change',()=>toggleTitles(false));

    const enlarge=document.getElementById('type-size');
    enlarge.addEventListener('click',()=>{
      enlarge.setAttribute('aria-pressed',String(readerArticle.classList.toggle('large-print')));
    });
    // A short browsing path on phones. All writing remains in the HTML.
    // The reading links, day controls and direct section URLs bypass previews.
    const phone=matchMedia('screen and (max-width: 740px)');
    function disclosure(selector,anchor,label,closeLabel,links){
      const panel=document.querySelector(selector);
      const button=document.createElement('button');
      button.type='button';
      button.className='more-copy';
      if(!panel.id)panel.id='more-'+anchor;
      button.setAttribute('aria-controls',panel.id);
      const after=Boolean(closeLabel);
      if(after)panel.after(button);
      else panel.before(button);
      let expanded=false;
      function render(){
        const folded=phone.matches&&!expanded;
        panel.classList.toggle('preview-only',folded);
        button.hidden=!phone.matches;
        button.setAttribute('aria-expanded',String(!folded));
        button.textContent=expanded&&after?closeLabel:label;
      }
      function open(){
        expanded=true;
        render();
      }
      function follow(){
        if(links.includes(location.hash))open();
      }
      button.addEventListener('click',()=>{
        expanded=!expanded;
        render();
        if(!after)return;
        // The button moves with the end of the passage. Keep the reader in place.
        const next=expanded?panel.querySelector('.reader-entry:not([hidden]) .body, :scope > p:nth-child(2)'):button;
        next.tabIndex=expanded?-1:0;
        next.focus({preventScroll:true});
        next.scrollIntoView({block:expanded?'start':'center'});
      });
      phone.addEventListener?.('change',()=>{
        if(panel.contains(document.activeElement))expanded=true;
        render();
      });
      window.addEventListener('hashchange',follow);
      document.addEventListener('click',e=>{
        const link=e.target.closest('a[href^="#"]');
        if(link&&links.includes(link.hash))open();
      });
      render();
      follow();
      return open;
    }
    const openReading=disclosure('#reader-article','reading','Read the full reflection','Close reflection',
      ['#development','#reading-days','#reader-article',...readingEntries.map(entry=>'#'+entry.id)]);
    enlarge.addEventListener('click',openReading);
    disclosure('.vision-copy','vision-story','Read the full Vision','Show less of the Vision',['#vision','#vision-intro','#more-vision-story']);
    disclosure('.elegance-purpose','purpose','The purpose behind T.Y.M.E.',null,['#more-purpose']);
    disclosure('.resource-grid--reentry','reentry','Explore reentry, housing & employment',null,['#resources','#more-reentry']);

    const chapterObserver='IntersectionObserver' in window && new IntersectionObserver(changes=>{
      for(const change of changes)if(change.isIntersecting){
        for(const link of nav.querySelectorAll('a')){
          if(link.hash==='#'+change.target.id)link.setAttribute('aria-current','location');
          else link.removeAttribute('aria-current');
        }
      }
    },{rootMargin:'-15% 0px -65% 0px'});
    if(chapterObserver)for(const anchor of document.querySelectorAll('main>section,#reader-voice'))chapterObserver.observe(anchor);

    // Founder navigation confirmation (2026-12-05): Amazon review, ThriftBooks, AbeBooks.
    // Goodreads and Books-A-Million remain withheld pending exact destination verification.
    // Release gate: only set an entry to a book-specific HTTPS destination after
    // independently confirming the title/edition and navigation. Null means withheld.
    // No search URLs, placeholder URLs, or links to a mixed author profile.
    const verifiedDiscoveryDestinations = Object.freeze({
      amazon_review_click: "https://www.amazon.com/review/create-review?asin=B0HQY8BFKL",
      goodreads_review_click: null,
      thriftbooks_purchase_click: "https://www.thriftbooks.com/w/tyme-today-you-mean-everything-a-sober-companion/60922799/",
      booksamillion_purchase_click: null,
      abebooks_purchase_click: "https://www.abebooks.com/products/isbn/9798140007737"
    });
    const discoveryProviders = [
      {event:'amazon_review_click',kind:'review',label:'Leave an Amazon Review',hosts:['www.amazon.com','amazon.com'],valid:u=>u.pathname==='/review/create-review'&&u.search==='?asin=B0HQY8BFKL'},
      {event:'goodreads_review_click',kind:'review',label:'Review on Goodreads',hosts:['www.goodreads.com','goodreads.com'],valid:u=>!u.search&&/^\/(?:book\/show|review\/edit)\/\d+(?:[.\-][^/]+)?\/?$/.test(u.pathname)},
      {event:'thriftbooks_purchase_click',kind:'purchase',label:'ThriftBooks',hosts:['www.thriftbooks.com','thriftbooks.com'],valid:u=>!u.search&&/^\/w\/tyme-today-you-mean-everything-a-sober-companion\/60922799\/?$/.test(u.pathname)},
      {event:'booksamillion_purchase_click',kind:'purchase',label:'Books-A-Million',hosts:['www.booksamillion.com','booksamillion.com'],valid:u=>!u.search&&/^\/p\/(?:[^/]+\/)*9798140007737\/?$/.test(u.pathname)},
      {event:'abebooks_purchase_click',kind:'purchase',label:'AbeBooks',hosts:['www.abebooks.com','abebooks.com'],valid:u=>!u.search&&/^\/products\/isbn\/9798140007737\/?$/.test(u.pathname)}
    ];
    for (const provider of discoveryProviders) {
      const raw = verifiedDiscoveryDestinations[provider.event];
      if (typeof raw !== 'string' || !raw) continue;
      let url;
      try { url = new URL(raw); } catch { continue; }
      if (url.protocol !== 'https:' || url.username || url.password || url.port || url.hash ||
          !provider.hosts.includes(url.hostname) || !provider.valid(url)) continue;
      const actions = document.querySelector('[data-discovery-actions="'+provider.kind+'"]');
      if (!actions) continue;
      const link = document.createElement('a');
      link.href = url.href;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      link.textContent = provider.label;
      link.setAttribute('aria-label',provider.label+' (opens in a new tab)');
      link.dataset.discoveryEvent = provider.event;
      if (provider.kind === 'review') {
        link.className = 'reader-voice-action'+(provider.event==='goodreads_review_click'?' reader-voice-secondary':'');
      }
      // Aggregate outbound click only: never collect review text, account details,
      // recovery information, query strings, or imply that a review/sale occurred.
      link.addEventListener('click',()=>trackReaderEvent(provider.event));
      actions.append(link);
    }
    let hasDiscoveryLinks = false;
    for (const id of ['retail-discovery','reader-voice']) {
      const section = document.getElementById(id);
      // Only validated discovery destinations, not native-review policy links, open this gate.
      const hasLinks = !!section.querySelector('[data-discovery-actions] a[data-discovery-event][href]');
      section.hidden = !hasLinks;
      hasDiscoveryLinks ||= hasLinks;
    }
    document.getElementById('discovery-analytics-notice').hidden = !hasDiscoveryLinks;

    // Count visits to each Amazon book-format listing separately.
    // These are outbound-link clicks, not confirmed purchases.
    const bookClickEvents={
      'B0HQY8BFKL':'amazon_paperback_click',
      'B0HT9XLVWG':'amazon_hardcover_click',
      'B0HQV7DYGN':'amazon_kindle_click'
    };
    document.querySelectorAll('a[href]').forEach(link=>{
      const url=new URL(link.href);
      if(!/^(www\.)?amazon\.com$/i.test(url.hostname))return;
      const match=url.pathname.match(/\/dp\/([A-Z0-9]{10})(?:\/|$)/i);
      if(!match)return;
      const eventName=bookClickEvents[match[1].toUpperCase()];
      if(!eventName)return;
      link.addEventListener('click',()=>{
        if (window['ga-disable-G-Y46CQ8WRY5'] === true || typeof window.gtag !== 'function') return;
        gtag('event',eventName,{
          book_title:'T.Y.M.E. A Sober Companion',
          link_url:url.href,
          link_text:link.textContent.trim().slice(0,100)
        });
      });
    });
    document.getElementById('year').textContent=String(new Date().getFullYear());
  
})();