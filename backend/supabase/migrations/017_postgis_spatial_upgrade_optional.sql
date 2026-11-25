-- ============================================================
-- Migration 017 (STAGED): Optional PostGIS Spatial Upgrade
-- MANUAL APPROVAL REQUIRED — DO NOT APPLY AUTOMATICALLY.
-- Requires superuser/Supabase extension privilege to enable `postgis`.
-- Apply only after reviewing extension availability in the `extensions` schema.
-- ============================================================

-- 1. Enable PostGIS in Supabase's dedicated extensions schema
create extension if not exists postgis schema extensions;

-- 2. Add spatial geography columns & GIST indexes on responder_locations and cases
alter table public.responder_locations
  add column if not exists location_geog extensions.geography(Point, 4326);

alter table public.cases
  add column if not exists location_geog extensions.geography(Point, 4326);

update public.responder_locations
set location_geog = extensions.ST_SetSRID(
  extensions.ST_MakePoint(longitude::double precision, latitude::double precision),
  4326
)::extensions.geography
where location_geog is null;

update public.cases
set location_geog = extensions.ST_SetSRID(
  extensions.ST_MakePoint(longitude::double precision, latitude::double precision),
  4326
)::extensions.geography
where location_geog is null;

create index if not exists responder_locations_geog_gist_idx
  on public.responder_locations using gist (location_geog);

create index if not exists cases_geog_gist_idx
  on public.cases using gist (location_geog);

-- 3. Keep location_geog synchronized on inserts/updates
create or replace function public.sync_location_geog()
returns trigger
language plpgsql
set search_path = public, extensions
as $$
begin
  if new.latitude is not null and new.longitude is not null then
    new.location_geog := extensions.ST_SetSRID(
      extensions.ST_MakePoint(new.longitude::double precision, new.latitude::double precision),
      4326
    )::extensions.geography;
  end if;
  return new;
end;
$$;

drop trigger if exists responder_locations_geog_sync on public.responder_locations;
create trigger responder_locations_geog_sync
  before insert or update of latitude, longitude on public.responder_locations
  for each row execute function public.sync_location_geog();

drop trigger if exists cases_geog_sync on public.cases;
create trigger cases_geog_sync
  before insert or update of latitude, longitude on public.cases
  for each row execute function public.sync_location_geog();

-- 4. Upgrade spatial responder discovery to GIST-indexed ST_DWithin / ST_Distance (meters)
create or replace function public.find_eligible_pcrn_l1_responders(
  p_case_lat numeric,
  p_case_lon numeric,
  p_radius_m integer,
  p_freshness_seconds integer default 900,
  p_dispatch_id uuid default null,
  p_limit integer default 10
)
returns table (
  responder_id uuid,
  distance_m numeric,
  latitude numeric,
  longitude numeric,
  recorded_at timestamptz,
  accuracy_m numeric,
  location_source text
)
language plpgsql
stable
security definer
set search_path = public, extensions
as $$
declare
  v_origin extensions.geography := extensions.ST_SetSRID(
    extensions.ST_MakePoint(p_case_lon::double precision, p_case_lat::double precision),
    4326
  )::extensions.geography;
  v_freshness_secs integer := greatest(30, least(coalesce(p_freshness_seconds, 900), 86400));
  v_limit integer := greatest(1, least(coalesce(p_limit, 10), 100));
begin
  return query
  select
    rp.user_id as responder_id,
    round(extensions.ST_Distance(v_origin, rl.location_geog)::numeric, 2) as distance_m,
    rl.latitude,
    rl.longitude,
    rl.recorded_at,
    rl.accuracy_m,
    rl.location_source
  from public.user_roles ur
  join public.responder_profiles rp on rp.user_id = ur.user_id
  join public.responder_locations rl on rl.responder_id = ur.user_id
  where ur.role = 'pcrn_l1'
    and ur.is_active = true
    and ur.approval_status = 'APPROVED'
    and rp.approved = true
    and rp.active = true
    and rl.recorded_at >= now() - make_interval(secs => v_freshness_secs)
    and rl.location_geog is not null
    and extensions.ST_DWithin(v_origin, rl.location_geog, p_radius_m::double precision)
    and exists (
      select 1 from public.availability av
      where av.responder_id = ur.user_id
        and av.available = true
        and now() between av.starts_at and av.ends_at
    )
    and (
      p_dispatch_id is null
      or not exists (
        select 1 from public.dispatch_offers dof
        where dof.dispatch_id = p_dispatch_id
          and dof.responder_id = ur.user_id
      )
    )
  order by distance_m asc, rl.recorded_at desc, rp.user_id asc
  limit v_limit;
end;
$$;

revoke all on function public.find_eligible_pcrn_l1_responders(numeric, numeric, integer, integer, uuid, integer) from public, anon, authenticated;
grant execute on function public.find_eligible_pcrn_l1_responders(numeric, numeric, integer, integer, uuid, integer) to service_role;
