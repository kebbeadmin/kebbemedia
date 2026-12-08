/* Kebbe Media analytics tracker. Small, cookie-free and anonymous.
   - A random visitor id is kept in localStorage so a refresh or a return visit is not
     counted as a new visitor. When the browser sends Global Privacy Control / Do Not
     Track, the id only lives for the browser session instead.
   - Sends one page view per page load, a light "still here" ping every minute while the
     page is visible (for the Live view), and outbound link clicks (WhatsApp, Instagram...).
   - Location is worked out on the server from the connection; nothing here reads GPS.
   - Add ?notrack to any page URL once to stop counting your own device (?track undoes it). */
(function () {
  'use strict';
  var ENDPOINT = 'https://spxkfizcjmhelyaaxsqx.supabase.co/functions/v1/track';
  var SESSION_MS = 30 * 60 * 1000;  // a visit ends after 30 minutes without activity
  var PING_MS = 60 * 1000;          // live-visitor heartbeat while the page is visible
  var MAX_IDLE_PINGS = 30;          // stop pinging after 30 minutes with no interaction
  var UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

  var w = window, d = document, n = navigator, loc = location;
  if (loc.hostname !== 'kebbeadmin.github.io') return;           // never count local copies
  if (loc.pathname.indexOf('/kebbemedia/analytics') === 0) return; // never count the dashboard
  if (n.webdriver) return;                                        // automated browsers
  if (!w.fetch || !w.JSON) return;

  function store(name) { try { var s = w[name]; s.setItem('kb_t', '1'); s.removeItem('kb_t'); return s; } catch (e) { return null; } }
  var ls = store('localStorage'), ss = store('sessionStorage');
  function get(s, k) { try { return s ? s.getItem(k) : null; } catch (e) { return null; } }
  function put(s, k, v) { try { if (s) s.setItem(k, v); } catch (e) {} }

  if (/[?&]notrack\b/.test(loc.search)) put(ls, 'kb_notrack', '1');
  if (/[?&]track\b/.test(loc.search) && ls) { try { ls.removeItem('kb_notrack'); } catch (e) {} }
  if (get(ls, 'kb_notrack')) return;

  function uuid() {
    if (w.crypto && crypto.randomUUID) return crypto.randomUUID();
    var b = new Uint8Array(16), h = '', i;
    if (w.crypto && crypto.getRandomValues) crypto.getRandomValues(b);
    else for (i = 0; i < 16; i++) b[i] = Math.random() * 256 | 0;
    b[6] = b[6] & 15 | 64; b[8] = b[8] & 63 | 128;
    for (i = 0; i < 16; i++) h += (b[i] + 256).toString(16).slice(1);
    return h.slice(0, 8) + '-' + h.slice(8, 12) + '-' + h.slice(12, 16) + '-' + h.slice(16, 20) + '-' + h.slice(20);
  }

  var privacy = n.globalPrivacyControl === true || n.doNotTrack === '1' || w.doNotTrack === '1';
  var vstore = privacy ? ss : (ls || ss);
  var vid = get(vstore, 'kb_vid');
  if (!vid || !UUID.test(vid)) { vid = uuid(); put(vstore, 'kb_vid', vid); }

  var q = new URLSearchParams(loc.search);
  var utm = { us: q.get('utm_source') || q.get('src'), um: q.get('utm_medium'), uc: q.get('utm_campaign') };

  // External referrer host (empty for internal navigation or none).
  function refHost() {
    try {
      var r = new URL(d.referrer);
      if (r.hostname === loc.hostname && r.pathname.indexOf('/kebbemedia') === 0) return '';
      return r.hostname;
    } catch (e) { return ''; }
  }

  // Visit (session) id, shared across tabs; a new visit starts after 30 idle minutes or
  // when the visitor arrives again from a different external source.
  var sess = null;
  function session(isPageview) {
    var s = null, now = Date.now(), src;
    try { s = JSON.parse(get(vstore, 'kb_sess')); } catch (e) {}
    if (!s || !UUID.test(s.id) || now - s.t > SESSION_MS) s = null;
    if (isPageview) {
      src = refHost() || (utm.us ? 'utm:' + utm.us : '');
      if (s && src && src !== s.r) s = null;
      if (!s) s = { id: uuid(), r: src };
    }
    if (!s) return null;
    s.t = now;
    put(vstore, 'kb_sess', JSON.stringify(s));
    sess = s;
    return s.id;
  }

  function send(data) {
    try {
      // text/plain keeps this a "simple" request: no CORS preflight, one request per event.
      w.fetch(ENDPOINT, { method: 'POST', body: JSON.stringify(data), keepalive: true, credentials: 'omit', mode: 'cors' })
        .catch(function () {});
    } catch (e) {}
  }

  var lastSent = 0, idlePings = 0;
  function pageview() {
    var tz = '';
    try { tz = Intl.DateTimeFormat().resolvedOptions().timeZone || ''; } catch (e) {}
    send({
      t: 'pv', vid: vid, sid: session(true), path: loc.pathname,
      ref: d.referrer ? d.referrer.slice(0, 500) : '',
      us: utm.us, um: utm.um, uc: utm.uc,
      tz: tz, lang: n.language || '', tp: n.maxTouchPoints || 0
    });
    lastSent = Date.now(); idlePings = 0;
  }

  function ping() {
    if (d.visibilityState !== 'visible' || idlePings >= MAX_IDLE_PINGS) return;
    var sid = session(false);
    if (!sid) { pageview(); return; }  // visit expired while the page stayed open
    idlePings++;
    send({ t: 'ping', vid: vid, sid: sid, path: loc.pathname });
    lastSent = Date.now();
  }

  pageview();
  w.setInterval(ping, PING_MS);

  function active() { idlePings = 0; }
  ['pointerdown', 'keydown', 'scroll', 'touchstart'].forEach(function (ev) {
    w.addEventListener(ev, active, { passive: true, capture: true });
  });
  d.addEventListener('visibilitychange', function () {
    if (d.visibilityState === 'visible' && Date.now() - lastSent > PING_MS) { idlePings = 0; ping(); }
  });
  // Coming back with the browser's Back button restores the page from cache: count it.
  w.addEventListener('pageshow', function (e) { if (e.persisted) pageview(); });

  // Outbound clicks (WhatsApp, Instagram, email, phone, other sites).
  d.addEventListener('click', function (e) {
    var a = e.target && e.target.closest ? e.target.closest('a[href]') : null;
    if (!a) return;
    var href = a.getAttribute('href') || '', target;
    if (/^mailto:/i.test(href)) target = 'mailto:' + href.slice(7).split('?')[0];
    else if (/^tel:/i.test(href)) target = 'tel:' + href.slice(4);
    else if (a.host && a.host !== loc.host && /^https?:$/.test(a.protocol)) target = a.host + a.pathname;
    else return;
    var sid = session(false) || (sess && sess.id);
    if (sid) send({ t: 'click', vid: vid, sid: sid, path: loc.pathname, target: target.slice(0, 300) });
  }, true);
})();
