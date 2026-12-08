/* Kebbe Analytics dashboard.
   Security model: this page holds no secrets. Every number comes from Supabase RPCs that
   run as the signed-in user and are filtered by Row Level Security (admins only), so
   hiding or editing this page can never reveal data. */
(function () {
  'use strict';

  var CFG = window.KEBBE_ANALYTICS_CONFIG;
  var TZ = (function () { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'; } catch (e) { return 'UTC'; } })();
  var SERIES = ['#338ced', '#e76624', '#00a888', '#d28e05', '#e24d8b', '#0aac23', '#9887ef', '#eb6263'];
  var REDUCED = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;

  // ------------------------------------------------------------------ helpers
  function $(s, r) { return (r || document).querySelector(s); }
  function h(tag, attrs) {
    var el = document.createElement(tag), i, k, c;
    if (attrs) for (k in attrs) {
      if (attrs[k] == null || attrs[k] === false) continue;
      if (k === 'class') el.className = attrs[k];
      else if (k === 'text') el.textContent = attrs[k];
      else if (k === 'style') el.setAttribute('style', attrs[k]);
      else if (k.indexOf('on') === 0) el.addEventListener(k.slice(2), attrs[k]);
      else el.setAttribute(k, attrs[k]);
    }
    for (i = 2; i < arguments.length; i++) {
      c = arguments[i];
      if (c == null || c === false) continue;
      if (Array.isArray(c)) c.forEach(function (x) { if (x != null && x !== false) el.appendChild(typeof x === 'string' || typeof x === 'number' ? document.createTextNode(String(x)) : x); });
      else el.appendChild(typeof c === 'string' || typeof c === 'number' ? document.createTextNode(String(c)) : c);
    }
    return el;
  }
  function icon(name, cls) {
    var NS = 'http://www.w3.org/2000/svg';
    var s = document.createElementNS(NS, 'svg'); s.setAttribute('class', 'ic' + (cls ? ' ' + cls : '')); s.setAttribute('aria-hidden', 'true');
    var u = document.createElementNS(NS, 'use'); u.setAttribute('href', '#i-' + name); s.appendChild(u); return s;
  }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }

  var NF = new Intl.NumberFormat('en-US');
  var NF1 = new Intl.NumberFormat('en-US', { maximumFractionDigits: 1 });
  function fmt(n) { n = Number(n) || 0; if (Math.abs(n) >= 10000) return NF1.format(n / 1000) + 'K'; return NF.format(n); }
  function pct(part, total) { return total ? Math.round(part / total * 1000) / 10 : 0; }
  function pctStr(part, total) { var p = pct(part, total); return (p < 0.1 && part > 0 ? '<0.1' : NF1.format(p)) + '%'; }
  function dur(s) { s = Math.round(Number(s) || 0); if (s < 60) return s + 's'; var m = Math.floor(s / 60); if (m < 60) return m + 'm ' + (s % 60) + 's'; return Math.floor(m / 60) + 'h ' + (m % 60) + 'm'; }
  function ago(ts) {
    var s = Math.max(0, Math.round((Date.now() - new Date(ts).getTime()) / 1000));
    if (s < 5) return 'just now'; if (s < 60) return s + 's ago'; var m = Math.floor(s / 60); if (m < 60) return m + 'm ago';
    var hh = Math.floor(m / 60); if (hh < 24) return hh + 'h ago'; return Math.floor(hh / 24) + 'd ago';
  }
  var regionNames = null;
  try { regionNames = new Intl.DisplayNames(['en'], { type: 'region' }); } catch (e) {}
  function countryName(cc, fallback) {
    if (!cc) return 'Unknown';
    try { var n = regionNames && regionNames.of(cc); if (n && n !== cc) return n; } catch (e) {}
    return fallback || cc;
  }
  function flag(cc) {
    if (cc && /^[A-Z]{2}$/.test(cc)) {
      var img = h('img', { class: 'flag', src: 'vendor/flags/' + cc.toLowerCase() + '.svg', alt: '', loading: 'lazy', width: 20, height: 15 });
      img.addEventListener('error', function () { img.replaceWith(unknownFlag()); });
      return img;
    }
    return unknownFlag();
  }
  function unknownFlag() { return h('span', { class: 'flag unknown', title: 'Unknown location' }, icon('globe')); }
  function pageName(path) {
    var p = String(path || '').replace(/^\/kebbemedia/, '') || '/';
    var known = { '/': 'Home', '/story/': 'Story', '/kebbe-media.html': 'Home (kebbe-media.html)', '/kebbe-media-story/story/': 'Story (alternate link)' };
    return known[p] || p;
  }
  function delta(cur, prev, invert) {
    if (!prev && !cur) return h('span', { class: 'delta flat' }, '0%');
    if (!prev) return h('span', { class: 'delta up', title: 'No data in the previous period' }, icon('arrow-up-right'), 'new');
    var d = (cur - prev) / prev * 100, good = invert ? d < 0 : d > 0;
    if (Math.abs(d) < 0.5) return h('span', { class: 'delta flat' }, '0%');
    return h('span', { class: 'delta ' + (good ? 'up' : 'down') }, icon(d > 0 ? 'arrow-up-right' : 'arrow-down-right'), NF1.format(Math.abs(d)) + '%');
  }
  function countUp(el, to, format) {
    format = format || fmt;
    if (REDUCED || !to) { el.textContent = format(to); return; }
    var start = performance.now(), D = 700;
    (function step(t) {
      var k = Math.min(1, (t - start) / D), e = 1 - Math.pow(1 - k, 3);
      el.textContent = format(k === 1 ? to : (Number.isInteger(to) ? Math.round(to * e) : Math.round(to * e * 10) / 10));
      if (k < 1) requestAnimationFrame(step);
    })(start);
  }

  // ------------------------------------------------------------- supabase
  // Sessions live in sessionStorage (cleared when the browser closes) unless the admin ticks
  // "Keep me signed in". A dedicated storage key keeps this separate from other apps that
  // use the same Supabase project.
  function remember() { try { return localStorage.getItem('ka_remember') === '1'; } catch (e) { return false; } }
  var authStorage = {
    getItem: function (k) { try { return (remember() ? localStorage : sessionStorage).getItem(k); } catch (e) { return null; } },
    setItem: function (k, v) { try { (remember() ? localStorage : sessionStorage).setItem(k, v); } catch (e) {} },
    removeItem: function (k) { try { localStorage.removeItem(k); sessionStorage.removeItem(k); } catch (e) {} }
  };
  var sb = window.supabase.createClient(CFG.supabaseUrl, CFG.supabaseKey, {
    auth: { storage: authStorage, storageKey: 'kebbe-analytics-auth', persistSession: true, autoRefreshToken: true, detectSessionInUrl: false }
  });

  // ---------------------------------------------------------------- state
  var VIEWS = {
    overview: { title: 'Overview', sub: 'Your website at a glance' },
    live: { title: 'Live visitors', sub: 'People on the website right now' },
    geography: { title: 'Geography', sub: 'Where your visitors come from' },
    traffic: { title: 'Traffic', sub: 'Visits over time and growth' },
    sources: { title: 'Traffic sources', sub: 'How visitors find the website' },
    devices: { title: 'Devices & technology', sub: 'What visitors use to browse' },
    pages: { title: 'Pages', sub: 'What visitors look at' }
  };
  var RANGES = { today: 'Today', yesterday: 'Yesterday', '7d': 'Last 7 days', '30d': 'Last 30 days', '90d': 'Last 90 days', '12m': 'Last 12 months', custom: 'Custom' };
  var state = {
    view: 'overview', range: '30d', custom: null, data: null, live: null, user: null,
    trafficGran: 'daily', trafficMode: 'chart', geoMode: 'chart', loading: false, signedIn: false
  };
  try {
    var saved = JSON.parse(localStorage.getItem('ka_range') || 'null');
    if (saved && RANGES[saved.range]) { state.range = saved.range; state.custom = saved.custom || null; }
  } catch (e) {}

  function dayStart(d) { var x = new Date(d); x.setHours(0, 0, 0, 0); return x; }
  function addDays(d, n) { var x = new Date(d); x.setDate(x.getDate() + n); return x; }
  function computeRange() {
    var now = new Date(), today = dayStart(now), r = state.range, from, to = now;
    if (r === 'today') from = today;
    else if (r === 'yesterday') { from = addDays(today, -1); to = today; }
    else if (r === '7d') from = addDays(today, -6);
    else if (r === '90d') from = addDays(today, -89);
    else if (r === '12m') from = addDays(today, -364);
    else if (r === 'custom' && state.custom) {
      from = dayStart(new Date(state.custom.from + 'T00:00:00'));
      to = addDays(dayStart(new Date(state.custom.to + 'T00:00:00')), 1);
      if (to > now) to = now;
    } else from = addDays(today, -29);
    return { from: from, to: to };
  }
  function rangeLabel() {
    if (state.range === 'custom' && state.custom) {
      var o = { month: 'short', day: 'numeric' };
      return new Date(state.custom.from + 'T00:00:00').toLocaleDateString('en-US', o) + ' – ' + new Date(state.custom.to + 'T00:00:00').toLocaleDateString('en-US', o);
    }
    return RANGES[state.range];
  }
  function prevShort() {
    return { today: 'vs yesterday', yesterday: 'vs day before', '7d': 'vs prev. 7d', '30d': 'vs prev. 30d', '90d': 'vs prev. 90d', '12m': 'vs prev. 12m' }[state.range] || 'vs prev. period';
  }
  function prevLabel() {
    return { today: 'vs yesterday', yesterday: 'vs day before', '7d': 'vs previous 7 days', '30d': 'vs previous 30 days', '90d': 'vs previous 90 days', '12m': 'vs previous 12 months' }[state.range] || 'vs previous period';
  }

  // ----------------------------------------------------------------- auth
  var authEl = $('#auth'), appEl = $('#app'), msgEl = $('#auth-msg');
  var panes = { login: $('#login-form'), forgot: $('#forgot-form'), reset: $('#reset-form') };
  function showPane(name) {
    Object.keys(panes).forEach(function (k) { panes[k].hidden = k !== name; });
    appEl.hidden = true; authEl.hidden = false;
  }
  function flash(el, message, kind) {
    if (message) { el.textContent = message; el.className = 'auth-msg' + (kind === 'info' ? ' info' : ''); el.hidden = false; }
    else el.hidden = true;
  }
  function showLogin(message, kind) {
    state.signedIn = false; state.data = null; state.live = null;
    stopTimers(); disposeCharts();
    try { sessionStorage.removeItem('ka_recovery'); } catch (e) {}
    showPane('login');
    flash(msgEl, message, kind);
    $('#remember').checked = remember();
    document.title = 'Sign in · Kebbe Analytics';
    setTimeout(function () { ($('#email').value ? $('#password') : $('#email')).focus(); }, 50);
  }

  async function enter(session) {
    var res = await sb.rpc('analytics_whoami');
    if (res.error || !res.data || !res.data.signed_in) {
      await sb.auth.signOut({ scope: 'local' });
      showLogin('Your session could not be verified. Please sign in again.');
      return;
    }
    if (!res.data.is_admin) {
      await sb.auth.signOut({ scope: 'local' });
      showLogin('This account does not have access to Kebbe Analytics.');
      return;
    }
    state.user = session.user; state.signedIn = true;
    var email = (session.user && session.user.email) || 'Administrator';
    $('#user-email').textContent = email;
    $('#user-avatar').textContent = email.charAt(0).toUpperCase();
    authEl.hidden = true; appEl.hidden = false;
    $('#password').value = '';
    $('#tz-label').textContent = TZ;
    route();
    loadData();
    startTimers();
  }

  $('#login-form').addEventListener('submit', async function (e) {
    e.preventDefault();
    var email = $('#email').value.trim(), password = $('#password').value, btn = $('#login-btn');
    if (!email || !password) { showLogin('Enter your email and password.'); return; }
    try { localStorage.setItem('ka_remember', $('#remember').checked ? '1' : '0'); } catch (err) {}
    btn.disabled = true; btn.firstChild.textContent = 'Signing in…'; msgEl.hidden = true;
    var res = await sb.auth.signInWithPassword({ email: email, password: password });
    btn.disabled = false; btn.firstChild.textContent = 'Sign in';
    if (res.error) {
      var m = /invalid login/i.test(res.error.message) ? 'Incorrect email or password.'
        : /rate|too many/i.test(res.error.message) ? 'Too many attempts. Please wait a moment and try again.'
        : /confirm/i.test(res.error.message) ? 'This email address has not been confirmed yet.'
        : 'Sign-in failed: ' + res.error.message;
      showLogin(m);
      return;
    }
    await enter(res.data.session);
  });

  // ------------------------------------------------------ password reset
  // 1) "Forgot password?" asks Supabase to email a one-time link back to this page.
  // 2) The link returns here with a short-lived recovery token, which is removed from the
  //    address bar at once and exchanged for a session that may only set a new password.
  function resetRedirectUrl() { return location.origin + location.pathname.replace(/index\.html$/, ''); }
  function showForgot(message, kind) {
    showPane('forgot');
    flash($('#forgot-msg'), message, kind);
    if (!$('#forgot-email').value) $('#forgot-email').value = $('#email').value.trim();
    document.title = 'Reset password · Kebbe Analytics';
    setTimeout(function () { $('#forgot-email').focus(); }, 50);
  }
  $('#forgot-link').addEventListener('click', function () { showForgot(); });
  $('#forgot-back').addEventListener('click', function () { showLogin(); });
  $('#forgot-form').addEventListener('submit', async function (e) {
    e.preventDefault();
    var email = $('#forgot-email').value.trim(), btn = $('#forgot-btn'), m = $('#forgot-msg');
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { flash(m, 'Enter a valid email address.'); return; }
    btn.disabled = true; btn.firstChild.textContent = 'Sending…'; m.hidden = true;
    var res = await sb.auth.resetPasswordForEmail(email, { redirectTo: resetRedirectUrl() });
    btn.disabled = false; btn.firstChild.textContent = 'Send reset link';
    if (res.error) {
      flash(m, /rate|too many|seconds/i.test(res.error.message)
        ? 'Too many reset emails were requested. Please wait a few minutes and try again.'
        : 'The reset email could not be sent: ' + res.error.message);
      return;
    }
    // Same answer whether or not the address has an account, so the form can't be used to probe emails.
    flash(m, 'If an account exists for ' + email + ', a reset link is on its way. Check your inbox and spam folder. The link can be used once.', 'info');
  });

  function showReset(session, message) {
    try { sessionStorage.setItem('ka_recovery', '1'); } catch (e) {}
    showPane('reset');
    flash($('#reset-msg'), message);
    $('#reset-who').textContent = 'For ' + ((session.user && session.user.email) || 'your account') + '. At least 8 characters.';
    document.title = 'Choose a new password · Kebbe Analytics';
    setTimeout(function () { $('#new-password').focus(); }, 50);
  }
  $('#reset-form').addEventListener('submit', async function (e) {
    e.preventDefault();
    var p1 = $('#new-password').value, p2 = $('#new-password2').value, btn = $('#reset-btn'), m = $('#reset-msg');
    if (p1.length < 8) { flash(m, 'Use at least 8 characters.'); return; }
    if (p1 !== p2) { flash(m, 'The two passwords do not match.'); return; }
    btn.disabled = true; btn.firstChild.textContent = 'Saving…'; m.hidden = true;
    var res = await sb.auth.updateUser({ password: p1 });
    btn.disabled = false; btn.firstChild.textContent = 'Save new password';
    if (res.error) {
      var msg = res.error.message || '';
      flash(m, /different|same/i.test(msg) ? 'Choose a password different from your current one.'
        : /session|jwt|expired|not authenticated/i.test(msg) ? 'This reset session has expired. Request a new link.'
        : msg);
      return;
    }
    $('#new-password').value = ''; $('#new-password2').value = '';
    try { sessionStorage.removeItem('ka_recovery'); } catch (err) {}
    var cur = await sb.auth.getSession();
    if (cur.data && cur.data.session) await enter(cur.data.session);
    else showLogin('Password updated. Sign in with your new password.', 'info');
  });
  $('#reset-cancel').addEventListener('click', async function () {
    await sb.auth.signOut({ scope: 'local' });
    showLogin('Your password was not changed.', 'info');
  });

  // Reads a Supabase email-link redirect, if this page load is one. Returns null when it isn't.
  async function readAuthRedirect() {
    var h = new URLSearchParams(location.hash.replace(/^#/, '')), q = new URLSearchParams(location.search);
    if (!(h.has('access_token') || h.has('error_description') || q.has('token_hash') || q.has('error_description'))) return null;
    history.replaceState(null, '', location.pathname);   // keep tokens out of the address bar and history
    var expired = 'This reset link has expired or was already used. Request a new one.';
    var err = h.get('error_description') || q.get('error_description');
    if (err) return { error: /expired|invalid/i.test(err) ? expired : 'The link could not be used: ' + err };
    var res;
    if (q.get('token_hash') && q.get('type') === 'recovery') res = await sb.auth.verifyOtp({ token_hash: q.get('token_hash'), type: 'recovery' });
    else if (h.get('type') === 'recovery' && h.get('access_token') && h.get('refresh_token')) res = await sb.auth.setSession({ access_token: h.get('access_token'), refresh_token: h.get('refresh_token') });
    else return null;  // not a password-reset link: ignore it
    if (res.error || !res.data || !res.data.session) return { error: expired };
    return { recovery: res.data.session };
  }

  $('#pw-toggle').addEventListener('click', function () {
    var i = $('#password'), show = i.type === 'password';
    i.type = show ? 'text' : 'password';
    this.setAttribute('aria-label', show ? 'Hide password' : 'Show password');
    this.firstChild.firstChild.setAttribute('href', show ? '#i-eye-off' : '#i-eye');
  });
  $('#logout').addEventListener('click', async function () {
    await sb.auth.signOut({ scope: 'local' });
    showLogin('You have been signed out.', 'info');
  });
  sb.auth.onAuthStateChange(function (event) {
    if (event === 'SIGNED_OUT' && state.signedIn) showLogin('Your session has ended. Please sign in again.', 'info');
  });

  // Automatic sign-out after inactivity.
  var lastActivity = Date.now();
  ['pointerdown', 'keydown', 'scroll', 'touchstart'].forEach(function (ev) { window.addEventListener(ev, function () { lastActivity = Date.now(); }, { passive: true, capture: true }); });

  // --------------------------------------------------------------- timers
  var timers = [];
  function stopTimers() { timers.forEach(clearInterval); timers = []; }
  function startTimers() {
    stopTimers();
    timers.push(setInterval(function () {
      if (state.signedIn && Date.now() - lastActivity > CFG.idleMinutes * 60000) {
        sb.auth.signOut({ scope: 'local' }).then(function () { showLogin('Signed out after ' + CFG.idleMinutes + ' minutes of inactivity.', 'info'); });
      }
    }, 20000));
    timers.push(setInterval(function () {
      if (!document.hidden && state.signedIn && state.view === 'live') loadLive();
    }, CFG.liveRefreshSeconds * 1000));
    timers.push(setInterval(function () {
      if (!document.hidden && state.signedIn && state.view !== 'live') loadLive();
    }, 60000));
    timers.push(setInterval(function () {
      if (!document.hidden && state.signedIn) loadData(true);
    }, CFG.dataRefreshMinutes * 60000));
    timers.push(setInterval(function () { // refresh "x seconds ago" labels
      document.querySelectorAll('[data-ago]').forEach(function (el) { el.textContent = ago(el.getAttribute('data-ago')); });
    }, 5000));
  }
  document.addEventListener('visibilitychange', function () {
    if (!document.hidden && state.signedIn && state.view === 'live') loadLive();
  });

  // ----------------------------------------------------------------- data
  var reqId = 0;
  function isAuthError(err) { return err && (err.code === '42501' || err.code === 'PGRST301' || err.code === 'PGRST303' || /jwt|not authorized|permission denied/i.test(err.message || '')); }
  async function loadData(silent) {
    var id = ++reqId, r = computeRange(), content = $('#content');
    if (!silent) content.classList.add('loading');
    spin(true);
    var res = await sb.rpc('analytics_dashboard', { p_from: r.from.toISOString(), p_to: r.to.toISOString(), p_tz: TZ });
    if (id !== reqId) return;
    spin(false); content.classList.remove('loading');
    if (res.error) {
      if (isAuthError(res.error)) { await sb.auth.signOut({ scope: 'local' }); showLogin('Your session has expired or lost access. Please sign in again.'); return; }
      banner('Could not load analytics: ' + (res.error.message || 'network error') + '. Showing the last loaded data.');
      if (!state.data) render();
      return;
    }
    banner(null);
    state.data = res.data;
    $('#updated').textContent = 'Updated ' + new Date().toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
    setLiveBadge(res.data.overview.active_now);
    if (state.view === 'live') await loadLive({ render: false });
    render();
  }
  var liveBusy = false;
  async function loadLive(opts) {
    if (liveBusy) return;
    liveBusy = true;
    var res = await sb.rpc('analytics_live');
    liveBusy = false;
    if (!state.signedIn) return;
    if (res.error) { if (isAuthError(res.error)) { await sb.auth.signOut({ scope: 'local' }); showLogin('Your session has expired. Please sign in again.'); } return; }
    state.live = res.data;
    setLiveBadge(res.data.visitors);
    if (state.data) state.data.overview.active_now = res.data.visitors;
    if (state.view === 'live') { if (!opts || opts.render !== false) render(); }
    else { var a = document.querySelector('[data-active-now]'); if (a) a.textContent = fmt(res.data.visitors); }
  }
  function setLiveBadge(n) { var b = $('#nav-live'); b.hidden = !n; b.textContent = n; }
  function spin(on) { $('#refresh').classList.toggle('spin', !!on); }
  function banner(text) { var b = $('#banner'); b.hidden = !text; b.textContent = text || ''; }

  // --------------------------------------------------------------- charts
  var charts = [];
  function disposeCharts() { charts.forEach(function (c) { try { c.dispose(); } catch (e) {} }); charts = []; }
  var ro = window.ResizeObserver ? new ResizeObserver(function () { charts.forEach(function (c) { c.resize(); }); }) : null;
  function mkChart(el, option) {
    var c = echarts.init(el, null, { renderer: 'canvas' });
    c.setOption(Object.assign({ animationDuration: REDUCED ? 0 : 700, animationEasing: 'cubicOut', textStyle: { fontFamily: getComputedStyle(document.body).fontFamily } }, option));
    charts.push(c); if (ro) ro.observe(el);
    return c;
  }
  var AXIS = { axisLine: { lineStyle: { color: '#2a2f39' } }, axisTick: { show: false }, axisLabel: { color: '#7d8492', fontSize: 11, hideOverlap: true }, splitLine: { lineStyle: { color: '#1c2028', type: 'solid' } } };
  var TOOLTIP = { backgroundColor: '#1c2029', borderColor: 'rgba(255,255,255,0.12)', borderWidth: 1, padding: [8, 10], textStyle: { color: '#eceef2', fontSize: 12 }, extraCssText: 'border-radius:9px;box-shadow:0 10px 30px rgba(0,0,0,.45);' };
  function tipRows(title, rows) {
    return '<div style="color:#9ba1ad;margin-bottom:4px">' + esc(title) + '</div>' + rows.map(function (r) {
      return '<div style="display:flex;align-items:center;gap:8px;justify-content:space-between;min-width:150px"><span style="display:flex;align-items:center;gap:7px;color:#9ba1ad"><i style="display:inline-block;width:12px;height:2px;border-radius:2px;background:' + r.color + '"></i>' + esc(r.name) + '</span><b style="font-weight:600">' + esc(r.value) + '</b></div>';
    }).join('');
  }
  function fmtLabel(t, gran) {
    if (gran === 'hourly') return new Date(t + ':00').toLocaleTimeString('en-US', { hour: 'numeric' });
    if (gran === 'monthly') return new Date(t + '-01T00:00:00').toLocaleDateString('en-US', { month: 'short', year: '2-digit' });
    return new Date(t + 'T00:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  }
  function fullLabel(t, gran) {
    if (gran === 'hourly') return new Date(t + ':00').toLocaleString('en-US', { weekday: 'short', hour: 'numeric', minute: '2-digit' });
    if (gran === 'monthly') return new Date(t + '-01T00:00:00').toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
    if (gran === 'weekly') return 'Week of ' + new Date(t + 'T00:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
    return new Date(t + 'T00:00:00').toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });
  }
  function lineChart(el, points, gran, series, noArea) {
    var labels = points.map(function (p) { return p.t; });
    return mkChart(el, {
      grid: { left: 8, right: 16, top: 16, bottom: 4, containLabel: true },
      tooltip: Object.assign({}, TOOLTIP, {
        trigger: 'axis', axisPointer: { type: 'line', lineStyle: { color: '#3a404c', width: 1 } },
        formatter: function (ps) { return tipRows(fullLabel(labels[ps[0].dataIndex], gran), ps.map(function (p) { return { name: p.seriesName, value: NF.format(p.value), color: p.color }; })); }
      }),
      xAxis: Object.assign({}, AXIS, { type: 'category', boundaryGap: false, data: labels.map(function (t) { return fmtLabel(t, gran); }), splitLine: { show: false } }),
      yAxis: Object.assign({}, AXIS, { type: 'value', minInterval: 1, axisLine: { show: false }, axisLabel: { color: '#7d8492', fontSize: 11, formatter: function (v) { return fmt(v); } } }),
      series: series.map(function (s, i) {
        return {
          name: s.name, type: 'line', data: points.map(function (p) { return p[s.key]; }), smooth: 0.25, showSymbol: points.length < 2,
          symbol: 'circle', symbolSize: 8, lineStyle: { width: 2, color: s.color }, itemStyle: { color: s.color, borderColor: '#111318', borderWidth: 2 },
          emphasis: { focus: 'none', scale: true },
          areaStyle: i === 0 && !noArea ? { color: new echarts.graphic.LinearGradient(0, 0, 0, 1, [{ offset: 0, color: s.color + '2e' }, { offset: 1, color: s.color + '00' }]) } : undefined
        };
      })
    });
  }
  function sparkline(el, values, color) {
    return mkChart(el, {
      grid: { left: 0, right: 0, top: 4, bottom: 0 },
      xAxis: { type: 'category', show: false, boundaryGap: false, data: values.map(function (_, i) { return i; }) },
      yAxis: { type: 'value', show: false, min: 0 },
      series: [{ type: 'line', data: values, smooth: 0.3, showSymbol: false, lineStyle: { width: 1.5, color: color }, areaStyle: { color: new echarts.graphic.LinearGradient(0, 0, 0, 1, [{ offset: 0, color: color + '33' }, { offset: 1, color: color + '00' }]) }, silent: true }],
      animationDuration: REDUCED ? 0 : 900
    });
  }

  // --------------------------------------------------------- world map
  var worldPromise = null, centroids = {};
  function loadWorld() {
    if (!worldPromise) worldPromise = fetch('vendor/world.json').then(function (r) { return r.json(); }).then(function (j) {
      echarts.registerMap('world', j.geo); centroids = j.centroids; return true;
    });
    return worldPromise;
  }
  function worldMap(el, countries) {
    var known = countries.filter(function (c) { return c.cc; });
    var total = countries.reduce(function (a, c) { return a + c.visitors; }, 0);
    var max = Math.max.apply(null, known.map(function (c) { return c.visitors; }).concat([1]));
    var byCc = {}; known.forEach(function (c) { byCc[c.cc] = c; });
    function tip(cc) {
      var c = byCc[cc], name = countryName(cc);
      if (!c) return '<b>' + esc(name) + '</b><div style="color:#9ba1ad">No visitors in this period</div>';
      return '<div style="display:flex;align-items:center;gap:8px;margin-bottom:4px"><img src="vendor/flags/' + esc(cc.toLowerCase()) + '.svg" style="width:18px;height:13px;border-radius:2px"><b>' + esc(name) + '</b></div>' +
        '<div style="display:flex;justify-content:space-between;gap:16px;color:#9ba1ad">Visitors<b style="color:#eceef2">' + NF.format(c.visitors) + '</b></div>' +
        '<div style="display:flex;justify-content:space-between;gap:16px;color:#9ba1ad">Share<b style="color:#eceef2">' + pctStr(c.visitors, total) + '</b></div>' +
        '<div style="display:flex;justify-content:space-between;gap:16px;color:#9ba1ad">Page views<b style="color:#eceef2">' + NF.format(c.pageviews) + '</b></div>';
    }
    return mkChart(el, {
      tooltip: Object.assign({}, TOOLTIP, { trigger: 'item', formatter: function (p) { return tip(p.seriesType === 'scatter' ? p.data.cc : p.name); } }),
      visualMap: { show: false, min: 0, max: max, seriesIndex: 0, inRange: { color: ['#173a63', '#1f5fa8', '#338ced', '#84b9f3', '#cce3fd'] } },
      geo: {
        map: 'world', roam: true, left: 0, right: 0, top: 0, bottom: 0, zoom: 1.12, center: [14, 16], aspectScale: 0.85, scaleLimit: { min: 1, max: 14 },
        itemStyle: { areaColor: '#1a1e26', borderColor: '#0c0d11', borderWidth: 0.6 },
        emphasis: { label: { show: false }, itemStyle: { areaColor: '#2a3140' } },
        select: { disabled: true }
      },
      series: [
        { type: 'map', geoIndex: 0, data: known.map(function (c) { return { name: c.cc, value: c.visitors }; }) },
        {
          type: 'scatter', coordinateSystem: 'geo', zlevel: 2,
          data: known.filter(function (c) { return centroids[c.cc]; }).map(function (c) { return { name: c.cc, cc: c.cc, value: centroids[c.cc].concat([c.visitors]) }; }),
          symbolSize: function (v) { return 7 + Math.sqrt(v[2] / max) * 22; },
          itemStyle: { color: 'rgba(90,166,245,0.85)', borderColor: '#0c0d11', borderWidth: 2, shadowBlur: 12, shadowColor: 'rgba(51,140,237,0.6)' },
          emphasis: { scale: 1.2 }
        }
      ]
    });
  }

  // -------------------------------------------------------------- pieces
  function card(title, iconName, sub, body, extra) {
    return h('div', { class: 'card' + (extra && extra.flush ? ' flush' : '') },
      h('div', { class: 'card-head' },
        h('h3', null, iconName ? icon(iconName) : null, title, sub ? h('span', { class: 'sub', text: sub }) : null),
        extra && extra.right ? extra.right : null),
      body);
  }
  function miniEmpty(text, iconName) { return h('div', { class: 'mini-empty' }, icon(iconName || 'hourglass'), h('div', { text: text || 'No data for this period yet' })); }
  function rankList(rows, opts) {
    opts = opts || {};
    if (!rows.length) return miniEmpty(opts.empty);
    var total = opts.total != null ? opts.total : rows.reduce(function (a, r) { return a + r.value; }, 0);
    var max = Math.max.apply(null, rows.map(function (r) { return r.value; }).concat([1]));
    return h('div', { class: 'rank' }, rows.slice(0, opts.limit || 10).map(function (r, i) {
      return h('div', { class: 'rank-row', title: r.title || null },
        h('i', { class: 'bar', style: 'width:' + Math.max(1.5, r.value / max * 100) + '%;animation-delay:' + (i * 40) + 'ms' + (r.color ? ';background:' + r.color + '26' : '') }),
        h('div', { class: 'rank-name' }, r.lead || null, h('span', { class: 't', text: r.name }), r.tag ? h('span', { class: 'pill', text: r.tag }) : null),
        h('span', { class: 'rank-val', text: fmt(r.value) }),
        h('span', { class: 'rank-pct', text: pctStr(r.value, total) }));
    }));
  }
  function segBar(parts) {
    var total = parts.reduce(function (a, p) { return a + p.value; }, 0);
    if (!total) return null;
    var wrap = h('div', { class: 'segbar', role: 'img', 'aria-label': parts.map(function (p) { return p.name + ' ' + pctStr(p.value, total); }).join(', ') });
    parts.forEach(function (p, i) {
      if (!p.value) return;
      var share = pct(p.value, total);
      var seg = h('div', { style: 'flex:' + p.value + ' 1 0;background:' + p.color + ';animation-delay:' + (i * 60) + 'ms', title: p.name + ': ' + NF.format(p.value) + ' (' + pctStr(p.value, total) + ')' }, share >= 9 ? pctStr(p.value, total) : '');
      wrap.appendChild(seg);
    });
    return wrap;
  }
  function legend(items) {
    return h('div', { class: 'legend' }, items.map(function (it) { return h('span', null, h('i', { class: it.box ? 'box' : '', style: 'background:' + it.color }), it.name); }));
  }
  function table(cols, rows, opts) {
    opts = opts || {};
    if (!rows.length) return miniEmpty(opts.empty);
    return h('div', { class: 'table-wrap' }, h('table', { class: opts.compact ? 'compact' : null },
      h('thead', null, h('tr', null, cols.map(function (c) { return h('th', { class: (c.r ? 'r ' : '') + (c.hideSm ? 'hide-sm' : ''), text: c.label }); }))),
      h('tbody', null, rows.map(function (row) {
        return h('tr', { class: opts.rowClass || null }, cols.map(function (c) {
          var v = c.render(row);
          return h('td', { class: (c.r ? 'r ' : '') + (c.hideSm ? 'hide-sm' : '') }, v);
        }));
      }))));
  }
  function shareCell(value, total) {
    var p = pct(value, total);
    return h('div', { class: 'share' }, h('span', { class: 'track' }, h('i', { style: 'width:' + Math.min(100, p) + '%' })), h('span', { class: 'num', text: pctStr(value, total) }));
  }
  function placeCell(cc, name, extra) {
    return h('div', { class: 'cell' }, flag(cc), h('span', { text: name }), extra ? h('span', { class: 'muted small', text: extra }) : null);
  }
  function seg(options, current, onPick) {
    return h('div', { class: 'seg', role: 'tablist' }, options.map(function (o) {
      return h('button', { class: o.key === current ? 'on' : '', role: 'tab', 'aria-selected': o.key === current ? 'true' : 'false', onclick: function () { onPick(o.key); } }, o.label);
    }));
  }

  // ---------------------------------------------------------- empty state
  function bigEmpty() {
    return h('div', { class: 'card' }, h('div', { class: 'empty' },
      h('div', { class: 'empty-art' }, h('div', { class: 'ring' }), h('div', { class: 'ring r2' }), h('div', { class: 'core' }, icon('radar', 'lg'))),
      h('h3', { text: 'Waiting for your first visitor' }),
      h('p', { text: 'The tracker is installed on the Kebbe Media website. As soon as someone opens it, their visit appears here within seconds. No sample or made-up numbers are ever shown.' }),
      h('div', { class: 'steps' },
        h('div', null, icon('check'), 'Database tables, security rules and collector are live'),
        h('div', null, icon('check'), 'Tracker loads on every page of kebbeadmin.github.io/kebbemedia'),
        h('div', null, icon('clock'), 'Visits from your own device are counted too, unless you open the site once with ?notrack')),
      h('a', { class: 'btn', href: CFG.siteUrl, target: '_blank', rel: 'noopener' }, icon('external-link'), 'Open the website')));
  }

  // -------------------------------------------------------------- views
  function sourceGroups(sources) {
    var g = { Direct: 0, Instagram: 0, Facebook: 0, Google: 0, Referral: 0, Other: 0 };
    sources.forEach(function (s) {
      if (s.source === 'Direct') g.Direct += s.visitors;
      else if (s.source === 'Instagram') g.Instagram += s.visitors;
      else if (s.source === 'Facebook') g.Facebook += s.visitors;
      else if (s.source === 'Google') g.Google += s.visitors;
      else if (s.type === 'referral') g.Referral += s.visitors;
      else g.Other += s.visitors;
    });
    return [
      { name: 'Direct', value: g.Direct, color: SERIES[0], icon: 'mouse-pointer-click' },
      { name: 'Instagram', value: g.Instagram, color: SERIES[1], icon: 'camera' },
      { name: 'Facebook', value: g.Facebook, color: SERIES[2], icon: 'thumbs-up' },
      { name: 'Google', value: g.Google, color: SERIES[3], icon: 'search' },
      { name: 'Referral websites', value: g.Referral, color: SERIES[4], icon: 'link' },
      { name: 'Other', value: g.Other, color: SERIES[5], icon: 'layers' }
    ];
  }
  var DEVICE_META = { mobile: { label: 'Mobile', icon: 'smartphone', color: SERIES[0] }, desktop: { label: 'Desktop', icon: 'monitor', color: SERIES[1] }, tablet: { label: 'Tablet', icon: 'tablet', color: SERIES[2] } };

  function kpi(label, iconName, value, foot, opts) {
    opts = opts || {};
    var v = h('div', { class: 'kpi-value' });
    if (opts.attr) v.setAttribute(opts.attr, '');
    var el = h('div', { class: 'card kpi', style: '--i:' + (opts.i || 0) },
      h('div', { class: 'kpi-label' }, opts.live ? h('span', { class: 'pulse' + (value ? '' : ' off') }) : icon(iconName), label),
      v, h('div', { class: 'kpi-foot' }, foot || null),
      opts.spark ? h('div', { class: 'kpi-spark' }) : null);
    countUp(v, value, opts.format);
    if (opts.spark) requestAnimationFrame(function () { sparkline(el.querySelector('.kpi-spark'), opts.spark, opts.sparkColor || SERIES[0]); });
    return el;
  }

  function viewOverview(d) {
    var o = d.overview, c = o.current, p = o.previous;
    var ppv = c.visitors ? c.pageviews / c.visitors : 0, pppv = p.visitors ? p.pageviews / p.visitors : 0;
    var daily = d.hourly && (state.range === 'today' || state.range === 'yesterday') ? d.hourly : d.daily;
    var gran = daily === d.hourly ? 'hourly' : 'daily';
    var kpis = h('div', { class: 'kpis' },
      kpi('Total visitors', 'users', o.total_visitors, h('span', { text: 'All time' }), { i: 0 }),
      kpi('Unique visitors', 'user-plus', c.visitors, [delta(c.visitors, p.visitors), h('span', { text: prevShort() })], { i: 1, spark: d.daily.map(function (x) { return x.uv; }) }),
      kpi('Page views', 'eye', c.pageviews, [delta(c.pageviews, p.pageviews), h('span', { text: prevShort() })], { i: 2, spark: d.daily.map(function (x) { return x.pv; }), sparkColor: SERIES[1] }),
      kpi('Visitors today', 'calendar', o.today_visitors, h('span', { text: NF.format(o.today_pageviews) + ' page views' }), { i: 3 }),
      kpi('Active now', null, o.active_now, h('a', { href: '#/live', class: 'muted', text: 'Open live view →' }), { i: 4, live: true, attr: 'data-active-now' }),
      kpi('Pages per visitor', 'layers', Math.round(ppv * 10) / 10, [delta(ppv, pppv), h('span', { text: prevShort() })], { i: 5, format: function (v) { return NF1.format(v); } }));

    var chartEl = h('div', { class: 'chart' });
    var traffic = card('Traffic', 'chart-line', rangeLabel(), [legend([{ name: 'Visitors', color: SERIES[0] }, { name: 'Page views', color: SERIES[1] }]), chartEl]);
    var countries = d.countries.slice(0, 7), tot = d.countries.reduce(function (a, x) { return a + x.visitors; }, 0);
    var topC = card('Top countries', 'globe', null, rankList(countries.map(function (x) { return { name: countryName(x.cc, x.name), value: x.visitors, lead: flag(x.cc) }; }), { total: tot, limit: 7, empty: 'No visitors in this period' }), { right: h('a', { class: 'muted small', href: '#/geography', text: 'View map →' }) });
    var groups = sourceGroups(d.sources), gtot = groups.reduce(function (a, x) { return a + x.value; }, 0);
    var srcCard = card('Traffic sources', 'share-2', null, gtot ? [segBar(groups), rankList(groups.filter(function (g) { return g.value; }).map(function (g) { return { name: g.name, value: g.value, lead: icon(g.icon), color: g.color }; }), { total: gtot })] : miniEmpty('No visits in this period'), { right: h('a', { class: 'muted small', href: '#/sources', text: 'Details →' }) });
    var devs = d.devices.map(function (x) { var m = DEVICE_META[x.name] || { label: x.name, icon: 'monitor', color: SERIES[3] }; return { name: m.label, value: x.visitors, color: m.color, lead: icon(m.icon) }; });
    var devCard = card('Devices', 'monitor-smartphone', null, devs.length ? [segBar(devs), rankList(devs)] : miniEmpty('No visits in this period'));
    var pagesCard = card('Top pages', 'file-text', null, rankList(d.pages.slice(0, 6).map(function (x) { return { name: pageName(x.path), value: x.pageviews, title: x.path }; }), { empty: 'No page views in this period' }), { right: h('a', { class: 'muted small', href: '#/pages', text: 'All pages →' }) });

    var out = [kpis, h('div', { class: 'grid g-21' }, traffic, topC), h('div', { class: 'grid g-3' }, srcCard, devCard, pagesCard)];
    requestAnimationFrame(function () { lineChart(chartEl, daily, gran, [{ name: 'Visitors', key: 'uv', color: SERIES[0] }, { name: 'Page views', key: 'pv', color: SERIES[1] }]); });
    return out;
  }

  function topOf(list, key) {
    var c = {}, best = null; list.forEach(function (x) { var k = key(x); c[k] = (c[k] || 0) + 1; if (!best || c[k] > c[best]) best = k; });
    return best;
  }
  function liveStats(sessions) {
    if (!sessions.length) return null;
    var mobile = sessions.filter(function (s) { return s.device !== 'desktop'; }).length;
    return h('div', { class: 'stat-list', style: 'margin-top:22px' },
      h('div', { class: 'stat-line' }, h('span', { class: 'muted', text: 'Most viewed page' }), h('span', { class: 'v', text: pageName(topOf(sessions, function (s) { return s.path; })) })),
      h('div', { class: 'stat-line' }, h('span', { class: 'muted', text: 'Top source now' }), h('span', { class: 'v', text: topOf(sessions, function (s) { return s.source; }) })),
      h('div', { class: 'stat-line' }, h('span', { class: 'muted', text: 'On phones & tablets' }), h('span', { class: 'v', text: pctStr(mobile, sessions.length) })));
  }
  function viewLive(d) {
    var L = state.live;
    if (!L) return [card('Live visitors', 'radio', null, miniEmpty('Loading live data…', 'radio'))];
    var head = h('div', { class: 'card' },
      h('div', { class: 'hero' },
        h('div', null,
          h('div', { class: 'live-dot' }, h('span', { class: 'pulse' + (L.visitors ? '' : ' off') }), L.visitors ? 'Live now' : 'Nobody on the site right now'),
          h('div', { class: 'hero-num', text: NF.format(L.visitors) }),
          h('div', { class: 'muted small', text: (L.visitors === 1 ? 'visitor' : 'visitors') + ' active in the last 3 minutes · refreshes every ' + CFG.liveRefreshSeconds + 's' }))),
      liveStats(L.sessions || []));
    var barEl = h('div', { class: 'chart short' });
    var perMin = card('Page views per minute', 'activity', 'Last 30 minutes', barEl);
    var sessions = L.sessions || [];
    var lc = {}; sessions.forEach(function (s) { var k = s.cc || ''; lc[k] = lc[k] || { cc: s.cc, name: countryName(s.cc, s.country), value: 0 }; lc[k].value++; });
    var liveCountries = Object.keys(lc).map(function (k) { return lc[k]; }).sort(function (a, b) { return b.value - a.value; });
    var countriesCard = card('Where they are', 'map-pin', null, rankList(liveCountries.map(function (x) { return { name: x.name, value: x.value, lead: flag(x.cc) }; }), { empty: 'No active visitors' }));
    var tbl = table([
      { label: 'Location', render: function (s) { return placeCell(s.cc, countryName(s.cc, s.country), s.city || null); } },
      { label: 'Current page', render: function (s) { return h('span', { class: 'path', title: s.path, text: pageName(s.path) }); } },
      { label: 'Device', hideSm: true, render: function (s) { var m = DEVICE_META[s.device] || DEVICE_META.desktop; return h('div', { class: 'cell' }, icon(m.icon, 'sm'), h('span', { class: 'muted', text: s.browser + ' · ' + s.os })); } },
      { label: 'Source', hideSm: true, render: function (s) { return h('span', { class: 'pill', text: s.source }); } },
      { label: 'Pages', r: true, hideSm: true, render: function (s) { return String(s.pageviews); } },
      { label: 'Last activity', r: true, render: function (s) { return h('span', { class: 'ago', 'data-ago': s.last_seen_at, text: ago(s.last_seen_at) }); } }
    ], sessions, { empty: 'When someone opens the website they will appear here.', rowClass: 'live-row' });
    var list = card('Active visitors', 'users', sessions.length ? NF.format(sessions.length) + ' visits' : null, tbl, { flush: true });
    requestAnimationFrame(function () {
      var pts = L.per_minute || [];
      mkChart(barEl, {
        grid: { left: 8, right: 8, top: 12, bottom: 4, containLabel: true },
        tooltip: Object.assign({}, TOOLTIP, { trigger: 'axis', axisPointer: { type: 'shadow', shadowStyle: { color: 'rgba(255,255,255,0.03)' } }, formatter: function (ps) { return tipRows(new Date(pts[ps[0].dataIndex].t).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }), [{ name: 'Page views', value: NF.format(ps[0].value), color: SERIES[0] }]); } }),
        xAxis: Object.assign({}, AXIS, { type: 'category', data: pts.map(function (p) { return new Date(p.t).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }); }), splitLine: { show: false } }),
        yAxis: Object.assign({}, AXIS, { type: 'value', minInterval: 1, axisLine: { show: false } }),
        series: [{ type: 'bar', data: pts.map(function (p) { return p.pv; }), barMaxWidth: 14, itemStyle: { color: SERIES[0], borderRadius: [4, 4, 0, 0] } }]
      });
    });
    return [h('div', { class: 'grid g-12' }, head, perMin), h('div', { class: 'grid g-21' }, list, countriesCard)];
  }

  function viewGeography(d) {
    var tot = d.countries.reduce(function (a, x) { return a + x.visitors; }, 0);
    var mapEl = h('div', { class: 'chart map' });
    var known = d.countries.filter(function (c) { return c.cc; }).length;
    var unknown = d.countries.filter(function (c) { return !c.cc; }).reduce(function (a, c) { return a + c.visitors; }, 0);
    var mapCard = card('Visitor map', 'map', known + (known === 1 ? ' country' : ' countries') + (unknown ? ' · ' + NF.format(unknown) + ' unknown location' : ''),
      [mapEl, h('div', { class: 'map-legend' }, h('span', { text: 'Fewer visitors' }), h('i'), h('span', { text: 'More' }), h('span', { class: 'muted', text: '· scroll or pinch to zoom' }))]);
    var ranking = card('Country ranking', 'globe', null, table([
      { label: '#', render: function (x) { return h('span', { class: 'muted num', text: String(d.countries.indexOf(x) + 1) }); } },
      { label: 'Country', render: function (x) { return placeCell(x.cc, countryName(x.cc, x.name)); } },
      { label: 'Visitors', r: true, render: function (x) { return NF.format(x.visitors); } },
      { label: 'Share', r: true, render: function (x) { return shareCell(x.visitors, tot); } }
    ], d.countries.slice(0, 50), { empty: 'No visitors in this period', compact: true }), { flush: true });
    var ctot = d.cities.reduce(function (a, x) { return a + x.visitors; }, 0);
    var cities = card('Cities', 'building-2', 'Approximate, based on the visitor’s network', table([
      { label: 'City', render: function (x) { return placeCell(x.cc, x.city, x.region && x.region !== x.city ? x.region : null); } },
      { label: 'Country', hideSm: true, render: function (x) { return h('span', { class: 'muted', text: countryName(x.cc, x.country) }); } },
      { label: 'Visitors', r: true, render: function (x) { return NF.format(x.visitors); } },
      { label: 'Share', r: true, render: function (x) { return shareCell(x.visitors, tot); } }
    ], d.cities.slice(0, 50), { empty: 'No city information yet', compact: true }), { flush: true });
    if (ctot < tot && d.cities.length) cities.appendChild(h('p', { class: 'muted small', style: 'padding:10px 20px 16px;margin:0', text: NF.format(tot - ctot) + ' visitors without a known city are not listed.' }));

    // geographic distribution over time (top 5 countries)
    var top = []; d.geo_daily.forEach(function (r) { if (top.indexOf(r.cc) < 0) top.push(r.cc); });
    top.sort(function (a, b) { var ia = d.countries.findIndex(function (c) { return c.cc === a; }), ib = d.countries.findIndex(function (c) { return c.cc === b; }); return ia - ib; });
    var days = d.daily.map(function (x) { return x.t; });
    var overEl = h('div', { class: 'chart' });
    var over = card('Distribution over time', 'chart-line', 'Daily visitors, top ' + top.length + ' countries',
      top.length ? [legend(top.map(function (cc, i) { return { name: countryName(cc), color: SERIES[i] }; })), overEl] : miniEmpty('Not enough location data yet'));
    requestAnimationFrame(function () {
      loadWorld().then(function () { worldMap(mapEl, d.countries); }).catch(function () { mapEl.replaceWith(miniEmpty('The map could not be loaded')); });
      if (top.length) {
        var pts = days.map(function (t) { var o = { t: t }; top.forEach(function (cc) { o[cc] = 0; }); return o; });
        var idx = {}; days.forEach(function (t, i) { idx[t] = i; });
        d.geo_daily.forEach(function (r) { if (idx[r.t] != null) pts[idx[r.t]][r.cc] = r.v; });
        lineChart(overEl, pts, 'daily', top.map(function (cc, i) { return { name: countryName(cc), key: cc, color: SERIES[i] }; }), true);
      }
    });
    return [h('div', { class: 'grid g-21' }, mapCard, ranking), h('div', { class: 'grid g-2' }, cities, over)];
  }

  function viewTraffic(d) {
    var o = d.overview, c = o.current, p = o.previous;
    var grans = [{ key: 'daily', label: 'Daily' }, { key: 'weekly', label: 'Weekly' }, { key: 'monthly', label: 'Monthly' }];
    if (d.hourly) grans.unshift({ key: 'hourly', label: 'Hourly' });
    if (!d[state.trafficGran]) state.trafficGran = 'daily';
    var pts = d[state.trafficGran];
    var body = h('div');
    function draw() {
      body.textContent = '';
      if (state.trafficMode === 'table') {
        body.appendChild(table([
          { label: state.trafficGran === 'hourly' ? 'Hour' : state.trafficGran === 'weekly' ? 'Week' : state.trafficGran === 'monthly' ? 'Month' : 'Date', render: function (x) { return fullLabel(x.t, state.trafficGran); } },
          { label: 'Visitors', r: true, render: function (x) { return NF.format(x.uv); } },
          { label: 'Page views', r: true, render: function (x) { return NF.format(x.pv); } }
        ], pts.slice().reverse()));
      } else {
        var el = h('div', { class: 'chart tall' }); body.appendChild(legend([{ name: 'Visitors', color: SERIES[0] }, { name: 'Page views', color: SERIES[1] }])); body.appendChild(el);
        requestAnimationFrame(function () { lineChart(el, pts, state.trafficGran, [{ name: 'Visitors', key: 'uv', color: SERIES[0] }, { name: 'Page views', key: 'pv', color: SERIES[1] }]); });
      }
    }
    var subs = { hourly: 'Selected period, by hour', daily: 'Selected period, by day', weekly: 'Last 12 weeks', monthly: 'Last 12 months' };
    var right = h('div', { style: 'display:flex;gap:8px;flex-wrap:wrap' },
      seg(grans, state.trafficGran, function (k) { state.trafficGran = k; render(); }),
      seg([{ key: 'chart', label: 'Chart' }, { key: 'table', label: 'Table' }], state.trafficMode, function (k) { state.trafficMode = k; render(); }));
    var main = card('Visitors & page views', 'chart-line', subs[state.trafficGran], body, { right: right });
    draw();

    function cmpItem(label, cur, prev, fmtFn, invert) {
      fmtFn = fmtFn || function (v) { return NF.format(v); };
      return h('div', { class: 'cmp-item' }, h('span', { class: 'l', text: label }), h('span', { class: 'v', text: fmtFn(cur) }),
        h('span', { class: 'p' }, delta(cur, prev, invert), h('span', { text: 'from ' + fmtFn(prev) })));
    }
    var bounce = c.sessions ? c.bounce_sessions / c.sessions * 100 : 0, pbounce = p.sessions ? p.bounce_sessions / p.sessions * 100 : 0;
    var growth = card('Growth comparison', 'trending-up', rangeLabel() + ' ' + prevLabel(), h('div', { class: 'cmp' },
      cmpItem('Unique visitors', c.visitors, p.visitors),
      cmpItem('Page views', c.pageviews, p.pageviews),
      cmpItem('Visits', c.sessions, p.sessions),
      cmpItem('New visitors', c.new_visitors, p.new_visitors),
      cmpItem('Avg. visit duration', c.avg_duration_s, p.avg_duration_s, dur),
      cmpItem('Bounce rate', Math.round(bounce), Math.round(pbounce), function (v) { return v + '%'; }, true),
      cmpItem('Pages per visitor', c.visitors ? Math.round(c.pageviews / c.visitors * 10) / 10 : 0, p.visitors ? Math.round(p.pageviews / p.visitors * 10) / 10 : 0, function (v) { return NF1.format(v); }),
      cmpItem('Returning visits', c.sessions - c.new_visitors, p.sessions - p.new_visitors)));

    function periodPair(arr, label, a, b) {
      if (!arr || arr.length < 3) return null;
      var last = arr[arr.length - 2], before = arr[arr.length - 3], cur = arr[arr.length - 1];
      return h('div', { class: 'stat-line' }, h('div', null, h('div', { text: label }), h('div', { class: 'muted small', text: a + ': ' + NF.format(last.uv) + ' visitors · ' + b + ': ' + NF.format(before.uv) + ' · so far this ' + (label.indexOf('Week') === 0 ? 'week' : 'month') + ': ' + NF.format(cur.uv) })), delta(last.uv, before.uv));
    }
    var periods = card('Week & month', 'calendar', 'Completed periods', h('div', { class: 'stat-list' },
      periodPair(d.weekly, 'Week over week', 'Last week', 'Week before'),
      periodPair(d.monthly, 'Month over month', 'Last month', 'Month before')));
    var nr = card('New vs returning', 'repeat', 'Visits in ' + rangeLabel().toLowerCase(), c.sessions ? [
      segBar([{ name: 'New visitors', value: c.new_visitors, color: SERIES[0] }, { name: 'Returning', value: c.sessions - c.new_visitors, color: SERIES[2] }]),
      legend([{ name: 'New ' + pctStr(c.new_visitors, c.sessions), color: SERIES[0], box: true }, { name: 'Returning ' + pctStr(c.sessions - c.new_visitors, c.sessions), color: SERIES[2], box: true }])
    ] : miniEmpty());
    return [main, growth, h('div', { class: 'grid g-2' }, periods, nr)];
  }

  function viewSources(d) {
    var groups = sourceGroups(d.sources), gtot = groups.reduce(function (a, x) { return a + x.value; }, 0);
    var overview = card('Source overview', 'share-2', 'Unique visitors by source', gtot ? [segBar(groups), legend(groups.map(function (g) { return { name: g.name, color: g.color, box: true }; })),
      h('div', { class: 'dev-cards', style: 'margin-top:16px;grid-template-columns:repeat(auto-fit,minmax(150px,1fr))' }, groups.map(function (g) {
        return h('div', { class: 'dev-card' }, h('div', { class: 'top' }, h('span', { text: g.name }), icon(g.icon)), h('div', { class: 'v', text: fmt(g.value) }),
          h('div', { class: 'meter', style: 'background:' + g.color + '26' }, h('i', { style: 'width:' + pct(g.value, gtot) + '%;background:' + g.color })), h('span', { class: 'muted small', text: pctStr(g.value, gtot) + ' of visitors' }));
      }))] : miniEmpty('No visits in this period'));
    var TYPES = { direct: 'Direct', search: 'Search', social: 'Social', referral: 'Referral', campaign: 'Campaign', email: 'Email' };
    var stot = d.sources.reduce(function (a, x) { return a + x.visitors; }, 0);
    var all = card('All sources', 'layers', null, table([
      { label: 'Source', render: function (x) { return h('span', { text: x.source }); } },
      { label: 'Type', render: function (x) { return h('span', { class: 'pill', text: TYPES[x.type] || x.type }); } },
      { label: 'Visitors', r: true, render: function (x) { return NF.format(x.visitors); } },
      { label: 'Visits', r: true, hideSm: true, render: function (x) { return NF.format(x.sessions); } },
      { label: 'Share', r: true, render: function (x) { return shareCell(x.visitors, stot); } }
    ], d.sources, { empty: 'No visits in this period' }), { flush: true });
    var refs = card('Referring websites', 'link', null, table([
      { label: 'Website', render: function (x) { return h('span', { text: x.host }); } },
      { label: 'Visitors', r: true, render: function (x) { return NF.format(x.visitors); } },
      { label: 'Visits', r: true, render: function (x) { return NF.format(x.sessions); } }
    ], d.referrers, { empty: 'No referring websites in this period' }), { flush: true });
    var camps = card('Campaigns', 'sparkles', 'From utm_campaign links', table([
      { label: 'Campaign', render: function (x) { return h('span', { text: x.campaign }); } },
      { label: 'Source', render: function (x) { return h('span', { class: 'muted', text: x.source || '—' }); } },
      { label: 'Visitors', r: true, render: function (x) { return NF.format(x.visitors); } }
    ], d.campaigns, { empty: 'Tip: share links like …/kebbemedia/?utm_source=instagram&utm_campaign=bio to track campaigns' }), { flush: true });
    return [overview, h('div', { class: 'grid g-2' }, all, refs), camps];
  }

  function viewDevices(d) {
    var tot = d.devices.reduce(function (a, x) { return a + x.visitors; }, 0);
    var order = ['mobile', 'desktop', 'tablet'];
    var devs = order.map(function (k) { var f = d.devices.find(function (x) { return x.name === k; }); return { key: k, value: f ? f.visitors : 0 }; });
    var devCard = card('Device type', 'monitor-smartphone', 'Unique visitors', tot ? [
      segBar(devs.map(function (x) { return { name: DEVICE_META[x.key].label, value: x.value, color: DEVICE_META[x.key].color }; })),
      h('div', { class: 'dev-cards' }, devs.map(function (x) {
        var m = DEVICE_META[x.key];
        return h('div', { class: 'dev-card' }, h('div', { class: 'top' }, h('span', { text: m.label }), icon(m.icon)), h('div', { class: 'v', text: pctStr(x.value, tot) }),
          h('div', { class: 'meter', style: 'background:' + m.color + '26' }, h('i', { style: 'width:' + pct(x.value, tot) + '%;background:' + m.color })), h('span', { class: 'muted small', text: NF.format(x.value) + ' visitors' }));
      }))] : miniEmpty('No visits in this period'));
    var btot = d.browsers.reduce(function (a, x) { return a + x.visitors; }, 0);
    var otot = d.os.reduce(function (a, x) { return a + x.visitors; }, 0);
    var browsers = card('Browsers', 'compass', null, rankList(d.browsers.map(function (x) { return { name: x.name, value: x.visitors }; }), { total: btot, limit: 12 }));
    var os = card('Operating systems', 'layers', null, rankList(d.os.map(function (x) { return { name: x.name, value: x.visitors }; }), { total: otot, limit: 12 }));
    return [devCard, h('div', { class: 'grid g-2' }, browsers, os)];
  }

  function viewPages(d) {
    var ptot = d.pages.reduce(function (a, x) { return a + x.pageviews; }, 0);
    var pages = card('Most visited pages', 'file-text', null, table([
      { label: 'Page', render: function (x) { return h('div', { class: 'cell' }, h('div', null, h('div', { text: pageName(x.path) }), h('span', { class: 'path muted small', title: x.path, text: x.path }))); } },
      { label: 'Page views', r: true, render: function (x) { return NF.format(x.pageviews); } },
      { label: 'Unique visitors', r: true, render: function (x) { return NF.format(x.visitors); } },
      { label: 'Share', r: true, hideSm: true, render: function (x) { return shareCell(x.pageviews, ptot); } }
    ], d.pages, { empty: 'No page views in this period' }), { flush: true });
    var entries = card('Landing pages', 'door-open', 'Where visits start', table([
      { label: 'Page', render: function (x) { return h('span', { title: x.path, text: pageName(x.path) }); } },
      { label: 'Visits', r: true, render: function (x) { return NF.format(x.sessions); } },
      { label: 'Bounce', r: true, render: function (x) { return pctStr(x.bounces, x.sessions); } }
    ], d.entry_pages, { empty: 'No visits in this period' }), { flush: true });
    var clicks = card('Outbound clicks', 'mouse-pointer-click', 'WhatsApp, Instagram, email & other links', table([
      { label: 'Link', render: function (x) { return h('span', { class: 'path', title: x.target, text: x.target }); } },
      { label: 'Clicks', r: true, render: function (x) { return NF.format(x.clicks); } },
      { label: 'Visitors', r: true, render: function (x) { return NF.format(x.visitors); } }
    ], d.clicks, { empty: 'No outbound clicks in this period' }), { flush: true });
    return [pages, h('div', { class: 'grid g-2' }, entries, clicks)];
  }

  // -------------------------------------------------------------- render
  var renderers = { overview: viewOverview, live: viewLive, geography: viewGeography, traffic: viewTraffic, sources: viewSources, devices: viewDevices, pages: viewPages };
  function render() {
    var content = $('#content');
    disposeCharts();
    content.textContent = '';
    var v = VIEWS[state.view];
    $('#view-title').textContent = v.title;
    $('#view-sub').textContent = state.view === 'live' ? v.sub : v.sub + ' · ' + rangeLabel();
    document.title = v.title + ' · Kebbe Analytics';
    $('#range').style.visibility = state.view === 'live' ? 'hidden' : '';
    var d = state.data;
    if (!d) { content.appendChild(card('Loading', 'hourglass', null, miniEmpty('Loading analytics…', 'hourglass'))); return; }
    if (!d.overview.total_visitors) { content.appendChild(bigEmpty()); return; }
    renderers[state.view](d).forEach(function (n) { content.appendChild(n); });
  }

  // --------------------------------------------------------------- routing
  function route() {
    var v = (location.hash.match(/^#\/(\w+)/) || [])[1];
    if (!VIEWS[v]) { v = 'overview'; if (location.hash !== '#/overview') history.replaceState(null, '', '#/overview'); }
    state.view = v;
    document.querySelectorAll('#nav a').forEach(function (a) { var on = a.getAttribute('data-view') === v; a.classList.toggle('on', on); if (on) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current'); });
    document.body.classList.remove('nav-open');
    if (!state.signedIn) return;
    render();
    if (v === 'live') loadLive();
    window.scrollTo(0, 0);
  }
  window.addEventListener('hashchange', function () {
    // An email link opened in a tab that already shows the dashboard: reload so boot() handles it.
    if (/(^|[#&])(access_token|error_description)=/.test(location.hash)) { location.reload(); return; }
    route();
  });

  // ---------------------------------------------------------- range menu
  var menu = $('#range-menu'), rbtn = $('#range-btn');
  function syncRangeUI() {
    $('#range-label').textContent = rangeLabel();
    menu.querySelectorAll('[data-range]').forEach(function (b) { b.classList.toggle('on', b.getAttribute('data-range') === state.range); b.setAttribute('aria-checked', b.getAttribute('data-range') === state.range ? 'true' : 'false'); });
    var r = computeRange(), iso = function (x) { var y = new Date(x.getTime() - x.getTimezoneOffset() * 60000); return y.toISOString().slice(0, 10); };
    $('#custom-from').value = state.custom ? state.custom.from : iso(r.from);
    $('#custom-to').value = state.custom ? state.custom.to : iso(new Date(r.to.getTime() - 1));
    $('#custom-to').max = iso(new Date()); $('#custom-from').max = iso(new Date());
  }
  function setRange(range, custom) {
    state.range = range; state.custom = custom || null;
    try { localStorage.setItem('ka_range', JSON.stringify({ range: range, custom: state.custom })); } catch (e) {}
    syncRangeUI(); closeMenu(); loadData();
  }
  function closeMenu() { menu.hidden = true; rbtn.setAttribute('aria-expanded', 'false'); }
  rbtn.addEventListener('click', function (e) { e.stopPropagation(); var open = menu.hidden; menu.hidden = !open; rbtn.setAttribute('aria-expanded', String(open)); });
  menu.addEventListener('click', function (e) { e.stopPropagation(); var b = e.target.closest('[data-range]'); if (b) setRange(b.getAttribute('data-range')); });
  $('#custom-apply').addEventListener('click', function () {
    var f = $('#custom-from').value, t = $('#custom-to').value;
    if (!f || !t) return;
    if (f > t) { var x = f; f = t; t = x; }
    var days = (new Date(t) - new Date(f)) / 86400000;
    if (days > 365) { f = new Date(new Date(t) - 365 * 86400000).toISOString().slice(0, 10); }
    setRange('custom', { from: f, to: t });
  });
  document.addEventListener('click', closeMenu);
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape') { closeMenu(); document.body.classList.remove('nav-open'); } });
  $('#refresh').addEventListener('click', function () { loadData(); if (state.view === 'live') loadLive(); });
  $('#nav-open').addEventListener('click', function () { document.body.classList.add('nav-open'); });
  $('#nav-close').addEventListener('click', function () { document.body.classList.remove('nav-open'); });
  $('#scrim').addEventListener('click', function () { document.body.classList.remove('nav-open'); });

  // ------------------------------------------------------------------ boot
  async function boot() {
    if (window.top !== window.self) { document.body.textContent = 'This page cannot be embedded.'; return; } // clickjacking guard
    syncRangeUI();
    var link = await readAuthRedirect();
    if (link && link.error) { showForgot(link.error); document.body.classList.remove('booting'); return; }
    if (link && link.recovery) { showReset(link.recovery); document.body.classList.remove('booting'); return; }
    var res = await sb.auth.getSession();
    var session = res.data && res.data.session;
    var recovering = false;
    try { recovering = sessionStorage.getItem('ka_recovery') === '1'; } catch (e) {}
    if (session && recovering) showReset(session);
    else if (session) await enter(session);
    else showLogin();
    document.body.classList.remove('booting');
  }
  boot().catch(function (e) { document.body.classList.remove('booting'); showLogin('Could not start: ' + (e && e.message ? e.message : e)); });
})();
