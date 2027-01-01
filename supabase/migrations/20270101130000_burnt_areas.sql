-- Burnt-area maps imported by control (1 Jan 2027).
-- Burn scars mapped from satellite images or in the field are made in GIS and imported into EmberWatch as a file
-- (GeoJSON, KML/KMZ or a zipped shapefile). The app keeps the shapes near the estate as one MultiPolygon per import,
-- draws them softly on the map, and uses them to say which compartments (and the land around them) have burnt this
-- season. Removing an import sets deleted_at so every phone drops it.
-- Run in the Supabase SQL Editor after 20270101120000_standby_deployment.sql. Safe to run twice.

set search_path = public, extensions;

create table if not exists public.burnt_areas (
  id uuid primary key,
  name text not null default '',
  season text not null,                                  -- "2026-27" (July to June)
  source text not null default 'satellite' check (source in ('satellite', 'field', 'other')),
  burnt_on date,                                         -- image date or when it burnt
  geojson jsonb not null check (geojson->>'type' = 'MultiPolygon'),
  area_ha numeric not null default 0,
  parts int not null default 0,
  file_name text not null default '',
  note text not null default '',
  imported_by uuid not null default auth.uid(),
  imported_by_name text not null default '',
  deleted_at timestamptz,
  client_updated_at timestamptz not null,
  updated_at timestamptz not null default clock_timestamp()
);
create index if not exists burnt_areas_updated on public.burnt_areas(updated_at);
create index if not exists burnt_areas_season on public.burnt_areas(season);

-- same sync rules as the other writable tables
drop trigger if exists a0_burnt_areas_clamp on public.burnt_areas;
create trigger a0_burnt_areas_clamp before insert or update on public.burnt_areas for each row execute function public.clamp_client_ts();
drop trigger if exists a_burnt_areas_lww on public.burnt_areas;
create trigger a_burnt_areas_lww before update on public.burnt_areas for each row execute function public.lww_guard();
drop trigger if exists c_burnt_areas_touch on public.burnt_areas;
create trigger c_burnt_areas_touch before insert or update on public.burnt_areas for each row execute function public.touch_updated_at();

alter table public.burnt_areas enable row level security;
drop policy if exists burnt_areas_read on public.burnt_areas;
create policy burnt_areas_read on public.burnt_areas for select to authenticated using (true);
-- only control (coordinator, manager, admin) imports or removes maps
drop policy if exists burnt_areas_insert on public.burnt_areas;
create policy burnt_areas_insert on public.burnt_areas for insert to authenticated with check (private.is_coord());
drop policy if exists burnt_areas_update on public.burnt_areas;
create policy burnt_areas_update on public.burnt_areas for update to authenticated using (private.is_coord()) with check (private.is_coord());
do $$ begin alter publication supabase_realtime add table public.burnt_areas; exception when duplicate_object then null; end $$;

-- the name shown is the profile name of whoever imported it, kept when the row is later changed (e.g. removed)
create or replace function public.burnt_areas_who() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' and auth.uid() is not null then
    new.imported_by := auth.uid();
    new.imported_by_name := coalesce((select full_name from public.profiles where id = auth.uid()), new.imported_by_name, '');
  elsif tg_op = 'UPDATE' then
    new.imported_by := old.imported_by; new.imported_by_name := old.imported_by_name;
  end if;
  return new;
end $$;
drop trigger if exists a1_burnt_areas_who on public.burnt_areas;
create trigger a1_burnt_areas_who before insert or update on public.burnt_areas for each row execute function public.burnt_areas_who();
