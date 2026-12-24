(() => {
  'use strict';
  const form = document.querySelector('form');
  const byId = id => document.getElementById(id);
  const send = byId('send'), status = byId('status');
  let token = '', widget, busy = false, done = false;
  function update(value, message) {
    if (done) return;
    token = value;
    send.disabled = busy || !token;
    if (!busy) status.textContent = message;
  }
  function unavailable() {
    if (!done) byId('backup').hidden = false;
    update('', 'The security check could not load. Refresh the page or use the alternate form below.');
  }
  byId('clear').onclick = () => {
    for (const input of form.elements.helpful) input.checked = false;
  };
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (busy || done || !token) return;
    const payload = {
      resource: form.elements.resource.value,
      helpful: Number(form.elements.helpful.value) || null,
      valuable: byId('valuable').value,
      improve: byId('improve').value,
      token
    };
    busy = true;
    send.disabled = true;
    status.textContent = 'Sending…';
    const inputs = form.querySelectorAll('input,textarea,#clear');
    inputs.forEach(el => el.disabled = true);
    let error = 'We couldn’t confirm delivery. Your answers are still here. Please try again later.';
    try {
      const res = await fetch('https://tyme-reader-reviews.willsmynamelb.workers.dev/workshop-feedback', {
        method: 'POST', headers: {'Content-Type':'application/json'}, credentials:'omit',
        redirect:'error', cache:'no-store', body:JSON.stringify(payload), signal:AbortSignal.timeout(15000)
      });
      if (res.status === 201 && (await res.json()).status === 'received') {
        done = true;
        form.reset();
        form.hidden = byId('backup').hidden = true;
        status.textContent = 'Thank you. We received your private feedback.';
        status.focus();
        return;
      }
      if (res.status === 429) error = 'The daily submission limit has been reached. Please try again tomorrow.';
    } catch { /* Never log answers or token. */ }
    busy = false;
    inputs.forEach(el => el.disabled = false);
    byId('backup').hidden = false;
    update('', error);
    status.focus();
    try { window.turnstile.reset(widget); } catch { unavailable(); }
  });
  form.hidden = false;
  byId('backup').hidden = true;
  setTimeout(() => {
    if (!done && !busy && !token) byId('backup').hidden = false;
  }, 10000);
  update('', 'Waiting for the security check…');
  const challenge = document.createElement('script');
  challenge.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
  challenge.onerror = unavailable;
  challenge.onload = () => {
    try {
      // The explicit script is loaded here. Async loaders cannot use ready().
      widget = window.turnstile.render('#check', {
        sitekey: '0x4AAAAAAGmiqx9GwFx9rkhl', action: 'workshop_feedback', size:'compact',
        callback: value => update(value, status.textContent.startsWith('Waiting') ? '' : status.textContent),
        'expired-callback': () => {
          if (!done) byId('backup').hidden = false;
          update('', 'Waiting for a new security check…');
        },
        'error-callback': unavailable
      });
    } catch { unavailable(); }
  };
  document.head.append(challenge);
})();
