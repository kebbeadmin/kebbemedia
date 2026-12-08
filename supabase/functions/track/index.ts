// Kebbe Media analytics collector (Supabase Edge Function: `track`).
//
// The public website posts small JSON events here. This function:
//   * accepts events only from the Kebbe Media origin, drops bots and oversized/invalid input,
//   * derives device / browser / OS from the User-Agent header and the traffic source
//     from the referrer + UTM tags (nothing the browser claims about location is trusted),
//   * looks up the approximate country / city once per visit from the request IP using
//     the free GeoJS service (falling back to ipwho.is) - the IP address is never stored,
//   * writes through public.analytics_ingest(), which only the service role may execute.
// The service-role key is provided by Supabase inside the function runtime and never
// reaches the browser.

const SITE_ORIGIN = "https://kebbeadmin.github.io";
const SITE_PREFIX = "/kebbemedia";
const EXCLUDED_PREFIX = "/kebbemedia/analytics";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;

const CORS = {
  "Access-Control-Allow-Origin": SITE_ORIGIN,
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "content-type",
  "Access-Control-Max-Age": "86400",
  "Vary": "Origin",
};

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const BOT_RE =
  /bot\b|bot\/|crawl|spider|slurp|headless|lighthouse|pagespeed|gtmetrix|pingdom|uptime|preview|facebookexternalhit|embedly|quora link|python|curl\/|wget|httpclient|okhttp|axios|node-fetch|go-http|java\/|phantom|selenium|puppeteer|playwright|scrapy/i;

// ---------------------------------------------------------------------------
// Best-effort, per-instance limits (Edge Function instances are short-lived).
// ---------------------------------------------------------------------------
const hits = new Map<string, { n: number; reset: number }>();
function rateLimited(key: string): boolean {
  const now = Date.now();
  const h = hits.get(key);
  if (!h || h.reset < now) {
    if (hits.size > 5000) hits.clear();
    hits.set(key, { n: 1, reset: now + 60_000 });
    return false;
  }
  h.n++;
  return h.n > 120;
}

type Geo = { country_code: string | null; country: string | null; region: string | null; city: string | null; timezone: string | null };
const geoCache = new Map<string, { g: Geo; exp: number }>();

const regionNames = new Intl.DisplayNames(["en"], { type: "region" });
function countryName(cc: string): string | null {
  try {
    const n = regionNames.of(cc);
    return n && n !== cc ? n : null;
  } catch {
    return null;
  }
}
function validTz(tz: unknown): string | null {
  if (typeof tz !== "string" || !tz || tz.length > 60) return null;
  try {
    new Intl.DateTimeFormat("en", { timeZone: tz });
    return tz;
  } catch {
    return null;
  }
}
function cleanPlace(s: unknown): string | null {
  if (typeof s !== "string") return null;
  const t = s.replace(/[\u0000-\u001f<>]/g, "").trim().slice(0, 80);
  if (!t || /^(unknown|null|undefined|-|n\/a)$/i.test(t) || /^\d+$/.test(t)) return null;
  return t;
}
function normalizeGeo(cc: unknown, region: unknown, city: unknown, tz: unknown): Geo {
  const code = typeof cc === "string" ? cc.trim().toUpperCase() : "";
  if (!/^[A-Z]{2}$/.test(code) || code === "XX" || code === "ZZ") {
    return { country_code: null, country: null, region: null, city: null, timezone: validTz(tz) };
  }
  const name = countryName(code);
  if (!name) return { country_code: null, country: null, region: null, city: null, timezone: validTz(tz) };
  return { country_code: code, country: name, region: cleanPlace(region), city: cleanPlace(city), timezone: validTz(tz) };
}

async function fetchJson(url: string, ms = 2500): Promise<any> {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), ms);
  try {
    const r = await fetch(url, { signal: ctl.signal, headers: { accept: "application/json" } });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return await r.json();
  } finally {
    clearTimeout(timer);
  }
}

function isPublicIp(ip: string): boolean {
  if (!ip) return false;
  if (/^(10\.|127\.|169\.254\.|192\.168\.|0\.)/.test(ip)) return false;
  if (/^172\.(1[6-9]|2\d|3[01])\./.test(ip)) return false;
  if (/^(::1$|fc|fd|fe80)/i.test(ip)) return false;
  return /^[0-9a-f:.]+$/i.test(ip);
}

async function lookupGeo(ip: string): Promise<Geo | null> {
  const cached = geoCache.get(ip);
  if (cached && cached.exp > Date.now()) return cached.g;
  let g: Geo | null = null;
  try {
    const j = await fetchJson(`https://get.geojs.io/v1/ip/geo/${encodeURIComponent(ip)}.json`);
    g = normalizeGeo(j?.country_code, j?.region, j?.city, j?.timezone);
  } catch (e) {
    console.warn("geojs failed:", String(e));
  }
  if (!g || !g.country_code) {
    try {
      const j = await fetchJson(`https://ipwho.is/${encodeURIComponent(ip)}?fields=success,country_code,region,city,timezone`);
      if (j?.success !== false) {
        const alt = normalizeGeo(j?.country_code, j?.region, j?.city, j?.timezone?.id);
        if (alt.country_code) g = alt;
      }
    } catch (e) {
      console.warn("ipwho.is failed:", String(e));
    }
  }
  if (g) {
    if (geoCache.size > 2000) geoCache.clear();
    geoCache.set(ip, { g, exp: Date.now() + 6 * 3600_000 });
  }
  return g;
}

// ---------------------------------------------------------------------------
// User-Agent parsing (deliberately small; covers the browsers that matter).
// ---------------------------------------------------------------------------
function parseUA(ua: string, touch: number) {
  const macTouch = /Macintosh/.test(ua) && touch > 1; // iPadOS reports itself as a Mac
  let os = "Other";
  if (/iPhone|iPod/.test(ua)) os = "iOS";
  else if (/iPad/.test(ua) || macTouch) os = "iPadOS";
  else if (/Android/.test(ua)) os = "Android";
  else if (/CrOS/.test(ua)) os = "ChromeOS";
  else if (/Windows/.test(ua)) os = "Windows";
  else if (/Mac OS X|Macintosh/.test(ua)) os = "macOS";
  else if (/Linux|X11/.test(ua)) os = "Linux";

  let device: "mobile" | "tablet" | "desktop" = "desktop";
  if (/iPad|Tablet|PlayBook|Silk|Kindle/i.test(ua) || macTouch || (/Android/.test(ua) && !/Mobile/.test(ua))) device = "tablet";
  else if (/Mobi|iPhone|iPod|Android.*Mobile|Windows Phone|IEMobile/i.test(ua)) device = "mobile";

  let browser = "Other";
  if (/Instagram/.test(ua)) browser = "Instagram app";
  else if (/FBAN|FBAV|FB_IAB/.test(ua)) browser = "Facebook app";
  else if (/TikTok|musical_ly|BytedanceWebview/i.test(ua)) browser = "TikTok app";
  else if (/Snapchat/.test(ua)) browser = "Snapchat app";
  else if (/LinkedInApp/.test(ua)) browser = "LinkedIn app";
  else if (/Edg(e|A|iOS)?\//.test(ua)) browser = "Edge";
  else if (/OPR\/|Opera|OPT\//.test(ua)) browser = "Opera";
  else if (/SamsungBrowser/.test(ua)) browser = "Samsung Internet";
  else if (/Firefox|FxiOS/.test(ua)) browser = "Firefox";
  else if (/Chrome|CriOS|Chromium/.test(ua)) browser = "Chrome";
  else if (/Safari/.test(ua)) browser = "Safari";
  return { os, device, browser };
}

// ---------------------------------------------------------------------------
// Traffic source classification.
// ---------------------------------------------------------------------------
const SOURCES: Array<[RegExp, string, string]> = [
  [/(^|\.)instagram\.com$/, "Instagram", "social"],
  [/(^|\.)(facebook\.com|fb\.com|fb\.me|messenger\.com)$/, "Facebook", "social"],
  [/(^|\.)google\.[a-z.]+$/, "Google", "search"],
  [/(^|\.)bing\.com$/, "Bing", "search"],
  [/(^|\.)(duckduckgo\.com)$/, "DuckDuckGo", "search"],
  [/(^|\.)(yahoo\.[a-z.]+)$/, "Yahoo", "search"],
  [/(^|\.)(yandex\.[a-z.]+|baidu\.com|ecosia\.org|search\.brave\.com|startpage\.com)$/, "Other search", "search"],
  [/(^|\.)(chatgpt\.com|openai\.com|perplexity\.ai|claude\.ai|gemini\.google\.com|copilot\.microsoft\.com)$/, "AI assistants", "referral"],
  [/(^|\.)(t\.co|twitter\.com|x\.com)$/, "X (Twitter)", "social"],
  [/(^|\.)(linkedin\.com|lnkd\.in)$/, "LinkedIn", "social"],
  [/(^|\.)(youtube\.com|youtu\.be)$/, "YouTube", "social"],
  [/(^|\.)tiktok\.com$/, "TikTok", "social"],
  [/(^|\.)snapchat\.com$/, "Snapchat", "social"],
  [/(^|\.)(whatsapp\.com|wa\.me)$/, "WhatsApp", "social"],
  [/(^|\.)(pinterest\.[a-z.]+|pin\.it)$/, "Pinterest", "social"],
  [/(^|\.)reddit\.com$/, "Reddit", "social"],
  [/(^|\.)(threads\.net|threads\.com)$/, "Threads", "social"],
  [/(^|\.)(mail\.google\.com|outlook\.live\.com|outlook\.office\.com|mail\.yahoo\.com)$/, "Email", "email"],
];
const UTM_NAMES: Record<string, [string, string]> = {
  ig: ["Instagram", "social"], instagram: ["Instagram", "social"],
  fb: ["Facebook", "social"], facebook: ["Facebook", "social"], meta: ["Facebook", "social"],
  google: ["Google", "search"], tiktok: ["TikTok", "social"], linkedin: ["LinkedIn", "social"],
  whatsapp: ["WhatsApp", "social"], wa: ["WhatsApp", "social"], x: ["X (Twitter)", "social"],
  twitter: ["X (Twitter)", "social"], youtube: ["YouTube", "social"], snapchat: ["Snapchat", "social"],
  email: ["Email", "email"], newsletter: ["Email", "email"],
};

function classify(refHost: string | null, utmSource: string | null, ua: string): { source: string; type: string } {
  if (utmSource) {
    const k = utmSource.toLowerCase().replace(/[^a-z]/g, "");
    if (UTM_NAMES[k]) return { source: UTM_NAMES[k][0], type: UTM_NAMES[k][1] };
    return { source: utmSource.slice(0, 60), type: "campaign" };
  }
  if (refHost) {
    const host = refHost.split("/")[0];
    for (const [re, name, type] of SOURCES) if (re.test(host)) return { source: name, type };
    return { source: refHost.slice(0, 60), type: "referral" };
  }
  // In-app browsers often send no referrer; their User-Agent still tells us the app.
  if (/Instagram/.test(ua)) return { source: "Instagram", type: "social" };
  if (/FBAN|FBAV|FB_IAB/.test(ua)) return { source: "Facebook", type: "social" };
  if (/TikTok|musical_ly/i.test(ua)) return { source: "TikTok", type: "social" };
  if (/Snapchat/.test(ua)) return { source: "Snapchat", type: "social" };
  if (/LinkedInApp/.test(ua)) return { source: "LinkedIn", type: "social" };
  return { source: "Direct", type: "direct" };
}

function str(v: unknown, max: number): string | null {
  if (typeof v !== "string") return null;
  const t = v.replace(/[\u0000-\u001f]/g, "").trim();
  return t ? t.slice(0, max) : null;
}

function normalizePath(p: unknown): string | null {
  const s = str(p, 300);
  if (!s || s[0] !== "/") return null;
  let path = s.split(/[?#]/)[0];
  try {
    path = decodeURI(path);
  } catch { /* keep raw */ }
  path = path.replace(/\/index\.html?$/i, "/").replace(/\/{2,}/g, "/");
  if (!path.startsWith(SITE_PREFIX) || path.startsWith(EXCLUDED_PREFIX)) return null;
  return path.slice(0, 300);
}

function referrerHost(ref: unknown): string | null {
  const s = str(ref, 500);
  if (!s) return null;
  try {
    const u = new URL(s);
    if (!/^https?:$/.test(u.protocol)) return null;
    const host = u.hostname.toLowerCase().replace(/^www\./, "").replace(/^(m|l|lm|mobile)\.(?=facebook\.com|instagram\.com)/, "");
    if (host === "kebbeadmin.github.io") {
      if (u.pathname.startsWith(SITE_PREFIX)) return null; // internal navigation
      const seg = u.pathname.split("/")[1];
      return seg ? `${host}/${seg}` : host;
    }
    return host.slice(0, 255);
  } catch {
    return null;
  }
}

async function rpc(fn: string, body: unknown): Promise<any> {
  const r = await fetch(`${SUPABASE_URL}/rest/v1/rpc/${fn}`, {
    method: "POST",
    headers: {
      apikey: SERVICE_KEY,
      Authorization: `Bearer ${SERVICE_KEY}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
  });
  if (!r.ok) throw new Error(`${fn}: HTTP ${r.status} ${(await r.text()).slice(0, 200)}`);
  const text = await r.text();
  return text ? JSON.parse(text) : null;
}

const empty = (status: number) => new Response(null, { status, headers: CORS });

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return empty(204);
  if (req.method !== "POST") return empty(405);
  if (req.headers.get("origin") !== SITE_ORIGIN) return empty(403);

  const ua = req.headers.get("user-agent") ?? "";
  if (!ua || BOT_RE.test(ua)) return empty(204);

  const ip = (req.headers.get("cf-connecting-ip") ??
    req.headers.get("x-real-ip") ??
    (req.headers.get("x-forwarded-for") ?? "").split(",")[0]).trim();
  if (rateLimited(ip || "unknown")) return empty(429);

  let raw = "";
  try {
    raw = await req.text();
  } catch {
    return empty(400);
  }
  if (!raw || raw.length > 4096) return empty(413);

  let e: any;
  try {
    e = JSON.parse(raw);
  } catch {
    return empty(400);
  }
  if (!e || typeof e !== "object") return empty(400);

  const t = e.t;
  const vid = str(e.vid, 36);
  const sid = str(e.sid, 36);
  const path = normalizePath(e.path);
  if (!["pv", "ping", "click"].includes(t) || !vid || !sid || !UUID_RE.test(vid) || !UUID_RE.test(sid) || !path) {
    return empty(400);
  }

  const payload: Record<string, unknown> = { t, vid: vid.toLowerCase(), sid: sid.toLowerCase(), path };

  if (t === "pv") {
    const ref = referrerHost(e.ref);
    const utmSource = str(e.us, 100);
    const { source, type } = classify(ref, utmSource, ua);
    const touch = Number.isFinite(e.tp) ? Math.max(0, Math.min(20, Number(e.tp))) : 0;
    const { os, device, browser } = parseUA(ua, touch);
    Object.assign(payload, {
      referrer_host: ref,
      source,
      source_type: type,
      utm_source: utmSource,
      utm_medium: str(e.um, 100),
      utm_campaign: str(e.uc, 100),
      device,
      browser,
      os,
      lang: str(e.lang, 20),
      tz: validTz(e.tz), // browser time zone; replaced by the IP-based one when available
    });
  } else if (t === "click") {
    const target = str(e.target, 300);
    if (!target) return empty(400);
    payload.target = target;
  }

  let result: any;
  try {
    result = await rpc("analytics_ingest", { p: payload });
  } catch (err) {
    console.error(String(err));
    return empty(500);
  }

  if (t === "pv" && result?.ok && (result.new_session || result.need_geo)) {
    const work = (async () => {
      const g = isPublicIp(ip) ? await lookupGeo(ip) : null;
      await rpc("analytics_set_geo", {
        p_sid: payload.sid,
        p: g ?? { country_code: null },
      });
    })().catch((err) => console.error("geo:", String(err)));
    // Respond immediately; finish the lookup in the background where supported.
    // deno-lint-ignore no-explicit-any
    const rt = (globalThis as any).EdgeRuntime;
    if (rt?.waitUntil) rt.waitUntil(work);
    else await work;
  }

  return empty(204);
});
