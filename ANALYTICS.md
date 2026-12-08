# Kebbe Media website analytics

Private, cookie-free visitor analytics for https://kebbeadmin.github.io/kebbemedia/,
running entirely on GitHub Pages + the existing **kebbe-hub** Supabase project (Free plan).

- **Dashboard:** https://kebbeadmin.github.io/kebbemedia/analytics/ (sign-in required)
- **Tracker:** `track.js` (already loaded by every page of the site)
- **Backend:** `supabase/` (database migrations + the `track` Edge Function)

## How it works

```
Visitor's browser ──(track.js, text/plain POST, no key)──▶ Edge Function `track`
                                                             │  checks origin, drops bots, validates input
                                                             │  parses device/browser/OS from User-Agent
                                                             │  classifies source (referrer, UTM, in-app browser)
                                                             │  looks up country/city from the IP (GeoJS → ipwho.is)
                                                             ▼  IP is used for the lookup only, never stored
                                         public.analytics_ingest()  (service_role only)
                                                             ▼
                                   analytics.sessions / analytics.pageviews / analytics.events
                                                             ▲  Row Level Security: admins only
Admin's browser ──(Supabase Auth email+password)──▶ public.analytics_dashboard() / analytics_live()
                                                     (SECURITY INVOKER → every read passes RLS)
```

### Security
- All analytics tables live in the `analytics` schema, which is **not exposed** through the REST API.
- RLS is enabled on every table. The only policies are `SELECT` for users listed in
  `analytics.admins`. There are no insert/update/delete policies at all.
- Visitors' browsers cannot write to the database. Only the Edge Function can, using the
  service-role key that Supabase injects into the function at runtime (it is not in this repo).
- The dashboard's read functions run **as the signed-in user** (SECURITY INVOKER), so RLS filters
  every query, and they also refuse non-admins explicitly. Hiding or editing the dashboard HTML
  cannot reveal anything.
- The dashboard only contains the Supabase URL and the **publishable** key, both public by design.
- Country/city come only from the server-side IP lookup. Nothing the browser sends about
  location is trusted. If the lookup fails, the visit is stored as *Unknown*.
- The dashboard sends a strict Content-Security-Policy, `noindex`, `no-referrer`, and refuses to
  run inside a frame. Sign-in sessions use `sessionStorage` (ended when the browser closes) unless
  “Keep me signed in” is ticked, and they sign out automatically after 30 idle minutes.

### Privacy
- Anonymous random visitor id in `localStorage` (`kb_vid`): no cookies, no fingerprinting, and no IP
  addresses or exact locations are stored.
- Browsers that send **Global Privacy Control / Do Not Track** get a session-only id.
- Your own devices: open any page once with `?notrack` (for example
  `https://kebbeadmin.github.io/kebbemedia/?notrack`) and that browser is never counted again.
  `?track` turns counting back on.

### Counting rules
| Metric | Definition |
|---|---|
| Unique visitor | distinct anonymous visitor id |
| Visit (session) | ends after 30 min without activity, or when the visitor arrives again from a different external source |
| Page view | one per page load. Reloading the same page within 10 s is not counted again. Coming back with the Back button counts |
| Active / live | at least one event in the last **3 minutes**. Open pages send a heartbeat every 60 s while visible, and stop after 30 idle minutes |
| New visitor | first visit ever seen for that visitor id (decided on the server) |
| Bots | crawlers, headless browsers and link-preview fetchers are discarded |

## Supabase Free plan budget

| Resource (Free limit) | Usage |
|---|---|
| Database size (500 MB) | ≈ 150–250 bytes per page view including indexes → 100,000 page views ≈ 20 MB |
| Edge Function invocations (500 K / month, whole org) | 1 per page view + ~1 per minute of active reading. 5,000 visits/month ≈ 25–40 K |
| Egress (5 GB) | tracker responses are empty (204). One dashboard load is a single compact JSON response, typically 5–40 KB |
| Realtime | **not used**. The Live view polls every 15 s, and only while it is open and the tab is visible |
| Active projects (2) | uses the already-active kebbe-hub project. The constant tracker traffic also keeps it from auto-pausing |

## Deployment

The dashboard is a folder of the existing site, so it deploys with it. **GitHub Pages publishes the
`main` branch** of `kebbeadmin/kebbemedia`. Merging the analytics branch into `main` makes both the
new tracker and the dashboard live (Pages usually updates within 1–2 minutes).

The backend is already deployed to kebbe-hub: the migrations in `supabase/migrations/` and the Edge
Function `track`. To change it later:

```bash
# one-time
npm i -g supabase
supabase login
supabase link --project-ref spxkfizcjmhelyaaxsqx

# after editing supabase/functions/track/index.ts
supabase functions deploy track --no-verify-jwt

# after adding a new file in supabase/migrations/
supabase db push
```

Nothing needs GitHub Secrets: the site is static and holds no secret values. The service-role key
stays inside Supabase.

### Managing dashboard access
Only accounts in `analytics.admins` can see data. Run these in the Supabase SQL editor:

```sql
-- give an existing Auth user access
insert into analytics.admins (user_id, note)
select id, 'added by owner' from auth.users where email = 'person@example.com';

-- remove access
delete from analytics.admins where user_id = (select id from auth.users where email = 'person@example.com');
```

**Forgot password:** the sign-in screen has a "Forgot password?" link that emails a one-time reset
link. For that link to come back to the dashboard, add
`https://kebbeadmin.github.io/kebbemedia/analytics/` under Supabase → Authentication → URL
Configuration → **Redirect URLs**. Without it, Supabase sends the link to the project's Site URL instead.

Recommended in Supabase → Authentication: keep **public sign-ups disabled** if the kebbe-hub portal
doesn't need them, and turn on **leaked-password protection**. Neither affects analytics security
(non-admins see nothing either way), but both are good hygiene.

## Data retention (enabled)

Raw visits are kept for **13 months**, so year-over-year comparisons keep working.
- A `pg_cron` job named `analytics-retention` runs at 03:17 UTC on the 1st of every month.
- It calls `analytics.purge_old_data()`, which deletes visits whose last activity is older than
  13 months. Their page views and clicks go with them (`on delete cascade`).
- The "all time" totals and "first seen" date on the dashboard therefore cover the last 13 months.

```sql
-- check the job and its recent runs
select * from cron.job where jobname = 'analytics-retention';
select * from cron.job_run_details order by start_time desc limit 5;

-- change the schedule or pause it
select cron.alter_job((select jobid from cron.job where jobname = 'analytics-retention'), active := false);
```

## Files

| Path | Purpose |
|---|---|
| `track.js` | public tracker (replaces the previous `kebbe_visits` counter; outbound-click tracking kept) |
| `analytics/index.html` | dashboard shell (login + app) |
| `analytics/assets/` | dashboard code, styles and public config |
| `analytics/vendor/` | Apache ECharts, supabase-js, Natural Earth world map, flag-icons (see `LICENSES.md`) |
| `supabase/migrations/` | schema, RLS, ingest and dashboard functions |
| `supabase/functions/track/` | the collector Edge Function |
