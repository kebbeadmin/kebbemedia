-- Ingest functions. Only the service_role (used inside the `track` Edge Function,
-- never in the browser) may execute them. Inputs are re-validated here as well.

create or replace function public.analytics_ingest(p jsonb)
returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_t      text := p->>'t';
  v_vid    uuid;
  v_sid    uuid;
  v_path   text := left(coalesce(nullif(p->>'path', ''), '/'), 300);
  v_s      analytics.sessions%rowtype;
  v_new    boolean := false;
begin
  begin
    v_vid := (p->>'vid')::uuid;
    v_sid := (p->>'sid')::uuid;
  exception when others then
    return jsonb_build_object('ok', false, 'error', 'bad_id');
  end;
  if v_vid is null or v_sid is null or v_t not in ('pv', 'ping', 'click') then
    return jsonb_build_object('ok', false, 'error', 'bad_input');
  end if;

  if v_t = 'pv' then
    insert into analytics.sessions as s (
      id, visitor_id, is_new_visitor, entry_path, current_path, pageviews,
      referrer_host, source, source_type, utm_source, utm_medium, utm_campaign,
      device, browser, os, lang, timezone)
    values (
      v_sid, v_vid,
      not exists (select 1 from analytics.sessions x where x.visitor_id = v_vid),
      v_path, v_path, 1,
      left(nullif(p->>'referrer_host', ''), 255),
      left(coalesce(nullif(p->>'source', ''), 'Direct'), 60),
      coalesce(nullif(p->>'source_type', ''), 'direct'),
      left(nullif(p->>'utm_source', ''), 100),
      left(nullif(p->>'utm_medium', ''), 100),
      left(nullif(p->>'utm_campaign', ''), 100),
      coalesce(nullif(p->>'device', ''), 'desktop'),
      left(coalesce(nullif(p->>'browser', ''), 'Other'), 40),
      left(coalesce(nullif(p->>'os', ''), 'Other'), 40),
      left(nullif(p->>'lang', ''), 20),
      left(nullif(p->>'tz', ''), 60))
    on conflict (id) do nothing
    returning true into v_new;

    if coalesce(v_new, false) then
      insert into analytics.pageviews (session_id, visitor_id, path) values (v_sid, v_vid, v_path);
      return jsonb_build_object('ok', true, 'new_session', true);
    end if;

    select * into v_s from analytics.sessions where id = v_sid for update;
    if v_s.visitor_id <> v_vid then
      return jsonb_build_object('ok', false, 'error', 'session_mismatch');
    end if;

    -- A reload of the same page within 10 seconds is not counted again.
    if v_s.current_path = v_path and now() - v_s.last_pv_at < interval '10 seconds' then
      update analytics.sessions set last_seen_at = now() where id = v_sid;
      return jsonb_build_object('ok', true, 'dedup', true, 'need_geo', v_s.geo_status = 0);
    end if;

    -- Hard cap per visit, to limit abuse.
    if v_s.pageviews >= 500 then
      return jsonb_build_object('ok', false, 'error', 'cap');
    end if;

    update analytics.sessions
       set pageviews = pageviews + 1, current_path = v_path,
           last_seen_at = now(), last_pv_at = now()
     where id = v_sid;
    insert into analytics.pageviews (session_id, visitor_id, path) values (v_sid, v_vid, v_path);
    return jsonb_build_object('ok', true, 'need_geo', v_s.geo_status = 0);

  elsif v_t = 'ping' then
    update analytics.sessions
       set last_seen_at = now(), current_path = v_path
     where id = v_sid and visitor_id = v_vid
       and last_seen_at > now() - interval '45 minutes';
    return jsonb_build_object('ok', found);

  else -- click
    if not exists (select 1 from analytics.sessions where id = v_sid and visitor_id = v_vid) then
      return jsonb_build_object('ok', false, 'error', 'no_session');
    end if;
    if (select count(*) from analytics.events where session_id = v_sid) >= 200 then
      return jsonb_build_object('ok', false, 'error', 'cap');
    end if;
    insert into analytics.events (session_id, visitor_id, type, path, target)
    values (v_sid, v_vid, 'click', v_path, left(nullif(p->>'target', ''), 300));
    update analytics.sessions set last_seen_at = now() where id = v_sid;
    return jsonb_build_object('ok', true);
  end if;
end;
$$;

create or replace function public.analytics_set_geo(p_sid uuid, p jsonb)
returns void
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_cc text := upper(nullif(p->>'country_code', ''));
begin
  if v_cc is not null and v_cc !~ '^[A-Z]{2}$' then v_cc := null; end if;
  update analytics.sessions
     set country_code = v_cc,
         country      = case when v_cc is null then null else left(nullif(p->>'country', ''), 80) end,
         region       = case when v_cc is null then null else left(nullif(p->>'region', ''), 80) end,
         city         = case when v_cc is null then null else left(nullif(p->>'city', ''), 80) end,
         timezone     = coalesce(left(nullif(p->>'timezone', ''), 60), timezone),
         geo_status   = case when v_cc is null then 2 else 1 end
   where id = p_sid and geo_status = 0;
end;
$$;

revoke all on function public.analytics_ingest(jsonb)       from public, anon, authenticated;
revoke all on function public.analytics_set_geo(uuid, jsonb) from public, anon, authenticated;
grant execute on function public.analytics_ingest(jsonb)       to service_role;
grant execute on function public.analytics_set_geo(uuid, jsonb) to service_role;
