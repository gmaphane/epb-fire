-- Standby deployment logged by control (1 Jan 2027).
-- Most standby crews have no smartphone or data, so at the start of each day and night shift control calls each block
-- and places the groups on the map: how many people, where, with what equipment, who leads and how to reach them.
-- The water tractor is logged the same way (kind = 'tractor').
-- Control also marks, per fire season, which compartments have burnt and where the land around a compartment has
-- burnt, so the app can say which young bamboo still needs protecting and whether the standby groups cover it.
-- Run in the Supabase SQL Editor. Safe to run twice.

set search_path = public, extensions;

-- ---------------------------------------------------------------- standby groups and the tractor
create table if not exists public.standby_posts (
  id uuid primary key,
  kind text not null default 'crew' check (kind in ('crew', 'tractor')),
  shift_date date not null,
  shift text not null check (shift in ('day', 'night')),
  block text,
  compartment text,
  lat double precision not null,
  lon double precision not null,
  people int not null default 0 check (people between 0 and 50),
  equipment jsonb not null default '{}'::jsonb,
  leader text not null default '',
  contact text not null default '',
  note text not null default '',
  logged_by uuid not null default auth.uid(),
  logged_by_name text not null default '',
  ended_at timestamptz,
  client_updated_at timestamptz not null,
  updated_at timestamptz not null default clock_timestamp()
);
create index if not exists standby_posts_updated on public.standby_posts(updated_at);
create index if not exists standby_posts_shift on public.standby_posts(shift_date, shift);

-- ---------------------------------------------------------------- burnt this season, per compartment
create table if not exists public.compartment_status (
  id text primary key,                 -- "<season>|<compartment code>", e.g. "2026-27|C022"
  season text not null,
  compartment text not null,
  burnt_inside boolean not null default false,
  burnt_outside boolean not null default false,
  note text not null default '',
  set_by uuid not null default auth.uid(),
  set_by_name text not null default '',
  client_updated_at timestamptz not null,
  updated_at timestamptz not null default clock_timestamp()
);
create index if not exists compartment_status_updated on public.compartment_status(updated_at);

-- ---------------------------------------------------------------- same sync rules as the other writable tables
do $$
declare t text;
begin
  foreach t in array array['standby_posts', 'compartment_status'] loop
    execute format('drop trigger if exists a0_%1$s_clamp on public.%1$s', t);
    execute format('create trigger a0_%1$s_clamp before insert or update on public.%1$s for each row execute function public.clamp_client_ts()', t);
    execute format('drop trigger if exists a_%1$s_lww on public.%1$s', t);
    execute format('create trigger a_%1$s_lww before update on public.%1$s for each row execute function public.lww_guard()', t);
    execute format('drop trigger if exists c_%1$s_touch on public.%1$s', t);
    execute format('create trigger c_%1$s_touch before insert or update on public.%1$s for each row execute function public.touch_updated_at()', t);
    execute format('alter table public.%I enable row level security', t);
    execute format('drop policy if exists %1$s_read on public.%1$s', t);
    execute format('create policy %1$s_read on public.%1$s for select to authenticated using (true)', t);
    -- only control (coordinator, manager, admin) logs the deployment and the burnt areas
    execute format('drop policy if exists %1$s_insert on public.%1$s', t);
    execute format('create policy %1$s_insert on public.%1$s for insert to authenticated with check (private.is_coord())', t);
    execute format('drop policy if exists %1$s_update on public.%1$s', t);
    execute format('create policy %1$s_update on public.%1$s for update to authenticated using (private.is_coord()) with check (private.is_coord())', t);
    begin execute format('alter publication supabase_realtime add table public.%I', t); exception when duplicate_object then null; end;
  end loop;
end $$;

-- the names shown are the profile names of whoever logged it, not whatever the device sent
create or replace function public.standby_who() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' and auth.uid() is not null then
    new.logged_by := auth.uid();
    new.logged_by_name := coalesce((select full_name from public.profiles where id = auth.uid()), new.logged_by_name, '');
  elsif tg_op = 'UPDATE' then
    new.logged_by := old.logged_by; new.logged_by_name := old.logged_by_name;
  end if;
  return new;
end $$;
drop trigger if exists a1_standby_who on public.standby_posts;
create trigger a1_standby_who before insert or update on public.standby_posts for each row execute function public.standby_who();

create or replace function public.compartment_status_who() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is not null then
    new.set_by := auth.uid();
    new.set_by_name := coalesce((select full_name from public.profiles where id = auth.uid()), new.set_by_name, '');
  end if;
  return new;
end $$;
drop trigger if exists a1_compartment_status_who on public.compartment_status;
create trigger a1_compartment_status_who before insert or update on public.compartment_status for each row execute function public.compartment_status_who();
