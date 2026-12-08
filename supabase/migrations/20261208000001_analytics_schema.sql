-- Kebbe Media website analytics: schema, tables, indexes and Row Level Security.
--
-- Everything lives in its own `analytics` schema, which is NOT exposed through the
-- Supabase REST API. Visitors' browsers never write to these tables directly: the
-- `track` Edge Function (server side) validates each event and calls
-- public.analytics_ingest(), which only the service_role may execute.
-- The dashboard reads through SECURITY INVOKER functions, so every read is
-- filtered by the RLS policies below: only users listed in analytics.admins see rows.

create schema if not exists analytics;
revoke all on schema analytics from public, anon;
grant usage on schema analytics to authenticated;   -- needed so RLS-checked reads can run

-- ---------------------------------------------------------------------------
-- Admin allow-list (independent of the kebbe-hub portal roles)
-- ---------------------------------------------------------------------------
create table if not exists analytics.admins (
  user_id  uuid primary key references auth.users (id) on delete cascade,
  added_at timestamptz not null default now(),
  note     text
);
alter table analytics.admins enable row level security;
revoke all on analytics.admins from public, anon, authenticated;
grant select on analytics.admins to authenticated;
drop policy if exists admins_read_self on analytics.admins;
create policy admins_read_self on analytics.admins
  for select to authenticated using (user_id = (select auth.uid()));

create or replace function analytics.is_admin()
returns boolean
language sql stable security definer
set search_path = ''
as $$
  select exists (select 1 from analytics.admins a where a.user_id = (select auth.uid()));
$$;
revoke all on function analytics.is_admin() from public, anon;
grant execute on function analytics.is_admin() to authenticated;

-- ---------------------------------------------------------------------------
-- Sessions: one row per visit (30 min inactivity ends a visit).
-- Geo is filled in server-side from the request IP; the IP itself is never stored.
-- ---------------------------------------------------------------------------
create table if not exists analytics.sessions (
  id             uuid primary key,
  visitor_id     uuid not null,
  started_at     timestamptz not null default now(),
  last_seen_at   timestamptz not null default now(),
  last_pv_at     timestamptz not null default now(),
  is_new_visitor boolean not null default false,
  entry_path     text not null check (length(entry_path) <= 300),
  current_path   text not null check (length(current_path) <= 300),
  pageviews      integer not null default 1,
  referrer_host  text check (length(referrer_host) <= 255),
  source         text not null default 'Direct' check (length(source) <= 60),
  source_type    text not null default 'direct'
                 check (source_type in ('direct','search','social','referral','campaign','email','internal')),
  utm_source     text check (length(utm_source) <= 100),
  utm_medium     text check (length(utm_medium) <= 100),
  utm_campaign   text check (length(utm_campaign) <= 100),
  device         text not null default 'desktop' check (device in ('mobile','tablet','desktop')),
  browser        text not null default 'Other' check (length(browser) <= 40),
  os             text not null default 'Other' check (length(os) <= 40),
  lang           text check (length(lang) <= 20),
  country_code   text check (country_code ~ '^[A-Z]{2}$'),
  country        text check (length(country) <= 80),
  region         text check (length(region) <= 80),
  city           text check (length(city) <= 80),
  timezone       text check (length(timezone) <= 60),
  geo_status     smallint not null default 0   -- 0 = pending, 1 = resolved, 2 = unavailable
);
create index if not exists sessions_started_at_idx   on analytics.sessions (started_at);
create index if not exists sessions_last_seen_at_idx on analytics.sessions (last_seen_at);
create index if not exists sessions_visitor_id_idx   on analytics.sessions (visitor_id);

-- ---------------------------------------------------------------------------
-- Page views: one compact row per page load.
-- ---------------------------------------------------------------------------
create table if not exists analytics.pageviews (
  id         bigint generated always as identity primary key,
  session_id uuid not null references analytics.sessions (id) on delete cascade,
  visitor_id uuid not null,
  created_at timestamptz not null default now(),
  path       text not null check (length(path) <= 300)
);
create index if not exists pageviews_created_at_idx on analytics.pageviews (created_at);
create index if not exists pageviews_session_id_idx on analytics.pageviews (session_id);

-- ---------------------------------------------------------------------------
-- Events: outbound link clicks (WhatsApp, Instagram, email, phone...), kept from
-- the previous tracker so that existing behaviour is preserved.
-- ---------------------------------------------------------------------------
create table if not exists analytics.events (
  id         bigint generated always as identity primary key,
  session_id uuid not null references analytics.sessions (id) on delete cascade,
  visitor_id uuid not null,
  created_at timestamptz not null default now(),
  type       text not null check (type in ('click')),
  path       text not null check (length(path) <= 300),
  target     text check (length(target) <= 300)
);
create index if not exists events_created_at_idx on analytics.events (created_at);
create index if not exists events_session_id_idx on analytics.events (session_id);

-- ---------------------------------------------------------------------------
-- Row Level Security: read-only for allow-listed admins, nothing for anyone else.
-- No INSERT/UPDATE/DELETE policies exist, so only the database owner (through the
-- service-role-only ingest functions) can write.
-- ---------------------------------------------------------------------------
alter table analytics.sessions  enable row level security;
alter table analytics.pageviews enable row level security;
alter table analytics.events    enable row level security;

revoke all on analytics.sessions, analytics.pageviews, analytics.events from public, anon, authenticated;
grant select on analytics.sessions, analytics.pageviews, analytics.events to authenticated;

drop policy if exists sessions_admin_read  on analytics.sessions;
drop policy if exists pageviews_admin_read on analytics.pageviews;
drop policy if exists events_admin_read    on analytics.events;
create policy sessions_admin_read  on analytics.sessions  for select to authenticated using ((select analytics.is_admin()));
create policy pageviews_admin_read on analytics.pageviews for select to authenticated using ((select analytics.is_admin()));
create policy events_admin_read    on analytics.events    for select to authenticated using ((select analytics.is_admin()));
