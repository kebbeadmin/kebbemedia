/* Kebbe Media visit counter -> Supabase (table: kebbe_visits). Logs one "open" per page load
   and a "click" when a visitor taps a link that leaves the page (WhatsApp, Instagram, etc). */
(function () {
  var URL_ = 'https://hopoupxdlmhiruoenmxs.supabase.co/rest/v1/kebbe_visits';
  var KEY = 'sb_publishable_vEx-hdUMwKjbgwlqTI9-WQ_vBxl0qF_';

  // Skip when opened from your own computer for testing: add ?notrack once and it remembers.
  try {
    if (/[?&]notrack/.test(location.search)) localStorage.setItem('kb_notrack', '1');
    if (localStorage.getItem('kb_notrack')) return;
  } catch (e) {}
  if (navigator.webdriver) return;

  function cut(s, n) { return s ? String(s).slice(0, n) : null; }

  var vid = null, isNew = null;
  try {
    vid = localStorage.getItem('kb_vid');
    isNew = !vid;
    if (!vid) {
      vid = (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2));
      localStorage.setItem('kb_vid', vid);
    }
  } catch (e) {}

  var q = new URLSearchParams(location.search);
  var ua = navigator.userAgent || '';
  var device = /iPad|Tablet/i.test(ua) ? 'tablet' : (/Mobi|Android|iPhone/i.test(ua) ? 'mobile' : 'desktop');

  function send(event, target) {
    var body = JSON.stringify({
      event: event,
      visitor_id: cut(vid, 64),
      is_new_visitor: event === 'open' ? isNew : null,
      page: cut(location.pathname, 300),
      target: cut(target, 500),
      referrer: cut(document.referrer, 500),
      utm_source: cut(q.get('utm_source') || q.get('src'), 100),
      utm_medium: cut(q.get('utm_medium'), 100),
      utm_campaign: cut(q.get('utm_campaign'), 100),
      device: device,
      screen: cut(screen.width + 'x' + screen.height, 20),
      lang: cut(navigator.language, 20),
      user_agent: cut(ua, 400)
    });
    try {
      fetch(URL_, {
        method: 'POST',
        keepalive: true,
        headers: {
          'apikey': KEY,
          'Authorization': 'Bearer ' + KEY,
          'Content-Type': 'application/json',
          'Prefer': 'return=minimal'
        },
        body: body
      }).catch(function () {});
    } catch (e) {}
  }

  send('open');

  document.addEventListener('click', function (e) {
    var a = e.target && e.target.closest ? e.target.closest('a[href]') : null;
    if (!a) return;
    var href = a.getAttribute('href') || '';
    if (href.charAt(0) === '#' || /^javascript:/i.test(href)) return;
    var external = a.host && a.host !== location.host;
    if (external || /^(mailto|tel|https?:\/\/wa\.me)/i.test(href)) send('click', a.href);
  }, true);
})();
