-- Data retention: keep 13 months of raw analytics, delete older rows once a month.
-- Deleting a session cascades to its page views and click events.

create extension if not exists pg_cron;

create or replace function analytics.purge_old_data(p_keep interval default interval '13 months')
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  n integer;
begin
  if p_keep < interval '1 month' then
    raise exception 'retention period too short';
  end if;
  delete from analytics.sessions where last_seen_at < now() - p_keep;
  get diagnostics n = row_count;
  return n;
end;
$$;

revoke all on function analytics.purge_old_data(interval) from public, anon, authenticated;

-- 03:17 UTC on the 1st of every month
select cron.unschedule(jobid) from cron.job where jobname = 'analytics-retention';
select cron.schedule('analytics-retention', '17 3 1 * *', $$select analytics.purge_old_data()$$);
