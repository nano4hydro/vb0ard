'use strict';
// vb0ard web app: connect screen, the board (with the flip), new message, message generator, schedule,
// saved messages, the 20s break and clear & resend. Talks only to its own vb0ard server (/api/...).
(function () {
  const ICONS = {
    menu: '<path d="M4 7h16M4 12h16M4 17h10"/>',
    send: '<path d="M4 12 20 4l-6 16-3-7-7-1z"/>',
    chev: '<path d="M9 5l7 7-7 7"/>',
    arrow: '<path d="M5 12h14M13 6l6 6-6 6"/>',
    again: '<path d="M20 11a8 8 0 1 0-2.3 5.7"/><path d="M20 5v6h-6"/>',
    more: '<circle cx="5" cy="12" r="1.6"/><circle cx="12" cy="12" r="1.6"/><circle cx="19" cy="12" r="1.6"/>',
    refresh: '<path d="M20 11a8 8 0 1 0-2.3 5.7"/><path d="M20 4v7h-7"/>',
    board: '<path d="M4 5h16v14H4zM4 12h16M10 5v14"/>',
    gen: '<path d="M12 3l2.2 5.8L20 11l-5.8 2.2L12 19l-2.2-5.8L4 11l5.8-2.2z"/>',
    sched: '<path d="M5 6h14v14H5zM5 10h14M9 3v4M15 3v4"/>',
    saved: '<path d="M7 4h10v16l-5-4-5 4z"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    search: '<circle cx="11" cy="11" r="6.5"/><path d="M20 20l-4-4"/>',
    user: '<circle cx="12" cy="8" r="3.5"/><path d="M5 20c1.2-3.6 4-5 7-5s5.8 1.4 7 5"/>',
  };
  const svg = (n, w) => '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="' + (w || 2.4) + '" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + ICONS[n] + '</svg>';

  const store = {
    get(k) { try { return localStorage.getItem(k); } catch (e) { return null; } },
    set(k, v) { try { if (v == null) localStorage.removeItem(k); else localStorage.setItem(k, v); } catch (e) { /* private mode */ } },
  };
  const app = document.getElementById('app');
  const S = { info: null, view: '' };

  function h(tag, attrs) {
    const el = document.createElement(tag);
    if (attrs) {
      for (const k in attrs) {
        const v = attrs[k];
        if (v == null || v === false) continue;
        if (k === 'class') el.className = v;
        else if (k === 'html') el.innerHTML = v;            // only the SVG constants above
        else if (k.slice(0, 2) === 'on') el.addEventListener(k.slice(2), v);
        else if (k === 'value' || k === 'disabled' || k === 'checked') el[k] = v;
        else el.setAttribute(k, v === true ? '' : v);
      }
    }
    for (let i = 2; i < arguments.length; i++) append(el, arguments[i]);
    return el;
  }
  function append(el, c) {
    if (c == null || c === false) return;
    if (Array.isArray(c)) { c.forEach(x => append(el, x)); return; }
    el.append(c.nodeType ? c : document.createTextNode(String(c)));
  }
  const buzz = () => { if (navigator.vibrate) navigator.vibrate(12); };
  const now = () => new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

  // ---------- API ----------
  let reauthing = false;
  function reauth() {
    // the Cloudflare session ended: reload so Cloudflare Access shows its sign-in
    if (reauthing) return;
    reauthing = true;
    // don't loop: if Cloudflare keeps sending back a sign-in we can't use, say so instead
    let last = 0;
    try { last = Number(sessionStorage.getItem('vb0ard.reauth')) || 0; } catch (e) { /* private mode */ }
    if (Date.now() - last < 30000) { showProblem('sign-in didn\'t stick · check the Cloudflare Access app for this address'); return; }
    try { sessionStorage.setItem('vb0ard.reauth', String(Date.now())); } catch (e) { /* private mode */ }
    location.reload();
  }
  async function api(method, path, body) {
    const opt = { method, headers: {}, redirect: 'manual', credentials: 'same-origin' };
    if (body !== undefined) { opt.headers['Content-Type'] = 'application/json'; opt.body = JSON.stringify(body); }
    let r;
    try { r = await fetch('api/' + path, opt); } catch (e) { throw new Error("can't reach your vb0ard"); }
    if (r.type === 'opaqueredirect') { reauth(); throw new Error('signing you in again…'); }
    let j = {};
    try { j = await r.json(); } catch (e) { /* empty */ }
    if (r.status === 401 && j.reauth) { reauth(); throw new Error('signing you in again…'); }
    if (!r.ok) { const e = new Error(j.error || 'http ' + r.status); e.status = r.status; e.body = j; throw e; }
    return j;
  }

  // ---------- pieces ----------
  function logo(big) {
    return h('div', { class: 'logo' + (big ? ' big' : ''), role: 'img', 'aria-label': 'vb0ard' },
      ['V', 'B', '0', 'A', 'R', 'D'].map((c, i) => h('span', { class: 'lt' + (c === '0' ? ' w' : ''), style: 'animation-delay:' + (i * (big ? 110 : 90)) + 'ms', 'aria-hidden': 'true' }, c)));
  }

  function sheet(build) {
    return new Promise(resolve => {
      let m = null;
      const opened = Date.now();
      const done = v => { m.remove(); document.removeEventListener('keydown', onKey); resolve(v); };
      const onKey = e => { if (e.key === 'Escape') done(false); };
      const box = h('div', { class: 'sheet', role: 'dialog', 'aria-modal': 'true' }, h('div', { class: 'grab', 'aria-hidden': 'true' }));
      build(box, done);
      m = h('div', { class: 'scrim', onclick: e => { if (e.target === m && Date.now() - opened > 400) done(false); } }, box);
      document.body.append(m);
      document.addEventListener('keydown', onKey);
      const first = box.querySelector('.btn.go, .btn');
      if (first) first.focus();
    });
  }

  function confirmBox(title, text, okLabel, danger) {
    return sheet((box, done) => {
      const id = 'cb' + Date.now();
      box.setAttribute('aria-labelledby', id);
      box.append(h('h2', { id }, title), h('p', null, text),
        h('button', { class: 'btn ' + (danger ? 'danger' : 'go'), type: 'button', onclick: () => done(true) }, okLabel),
        h('button', { class: 'btn', type: 'button', onclick: () => done(false) }, 'cancel'));
    });
  }

  // ---------- start ----------
  async function boot() {
    let info = null;
    try {
      const r = await fetch('api/info', { redirect: 'manual', credentials: 'same-origin' });
      if (r.type === 'opaqueredirect') return reauth();
      info = await r.json().catch(() => null);
      if (r.status === 401 && info && info.reauth) return reauth();
      if (r.status === 503 && info) return showProblem(info.error);
      if (!r.ok) info = null;
    } catch (e) { info = null; }
    if (!info || info.launcher) return showConnect(info && info.launcher);
    S.info = info;
    store.set('vb0ard.domain', location.host);
    openBoard();
  }

  function showProblem(text) {
    S.view = 'problem';
    hideTabs();
    app.replaceChildren(h('div', { class: 'connect' }, h('div', { class: 'hero' }, h('div', { class: 'glass' }, logo(true)),
      h('p', { class: 'tagline', style: 'color:var(--yellow)' }, text || 'vb0ard isn\'t set up yet'))));
  }

  // The connect screen: "connect your board" + the address. Opens https://<address>/, where Cloudflare
  // Access signs you in. Shown on the vb0ard launcher, or wherever the app can't find its server.
  function showConnect(launcher) {
    S.view = 'connect';
    hideTabs();
    const saved = store.get('vb0ard.domain') || '';
    const input = h('input', {
      id: 'domain', type: 'text', inputmode: 'url', autocomplete: 'url', autocapitalize: 'off', spellcheck: 'false',
      placeholder: 'peck.vb0ard.com', value: launcher || location.host !== saved ? saved : '',
    });
    const err = h('div', { class: 'note bad', role: 'alert' });
    const go = e => {
      e.preventDefault();
      let d = input.value.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '');
      if (!/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+(:\d+)?$/.test(d)) { err.textContent = '! that doesn\'t look like an address · try peck.vb0ard.com'; input.focus(); return; }
      store.set('vb0ard.domain', d);
      buzz();
      location.href = 'https://' + d + '/';
    };
    app.replaceChildren(h('div', { class: 'connect' },
      h('div', { class: 'hero' }, h('div', { class: 'glass' }, logo(true)), h('p', { class: 'tagline' }, 'every message, one satisfying flip.')),
      h('form', { class: 'glass', onsubmit: go, novalidate: true },
        h('h1', null, 'connect your board'),
        h('label', { class: 'lbl', for: 'domain' }, 'your vb0ard address'),
        h('div', { class: 'addr' }, h('span', { 'aria-hidden': 'true' }, 'https://'), input),
        h('button', { class: 'btn go', type: 'submit' }, 'connect', h('span', { html: svg('arrow', 2.6), style: 'display:inline-flex;width:18px;height:18px' })),
        err)));
    if (!input.value) input.focus();
  }

  // ---------- the board ----------
  const VBC = [['red', 63], ['orange', 64], ['yellow', 65], ['green', 66], ['blue', 67], ['violet', 68], ['white', 69], ['black', 70]];
  const DRUM = [0].concat(Array.from({ length: 42 }, (_, i) => i + 1), [44, 46, 47, 48, 49, 50, 52, 53, 54, 55, 56, 59, 60, 62, 63, 64, 65, 66, 67, 68, 69, 70]);
  const reduceMotion = () => window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  function paintFlap(f, c, size) {
    const color = VB.COLORS[c];
    f.style.background = color || '';
    f.className = 'flap' + (c === 62 && size === 'note' ? ' heart' : '');
    f.firstChild.textContent = color ? '' : VB.charOf(c, size);
  }
  function boardLabel(rows, size) {
    const t = rows.map(r => r.map(c => VB.COLORS[c] ? ' ' : (VB.charOf(c, size) || ' ')).join('').trim()).filter(Boolean);
    return 'board: ' + (t.join(' / ') || 'blank');
  }
  function boardEl(rows, size, small) {
    const cols = (rows[0] || []).length || 15;
    const el = h('div', { class: 'vbboard' + (small ? ' small' : '') + (cols > 15 ? ' wide' : ''), style: '--vbcols:' + cols, role: 'img' });
    rows.forEach(row => row.forEach(c => {
      const f = h('span', { class: 'flap' }, h('span', { class: 'ch' }), h('span', { class: 'leaf' }));
      paintFlap(f, c, size);
      el.append(f);
    }));
    el._rows = rows.map(r => r.slice());
    el.setAttribute('aria-label', boardLabel(rows, size));
    return el;
  }
  /** Flip to new rows like the real board: each flap steps through the drum to its character. */
  function flipBoard(el, rows, size) {
    const from = el._rows, flaps = el.children;
    if (!from || from.length !== rows.length || reduceMotion()) { el.replaceWith(boardEl(rows, size)); return; }
    const run = (el._run || 0) + 1;
    el._run = run;
    const cols = rows[0].length;
    rows.flat().forEach((t, i) => {
      const r = Math.floor(i / cols), c = i % cols;
      let pos = Math.max(0, DRUM.indexOf(from[r][c]));
      const to = Math.max(0, DRUM.indexOf(t));
      const n = (to - pos + DRUM.length) % DRUM.length;
      if (!n) return;
      let k = 0;
      const f = flaps[i], leaf = f.lastChild;
      const step = () => {
        if (el._run !== run) return;
        pos = (pos + 1) % DRUM.length; k++;
        leaf.style.background = VB.COLORS[from[r][c]] || '';
        leaf.classList.remove('go'); void leaf.offsetWidth; leaf.classList.add('go');
        paintFlap(f, DRUM[pos], size);
        from[r][c] = DRUM[pos];
        if (k < n) setTimeout(step, k > n - 4 ? 80 : 45);
      };
      setTimeout(step, c * 40 + r * 28 + Math.random() * 100);
    });
    el._rows = from;
    el.setAttribute('aria-label', boardLabel(rows, size));
  }

  // ---------- the 20 second break (the server enforces it; this shows it) ----------
  const W = { until: 0, timer: null };
  const waitLeft = () => Math.max(0, Math.ceil((W.until - Date.now()) / 1000));
  function setWait(ms) {
    W.until = Math.max(W.until, Date.now() + (ms || 0));
    tickWait();
    if (!W.timer && waitLeft() > 0) W.timer = setInterval(tickWait, 250);
  }
  function tickWait() {
    const s = waitLeft(), busy = s > 0;
    document.querySelectorAll('[data-send]').forEach(b => {
      b.classList.toggle('waiting', busy);
      b.disabled = busy || b.dataset.off === '1';
      if (busy) b.textContent = 'flip · ' + s + 's';
      else { b.textContent = ''; b.insertAdjacentHTML('beforeend', svg('send')); b.append(b.dataset.send); }
      b.setAttribute('aria-label', busy ? b.dataset.send + ', available in ' + s + ' seconds' : b.dataset.send);
    });
    document.querySelectorAll('[data-sendicon]').forEach(b => {
      b.classList.toggle('waiting', busy);
      b.disabled = busy;
      if (busy) b.textContent = String(s); else if (!b.querySelector('svg')) b.innerHTML = svg('send');
    });
    const V = S.vb;
    if (V && V.dotEl) {
      V.dotEl.className = 'vbdot' + (busy ? ' busy' : '');
      V.dotTxt.textContent = busy ? 'busy · ' + s + 's' : 'ready';
      V.dotTxt.className = 'st' + (busy ? ' busy' : '');
    }
    if (!busy && W.timer) { clearInterval(W.timer); W.timer = null; }
  }

  async function openBoard() {
    S.view = 'board';
    const V = S.vb = {
      info: null, current: null, editing: null, name: '', text: '', align: 'center', note: '', noteCls: '',
      lib: null, gen: null, sch: null, sfilter: 'all', sform: null, status: null, q: '', tab: store.get('vb0ard.tab') || 'board',
    };
    app.replaceChildren(top(), h('div', { class: 'note' }, 'loading…'));
    try { V.info = await api('GET', 'vestaboard'); } catch (e) { app.replaceChildren(top(), h('div', { class: 'note bad' }, '! ' + e.message)); return; }
    render();
    if (!V.info.ready) return;
    readCurrent();
    api('GET', 'vestaboard/library').then(l => { V.lib = l; if (S.view === 'board') render(); }).catch(() => { V.lib = { mounted: false, holidays: [], error: '' }; });
    loadSchedules();
    clearInterval(S.poll);
    S.poll = setInterval(poll, 4000);
    document.addEventListener('visibilitychange', () => { if (!document.hidden && S.view === 'board') { poll(); readCurrent(true); } });
  }

  // keeps the busy dot, the scheduled line and the board in step with everyone else (and the schedules)
  async function poll() {
    const V = S.vb;
    if (S.view !== 'board' || !V || document.hidden) return;
    try {
      const st = await api('GET', 'vestaboard/status');
      const changed = st.waitMs > Math.max(0, W.until - Date.now()) + 1500;
      if (st.waitMs) setWait(st.waitMs);
      const activeChanged = JSON.stringify(st.active) !== JSON.stringify(V.status && V.status.active);
      V.status = st;
      if (activeChanged) paintActive();
      if (changed || activeChanged) { readCurrent(true); if (activeChanged) loadSchedules(); }
    } catch (e) { /* next time */ }
  }

  function top() {
    const i = S.info || {}, V = S.vb;
    const dot = h('span', { class: 'vbdot' }), txt = h('span', { class: 'st' }, 'ready');
    if (V) { V.dotEl = dot; V.dotTxt = txt; }
    const ready = V && V.info && V.info.ready;
    return h('header', { class: 'top' }, logo(false),
      h('div', { class: 'me' },
        ready ? h('button', { class: 'gbtn stat', type: 'button', 'aria-label': 'board status', onclick: () => goTab('board') }, dot, txt) : null,
        h('button', { class: 'gbtn round', type: 'button', 'aria-label': 'account' + (i.user ? ' · ' + i.user : ''), title: i.user || '', html: svg('user', 2), onclick: openMenu })));
  }

  // ---------- tabs: a floating glass bar, plus a round + for a new message ----------
  const TABS = [['board', 'board'], ['gen', 'generate'], ['sched', 'schedule'], ['saved', 'saved']];
  let tabbar = null;
  function showTabs() {
    const V = S.vb;
    document.body.classList.add('tabs');
    if (!tabbar) {
      tabbar = h('div', { class: 'tabbar-wrap' }, h('div', { class: 'tabbar-in' },
        h('nav', { class: 'tabbar glass', 'aria-label': 'sections' }, TABS.map(t => h('button', {
          class: 'tab', type: 'button', 'data-tab': t[0], onclick: () => goTab(t[0]),
        }, h('span', { html: svg(t[0], 2), style: 'display:inline-flex' }), h('span', null, t[1])))),
        h('button', { class: 'fab', type: 'button', 'aria-label': 'new message', html: svg('plus', 2.4), onclick: newMessage })));
      document.body.append(tabbar);
    }
    tabbar.hidden = false;
    tabbar.querySelectorAll('.tab').forEach(b => { if (b.dataset.tab === V.tab) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current'); });
  }
  function hideTabs() {
    document.body.classList.remove('tabs');
    if (tabbar) tabbar.hidden = true;
  }
  function goTab(t) {
    const V = S.vb;
    if (!V || !V.info || !V.info.ready) return;
    const same = V.tab === t;
    V.tab = t;
    store.set('vb0ard.tab', t);
    if (!same) { render(); window.scrollTo({ top: 0 }); } else window.scrollTo({ top: 0, behavior: 'smooth' });
    buzz();
  }
  function newMessage() {
    const V = S.vb;
    if (!V || !V.info || !V.info.ready) return;
    V.editing = null; V.text = ''; V.name = '';
    V.tab = 'board'; store.set('vb0ard.tab', 'board');
    render();
    const ta = document.getElementById('vb-text');
    if (ta) { ta.scrollIntoView({ block: 'center', behavior: 'smooth' }); ta.focus({ preventScroll: true }); }
  }

  // ---------- toast (what just happened, on any tab) ----------
  let toastEl = null, toastT = 0;
  function toast(t, cls) {
    if (!toastEl) { toastEl = h('div', { class: 'toast', role: 'status', 'aria-live': 'polite' }); document.body.append(toastEl); }
    toastEl.textContent = t;
    toastEl.className = 'toast on' + (cls ? ' ' + cls : '');
    clearTimeout(toastT);
    toastT = setTimeout(() => { toastEl.className = 'toast' + (cls ? ' ' + cls : ''); }, cls === 'bad' || cls === 'warn' ? 6000 : 3500);
  }

  function openMenu() {
    const i = S.info || {}, V = S.vb || {}, b = V.info || {};
    sheet((box, done) => {
      box.setAttribute('aria-label', 'menu');
      box.append(
        h('div', { class: 'kv' }, 'signed in', h('b', null, i.user || '—')),
        h('div', { class: 'kv' }, 'board', h('b', null, b.ready ? (b.size === 'flagship' ? 'flagship · 6×22' : 'note · 3×15') + ' · ' + (b.mode === 'cloud' ? 'cloud' : 'local') + ' api' : 'not connected')),
        h('div', { class: 'kv' }, 'address', h('b', null, location.host)),
        h('div', { class: 'kv' }, 'settings', h('b', null, { primary: 'hydrocloud · primary', backup: 'hydrocloud · backup', cache: 'hydrocloud · last known' }[b.console] || 'waiting for hydrocloud')),
        h('div', { class: 'kv' }, 'vb0ard', h('b', null, 'v' + (i.version || '?') + ' · ' + (i.build || ''))),
        h('button', { class: 'btn', type: 'button', onclick: () => { done(true); showConnect(true); } }, 'switch board'),
        i.logout ? h('a', { class: 'btn danger', href: i.logout, style: 'text-decoration:none' }, 'sign out') : null,
        h('button', { class: 'btn', type: 'button', onclick: () => done(false) }, 'close'));
    });
  }

  async function readCurrent(quiet) {
    const V = S.vb;
    if (!quiet || !Array.isArray(V.current)) { V.current = 'loading'; paintCurrent(); }
    try {
      const r = await api('GET', 'vestaboard/current');
      if (r.waitMs) setWait(r.waitMs);
      V.status = { waitMs: r.waitMs, active: r.active, clock: r.clock };
      showRows(r.characters);
      paintActive();
    } catch (e) { if (!Array.isArray(V.current)) { V.current = { error: e.message }; paintCurrent(); } }
  }
  function showRows(rows) {
    const V = S.vb;
    const el = V.curEl && V.curEl.querySelector('.vbboard');
    const same = Array.isArray(V.current) && JSON.stringify(V.current) === JSON.stringify(rows);
    V.current = rows;
    if (same) return;
    if (el) flipBoard(el, rows, V.info.size); else paintCurrent();
  }
  function paintCurrent() {
    const V = S.vb;
    if (!V || !V.curEl || !V.curEl.isConnected) return;
    const blank = () => VB.layout('', V.info.size).rows;
    if (V.current === 'loading') V.curEl.replaceChildren(boardEl(blank(), V.info.size));
    else if (V.current && V.current.error) V.curEl.replaceChildren(boardEl(blank(), V.info.size), h('div', { class: 'note bad', style: 'margin-top:8px' }, '! ' + V.current.error));
    else if (Array.isArray(V.current)) V.curEl.replaceChildren(boardEl(V.current, V.info.size));
  }

  const clockTime = t => new Date(t).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  const whenText = t => {
    const d = new Date(t), today = new Date(), tm = new Date(Date.now() + 86400000);
    const day = d.toDateString() === today.toDateString() ? 'today' : d.toDateString() === tm.toDateString() ? 'tomorrow'
      : d.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' });
    return day + ' ' + clockTime(t);
  };

  function paintActive() {
    const V = S.vb;
    if (!V || !V.activeEl) return;
    const a = V.status && V.status.active;
    const info = V.info;
    if (!a) {
      V.activeEl.replaceChildren(V.status && V.status.clock ? 'showing date and time' : '');
      V.activeEl.parentNode.hidden = !(V.status && V.status.clock);
      return;
    }
    V.activeEl.parentNode.hidden = false;
    V.activeEl.replaceChildren(
      h('span', null, 'scheduled · until ' + clockTime(a.endsAt)),
      h('button', {
        class: 'endnow', type: 'button',
        onclick: async () => {
          if (!(await confirmBox('end "' + a.label + '" now?', 'The board ' + (a.after === 'clock' ? 'shows the date and time.' : 'goes back to the previous message.'), 'end now'))) return;
          try { V.status = await api('POST', 'vestaboard/schedules/end'); paintActive(); setTimeout(() => readCurrent(true), 1500); } catch (e) { note('! ' + e.message, 'bad'); }
        },
      }, 'end now'));
  }

  function note(t, cls) { toast(t, cls); }

  function render() {
    const V = S.vb, info = V.info;
    const parts = [top()];
    V.curEl = null; V.activeEl = null; V.schEl = null;
    if (info.ready) {
      if (!TABS.some(t => t[0] === V.tab)) V.tab = 'board';
      if (V.tab === 'board') {
        V.curEl = h('div');
        V.activeEl = h('span', { class: 'right' });
        parts.push(
          h('div', { class: 'bezel' }, V.curEl, h('div', { class: 'info' },
            h('span', null, (info.size === 'flagship' ? 'flagship · 6×22' : 'note · 3×15') + ' · ' + (info.mode === 'cloud' ? 'cloud' : 'local')),
            h('span', null, location.host))),
          h('div', { class: 'vbstate', 'aria-live': 'polite' }, V.activeEl),
          composeSection());
      } else if (V.tab === 'gen') {
        parts.push(h('div', { class: 'ltitle' }, h('h1', null, 'generate'), h('span', null, 'from your message library')), generatorSection());
      } else if (V.tab === 'sched') {
        parts.push(h('div', { class: 'ltitle' }, h('h1', null, 'schedule'), h('span', null, V.sch && V.sch.list ? V.sch.list.length + ' pending' : '')), scheduleSection());
      } else {
        parts.push(...savedTab());
      }
      showTabs();
    } else {
      hideTabs();
      parts.push(h('div', { class: 'bezel' }, boardEl(VB.layout('NOT CONNECTED', info.size || 'note').rows, info.size || 'note')),
        h('p', { class: 'note warn' }, '! ' + (info.why || 'the board connection is set up in the hydrocloud console')),
        h('p', { class: 'note' }, 'checking again in a few seconds…'));
      clearTimeout(S.retry);
      S.retry = setTimeout(() => { if (S.view === 'board' && !S.vb.info.ready) openBoard(); }, 10000);
    }
    app.replaceChildren(...parts);
    paintCurrent();
    paintActive();
    tickWait();
  }

  // a glass card with a title and a short summary on the right
  function fold(key, title, summary, open, body) {
    const id = 'card-' + key;
    return h('section', { class: 'card glass', 'aria-labelledby': id },
      h('header', null, h('h2', { id }, title), summary ? h('span', { class: 'sum' }, summary) : null),
      body);
  }

  function sendBtn(label, onclick, extra) {
    return h('button', Object.assign({ class: 'btn go', type: 'button', 'data-send': label, onclick }, extra || {}));
  }

  // ---------- new message ----------
  function composeSection() {
    const V = S.vb, size = V.info.size, dims = VB.SIZES[size];
    const preview = h('div');
    const meta = h('div', { class: 'note' });
    const lines = h('span');
    const ta = h('textarea', {
      class: 'in', id: 'vb-text', rows: String(Math.min(dims.rows, 4)), placeholder: 'type it · {red} adds a red tile', value: V.text,
      autocomplete: 'off', spellcheck: 'true', 'aria-label': 'message',
      oninput: () => { V.text = ta.value; draw(); },
    });
    let flipB, saveB;
    const draw = () => {
      const l = VB.layout(V.text, size, V.align);
      preview.replaceChildren(boardEl(l.rows, size, true));
      const used = l.rows.filter(r => r.some(c => c)).length;
      lines.textContent = l.empty ? '' : l.overflow ? 'too long' : used + ' of ' + dims.rows + ' lines';
      const bits = [];
      if (l.overflow) bits.push('too long · ' + dims.rows + ' lines of ' + dims.cols + ' max');
      if (l.unsupported.length) bits.push("the board can't show " + l.unsupported.join(' '));
      meta.textContent = bits.length ? '! ' + bits.join(' · ') : V.editing ? 'editing "' + ((V.info.saved.find(m => m.id === V.editing) || {}).name || '') + '"' : '';
      meta.className = 'note' + (bits.length ? ' warn' : '');
      const off = l.overflow || l.empty;
      flipB.dataset.off = off ? '1' : '0';
      flipB.disabled = off || waitLeft() > 0;
      saveB.disabled = off;
    };
    const insert = tag => {
      const a = ta.selectionStart == null ? ta.value.length : ta.selectionStart, z = ta.selectionEnd == null ? a : ta.selectionEnd;
      ta.value = ta.value.slice(0, a) + tag + ta.value.slice(z);
      ta.selectionStart = ta.selectionEnd = a + tag.length;
      ta.focus();
      V.text = ta.value; draw();
    };
    const chips = h('div', { class: 'chips', role: 'group', 'aria-label': 'add a color tile' },
      VBC.map(c => h('button', { type: 'button', class: 'chip', title: c[0], 'aria-label': c[0] + ' tile', style: 'background:' + VB.COLORS[c[1]], onclick: () => insert('{' + c[0] + '}') })),
      size === 'note'
        ? h('button', { type: 'button', class: 'chip txt', 'aria-label': 'heart', onclick: () => insert('{heart}') }, '♥')
        : h('button', { type: 'button', class: 'chip txt', 'aria-label': 'degree sign', onclick: () => insert('°') }, '°'));
    const align = h('div', { class: 'seg inline', role: 'radiogroup', 'aria-label': 'alignment' },
      [['center', 'center'], ['left', 'left']].map(a => h('button', {
        type: 'button', role: 'radio', class: V.align === a[0] ? 'sel' : '', 'aria-checked': String(V.align === a[0]),
        onclick: e => { V.align = a[0]; Array.from(e.currentTarget.parentNode.children).forEach(x => { const on = x === e.currentTarget; x.classList.toggle('sel', on); x.setAttribute('aria-checked', String(on)); }); draw(); },
      }, a[1])));
    flipB = sendBtn('flip it', () => send({ text: V.text, align: V.align }));
    saveB = h('button', { class: 'btn', type: 'button', onclick: save }, V.editing ? 'update' : 'save');
    const s = fold('compose', V.editing ? 'edit message' : 'new message', lines, true, [
      h('label', { class: 'lbl', for: 'vb-text' }, 'type it · {red} adds a red tile'),
      ta, chips,
      V.editing ? h('div', null, h('label', { class: 'lbl', for: 'vb-name' }, 'name'),
        h('input', { class: 'in', id: 'vb-name', type: 'text', autocomplete: 'off', value: V.name, maxlength: '40', style: 'margin-top:6px', oninput: e => { V.name = e.target.value; } })) : null,
      h('div', { class: 'row' }, h('div', { style: 'flex:none' }, align), h('span', { class: 'lbl', style: 'text-align:right' }, 'preview')),
      preview,
      h('div', { class: 'acts' },
        V.editing ? h('button', { class: 'btn', type: 'button', onclick: () => { V.editing = null; V.text = ''; render(); } }, 'cancel') : null,
        saveB, flipB),
      meta]);
    draw();
    return s;
  }

  // ---------- message generator (the .txt files in the message library) ----------
  function generatorSection() {
    const V = S.vb, size = V.info.size, lib = V.lib;
    if (!lib) return fold('gen', 'message generator', 'loading…', false, h('div', { class: 'note' }, 'loading…'));
    const list = lib.holidays || [];
    if (!lib.mounted || !list.length) {
      return fold('gen', 'message generator', lib.mounted ? 'no files' : 'not set up', false,
        h('div', { class: 'note' }, lib.mounted ? 'no .txt files in the message library yet · add Christmas.txt with one message per line'
          : (lib.error || 'no message library yet · it\'s set up in the hydrocloud console')));
    }
    if (!V.genCat || !list.some(x => x.name === V.genCat)) V.genCat = list[0].name;
    const sel = h('select', { class: 'in', id: 'vb-cat', onchange: e => { V.genCat = e.target.value; V.gen = null; generate(); } },
      list.map(x => h('option', { value: x.name }, x.name + ' · ' + x.fits)));
    sel.value = V.genCat;
    const msg = h('div', { class: 'note' });
    const say = (t, c) => { msg.textContent = t; msg.className = 'note' + (c ? ' ' + c : ''); };
    async function generate() {
      try {
        V.gen = await api('GET', 'vestaboard/holiday?name=' + encodeURIComponent(V.genCat) + (V.gen ? '&exclude=' + V.gen.line : ''));
        V.open_gen = true;
        buzz();
        render();
      } catch (e) { say('! ' + e.message, 'bad'); }
    }
    const g = V.gen;
    const flipB = sendBtn('flip', () => g ? send({ text: g.text }, g.holiday) : say('! generate a message first', 'bad'));
    if (!g) { flipB.dataset.off = '1'; flipB.disabled = true; }
    return fold('gen', 'message generator', g ? V.genCat.toLowerCase() : V.genCat.toLowerCase() + ' · ' + (list.find(x => x.name === V.genCat) || {}).fits, false, [
      h('label', { class: 'lbl', for: 'vb-cat' }, 'category · from your message library'),
      sel,
      boardEl(VB.layout(g ? g.text : '', size).rows, size, true),
      h('div', { class: 'note' }, g ? 'message ' + (g.index || g.line) + ' of ' + g.total + (g.skipped ? ' · ' + g.skipped + ' too long to fit' : '') : 'press generate for a random message'),
      h('div', { class: 'acts' },
        h('button', { class: 'btn ghost', type: 'button', html: svg('again', 2.6), onclick: generate }, g ? 'again' : 'generate'),
        g ? h('button', { class: 'btn', type: 'button', onclick: async () => {
          const saved = V.info.saved.concat([{ name: g.text.replace(/\{[^}]*\}/g, '').replace(/\n/g, ' ').trim().slice(0, 24) || g.holiday, text: g.text, align: 'center' }]);
          await putSaved(saved);
          note('$ saved', 'ok');
        } }, 'save') : null,
        flipB),
      msg]);
  }

  // ---------- schedule (runs on the vb0ard server; everyone's schedules) ----------
  async function loadSchedules() {
    const V = S.vb;
    try { V.sch = await api('GET', 'vestaboard/schedules'); } catch (e) { V.sch = { list: [], error: e.message }; }
    if (S.view !== 'board') return;
    if (V.schEl && V.schEl.isConnected) V.schEl.replaceWith(scheduleSection());
    else if (V.tab === 'saved' && V.upEl && V.upEl.isConnected) V.upEl.replaceWith(comingUp());
  }

  const pad2 = n => String(n).padStart(2, '0');
  const isoDay = t => { const x = new Date(t); return x.getFullYear() + '-' + pad2(x.getMonth() + 1) + '-' + pad2(x.getDate()); };
  const REPEAT_LIMIT = { once: Infinity, daily: 1440, weekdays: 1440, weekly: 10080, yearly: 525600 };
  const fmtLen = m => { const d = Math.floor(m / 1440), hh = Math.floor((m % 1440) / 60), mm = m % 60; return [d ? d + ' d' : '', hh ? hh + ' h' : '', mm ? mm + ' min' : ''].filter(Boolean).join(' '); };
  const localMs = (d, t) => { const x = new Date(d + 'T' + t); return isNaN(x) ? null : x.getTime(); };

  function newForm() {
    const V = S.vb, t = new Date(Date.now() + 86400000);
    return {
      id: null, kind: V.info.saved.length ? 'saved' : 'text', saved: (V.info.saved[0] || {}).id || '', text: '', align: 'center',
      holiday: ((V.lib && V.lib.holidays) || [])[0] ? V.lib.holidays[0].name : '',
      startDate: isoDay(t), startTime: '18:00', repeat: 'once', until: true, endDate: isoDay(t), endTime: '19:00', after: 'prev',
    };
  }

  function checkForm(f) {
    const size = S.vb.info.size;
    const s = localMs(f.startDate, f.startTime);
    if (f.kind === 'saved' && !f.saved) return { error: 'pick a saved message', field: 'message' };
    if (f.kind === 'text') {
      const l = VB.layout(f.text, size, f.align);
      if (l.empty) return { error: 'type a message', field: 'message' };
      if (l.overflow) return { error: 'too long · ' + VB.SIZES[size].rows + ' lines of ' + VB.SIZES[size].cols + ' max', field: 'message' };
    }
    if (f.kind === 'holiday' && !f.holiday) return { error: 'pick a category', field: 'message' };
    if (!s) return { error: 'pick a start date and time', field: 'start' };
    if (f.repeat === 'once' && s < Date.now() - 60000 && !f.id) return { error: 'the start is in the past', field: 'start' };
    if (f.until) {
      const e = localMs(f.endDate, f.endTime);
      if (!e) return { error: 'pick an end date and time', field: 'end' };
      const m = Math.round((e - s) / 60000);
      if (m <= 0) return { error: 'the end has to be after the start', field: 'end' };
      if (m >= REPEAT_LIMIT[f.repeat]) return { error: 'a ' + f.repeat + ' schedule repeats before it would end · keep it under ' + fmtLen(REPEAT_LIMIT[f.repeat]), field: 'end' };
      return { ok: true, len: 'shows for ' + fmtLen(m) + (f.repeat !== 'once' ? ' each time' : '') };
    }
    return { ok: true, len: 'stays up until something else is sent' };
  }

  function scheduleSection() {
    const V = S.vb;
    if (!V.sform) V.sform = newForm();
    const f = V.sform, sch = V.sch;
    const redraw = () => { V.schEl.replaceWith(scheduleSection()); };
    const seg = (opts, cur, set, label) => h('div', { class: 'seg', role: 'radiogroup', 'aria-label': label }, opts.map(o => h('button', {
      type: 'button', role: 'radio', class: cur === o[0] ? 'sel' : '', 'aria-checked': String(cur === o[0]), onclick: () => { set(o[0]); redraw(); },
    }, o[1])));
    const err = h('div', { class: 'note bad', role: 'alert' });
    const len = h('div', { class: 'note ok' });
    const msg = h('div', { class: 'note' });
    const addBtn = h('button', { class: 'btn go', type: 'button', onclick: async () => {
      const c = checkForm(f);
      if (!c.ok) return;
      const body = {
        source: f.kind === 'saved' ? { kind: 'saved', saved: f.saved } : f.kind === 'text' ? { kind: 'text', text: f.text, align: f.align } : { kind: 'holiday', holiday: f.holiday },
        repeat: f.repeat, startDate: f.startDate, startTime: f.startTime, until: f.until, endDate: f.endDate, endTime: f.endTime, after: f.after,
      };
      try {
        await api(f.id ? 'PUT' : 'POST', 'vestaboard/schedules' + (f.id ? '/' + f.id : ''), body);
        V.sform = newForm();
        V.schMsg = ['$ ' + (f.id ? 'updated' : 'scheduled'), 'ok'];
        buzz();
        loadSchedules();
      } catch (e) { err.textContent = '! ' + e.message; }
    } }, f.id ? 'update schedule' : 'schedule it');
    const check = () => {
      const c = checkForm(f);
      err.textContent = c.ok ? '' : '! ' + c.error;
      len.textContent = c.ok ? c.len : '';
      addBtn.disabled = !c.ok;
      ['vs-sd', 'vs-st'].forEach(id => { const x = document.getElementById(id); if (x) x.classList.toggle('bad', !c.ok && c.field === 'start'); });
      ['vs-ed', 'vs-et'].forEach(id => { const x = document.getElementById(id); if (x) x.classList.toggle('bad', !c.ok && c.field === 'end'); });
    };
    const inp = (id, type, key, label) => h('div', null,
      h('label', { class: 'lbl', for: id }, label),
      h('input', {
        class: 'in', id, type, value: f[key], style: 'margin-top:6px',
        oninput: e => {
          f[key] = e.target.value;
          if (key === 'startDate' && f.until && localMs(f.endDate, f.endTime) < localMs(f.startDate, f.startTime)) { f.endDate = f.startDate; const ed = document.getElementById('vs-ed'); if (ed) ed.value = f.endDate; }
          check();
        },
      }));
    let pick;
    if (f.kind === 'saved') {
      if (V.info.saved.length && !V.info.saved.some(m => m.id === f.saved)) f.saved = V.info.saved[0].id;
      pick = V.info.saved.length ? h('select', { class: 'in', 'aria-label': 'saved message', onchange: e => { f.saved = e.target.value; check(); } },
        V.info.saved.map(m => h('option', { value: m.id }, m.name))) : h('div', { class: 'empty' }, 'no saved messages yet');
      if (pick.tagName === 'SELECT') pick.value = f.saved;
    } else if (f.kind === 'text') {
      pick = h('input', { class: 'in up', type: 'text', value: f.text, placeholder: 'happy birthday {red}', 'aria-label': 'message', oninput: e => { f.text = e.target.value; check(); } });
    } else {
      const hl = (V.lib && V.lib.holidays) || [];
      if (hl.length && !hl.some(x => x.name === f.holiday)) f.holiday = hl[0].name;
      pick = hl.length ? h('div', null, h('select', { class: 'in', 'aria-label': 'category', onchange: e => { f.holiday = e.target.value; check(); } }, hl.map(x => h('option', { value: x.name }, x.name))),
        h('div', { class: 'note', style: 'margin-top:6px' }, 'a random message goes up each time')) : h('div', { class: 'empty' }, 'no message library yet');
      if (hl.length) pick.firstChild.value = f.holiday;
    }
    const sw = h('button', { type: 'button', class: 'sw' + (f.until ? ' on' : ''), role: 'switch', 'aria-checked': String(f.until), 'aria-labelledby': 'vs-ul', onclick: () => { f.until = !f.until; redraw(); } });
    if (V.schMsg) { msg.textContent = V.schMsg[0]; msg.className = 'note ' + V.schMsg[1]; V.schMsg = null; }

    let listEl;
    if (!sch) listEl = h('div', { class: 'note' }, 'loading…');
    else if (sch.error) listEl = h('div', { class: 'note bad' }, '! ' + sch.error);
    else {
      const show = sch.list.filter(x => V.sfilter === 'all' || (V.sfilter === 'mine' && x.mine) || (V.sfilter === 'repeat' && x.repeat !== 'once'));
      listEl = h('div', null,
        seg([['all', 'everyone'], ['mine', 'mine'], ['repeat', 'repeating']], V.sfilter, v => { V.sfilter = v; }, 'show'),
        show.length ? show.map(x => h('div', { class: 'sch' },
          h('div', { class: 'w' }, whenText(x.next) + (x.repeat !== 'once' ? ' · ' + x.repeat : '')),
          h('div', { class: 'm' }, x.label),
          h('div', { class: 'd' }, x.durationMin ? 'until ' + (isoDay(x.end) === isoDay(x.next) ? clockTime(x.end) : whenText(x.end)) + ' (' + fmtLen(x.durationMin) + ') · then ' + (x.after === 'clock' ? 'date and time' : 'previous message') : 'stays until something else is sent'),
          h('div', { class: 'a' },
            h('span', { class: 'by' + (x.mine ? ' me' : ''), title: x.by }, x.mine ? 'you' : String(x.by).split('@')[0]),
            h('span', { style: 'flex:1' }),
            h('button', { class: 'btn small', type: 'button', onclick: () => {
              V.sform = {
                id: x.id, kind: x.source.kind, saved: x.source.saved || '', text: x.source.text || '', align: x.source.align || 'center', holiday: x.source.holiday || '',
                startDate: x.startDate, startTime: x.startTime, repeat: x.repeat, until: !!x.durationMin, endDate: x.endDate || x.startDate, endTime: x.endTime || x.startTime, after: x.after || 'prev',
              };
              V.open_sch = true;
              redraw();
            } }, 'edit'),
            h('button', { class: 'btn small danger', type: 'button', onclick: async () => {
              if (!(await confirmBox('delete this schedule?', '"' + x.label + '"' + (x.mine ? '' : ', made by ' + x.by) + ' won\'t go up.', 'delete', true))) return;
              try { await api('DELETE', 'vestaboard/schedules/' + x.id); loadSchedules(); } catch (e) { note('! ' + e.message, 'bad'); }
            } }, 'delete'))))
          : h('div', { class: 'empty', style: 'padding:10px 0' }, 'nothing here'));
    }
    V.schEl = fold('sch', f.id ? 'edit schedule' : 'new schedule', sch && sch.list ? sch.list.length + ' pending' : '', !!f.id, [
      h('span', { class: 'lbl' }, 'message'),
      seg([['saved', 'saved'], ['text', 'type'], ['holiday', 'generator']], f.kind, v => { f.kind = v; }, 'message'),
      pick,
      h('div', { class: 'row' }, inp('vs-sd', 'date', 'startDate', 'starts'), inp('vs-st', 'time', 'startTime', 'at')),
      h('div', { class: 'switchrow' }, h('span', { class: 'lbl' }, 'repeat'), h('span')),
      h('div', { class: 'pills' }, ['once', 'daily', 'weekdays', 'weekly', 'yearly'].map(r => h('button', {
        type: 'button', class: 'pill' + (f.repeat === r ? ' sel' : ''), 'aria-pressed': String(f.repeat === r), onclick: () => { f.repeat = r; redraw(); },
      }, r))),
      h('div', { class: 'switchrow' }, h('span', { id: 'vs-ul' }, 'show until'), sw),
      f.until ? [
        h('div', { class: 'row' }, inp('vs-ed', 'date', 'endDate', 'ends'), inp('vs-et', 'time', 'endTime', 'at')),
        h('span', { class: 'lbl' }, 'then show'),
        seg([['prev', 'previous message'], ['clock', 'date and time']], f.after, v => { f.after = v; }, 'then show')] : null,
      len, err,
      h('div', { class: 'acts' }, f.id ? h('button', { class: 'btn', type: 'button', onclick: () => { V.sform = newForm(); redraw(); } }, 'cancel') : null, addBtn),
      msg,
      h('div', { class: 'divider' }),
      h('div', { class: 'sec' }, 'pending · everyone', h('span', { class: 'r' }, 'runs on the server')),
      listEl]);
    if (f.id) V.open_sch = true;
    setTimeout(check, 0);
    return V.schEl;
  }

  // ---------- sending ----------
  async function send(body, label) {
    const s = waitLeft();
    if (s > 0) return note('! the board needs a 20s break between messages · ' + s + 's to go', 'bad');
    note('flipping…');
    buzz();
    try {
      const r = await api('POST', 'vestaboard/send', body);
      setWait(r.waitMs || 20000);
      if (S.vb.status) { S.vb.status.active = null; S.vb.status.clock = false; paintActive(); }
      showRows(r.characters);
      note('$ flipped' + (label ? ' "' + label + '"' : '') + ' · ' + now(), 'ok');
    } catch (e) {
      if (e.body && e.body.waitMs) setWait(e.body.waitMs);
      if (e.body && e.body.sameMessage) return askReset(body, label);
      note('! ' + e.message, 'bad');
    }
  }

  // The board answered "already showing this" (409), even if a flap stuck. Offer clear & resend.
  async function askReset(body, label) {
    note('! that message is already on the board', 'warn');
    const ok = await sheet((box, done) => {
      box.setAttribute('aria-labelledby', 'rs-t');
      box.append(
        h('div', { class: 'fliprow', 'aria-hidden': 'true' },
          h('span', { class: 'tile stuck' }, 'M'), h('span', { html: svg('arrow') }), h('span', { class: 'tile' }), h('span', { html: svg('arrow') }), h('span', { class: 'tile' }, 'W')),
        h('h2', { id: 'rs-t' }, 'already on the board'),
        h('p', null, 'The board says this message is up already. If a tile didn\'t flip right, vb0ard can clear the board, wait 15 seconds, and send it again.'),
        h('button', { class: 'btn go', type: 'button', html: svg('again', 2.6), onclick: () => done(true) }, 'clear & resend'),
        h('button', { class: 'btn', type: 'button', onclick: () => done(false) }, 'leave it'),
        h('div', { class: 'note center' }, 'busy for everyone until it\'s back up'));
    });
    if (!ok) return note('$ left as it is');
    buzz();
    setWait(35000);
    const until = Date.now() + 15000;
    const tick = setInterval(() => {
      const s = Math.max(0, Math.ceil((until - Date.now()) / 1000));
      note(s > 0 ? 'board cleared · flipping it back in ' + s + 's' : 'flipping…');
    }, 250);
    try {
      const r = await api('POST', 'vestaboard/reset', body);
      setWait(r.waitMs || 35000);
      if (S.vb.status) { S.vb.status.active = null; S.vb.status.clock = false; paintActive(); }
      showRows(r.characters.map(row => row.map(() => 0)));
      await new Promise(done => setTimeout(done, (r.sendsInMs || 15000) + 1200));
      clearInterval(tick);
      showRows(r.characters);
      note('$ cleared and resent' + (label ? ' "' + label + '"' : '') + ' · ' + now(), 'ok');
    } catch (e) {
      clearInterval(tick);
      if (e.body && e.body.waitMs) setWait(e.body.waitMs);
      note('! ' + e.message, 'bad');
    }
  }

  // ---------- saved ----------
  async function save() {
    const V = S.vb;
    const saved = V.info.saved.slice();
    if (V.editing) {
      const i = saved.findIndex(m => m.id === V.editing);
      if (i >= 0) saved[i] = Object.assign({}, saved[i], { text: V.text, align: V.align, name: V.name.trim() || saved[i].name });
    } else {
      const first = V.text.replace(/\{[^}]*\}/g, '').trim().split('\n')[0].slice(0, 24);
      saved.push({ name: first || 'message', text: V.text, align: V.align });
    }
    try {
      V.info = await api('PUT', 'vestaboard', { saved });
      V.editing = null; V.text = '';
      note('$ saved', 'ok');
      render();
    } catch (e) { note('! ' + e.message, 'bad'); }
  }

  function dots(text) {
    const colors = [];
    VB.layout(text, S.vb.info.size).rows.flat().forEach(c => { if (VB.COLORS[c] && colors.indexOf(VB.COLORS[c]) < 0) colors.push(VB.COLORS[c]); });
    return [0, 1, 2].map(i => h('i', { style: colors[i] ? 'background:' + colors[i] : '' }));
  }

  function savedSection() {
    const V = S.vb, list = V.info.saved;
    const menu = m => sheet((box, done) => {
      box.setAttribute('aria-label', m.name);
      box.append(
        h('h2', null, m.name),
        boardEl(VB.layout(m.text, V.info.size, m.align).rows, V.info.size, true),
        h('button', { class: 'btn', type: 'button', onclick: () => { done(true); V.editing = m.id; V.name = m.name; V.text = m.text; V.align = m.align; V.tab = 'board'; store.set('vb0ard.tab', 'board'); render(); const ta = document.getElementById('vb-text'); if (ta) { ta.scrollIntoView({ block: 'center' }); ta.focus({ preventScroll: true }); } } }, 'edit'),
        h('button', { class: 'btn danger', type: 'button', onclick: async () => {
          done(true);
          if (!(await confirmBox('delete "' + m.name + '"?', 'Schedules that send it will stop working.', 'delete', true))) return;
          await putSaved(list.filter(x => x.id !== m.id));
        } }, 'delete'),
        h('button', { class: 'btn', type: 'button', onclick: () => done(false) }, 'close'));
    });
    const q = (V.q || '').trim().toUpperCase();
    const shown = q ? list.filter(m => (m.name + ' ' + m.text).toUpperCase().includes(q)) : list;
    return h('section', { class: 'group glass', 'aria-label': 'saved messages' },
      shown.length ? shown.map(m => h('div', { class: 'srow' },
        h('div', { class: 'dots', 'aria-hidden': 'true' }, dots(m.text)),
        h('div', { class: 't' }, h('b', null, m.name), h('span', null, m.text.replace(/\n/g, ' · '))),
        h('button', { class: 'more', type: 'button', 'aria-label': 'more for ' + m.name, html: svg('more'), onclick: () => menu(m) }),
        h('button', { class: 'send', type: 'button', 'aria-label': 'flip ' + m.name, 'data-sendicon': '1', html: svg('send'), onclick: () => send({ saved: m.id }, m.name) })))
        : h('div', { class: 'empty' }, q ? 'nothing matches "' + V.q.trim() + '"' : 'nothing saved yet · write a message and press save'));
  }

  function savedTab() {
    const V = S.vb;
    let listEl = savedSection();
    const input = h('input', {
      id: 'vb-q', type: 'search', placeholder: 'search', autocomplete: 'off', value: V.q || '',
      oninput: e => { V.q = e.target.value; const n = savedSection(); listEl.replaceWith(n); listEl = n; tickWait(); },
    });
    return [
      h('div', { class: 'ltitle' }, h('h1', null, 'saved'), h('span', null, V.info.saved.length + ' message' + (V.info.saved.length === 1 ? '' : 's'))),
      V.info.saved.length > 3 ? h('label', { class: 'search clear', for: 'vb-q' }, h('span', { html: svg('search', 2.2), style: 'display:inline-flex' }), h('span', { class: 'sr' }, 'search saved'), input) : null,
      listEl,
      comingUp()];
  }

  // the next few schedules, read-only; the schedule tab has the rest
  function comingUp() {
    const V = S.vb, sch = V.sch;
    const list = sch && sch.list ? sch.list.slice(0, 3) : [];
    V.upEl = h('div', { style: 'display:flex;flex-direction:column;gap:12px' },
      h('div', { class: 'ltitle', style: 'padding-top:10px' }, h('h1', { style: 'font-size:22px' }, 'coming up'),
        h('span', null, sch && sch.list ? sch.list.length + ' pending · everyone' : '')),
      list.length ? list.map(x => h('button', { class: 'sch card glass', type: 'button', style: 'text-align:left;color:inherit;font:inherit', onclick: () => goTab('sched') },
        h('span', { class: 'w' }, h('span', null, whenText(x.next) + (x.repeat !== 'once' ? ' · ' + x.repeat : '')), h('span', { class: 'by' + (x.mine ? ' me' : '') }, x.mine ? 'you' : String(x.by).split('@')[0])),
        h('span', { class: 'm' }, x.label),
        h('span', { class: 'd' }, x.durationMin ? 'until ' + (isoDay(x.end) === isoDay(x.next) ? clockTime(x.end) : whenText(x.end)) + ' · then ' + (x.after === 'clock' ? 'date and time' : 'previous message') : 'stays until something else is sent')))
        : h('div', { class: 'note' }, sch ? 'nothing scheduled' : 'loading…'));
    return V.upEl;
  }

  async function putSaved(saved) {
    try { S.vb.info = await api('PUT', 'vestaboard', { saved }); render(); }
    catch (e) { note('! ' + e.message, 'bad'); }
  }

  // ---------- go ----------
  if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
    navigator.serviceWorker.register('sw.js').catch(() => { /* optional */ });
  }
  boot();
})();
