-- ============================================================
-- Migration 016: Progressive PCRN Level 1 Dispatch Foundation
-- Pure-Postgres additive migration (no CREATE EXTENSION).
-- Reuses existing cases, responder_profiles, responder_locations,
-- availability, user_roles, case_assignments, and case_escalations.
-- ============================================================

-- 1. Configurable progressive dispatch profiles
create table if not exists public.dispatch_configs (
  id text primary key,
  radii_meters integer[] not null,
  stage_timeouts_seconds integer[] not null,
  location_freshness_seconds integer not null default 900
    check (location_freshness_seconds between 30 and 86400),
  max_offers_per_stage integer not null default 10
    check (max_offers_per_stage between 1 and 100),
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint dispatch_configs_arrays_non_empty
    check (coalesce(array_length(radii_meters, 1), 0) >= 1),
  constraint dispatch_configs_arrays_equal_len
    check (array_length(stage_timeouts_seconds, 1) = array_length(radii_meters, 1))
);

create or replace function public.validate_dispatch_config()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  i integer;
  prev_radius integer := 0;
  len integer;
begin
  len := coalesce(array_length(new.radii_meters, 1), 0);
  if len < 1 then
    raise exception 'radii_meters must contain at least one radius' using errcode = '23514';
  end if;
  if coalesce(array_length(new.stage_timeouts_seconds, 1), 0) <> len then
    raise exception 'stage_timeouts_seconds length must match radii_meters length' using errcode = '23514';
  end if;

  for i in 1..len loop
    if new.radii_meters[i] is null or new.radii_meters[i] <= 0 or new.radii_meters[i] > 100000 then
      raise exception 'Each dispatch radius must be between 1 and 100000 meters' using errcode = '23514';
    end if;
    if new.radii_meters[i] <= prev_radius then
      raise exception 'radii_meters must be strictly increasing' using errcode = '23514';
    end if;
    if new.stage_timeouts_seconds[i] is null or new.stage_timeouts_seconds[i] <= 0 or new.stage_timeouts_seconds[i] > 86400 then
      raise exception 'Each stage timeout must be between 1 and 86400 seconds' using errcode = '23514';
    end if;
    prev_radius := new.radii_meters[i];
  end loop;

  if tg_op = 'UPDATE' then
    new.updated_at := now();
  end if;
  return new;
end;
$$;

drop trigger if exists dispatch_configs_validate on public.dispatch_configs;
create trigger dispatch_configs_validate
  before insert or update on public.dispatch_configs
  for each row execute function public.validate_dispatch_config();

insert into public.dispatch_configs (
  id, radii_meters, stage_timeouts_seconds, location_freshness_seconds, max_offers_per_stage, is_active
) values
  ('pcrn_l1_default', array[1000, 2000, 5000, 10000], array[60, 90, 120, 180], 900, 10, true),
  ('pcrn_l1_emergency', array[1000, 2000, 5000, 10000], array[45, 60, 90, 120], 900, 15, true)
on conflict (id) do nothing;

-- 2. Additive geolocation accuracy, source, and freshness enhancements on responder_locations
do $$
begin
  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'responder_locations' and column_name = 'accuracy_m'
  ) then
    alter table public.responder_locations
      add column accuracy_m numeric(8,2) check (accuracy_m is null or accuracy_m >= 0);
  end if;

  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'responder_locations' and column_name = 'location_source'
  ) then
    alter table public.responder_locations
      add column location_source text not null default 'GPS'
      check (location_source in ('GPS', 'MANUAL', 'APPROXIMATE', 'DEMO'));
  end if;

  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'responder_locations' and column_name = 'updated_at'
  ) then
    alter table public.responder_locations
      add column updated_at timestamptz not null default now();
  end if;

  if not exists (select 1 from pg_constraint where conname = 'responder_locations_lat_check') then
    alter table public.responder_locations
      add constraint responder_locations_lat_check
      check (latitude between -90 and 90) not valid;
  end if;

  if not exists (select 1 from pg_constraint where conname = 'responder_locations_lon_check') then
    alter table public.responder_locations
      add constraint responder_locations_lon_check
      check (longitude between -180 and 180) not valid;
  end if;
end $$;

update public.responder_locations
set updated_at = recorded_at
where updated_at <> recorded_at;

create or replace function public.sync_responder_location_timestamps()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if tg_op = 'INSERT' then
    new.recorded_at := coalesce(new.recorded_at, now());
    new.updated_at := coalesce(new.updated_at, new.recorded_at, now());
  else
    new.updated_at := now();
    if (new.latitude is distinct from old.latitude or new.longitude is distinct from old.longitude)
       and new.recorded_at is not distinct from old.recorded_at then
      new.recorded_at := now();
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists responder_locations_sync_ts on public.responder_locations;
create trigger responder_locations_sync_ts
  before insert or update on public.responder_locations
  for each row execute function public.sync_responder_location_timestamps();

create index if not exists responder_locations_fresh_geo_idx
  on public.responder_locations (recorded_at desc, latitude, longitude);

create index if not exists responder_locations_lat_lon_idx
  on public.responder_locations (latitude, longitude);

-- 3. Dispatch requests (tracks progressive radius expansion & assignment state per case)
create table if not exists public.dispatch_requests (
  id uuid primary key default gen_random_uuid(),
  case_id uuid not null references public.cases(id) on delete cascade,
  config_id text not null default 'pcrn_l1_default' references public.dispatch_configs(id),
  target_role public.app_role not null default 'pcrn_l1'
    check (target_role in ('pcrn_l1', 'pcrn_l2')),
  status text not null default 'PENDING'
    check (status in ('PENDING', 'SEARCHING', 'EXPANDING', 'ASSIGNED', 'EXHAUSTED', 'ESCALATED_L2', 'CANCELLED', 'COMPLETED')),
  current_stage integer not null default 0 check (current_stage >= 0),
  current_radius_m integer not null check (current_radius_m > 0),
  max_radius_m integer not null check (max_radius_m >= current_radius_m),
  radii_meters integer[] not null,
  stage_timeouts_seconds integer[] not null,
  location_freshness_seconds integer not null default 900
    check (location_freshness_seconds between 30 and 86400),
  case_latitude numeric(9,6) not null check (case_latitude between -90 and 90),
  case_longitude numeric(9,6) not null check (case_longitude between -180 and 180),
  next_expansion_at timestamptz,
  assigned_responder_id uuid references auth.users(id),
  assignment_id uuid references public.case_assignments(id),
  escalation_status text not null default 'NONE'
    check (escalation_status in ('NONE', 'PENDING', 'ESCALATED_L2', 'RESOLVED')),
  escalation_id uuid references public.case_escalations(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  assigned_at timestamptz,
  completed_at timestamptz,
  cancelled_at timestamptz,
  constraint dispatch_requests_assigned_consistency
    check (status <> 'ASSIGNED' or assigned_responder_id is not null),
  constraint dispatch_requests_terminal_no_expansion
    check (status in ('PENDING', 'SEARCHING', 'EXPANDING') or next_expansion_at is null),
  constraint dispatch_requests_stage_bounds
    check (
      coalesce(array_length(radii_meters, 1), 0) >= 1
      and array_length(stage_timeouts_seconds, 1) = array_length(radii_meters, 1)
      and current_stage < array_length(radii_meters, 1)
    )
);

-- At most one active dispatch request per case
create unique index if not exists dispatch_requests_one_active_per_case_idx
  on public.dispatch_requests (case_id)
  where status in ('PENDING', 'SEARCHING', 'EXPANDING');

create index if not exists dispatch_requests_active_exp_idx
  on public.dispatch_requests (status, next_expansion_at)
  where status in ('PENDING', 'SEARCHING', 'EXPANDING');

create index if not exists dispatch_requests_case_created_idx
  on public.dispatch_requests (case_id, created_at desc);

create index if not exists dispatch_requests_assigned_responder_idx
  on public.dispatch_requests (assigned_responder_id)
  where assigned_responder_id is not null;

-- 4. Dispatch offers (per-responder offer tracking with strict deduplication and single winner)
create table if not exists public.dispatch_offers (
  id uuid primary key default gen_random_uuid(),
  dispatch_id uuid not null references public.dispatch_requests(id) on delete cascade,
  case_id uuid not null references public.cases(id) on delete cascade,
  responder_id uuid not null references auth.users(id) on delete cascade,
  expansion_stage integer not null default 0 check (expansion_stage >= 0),
  radius_m integer not null check (radius_m > 0),
  distance_m numeric(10,2) not null check (distance_m >= 0),
  responder_latitude numeric(9,6) not null check (responder_latitude between -90 and 90),
  responder_longitude numeric(9,6) not null check (responder_longitude between -180 and 180),
  location_recorded_at timestamptz not null,
  status text not null default 'OFFERED'
    check (status in ('OFFERED', 'ACCEPTED', 'DECLINED', 'EXPIRED', 'SUPERSEDED', 'CANCELLED')),
  notified_at timestamptz not null default now(),
  expires_at timestamptz not null,
  responded_at timestamptz,
  decline_reason text,
  created_at timestamptz not null default now(),
  constraint dispatch_offers_expiry_after_notify check (expires_at > notified_at),
  constraint dispatch_offers_responded_at_consistency
    check (status not in ('ACCEPTED', 'DECLINED') or responded_at is not null),
  constraint dispatch_offers_unique_responder_per_dispatch_key unique (dispatch_id, responder_id)
);

-- At most one ACCEPTED offer per dispatch
create unique index if not exists dispatch_offers_one_accepted_per_dispatch_idx
  on public.dispatch_offers (dispatch_id)
  where status = 'ACCEPTED';

create index if not exists dispatch_offers_responder_status_idx
  on public.dispatch_offers (responder_id, status, expires_at);

create index if not exists dispatch_offers_dispatch_status_idx
  on public.dispatch_offers (dispatch_id, status, expires_at);

create index if not exists dispatch_offers_case_idx
  on public.dispatch_offers (case_id, created_at desc);

-- 5. Auditable append-only dispatch event log
create table if not exists public.dispatch_events (
  id uuid primary key default gen_random_uuid(),
  dispatch_id uuid not null references public.dispatch_requests(id) on delete cascade,
  case_id uuid not null references public.cases(id) on delete cascade,
  offer_id uuid references public.dispatch_offers(id) on delete set null,
  actor_id uuid references auth.users(id),
  event_type text not null check (
    event_type in (
      'DISPATCH_CREATED',
      'RESPONDERS_DISCOVERED',
      'OFFERS_SENT',
      'OFFER_ACCEPTED',
      'OFFER_DECLINED',
      'OFFER_EXPIRED',
      'RADIUS_EXPANDED',
      'ASSIGNMENT_CONFIRMED',
      'DISPATCH_EXHAUSTED',
      'ESCALATED_TO_L2',
      'DISPATCH_CANCELLED'
    )
  ),
  stage_index integer,
  radius_m integer,
  payload jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index if not exists dispatch_events_dispatch_idx
  on public.dispatch_events (dispatch_id, created_at);

create index if not exists dispatch_events_case_idx
  on public.dispatch_events (case_id, created_at desc);

create index if not exists dispatch_events_type_idx
  on public.dispatch_events (event_type, created_at desc);

-- 6. Link escalations back to exhausted L1 dispatch request when applicable
do $$
begin
  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'case_escalations' and column_name = 'dispatch_request_id'
  ) then
    alter table public.case_escalations
      add column dispatch_request_id uuid references public.dispatch_requests(id);
  end if;
end $$;

create index if not exists case_escalations_dispatch_idx
  on public.case_escalations (dispatch_request_id)
  where dispatch_request_id is not null;

-- 7. Pure-Postgres meter distance helper (with safe asin clamp for coincident coordinates)
create or replace function public.distance_meters(
  lat1 numeric,
  lon1 numeric,
  lat2 numeric,
  lon2 numeric
)
returns numeric
language sql
immutable
as $$
  select round((
    6371000.0 * 2.0 * asin(
      least(
        1.0::double precision,
        sqrt(
          power(sin(radians((lat2 - lat1)::double precision) / 2.0), 2)
          + cos(radians(lat1::double precision))
            * cos(radians(lat2::double precision))
            * power(sin(radians((lon2 - lon1)::double precision) / 2.0), 2)
        )
      )
    )
  )::numeric, 2);
$$;

-- 8. Integrity & state-transition guard triggers
create or replace function public.guard_dispatch_request_transition()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  -- Block reopening or expanding terminal dispatches
  if old.status in ('ASSIGNED', 'COMPLETED', 'CANCELLED', 'EXHAUSTED', 'ESCALATED_L2') then
    if new.status in ('PENDING', 'SEARCHING', 'EXPANDING')
       or new.current_stage <> old.current_stage
       or new.current_radius_m <> old.current_radius_m
       or new.next_expansion_at is not null then
      raise exception 'Terminal dispatch status (%) cannot transition to % or expand', old.status, new.status
        using errcode = '23514';
    end if;
  end if;

  -- Preserve assigned responder immutability and halt further expansion
  if old.assigned_responder_id is not null then
    if new.assigned_responder_id is distinct from old.assigned_responder_id then
      raise exception 'Assigned responder cannot be changed once dispatch is assigned'
        using errcode = '23514';
    end if;
    if new.current_stage <> old.current_stage or new.current_radius_m <> old.current_radius_m then
      raise exception 'Assigned dispatch cannot continue expanding radius'
        using errcode = '23514';
    end if;
  end if;

  if new.current_radius_m < old.current_radius_m or new.current_radius_m > new.max_radius_m then
    raise exception 'Dispatch radius must monotonically increase without exceeding max_radius_m'
      using errcode = '23514';
  end if;

  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists dispatch_requests_guard on public.dispatch_requests;
create trigger dispatch_requests_guard
  before update on public.dispatch_requests
  for each row execute function public.guard_dispatch_request_transition();

create or replace function public.guard_dispatch_offer_transition()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  d_status text;
  d_assigned uuid;
begin
  if old.status in ('ACCEPTED', 'DECLINED', 'EXPIRED', 'SUPERSEDED', 'CANCELLED')
     and new.status is distinct from old.status then
    raise exception 'Offer in terminal status % cannot transition to %', old.status, new.status
      using errcode = '23514';
  end if;

  if new.status = 'ACCEPTED' and old.status = 'OFFERED' then
    if old.expires_at <= now() then
      raise exception 'Expired dispatch offer cannot be accepted'
        using errcode = '23514';
    end if;

    select dr.status, dr.assigned_responder_id
    into d_status, d_assigned
    from public.dispatch_requests dr
    where dr.id = old.dispatch_id;

    if not found or d_status not in ('SEARCHING', 'EXPANDING') or d_assigned is not null then
      raise exception 'Parent dispatch is already assigned or no longer active'
        using errcode = '23514';
    end if;

    new.responded_at := coalesce(new.responded_at, now());
  elsif new.status = 'DECLINED' and old.status = 'OFFERED' then
    new.responded_at := coalesce(new.responded_at, now());
  end if;

  return new;
end;
$$;

drop trigger if exists dispatch_offers_guard on public.dispatch_offers;
create trigger dispatch_offers_guard
  before update on public.dispatch_offers
  for each row execute function public.guard_dispatch_offer_transition();

-- 9. Spatial discovery & atomic winner-takes-all acceptance functions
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
set search_path = public
as $$
declare
  v_lat_delta numeric;
  v_lon_delta numeric;
  v_freshness_secs integer := greatest(30, least(coalesce(p_freshness_seconds, 900), 86400));
  v_limit integer := greatest(1, least(coalesce(p_limit, 10), 100));
begin
  v_lat_delta := (p_radius_m::numeric / 111000.0) + 0.01;
  v_lon_delta := (p_radius_m::numeric / (111000.0 * greatest(0.1::double precision, cos(radians(p_case_lat::double precision)))))::numeric + 0.01;

  return query
  with bbox_candidates as (
    select
      rp.user_id,
      rl.latitude,
      rl.longitude,
      rl.recorded_at,
      rl.accuracy_m,
      rl.location_source,
      public.distance_meters(p_case_lat, p_case_lon, rl.latitude, rl.longitude) as dist_m
    from public.user_roles ur
    join public.responder_profiles rp on rp.user_id = ur.user_id
    join public.responder_locations rl on rl.responder_id = ur.user_id
    where ur.role = 'pcrn_l1'
      and ur.is_active = true
      and ur.approval_status = 'APPROVED'
      and rp.approved = true
      and rp.active = true
      and rl.recorded_at >= now() - make_interval(secs => v_freshness_secs)
      and rl.latitude between (p_case_lat - v_lat_delta) and (p_case_lat + v_lat_delta)
      and rl.longitude between (p_case_lon - v_lon_delta) and (p_case_lon + v_lon_delta)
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
  )
  select
    bc.user_id as responder_id,
    bc.dist_m as distance_m,
    bc.latitude,
    bc.longitude,
    bc.recorded_at,
    bc.accuracy_m,
    bc.location_source
  from bbox_candidates bc
  where bc.dist_m <= p_radius_m
  order by bc.dist_m asc, bc.recorded_at desc, bc.user_id asc
  limit v_limit;
end;
$$;

create or replace function public.accept_dispatch_offer_atomic(
  p_offer_id uuid,
  p_responder_id uuid
)
returns table (
  dispatch_id uuid,
  offer_id uuid,
  case_id uuid,
  assignment_id uuid,
  assigned_responder_id uuid,
  assigned_at timestamptz
)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_dispatch_id uuid;
  v_dispatch public.dispatch_requests%rowtype;
  v_offer public.dispatch_offers%rowtype;
  v_assignment_id uuid;
  v_now timestamptz := now();
begin
  select dof.dispatch_id into v_dispatch_id
  from public.dispatch_offers dof
  where dof.id = p_offer_id;

  if not found then
    raise exception 'Dispatch offer not found' using errcode = 'P0002';
  end if;

  -- Lock parent dispatch FIRST to serialize all competing offer acceptances cleanly
  select * into v_dispatch
  from public.dispatch_requests dr
  where dr.id = v_dispatch_id
  for update;

  if not found or v_dispatch.status not in ('SEARCHING', 'EXPANDING') or v_dispatch.assigned_responder_id is not null then
    raise exception 'Dispatch is already assigned or no longer active' using errcode = '23514';
  end if;

  select * into v_offer
  from public.dispatch_offers dof
  where dof.id = p_offer_id
  for update;

  if v_offer.responder_id <> p_responder_id then
    raise exception 'Offer does not belong to this responder' using errcode = '42501';
  end if;
  if v_offer.status <> 'OFFERED' then
    raise exception 'Dispatch offer is no longer open (status=%)', v_offer.status using errcode = '23514';
  end if;
  if v_offer.expires_at <= v_now then
    raise exception 'Expired dispatch offer cannot be accepted' using errcode = '23514';
  end if;

  if not exists (
    select 1
    from public.user_roles ur
    join public.responder_profiles rp on rp.user_id = ur.user_id
    join public.availability av on av.responder_id = ur.user_id
    where ur.user_id = p_responder_id
      and ur.role = 'pcrn_l1'
      and ur.is_active = true
      and ur.approval_status = 'APPROVED'
      and rp.approved = true
      and rp.active = true
      and av.available = true
      and v_now between av.starts_at and av.ends_at
  ) then
    raise exception 'Responder is not currently eligible or available' using errcode = '42501';
  end if;

  if exists (
    select 1 from public.case_assignments ca
    where ca.case_id = v_dispatch.case_id
      and ca.assistance_type = 'PCRN'
      and ca.status = 'ACCEPTED'
  ) then
    raise exception 'Case already has an accepted PCRN assignment' using errcode = '23505';
  end if;

  update public.dispatch_offers
  set status = 'ACCEPTED', responded_at = v_now
  where id = v_offer.id;

  update public.dispatch_offers
  set status = 'SUPERSEDED'
  where dispatch_offers.dispatch_id = v_dispatch.id
    and dispatch_offers.id <> v_offer.id
    and dispatch_offers.status = 'OFFERED';

  update public.case_assignments
  set status = 'EXPIRED', responded_at = v_now
  where case_assignments.case_id = v_dispatch.case_id
    and case_assignments.assistance_type = 'PCRN'
    and case_assignments.status = 'OFFERED';

  insert into public.case_assignments (
    case_id, responder_id, assistance_type, distance_km, status, offered_at, responded_at
  ) values (
    v_dispatch.case_id,
    p_responder_id,
    'PCRN',
    round(v_offer.distance_m / 1000.0, 2),
    'ACCEPTED',
    v_offer.notified_at,
    v_now
  )
  returning id into v_assignment_id;

  update public.cases
  set status = 'ACCEPTED'
  where id = v_dispatch.case_id
    and status in ('SUBMITTED', 'PENDING_ROUTING', 'ROUTING', 'ASSIGNED');

  update public.dispatch_requests
  set status = 'ASSIGNED',
      assigned_responder_id = p_responder_id,
      assignment_id = v_assignment_id,
      assigned_at = v_now,
      next_expansion_at = null
  where id = v_dispatch.id;

  insert into public.dispatch_events (dispatch_id, case_id, offer_id, actor_id, event_type, stage_index, radius_m, payload)
  values
    (v_dispatch.id, v_dispatch.case_id, v_offer.id, p_responder_id, 'OFFER_ACCEPTED', v_offer.expansion_stage, v_offer.radius_m, jsonb_build_object('distance_m', v_offer.distance_m)),
    (v_dispatch.id, v_dispatch.case_id, v_offer.id, p_responder_id, 'ASSIGNMENT_CONFIRMED', v_offer.expansion_stage, v_offer.radius_m, jsonb_build_object('assignment_id', v_assignment_id));

  return query
  select v_dispatch.id, v_offer.id, v_dispatch.case_id, v_assignment_id, p_responder_id, v_now;
end;
$$;

revoke all on function public.find_eligible_pcrn_l1_responders(numeric, numeric, integer, integer, uuid, integer) from public, anon, authenticated;
grant execute on function public.find_eligible_pcrn_l1_responders(numeric, numeric, integer, integer, uuid, integer) to service_role;

revoke all on function public.accept_dispatch_offer_atomic(uuid, uuid) from public, anon, authenticated;
grant execute on function public.accept_dispatch_offer_atomic(uuid, uuid) to service_role;

-- 10. Row Level Security policies (strict least-privilege; mutations via backend service_role)
alter table public.dispatch_configs enable row level security;
alter table public.dispatch_requests enable row level security;
alter table public.dispatch_offers enable row level security;
alter table public.dispatch_events enable row level security;

drop policy if exists dispatch_configs_select on public.dispatch_configs;
create policy dispatch_configs_select on public.dispatch_configs
  for select using (is_active = true);

drop policy if exists dispatch_requests_select_authorized on public.dispatch_requests;
create policy dispatch_requests_select_authorized on public.dispatch_requests
  for select using (
    public.is_admin()
    or assigned_responder_id = auth.uid()
    or exists (
      select 1 from public.dispatch_offers dof
      where dof.dispatch_id = dispatch_requests.id
        and dof.responder_id = auth.uid()
    )
    or (
      (status in ('EXHAUSTED', 'ESCALATED_L2') or escalation_status = 'ESCALATED_L2')
      and exists (
        select 1 from public.user_roles ur
        where ur.user_id = auth.uid()
          and ur.role = 'pcrn_l2'
          and ur.is_active = true
          and ur.approval_status = 'APPROVED'
      )
    )
  );

drop policy if exists dispatch_offers_select_authorized on public.dispatch_offers;
create policy dispatch_offers_select_authorized on public.dispatch_offers
  for select using (
    public.is_admin()
    or responder_id = auth.uid()
    or exists (
      select 1 from public.dispatch_requests dr
      join public.user_roles ur on ur.user_id = auth.uid()
      where dr.id = dispatch_offers.dispatch_id
        and (dr.status in ('EXHAUSTED', 'ESCALATED_L2') or dr.escalation_status = 'ESCALATED_L2')
        and ur.role = 'pcrn_l2'
        and ur.is_active = true
        and ur.approval_status = 'APPROVED'
    )
  );

drop policy if exists dispatch_events_select_authorized on public.dispatch_events;
create policy dispatch_events_select_authorized on public.dispatch_events
  for select using (
    public.is_admin()
    or exists (
      select 1 from public.dispatch_requests dr
      where dr.id = dispatch_events.dispatch_id
        and (
          dr.assigned_responder_id = auth.uid()
          or (
            (dr.status in ('EXHAUSTED', 'ESCALATED_L2') or dr.escalation_status = 'ESCALATED_L2')
            and exists (
              select 1 from public.user_roles ur
              where ur.user_id = auth.uid()
                and ur.role = 'pcrn_l2'
                and ur.is_active = true
                and ur.approval_status = 'APPROVED'
            )
          )
        )
    )
    or exists (
      select 1 from public.dispatch_offers dof
      where dof.id = dispatch_events.offer_id
        and dof.responder_id = auth.uid()
    )
  );
