-- Close fires automatically when everything says they are over (30 Nov 2026).
-- Runs every hour. A fire that is still open is set to Out only when ALL of these hold:
--   * reported more than min_age_h hours ago (untriaged_min_age_h for reports nobody acted on: still Reported or
--     Confirmed. The satellite misses small fires under canopy or cloud, so its silence counts for less there);
--   * no satellite fire detection (NASA FIRMS, VIIRS/MODIS) within satellite_radius_m in the last satellite_clear_h
--     hours, AND the satellite feed has been working (feed_status 'firms' succeeded in the last hour); without a
--     working feed "no detection" proves nothing, so nothing is closed;
--   * no crew activity for quiet_h hours: no timeline entries, no open call-outs, nobody en route / on scene.
-- The timeline gets an entry from "EmberWatch (automatic)" saying why; the cause is kept if one was recorded,
-- otherwise "Not recorded (closed automatically)". Coordinators can reopen it as usual.
-- All limits are settings (risk_config.params.auto_close); set "enabled": false to stop it.
-- Run in the Supabase SQL Editor. Safe to run twice.
set search_path = public, extensions;

update public.risk_config set params = params || jsonb_build_object('auto_close', '{
  "enabled": true,
  "min_age_h": 24,
  "untriaged_min_age_h": 72,
  "quiet_h": 24,
  "satellite_clear_h": 24,
  "satellite_radius_m": 1000,
  "_notes": "an open fire is set to Out when it is older than min_age_h, has no satellite detection within satellite_radius_m for satellite_clear_h (and the satellite feed is working), and no crew activity for quiet_h"
}'::jsonb)
where id = 'site' and not (params ? 'auto_close');

create or replace function public.auto_close_fires() returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare
  cfg jsonb;
  min_age int; min_age_new int; quiet int; sat_h int; radius numeric;
  feed_ok boolean;
  r record;
  closed text[] := '{}';
begin
  select params->'auto_close' into cfg from public.risk_config where id = 'site';
  if cfg is null or not coalesce((cfg->>'enabled')::boolean, false) then return jsonb_build_object('skipped', 'disabled'); end if;
  min_age := coalesce((cfg->>'min_age_h')::int, 24);
  min_age_new := greatest(min_age, coalesce((cfg->>'untriaged_min_age_h')::int, 72));
  quiet := coalesce((cfg->>'quiet_h')::int, 24);
  sat_h := coalesce((cfg->>'satellite_clear_h')::int, 24);
  radius := coalesce((cfg->>'satellite_radius_m')::numeric, 1000);
  select last_ok > now() - interval '1 hour' into feed_ok from public.feed_status where id = 'firms';
  if not coalesce(feed_ok, false) then return jsonb_build_object('skipped', 'satellite feed not current'); end if;

  for r in
    select i.id, i.code, i.status, i.lat, i.lon
    from public.incidents i
    where i.deleted_at is null
      and i.status in ('reported', 'confirmed', 'responding', 'on_scene', 'contained', 'controlled')
      and i.reported_at < now() - make_interval(hours => case when i.status in ('reported', 'confirmed') then min_age_new else min_age end)
      and not exists (select 1 from public.incident_events e where e.incident_id = i.id and e.client_ts > now() - make_interval(hours => quiet))
      and not exists (select 1 from public.assignments a where a.incident_id = i.id and a.state in ('dispatched', 'acknowledged', 'en_route', 'on_scene'))
      and not exists (select 1 from public.crew_positions p where p.incident_id = i.id and p.status in ('en_route', 'on_scene') and p.fix_at > now() - make_interval(hours => quiet))
      and not exists (select 1 from public.detections d where d.acq_time > now() - make_interval(hours => sat_h)
                        and st_dwithin(d.geom::geography, st_setsrid(st_makepoint(i.lon, i.lat), 4326)::geography, radius))
  loop
    update public.incidents
      set status = 'out', out_at = now(), cause = coalesce(cause, 'Not recorded (closed automatically)'), client_updated_at = now()
      where id = r.id;
    insert into public.incident_events (id, incident_id, kind, payload, "by", by_name, client_ts)
    values (gen_random_uuid(), r.id, 'status',
      jsonb_build_object('from', r.status, 'to', 'out', 'auto', true,
        'reason', case when r.status in ('reported', 'confirmed')
          then format('nobody followed up this report for %s h and no satellite fire detection within %s m for %s h', min_age_new, radius, sat_h)
          else format('no satellite fire detection within %s m for %s h and no crew activity for %s h', radius, sat_h, quiet) end),
      '00000000-0000-0000-0000-000000000000', 'EmberWatch (automatic)', now());
    closed := closed || coalesce(r.code, r.id::text);
  end loop;
  return jsonb_build_object('closed', cardinality(closed), 'fires', to_jsonb(closed));
end $$;
revoke execute on function public.auto_close_fires() from public, anon, authenticated;

select cron.unschedule(jobid) from cron.job where jobname = 'epb-auto-close';
select cron.schedule('epb-auto-close', '20 * * * *', $$ select public.auto_close_fires() $$);
