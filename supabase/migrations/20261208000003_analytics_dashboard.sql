-- Dashboard read functions. SECURITY INVOKER: they run as the signed-in user, so
-- every table read goes through the RLS policies (admins only). They also refuse
-- non-admins explicitly, so a non-admin gets a clear error instead of zeros.
-- Each call returns one compact JSON document, which keeps API egress small.

create or replace function public.analytics_whoami()
returns jsonb
language sql stable security invoker
set search_path = ''
as $$
  select jsonb_build_object('signed_in', auth.uid() is not null, 'is_admin', analytics.is_admin());
$$;

-- Period totals, used for the current and the previous (comparison) period.
create or replace function analytics.period_stats(p_from timestamptz, p_to timestamptz)
returns jsonb
language sql stable security invoker
set search_path = ''
as $$
  select jsonb_build_object(
    'pageviews', (select count(*) from analytics.pageviews
                   where created_at >= p_from and created_at < p_to),
    'visitors',  (select count(distinct visitor_id) from analytics.pageviews
                   where created_at >= p_from and created_at < p_to),
    'sessions',        s.sessions,
    'new_visitors',    s.new_visitors,
    'bounce_sessions', s.bounces,
    'avg_duration_s',  s.avg_duration_s
  )
  from (
    select count(*) as sessions,
           count(*) filter (where is_new_visitor) as new_visitors,
           count(*) filter (where pageviews = 1) as bounces,
           coalesce(round(avg(extract(epoch from last_seen_at - started_at)))::int, 0) as avg_duration_s
      from analytics.sessions
     where started_at >= p_from and started_at < p_to
  ) s;
$$;
revoke all on function analytics.period_stats(timestamptz, timestamptz) from public, anon;
grant execute on function analytics.period_stats(timestamptz, timestamptz) to authenticated;

create or replace function public.analytics_dashboard(p_from timestamptz, p_to timestamptz, p_tz text default 'UTC')
returns jsonb
language plpgsql stable security invoker
set search_path = ''
as $$
declare
  v_tz    text := 'UTC';
  v_last  timestamptz;
  v_span  interval;
  v_today timestamptz;
  v_w0    timestamptz;
  v_m0    timestamptz;
  r       jsonb;
begin
  if not analytics.is_admin() then
    raise exception 'not authorized' using errcode = '42501';
  end if;
  if p_from is null or p_to is null or p_to <= p_from or p_to - p_from > interval '400 days' then
    raise exception 'invalid date range' using errcode = '22023';
  end if;
  if p_tz is not null and exists (select 1 from pg_catalog.pg_timezone_names where name = p_tz) then
    v_tz := p_tz;
  end if;

  v_last  := p_to - interval '1 microsecond';
  v_span  := p_to - p_from;
  v_today := date_trunc('day', now() at time zone v_tz) at time zone v_tz;
  v_w0    := (date_trunc('week',  v_last at time zone v_tz) - interval '11 weeks')  at time zone v_tz;
  v_m0    := (date_trunc('month', v_last at time zone v_tz) - interval '11 months') at time zone v_tz;

  r := jsonb_build_object(
    'tz', v_tz,
    'from', p_from,
    'to', p_to,
    'generated_at', now(),

    'overview', jsonb_build_object(
      'current',  analytics.period_stats(p_from, p_to),
      'previous', analytics.period_stats(p_from - v_span, p_from),
      'total_visitors',  (select count(distinct visitor_id) from analytics.sessions),
      'total_pageviews', (select count(*) from analytics.pageviews),
      'first_seen',      (select min(started_at) from analytics.sessions),
      'today_visitors',  (select count(distinct visitor_id) from analytics.pageviews where created_at >= v_today),
      'today_pageviews', (select count(*) from analytics.pageviews where created_at >= v_today),
      'active_now',      (select count(distinct visitor_id) from analytics.sessions
                           where last_seen_at > now() - interval '3 minutes')
    ),

    'daily', (
      select coalesce(jsonb_agg(jsonb_build_object('t', to_char(d, 'YYYY-MM-DD'),
               'pv', coalesce(a.pv, 0), 'uv', coalesce(a.uv, 0), 'ss', coalesce(b.ss, 0)) order by d), '[]'::jsonb)
        from generate_series(date_trunc('day', p_from at time zone v_tz),
                             date_trunc('day', v_last at time zone v_tz), interval '1 day') d
        left join (select date_trunc('day', created_at at time zone v_tz) k, count(*) pv, count(distinct visitor_id) uv
                     from analytics.pageviews where created_at >= p_from and created_at < p_to group by 1) a on a.k = d
        left join (select date_trunc('day', started_at at time zone v_tz) k, count(*) ss
                     from analytics.sessions where started_at >= p_from and started_at < p_to group by 1) b on b.k = d
    ),

    'hourly', case when v_span <= interval '48 hours' then (
      select coalesce(jsonb_agg(jsonb_build_object('t', to_char(d, 'YYYY-MM-DD"T"HH24:00'),
               'pv', coalesce(a.pv, 0), 'uv', coalesce(a.uv, 0)) order by d), '[]'::jsonb)
        from generate_series(date_trunc('hour', p_from at time zone v_tz),
                             date_trunc('hour', v_last at time zone v_tz), interval '1 hour') d
        left join (select date_trunc('hour', created_at at time zone v_tz) k, count(*) pv, count(distinct visitor_id) uv
                     from analytics.pageviews where created_at >= p_from and created_at < p_to group by 1) a on a.k = d
    ) else null end,

    'weekly', (
      select coalesce(jsonb_agg(jsonb_build_object('t', to_char(d, 'YYYY-MM-DD'),
               'pv', coalesce(a.pv, 0), 'uv', coalesce(a.uv, 0)) order by d), '[]'::jsonb)
        from generate_series(date_trunc('week', v_w0 at time zone v_tz),
                             date_trunc('week', v_last at time zone v_tz), interval '1 week') d
        left join (select date_trunc('week', created_at at time zone v_tz) k, count(*) pv, count(distinct visitor_id) uv
                     from analytics.pageviews where created_at >= v_w0 and created_at < p_to group by 1) a on a.k = d
    ),

    'monthly', (
      select coalesce(jsonb_agg(jsonb_build_object('t', to_char(d, 'YYYY-MM'),
               'pv', coalesce(a.pv, 0), 'uv', coalesce(a.uv, 0)) order by d), '[]'::jsonb)
        from generate_series(date_trunc('month', v_m0 at time zone v_tz),
                             date_trunc('month', v_last at time zone v_tz), interval '1 month') d
        left join (select date_trunc('month', created_at at time zone v_tz) k, count(*) pv, count(distinct visitor_id) uv
                     from analytics.pageviews where created_at >= v_m0 and created_at < p_to group by 1) a on a.k = d
    ),

    'countries', (
      select coalesce(jsonb_agg(x), '[]'::jsonb) from (
        select country_code as cc, coalesce(max(country), 'Unknown') as name,
               count(distinct visitor_id) as visitors, count(*) as sessions, sum(pageviews)::int as pageviews
          from analytics.sessions where started_at >= p_from and started_at < p_to
         group by country_code order by 3 desc, 4 desc limit 250) x
    ),

    'cities', (
      select coalesce(jsonb_agg(x), '[]'::jsonb) from (
        select country_code as cc, max(country) as country, city, max(region) as region,
               count(distinct visitor_id) as visitors, count(*) as sessions
          from analytics.sessions
         where started_at >= p_from and started_at < p_to and city is not null
         group by country_code, city order by 5 desc, 6 desc limit 100) x
    ),

    'geo_daily', (
      select coalesce(jsonb_agg(x), '[]'::jsonb) from (
        select to_char(date_trunc('day', s.started_at at time zone v_tz), 'YYYY-MM-DD') as t,
               s.country_code as cc, count(distinct s.visitor_id) as v
          from analytics.sessions s
          join (select country_code from analytics.sessions
                 where started_at >= p_from and started_at < p_to and country_code is not null
                 group by 1 order by count(distinct visitor_id) desc limit 5) top using (country_code)
         where s.started_at >= p_from and s.started_at < p_to
         group by 1, 2 order by 1) x
    ),

    'sources', (
      select coalesce(jsonb_agg(x), '[]'::jsonb) from (
        select source, source_type as type, count(distinct visitor_id) as visitors, count(*) as sessions
          from analytics.sessions where started_at >= p_from and started_at < p_to
         group by 1, 2 order by 3 desc, 4 desc limit 50) x
    ),

    'referrers', (
      select coalesce(jsonb_agg(x), '[]'::jsonb) from (
        select referrer_host as host, source, count(distinct visitor_id) as visitors, count(*) as sessions
          from analytics.sessions
         where started_at >= p_from and started_at < p_to and referrer_host is not null
         group by 1, 2 order by 3 desc, 4 desc limit 30) x
    ),

    'campaigns', (
      select coalesce(jsonb_agg(x), '[]'::jsonb) from (
        select utm_campaign as campaign, max(utm_source) as source, count(distinct visitor_id) as visitors, count(*) as sessions
          from analytics.sessions
         where started_at >= p_from and started_at < p_to and utm_campaign is not null
         group by 1 order by 3 desc limit 20) x
    ),

    'devices', (
      select coalesce(jsonb_agg(x), '[]'::jsonb) from (
        select device as name, count(distinct visitor_id) as visitors, count(*) as sessions
          from analytics.sessions where started_at >= p_from and started_at < p_to
         group by 1 order by 2 desc) x
    ),
    'browsers', (
      select coalesce(jsonb_agg(x), '[]'::jsonb) from (
        select browser as name, count(distinct visitor_id) as visitors, count(*) as sessions
          from analytics.sessions where started_at >= p_from and started_at < p_to
         group by 1 order by 2 desc limit 20) x
    ),
    'os', (
      select coalesce(jsonb_agg(x), '[]'::jsonb) from (
        select os as name, count(distinct visitor_id) as visitors, count(*) as sessions
          from analytics.sessions where started_at >= p_from and started_at < p_to
         group by 1 order by 2 desc limit 20) x
    ),

    'pages', (
      select coalesce(jsonb_agg(x), '[]'::jsonb) from (
        select path, count(*) as pageviews, count(distinct visitor_id) as visitors
          from analytics.pageviews where created_at >= p_from and created_at < p_to
         group by 1 order by 2 desc limit 100) x
    ),
    'entry_pages', (
      select coalesce(jsonb_agg(x), '[]'::jsonb) from (
        select entry_path as path, count(*) as sessions, count(*) filter (where pageviews = 1) as bounces
          from analytics.sessions where started_at >= p_from and started_at < p_to
         group by 1 order by 2 desc limit 20) x
    ),
    'clicks', (
      select coalesce(jsonb_agg(x), '[]'::jsonb) from (
        select target, count(*) as clicks, count(distinct visitor_id) as visitors
          from analytics.events where created_at >= p_from and created_at < p_to and type = 'click'
         group by 1 order by 2 desc limit 25) x
    )
  );
  return r;
end;
$$;

create or replace function public.analytics_live()
returns jsonb
language plpgsql stable security invoker
set search_path = ''
as $$
begin
  if not analytics.is_admin() then
    raise exception 'not authorized' using errcode = '42501';
  end if;
  return jsonb_build_object(
    'now', now(),
    'window_s', 180,
    'visitors', (select count(distinct visitor_id) from analytics.sessions
                  where last_seen_at > now() - interval '3 minutes'),
    'sessions', (
      select coalesce(jsonb_agg(x), '[]'::jsonb) from (
        select country_code as cc, country, city, current_path as path, last_seen_at, started_at,
               device, browser, os, source, pageviews
          from analytics.sessions
         where last_seen_at > now() - interval '3 minutes'
         order by last_seen_at desc limit 100) x
    ),
    'per_minute', (
      select coalesce(jsonb_agg(jsonb_build_object('t', m, 'pv', coalesce(a.pv, 0)) order by m), '[]'::jsonb)
        from generate_series(date_trunc('minute', now()) - interval '29 minutes',
                             date_trunc('minute', now()), interval '1 minute') m
        left join (select date_trunc('minute', created_at) k, count(*) pv from analytics.pageviews
                    where created_at >= date_trunc('minute', now()) - interval '29 minutes' group by 1) a on a.k = m
    )
  );
end;
$$;

revoke all on function public.analytics_whoami()                                  from public, anon;
revoke all on function public.analytics_dashboard(timestamptz, timestamptz, text) from public, anon;
revoke all on function public.analytics_live()                                    from public, anon;
grant execute on function public.analytics_whoami()                                  to authenticated;
grant execute on function public.analytics_dashboard(timestamptz, timestamptz, text) to authenticated;
grant execute on function public.analytics_live()                                    to authenticated;
