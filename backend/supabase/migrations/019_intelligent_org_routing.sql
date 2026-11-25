-- Migration 019: Intelligent NGO & Organization Routing Engine
-- Safe, additive, idempotent, reversible migration preserving all existing rows,
-- RLS boundaries, and the mandatory PCRN human-verification trigger gate.

-- 1. Additive operational & location fields on public.organizations
do $$
begin
  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'organizations' and column_name = 'is_active'
  ) then
    alter table public.organizations add column is_active boolean not null default true;
  end if;

  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'organizations' and column_name = 'is_available'
  ) then
    alter table public.organizations add column is_available boolean not null default true;
  end if;

  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'organizations' and column_name = 'operating_hours'
  ) then
    alter table public.organizations add column operating_hours text;
  end if;

  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'organizations' and column_name = 'max_active_cases'
  ) then
    alter table public.organizations add column max_active_cases integer;
  end if;

  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'organizations' and column_name = 'latitude'
  ) then
    alter table public.organizations add column latitude numeric(9,6);
  end if;

  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'organizations' and column_name = 'longitude'
  ) then
    alter table public.organizations add column longitude numeric(9,6);
  end if;

  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'organizations' and column_name = 'location_updated_at'
  ) then
    alter table public.organizations add column location_updated_at timestamptz;
  end if;
end $$;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'organizations_max_active_cases_check') then
    alter table public.organizations
      add constraint organizations_max_active_cases_check
      check (max_active_cases is null or max_active_cases > 0);
  end if;

  if not exists (select 1 from pg_constraint where conname = 'organizations_lat_check') then
    alter table public.organizations
      add constraint organizations_lat_check
      check (latitude is null or (latitude >= -90 and latitude <= 90));
  end if;

  if not exists (select 1 from pg_constraint where conname = 'organizations_lon_check') then
    alter table public.organizations
      add constraint organizations_lon_check
      check (longitude is null or (longitude >= -180 and longitude <= 180));
  end if;
end $$;

-- 2. Service taxonomy, approval governance & availability on public.organization_services
do $$
begin
  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'organization_services' and column_name = 'service_code'
  ) then
    alter table public.organization_services
      add column service_code text not null default 'CHILD_PROTECTION_REHAB';
  end if;

  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'organization_services' and column_name = 'approval_status'
  ) then
    alter table public.organization_services
      add column approval_status public.approval_state not null default 'PENDING';
  end if;

  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'organization_services' and column_name = 'approved_by'
  ) then
    alter table public.organization_services
      add column approved_by uuid references auth.users(id);
  end if;

  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'organization_services' and column_name = 'approved_at'
  ) then
    alter table public.organization_services
      add column approved_at timestamptz;
  end if;

  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'organization_services' and column_name = 'is_available'
  ) then
    alter table public.organization_services
      add column is_available boolean not null default true;
  end if;

  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'organization_services' and column_name = 'notes'
  ) then
    alter table public.organization_services add column notes text;
  end if;
end $$;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'organization_services_code_check') then
    alter table public.organization_services
      add constraint organization_services_code_check check (
        service_code in (
          'MEDICAL_ASSISTANCE',
          'EMERGENCY_HEALTHCARE',
          'SHELTER_ACCOMMODATION',
          'FOOD_SUPPLIES',
          'LEGAL_ASSISTANCE',
          'COUNSELLING_PSYCHOSOCIAL',
          'CHILD_PROTECTION_REHAB',
          'EDUCATION_DEVELOPMENT',
          'POLICE_PROTECTION'
        )
      );
  end if;

  if exists (select 1 from pg_constraint where conname = 'organization_services_organization_id_service_type_key') then
    alter table public.organization_services
      drop constraint organization_services_organization_id_service_type_key;
  end if;

  if not exists (select 1 from pg_constraint where conname = 'organization_services_org_type_code_key') then
    alter table public.organization_services
      add constraint organization_services_org_type_code_key
      unique (organization_id, service_type, service_code);
  end if;
end $$;

create index if not exists org_services_routing_idx
  on public.organization_services (service_type, service_code, approval_status, is_active, is_available);

-- Harden RLS so NGO members cannot self-approve services via direct Supabase queries
drop policy if exists org_services_manage on public.organization_services;
drop policy if exists org_services_admin_all on public.organization_services;
create policy org_services_admin_all
  on public.organization_services
  for all
  using (public.is_admin())
  with check (public.is_admin());

drop policy if exists org_services_member_submit_pending on public.organization_services;
create policy org_services_member_submit_pending
  on public.organization_services
  for insert
  with check (
    approval_status = 'PENDING'::public.approval_state
    and approved_by is null
    and approved_at is null
    and exists (
      select 1
      from public.organization_members om
      where om.organization_id = organization_services.organization_id
        and om.user_id = auth.uid()
        and om.approved = true
    )
  );

-- 3. Optional geographic circle support on public.ngo_areas_served
do $$
begin
  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'ngo_areas_served' and column_name = 'latitude'
  ) then
    alter table public.ngo_areas_served add column latitude numeric(9,6);
  end if;

  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'ngo_areas_served' and column_name = 'longitude'
  ) then
    alter table public.ngo_areas_served add column longitude numeric(9,6);
  end if;

  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'ngo_areas_served' and column_name = 'radius_km'
  ) then
    alter table public.ngo_areas_served add column radius_km numeric(6,2);
  end if;
end $$;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'ngo_areas_lat_check') then
    alter table public.ngo_areas_served
      add constraint ngo_areas_lat_check check (latitude is null or (latitude >= -90 and latitude <= 90));
  end if;

  if not exists (select 1 from pg_constraint where conname = 'ngo_areas_lon_check') then
    alter table public.ngo_areas_served
      add constraint ngo_areas_lon_check check (longitude is null or (longitude >= -180 and longitude <= 180));
  end if;

  if not exists (select 1 from pg_constraint where conname = 'ngo_areas_radius_check') then
    alter table public.ngo_areas_served
      add constraint ngo_areas_radius_check check (radius_km is null or (radius_km > 0 and radius_km <= 500));
  end if;

  if not exists (select 1 from pg_constraint where conname = 'ngo_areas_geo_tuple_check') then
    alter table public.ngo_areas_served
      add constraint ngo_areas_geo_tuple_check check (
        (latitude is null and longitude is null and radius_km is null)
        or (latitude is not null and longitude is not null and radius_km is not null)
      );
  end if;
end $$;

-- 4. Explicit required_services on public.case_assistance + org auditability on case_assignments
do $$
begin
  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'case_assistance' and column_name = 'required_services'
  ) then
    alter table public.case_assistance
      add column required_services text[] not null default '{}'::text[];
  end if;

  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'case_assignments' and column_name = 'organization_id'
  ) then
    alter table public.case_assignments
      add column organization_id uuid references public.organizations(id) on delete set null;
  end if;

  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'case_assignments' and column_name = 'routing_metadata'
  ) then
    alter table public.case_assignments
      add column routing_metadata jsonb not null default '{}'::jsonb;
  end if;
end $$;

create unique index if not exists case_assignments_one_accepted_per_type_idx
  on public.case_assignments (case_id, assistance_type)
  where status = 'ACCEPTED';

create unique index if not exists case_assignments_one_active_org_offer_per_type_idx
  on public.case_assignments (case_id, assistance_type)
  where assistance_type in ('NGO', 'HOSPITAL', 'POLICE')
    and status in ('OFFERED', 'ACCEPTED');

create index if not exists case_assignments_org_status_idx
  on public.case_assignments (organization_id, status)
  where organization_id is not null;

-- 5. Deterministic SQL helper functions mirroring application rules
create or replace function public.parse_radius_km(raw text)
returns numeric
language plpgsql
immutable
as $$
declare
  m text[];
  val numeric;
begin
  if raw is null then return null; end if;
  m := regexp_match(btrim(raw), '^([0-9]+(?:\.[0-9]+)?)\s*(?:km)?$', 'i');
  if m is null then return null; end if;
  val := m[1]::numeric;
  if val > 0 then return val; end if;
  return null;
end;
$$;

create or replace function public.normalize_org_service_code(raw text)
returns text
language plpgsql
immutable
as $$
declare
  cleaned text;
begin
  if raw is null then return null; end if;
  cleaned := regexp_replace(upper(btrim(raw)), '[\s\-&/]+', '_', 'g');
  cleaned := regexp_replace(cleaned, '_+', '_', 'g');
  cleaned := btrim(cleaned, '_');

  if cleaned = '' or cleaned in ('NGO', 'PCRN', 'OTHER', 'ALL', 'GENERAL') then
    return null;
  end if;

  if cleaned in ('MEDICAL_ASSISTANCE', 'MEDICAL', 'HEALTHCARE', 'MEDICAL_SUPPORT') then
    return 'MEDICAL_ASSISTANCE';
  elsif cleaned in ('EMERGENCY_HEALTHCARE', 'EMERGENCY_MEDICAL', 'HOSPITAL', 'TRAUMA_CARE') then
    return 'EMERGENCY_HEALTHCARE';
  elsif cleaned in ('SHELTER_ACCOMMODATION', 'SHELTER', 'TEMPORARY_ACCOMMODATION', 'SAFE_HOUSE') then
    return 'SHELTER_ACCOMMODATION';
  elsif cleaned in ('FOOD_SUPPLIES', 'FOOD', 'NUTRITION', 'SUPPLIES', 'RATION') then
    return 'FOOD_SUPPLIES';
  elsif cleaned in ('LEGAL_ASSISTANCE', 'LEGAL', 'LEGAL_AID', 'CWC') then
    return 'LEGAL_ASSISTANCE';
  elsif cleaned in ('COUNSELLING_PSYCHOSOCIAL', 'COUNSELLING', 'COUNSELING', 'PSYCHOSOCIAL', 'PSYCHOSOCIAL_SUPPORT', 'MENTAL_HEALTH', 'TRAUMA') then
    return 'COUNSELLING_PSYCHOSOCIAL';
  elsif cleaned in ('CHILD_PROTECTION_REHAB', 'CHILD_PROTECTION', 'REHABILITATION', 'REHAB', 'RESCUE', 'LABOUR', 'EXPLOITATION') then
    return 'CHILD_PROTECTION_REHAB';
  elsif cleaned in ('EDUCATION_DEVELOPMENT', 'EDUCATION', 'SCHOOLING', 'CHILD_DEVELOPMENT') then
    return 'EDUCATION_DEVELOPMENT';
  elsif cleaned in ('POLICE_PROTECTION', 'POLICE', 'LAW_ENFORCEMENT') then
    return 'POLICE_PROTECTION';
  end if;

  if cleaned like '%EMERGENCY%' and (cleaned like '%HEALTH%' or cleaned like '%MEDICAL%') then
    return 'EMERGENCY_HEALTHCARE';
  elsif cleaned like '%MEDICAL%' or cleaned like '%HEALTHCARE%' then
    return 'MEDICAL_ASSISTANCE';
  elsif cleaned like '%SHELTER%' or cleaned like '%ACCOMMODATION%' or cleaned like '%SAFE_HOUSE%' then
    return 'SHELTER_ACCOMMODATION';
  elsif cleaned like '%FOOD%' or cleaned like '%NUTRITION%' or cleaned like '%RATION%' then
    return 'FOOD_SUPPLIES';
  elsif cleaned like '%LEGAL%' or cleaned like '%CWC%' then
    return 'LEGAL_ASSISTANCE';
  elsif cleaned like '%COUNSEL%' or cleaned like '%PSYCHOSOCIAL%' or cleaned like '%MENTAL_HEALTH%' or cleaned like '%TRAUMA%' then
    return 'COUNSELLING_PSYCHOSOCIAL';
  elsif cleaned like '%POLICE%' then
    return 'POLICE_PROTECTION';
  elsif cleaned like '%PROTECTION%' or cleaned like '%REHAB%' or cleaned like '%RESCUE%' then
    return 'CHILD_PROTECTION_REHAB';
  elsif cleaned like '%EDUCATION%' or cleaned like '%SCHOOL%' or cleaned like '%DEVELOPMENT%' then
    return 'EDUCATION_DEVELOPMENT';
  end if;

  return null;
end;
$$;

create or replace function public.derive_case_required_services(
  p_assistance public.assistance_type,
  p_categories text[],
  p_notes text,
  p_explicit text[]
)
returns text[]
language plpgsql
immutable
as $$
declare
  v_explicit text[];
  v_out text[] := '{}'::text[];
  v_cat text;
  v_notes text := lower(coalesce(p_notes, ''));
begin
  if coalesce(array_length(p_explicit, 1), 0) > 0 then
    select array_agg(distinct norm)
      into v_explicit
    from (
      select public.normalize_org_service_code(x) as norm
      from unnest(p_explicit) as x
    ) s
    where norm is not null
      and (
        (p_assistance = 'POLICE' and norm = 'POLICE_PROTECTION')
        or (p_assistance = 'HOSPITAL' and norm in ('MEDICAL_ASSISTANCE', 'EMERGENCY_HEALTHCARE'))
        or (p_assistance = 'NGO' and norm <> 'POLICE_PROTECTION')
      );
    if coalesce(array_length(v_explicit, 1), 0) > 0 then
      return v_explicit;
    end if;
  end if;

  if p_assistance = 'HOSPITAL' then
    return array['EMERGENCY_HEALTHCARE', 'MEDICAL_ASSISTANCE'];
  elsif p_assistance = 'POLICE' then
    return array['POLICE_PROTECTION'];
  end if;

  foreach v_cat in array coalesce(p_categories, '{}'::text[]) loop
    case upper(btrim(v_cat))
      when 'MEDICAL' then
        v_out := array_append(v_out, 'MEDICAL_ASSISTANCE');
      when 'UNSAFE', 'UNATTENDED' then
        v_out := v_out || array['SHELTER_ACCOMMODATION', 'CHILD_PROTECTION_REHAB'];
      when 'LOST', 'MISSING' then
        v_out := v_out || array['CHILD_PROTECTION_REHAB', 'SHELTER_ACCOMMODATION'];
      when 'EXPLOITATION' then
        v_out := v_out || array['CHILD_PROTECTION_REHAB', 'LEGAL_ASSISTANCE', 'COUNSELLING_PSYCHOSOCIAL'];
      when 'LABOUR' then
        v_out := v_out || array['CHILD_PROTECTION_REHAB', 'EDUCATION_DEVELOPMENT', 'LEGAL_ASSISTANCE'];
      else
        null;
    end case;
  end loop;

  if v_notes <> '' then
    if v_notes ~ '(shelter|accommodation|safe house|housing|stay)' then
      v_out := array_append(v_out, 'SHELTER_ACCOMMODATION');
    end if;
    if v_notes ~ '(food|meal|ration|nutrition|supplies|clothing)' then
      v_out := array_append(v_out, 'FOOD_SUPPLIES');
    end if;
    if v_notes ~ '(legal|cwc|fir|court|lawyer|advocate)' then
      v_out := array_append(v_out, 'LEGAL_ASSISTANCE');
    end if;
    if v_notes ~ '(counsel|psychosocial|trauma|therapy|mental)' then
      v_out := array_append(v_out, 'COUNSELLING_PSYCHOSOCIAL');
    end if;
    if v_notes ~ '(medical|doctor|injury|clinic|health)' then
      v_out := array_append(v_out, 'MEDICAL_ASSISTANCE');
    end if;
    if v_notes ~ '(education|school|tuition|learning)' then
      v_out := array_append(v_out, 'EDUCATION_DEVELOPMENT');
    end if;
    if v_notes ~ '(rehab|protection|rescue|tracing|guardian)' then
      v_out := array_append(v_out, 'CHILD_PROTECTION_REHAB');
    end if;
  end if;

  if coalesce(array_length(v_out, 1), 0) = 0 then
    return array['CHILD_PROTECTION_REHAB'];
  end if;

  return array(select distinct u from unnest(v_out) u order by u);
end;
$$;

create or replace function public.organization_effective_services(
  p_org_id uuid,
  p_assistance public.assistance_type
)
returns text[]
language sql
stable
security definer
set search_path = public
as $$
  with explicit_rows as (
    select os.service_code, os.approval_status, os.is_active, os.is_available
    from public.organization_services os
    where os.organization_id = p_org_id
      and os.service_type = p_assistance
  ),
  approved_explicit as (
    select distinct service_code as code
    from explicit_rows
    where approval_status = 'APPROVED'
      and is_active = true
      and is_available = true
  ),
  blocked_explicit as (
    select distinct service_code as code
    from explicit_rows
    where not (approval_status = 'APPROVED' and is_active = true and is_available = true)
  ),
  legacy_caps as (
    select distinct public.normalize_org_service_code(cap.val) as code
    from public.organizations o
    cross join lateral jsonb_array_elements_text(
      case
        when jsonb_typeof(o.case_capabilities) = 'array' then o.case_capabilities
        else '[]'::jsonb
      end
    ) as cap(val)
    where o.id = p_org_id
      and o.organization_type = p_assistance
  ),
  combined as (
    select code from approved_explicit
    union
    select code
    from legacy_caps
    where code is not null
      and (
        (p_assistance = 'POLICE' and code = 'POLICE_PROTECTION')
        or (p_assistance = 'HOSPITAL' and code in ('MEDICAL_ASSISTANCE', 'EMERGENCY_HEALTHCARE'))
        or (p_assistance = 'NGO' and code <> 'POLICE_PROTECTION')
      )
      and code not in (select code from blocked_explicit)
  )
  select coalesce(array_agg(code order by code), '{}'::text[]) from combined;
$$;

create or replace function public.org_location_is_fresh(
  p_recorded_at timestamptz,
  p_source text,
  p_max_age_hours integer default 168
)
returns boolean
language sql
stable
as $$
  select
    case
      when upper(btrim(coalesce(p_source, 'GPS'))) in ('MANUAL', 'OFFICE') then true
      when p_recorded_at is null then false
      else (now() - p_recorded_at) <= make_interval(hours => greatest(1, coalesce(p_max_age_hours, 168)))
    end;
$$;

create or replace function public.org_operating_hours_open(
  p_operating_hours text,
  p_response_availability text
)
returns boolean
language plpgsql
stable
as $$
declare
  v_combined text := upper(btrim(coalesce(p_operating_hours, '') || ' ' || coalesce(p_response_availability, '')));
  v_target text := upper(btrim(coalesce(p_operating_hours, '')));
  v_match text[];
  v_start integer;
  v_end integer;
  v_now_ist timestamp;
  v_cur integer;
begin
  if v_combined = '' then return true; end if;
  if v_combined ~ '(UNAVAILABLE|OFFLINE|CLOSED|PAUSED|INACTIVE)' then return false; end if;
  if v_target = '' or v_target in ('24X7', '24/7', 'ALWAYS', 'OPEN') then return true; end if;

  v_match := regexp_match(v_target, '^([0-2][0-9]):([0-5][0-9])\s*-\s*([0-2][0-9]):([0-5][0-9])$');
  if v_match is null then return true; end if;

  v_start := v_match[1]::integer * 60 + v_match[2]::integer;
  v_end := v_match[3]::integer * 60 + v_match[4]::integer;
  if v_start = v_end then return true; end if;

  v_now_ist := now() at time zone 'Asia/Kolkata';
  v_cur := extract(hour from v_now_ist)::integer * 60 + extract(minute from v_now_ist)::integer;

  if v_start < v_end then
    return v_cur >= v_start and v_cur <= v_end;
  end if;
  return v_cur >= v_start or v_cur <= v_end;
end;
$$;

create or replace function public.org_covers_case_area(
  p_org_id uuid,
  p_case_lat numeric,
  p_case_lon numeric,
  p_case_label text,
  p_distance_km numeric,
  p_effective_radius_km numeric
)
returns text
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_has_areas boolean := false;
  v_area record;
  v_norm_label text := btrim(regexp_replace(lower(coalesce(p_case_label, '')), '[^a-z0-9]+', ' ', 'g'));
  v_norm_area text;
  v_area_words text[];
  v_label_words text[];
  v_area_meaningful text[];
  v_label_meaningful text[];
  v_stopwords constant text[] := array['zone','area','district','region','division','sector','ward','near','road','street','marg','west','east','north','south','central','phase'];
  v_opposing boolean;
begin
  if p_effective_radius_km is not null and p_distance_km > p_effective_radius_km then
    return null;
  end if;

  select exists(select 1 from public.ngo_areas_served where organization_id = p_org_id)
    into v_has_areas;

  if not v_has_areas then
    return 'RADIUS_ONLY';
  end if;

  for v_area in
    select area_name, latitude, longitude, radius_km
    from public.ngo_areas_served
    where organization_id = p_org_id
  loop
    if v_area.latitude is not null and v_area.longitude is not null and v_area.radius_km is not null then
      if public.distance_km(p_case_lat, p_case_lon, v_area.latitude, v_area.longitude) <= v_area.radius_km then
        return 'AREA_GEO';
      end if;
    end if;
  end loop;

  if length(v_norm_label) < 3 then
    return null;
  end if;

  v_label_words := string_to_array(v_norm_label, ' ');
  select coalesce(array_agg(w), '{}'::text[])
    into v_label_meaningful
  from unnest(v_label_words) w
  where length(w) >= 3 and not (w = any(v_stopwords));

  for v_area in
    select area_name
    from public.ngo_areas_served
    where organization_id = p_org_id and latitude is null
  loop
    v_norm_area := btrim(regexp_replace(lower(coalesce(v_area.area_name, '')), '[^a-z0-9]+', ' ', 'g'));
    if length(v_norm_area) < 3 then continue; end if;

    v_area_words := string_to_array(v_norm_area, ' ');
    v_opposing :=
      ('east' = any(v_area_words) and 'west' = any(v_label_words) and not ('east' = any(v_label_words)))
      or ('west' = any(v_area_words) and 'east' = any(v_label_words) and not ('west' = any(v_label_words)))
      or ('north' = any(v_area_words) and 'south' = any(v_label_words) and not ('north' = any(v_label_words)))
      or ('south' = any(v_area_words) and 'north' = any(v_label_words) and not ('south' = any(v_label_words)));

    if v_opposing then continue; end if;

    if (' ' || v_norm_label || ' ') like ('% ' || v_norm_area || ' %') then
      return 'AREA_NAME';
    end if;

    if coalesce(array_length(v_label_meaningful, 1), 0) > 0
       and (' ' || v_norm_area || ' ') like ('% ' || v_norm_label || ' %') then
      return 'AREA_NAME';
    end if;

    select coalesce(array_agg(w), '{}'::text[])
      into v_area_meaningful
    from unnest(v_area_words) w
    where length(w) >= 3 and not (w = any(v_stopwords));

    if exists (
      select 1 from unnest(v_area_meaningful) w
      where w = any(v_label_meaningful)
    ) then
      return 'AREA_NAME';
    end if;
  end loop;

  return null;
end;
$$;

-- 6. Intelligent Eligibility-First -> Service Match -> Area/Availability -> Proximity RPCs
create or replace function public.route_org_assistance(p_case_id uuid)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  c public.cases%rowtype;
  latest_verification_status text;
  a record;
  offered_count integer := 0;
begin
  perform pg_advisory_xact_lock(hashtext('org_route:' || p_case_id::text));

  select * into c from public.cases where id = p_case_id;
  if not found
     or c.deleted_at is not null
     or c.status not in ('VERIFIED', 'ORG_PENDING')
     or c.latitude is null or c.longitude is null
     or c.latitude < -90 or c.latitude > 90
     or c.longitude < -180 or c.longitude > 180 then
    return 0;
  end if;

  select v.status into latest_verification_status
  from public.case_verifications v
  where v.case_id = p_case_id
  order by v.created_at desc, v.id desc
  limit 1;
  if latest_verification_status is distinct from 'VERIFIED' then
    return 0;
  end if;

  update public.cases set status = 'ORG_PENDING' where id = p_case_id;

  for a in
    with org_reqs as (
      select
        ca.assistance_type,
        public.derive_case_required_services(
          ca.assistance_type,
          c.report_categories,
          ca.notes,
          ca.required_services
        ) as required_services
      from public.case_assistance ca
      where ca.case_id = p_case_id
        and ca.status = 'PENDING'
        and ca.assistance_type in ('NGO', 'HOSPITAL', 'POLICE')
        and not exists (
          select 1
          from public.case_assignments active_ca
          where active_ca.case_id = p_case_id
            and active_ca.assistance_type = ca.assistance_type
            and active_ca.status in ('OFFERED', 'ACCEPTED')
        )
    ),
    org_workload as (
      select
        coalesce(ca_w.organization_id, rp_w.organization_id) as organization_id,
        count(*)::integer as active_count
      from public.case_assignments ca_w
      join public.cases cw on cw.id = ca_w.case_id
      left join public.responder_profiles rp_w on rp_w.user_id = ca_w.responder_id
      where ca_w.status = 'ACCEPTED'
        and ca_w.assistance_type in ('NGO', 'HOSPITAL', 'POLICE')
        and cw.status not in ('CLOSED', 'CANCELLED', 'NOT_VERIFIED')
        and cw.deleted_at is null
      group by coalesce(ca_w.organization_id, rp_w.organization_id)
    ),
    candidates as (
      select
        t.assistance_type,
        t.required_services,
        o.id as organization_id,
        o.name as organization_name,
        rp.user_id,
        public.organization_effective_services(o.id, t.assistance_type) as org_services,
        coalesce(ow.active_count, 0) as active_workload,
        o.max_active_cases,
        case
          when rl.responder_id is not null
            and public.org_location_is_fresh(rl.recorded_at, rl.location_source, 168)
            and rl.latitude between -90 and 90
            and rl.longitude between -180 and 180
          then rl.latitude
          else o.latitude
        end as cand_lat,
        case
          when rl.responder_id is not null
            and public.org_location_is_fresh(rl.recorded_at, rl.location_source, 168)
            and rl.latitude between -90 and 90
            and rl.longitude between -180 and 180
          then rl.longitude
          else o.longitude
        end as cand_lon,
        case
          when public.parse_radius_km(o.max_response_radius) is not null
          then least(rp.response_radius_km, public.parse_radius_km(o.max_response_radius))
          else rp.response_radius_km
        end as effective_radius_km
      from org_reqs t
      join public.user_roles ur
        on lower(ur.role::text) = lower(t.assistance_type::text)
       and ur.is_active = true
       and ur.approval_status = 'APPROVED'
      join public.responder_profiles rp
        on rp.user_id = ur.user_id
       and rp.approved = true
       and rp.active = true
      join public.organizations o
        on o.id = rp.organization_id
       and o.approval_status = 'APPROVED'
       and o.is_active = true
       and o.is_available = true
      join public.organization_members om
        on om.organization_id = o.id
       and om.user_id = rp.user_id
       and om.approved = true
      left join public.responder_locations rl
        on rl.responder_id = rp.user_id
      left join org_workload ow
        on ow.organization_id = o.id
      where (
          o.organization_type = t.assistance_type
          or exists (
            select 1
            from public.organization_services os
            where os.organization_id = o.id
              and os.service_type = t.assistance_type
              and os.approval_status = 'APPROVED'
              and os.is_active = true
              and os.is_available = true
          )
        )
        and public.org_operating_hours_open(o.operating_hours, o.response_availability)
        and exists (
          select 1 from public.availability av
          where av.responder_id = rp.user_id
            and av.available = true
            and now() between av.starts_at and av.ends_at
        )
        and (o.max_active_cases is null or coalesce(ow.active_count, 0) < o.max_active_cases)
        and not exists (
          select 1
          from public.case_assignments prior
          left join public.responder_profiles prp on prp.user_id = prior.responder_id
          where prior.case_id = p_case_id
            and prior.assistance_type = t.assistance_type
            and (
              prior.responder_id = rp.user_id
              or prior.organization_id = o.id
              or prp.organization_id = o.id
            )
        )
    ),
    evaluated as (
      select
        cand.*,
        array(
          select s
          from unnest(cand.org_services) s
          where s = any(cand.required_services)
        ) as matched_services,
        public.distance_km(c.latitude, c.longitude, cand.cand_lat, cand.cand_lon) as km
      from candidates cand
      where cand.cand_lat is not null
        and cand.cand_lon is not null
    ),
    service_and_area_eligible as (
      select
        ev.*,
        (
          coalesce(array_length(ev.matched_services, 1), 0)
          = coalesce(array_length(ev.required_services, 1), 0)
        ) as full_service_match,
        coalesce(array_length(ev.matched_services, 1), 0) as matched_count,
        public.org_covers_case_area(
          ev.organization_id,
          c.latitude,
          c.longitude,
          c.location_label,
          ev.km,
          ev.effective_radius_km
        ) as area_match_type
      from evaluated ev
      where coalesce(array_length(ev.matched_services, 1), 0) > 0
    ),
    ranked as (
      select
        s.*,
        row_number() over (
          partition by s.assistance_type
          order by
            s.full_service_match desc,
            s.matched_count desc,
            case s.area_match_type
              when 'AREA_GEO' then 0
              when 'AREA_NAME' then 1
              else 2
            end asc,
            s.active_workload asc,
            s.km asc,
            s.organization_id asc,
            s.user_id asc
        ) as rank
      from service_and_area_eligible s
      where s.area_match_type is not null
    )
    select
      assistance_type,
      organization_id,
      user_id,
      km,
      required_services,
      matched_services,
      full_service_match,
      area_match_type,
      active_workload
    from ranked
    where rank = 1
  loop
    begin
      insert into public.case_assignments(
        case_id,
        responder_id,
        organization_id,
        assistance_type,
        distance_km,
        routing_metadata
      )
      values (
        p_case_id,
        a.user_id,
        a.organization_id,
        a.assistance_type,
        round(a.km::numeric, 2),
        jsonb_build_object(
          'engine', 'rule_based_org_routing_v1',
          'required_services', to_jsonb(a.required_services),
          'matched_services', to_jsonb(a.matched_services),
          'full_service_match', a.full_service_match,
          'area_match_type', a.area_match_type,
          'active_workload', a.active_workload
        )
      );

      if not exists (
        select 1 from public.notification_preferences np
        where np.user_id = a.user_id
          and np.type in ('ORG_ASSIGNMENT', 'ASSIGNMENT')
          and np.enabled = false
      ) then
        insert into public.notifications(user_id, case_id, title, body, type)
        values (
          a.user_id,
          p_case_id,
          'Verified case referral available',
          'A verified child-welfare case matching your approved services requires assistance.',
          'ORG_ASSIGNMENT'
        );
      end if;

      offered_count := offered_count + 1;
    exception
      when unique_violation then
        continue;
    end;
  end loop;

  return offered_count;
end;
$$;

create or replace function public.reroute_assistance(
  p_case_id uuid,
  p_assistance public.assistance_type
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  c public.cases%rowtype;
  latest_verification_status text;
  next_user uuid;
  next_org_id uuid;
  next_km numeric;
  next_meta jsonb := '{}'::jsonb;
  v_req_services text[];
  v_assist_notes text;
  v_explicit_services text[];
begin
  perform pg_advisory_xact_lock(hashtext('org_route:' || p_case_id::text));

  select * into c from public.cases where id = p_case_id;
  if not found or c.deleted_at is not null then return null; end if;

  if p_assistance = 'PCRN' then
    if c.status not in ('PENDING_ROUTING', 'ROUTING', 'ASSIGNED', 'ACCEPTED', 'VERIFICATION', 'NEEDS_SUPPORT') then
      return null;
    end if;

    select rp.user_id, public.distance_km(c.latitude, c.longitude, rl.latitude, rl.longitude)
      into next_user, next_km
    from public.user_roles ur
    join public.responder_profiles rp on rp.user_id = ur.user_id
    join public.responder_locations rl on rl.responder_id = rp.user_id
    where ur.role in ('pcrn_l1', 'pcrn_l2')
      and rp.approved and rp.active and ur.is_active and ur.approval_status = 'APPROVED'
      and exists (
        select 1 from public.availability av
        where av.responder_id = rp.user_id
          and av.available
          and now() between av.starts_at and av.ends_at
      )
      and not exists (
        select 1 from public.case_assignments prior
        where prior.case_id = p_case_id
          and prior.responder_id = rp.user_id
          and prior.assistance_type = 'PCRN'
      )
      and public.distance_km(c.latitude, c.longitude, rl.latitude, rl.longitude) <= rp.response_radius_km
    order by next_km, rp.user_id
    limit 1;

    if next_user is null then return null; end if;
    insert into public.case_assignments(case_id, responder_id, assistance_type, distance_km)
      values (p_case_id, next_user, 'PCRN', round(next_km::numeric, 2));
    if not exists (
      select 1 from public.notification_preferences np
      where np.user_id = next_user and np.type in ('CASE_ASSIGNMENT', 'ASSIGNMENT') and np.enabled = false
    ) then
      insert into public.notifications(user_id, case_id, title, body, type)
      values (next_user, p_case_id, 'New case available', 'A nearby request is available.', 'CASE_ASSIGNMENT');
    end if;
    return next_user;
  end if;

  if c.status not in ('VERIFIED', 'ORG_PENDING', 'INTERVENTION', 'FOLLOW_UP') then
    return null;
  end if;

  select v.status into latest_verification_status
  from public.case_verifications v
  where v.case_id = p_case_id
  order by v.created_at desc, v.id desc
  limit 1;
  if latest_verification_status is distinct from 'VERIFIED' then return null; end if;

  if exists (
    select 1 from public.case_assignments active_ca
    where active_ca.case_id = p_case_id
      and active_ca.assistance_type = p_assistance
      and active_ca.status in ('OFFERED', 'ACCEPTED')
  ) then
    return null;
  end if;

  select ca.notes, ca.required_services
    into v_assist_notes, v_explicit_services
  from public.case_assistance ca
  where ca.case_id = p_case_id and ca.assistance_type = p_assistance;

  v_req_services := public.derive_case_required_services(
    p_assistance,
    c.report_categories,
    v_assist_notes,
    v_explicit_services
  );

  with org_workload as (
    select
      coalesce(ca_w.organization_id, rp_w.organization_id) as organization_id,
      count(*)::integer as active_count
    from public.case_assignments ca_w
    join public.cases cw on cw.id = ca_w.case_id
    left join public.responder_profiles rp_w on rp_w.user_id = ca_w.responder_id
    where ca_w.status = 'ACCEPTED'
      and ca_w.assistance_type in ('NGO', 'HOSPITAL', 'POLICE')
      and cw.status not in ('CLOSED', 'CANCELLED', 'NOT_VERIFIED')
      and cw.deleted_at is null
    group by coalesce(ca_w.organization_id, rp_w.organization_id)
  ),
  candidates as (
    select
      o.id as organization_id,
      rp.user_id,
      public.organization_effective_services(o.id, p_assistance) as org_services,
      coalesce(ow.active_count, 0) as active_workload,
      case
        when rl.responder_id is not null
          and public.org_location_is_fresh(rl.recorded_at, rl.location_source, 168)
          and rl.latitude between -90 and 90
          and rl.longitude between -180 and 180
        then rl.latitude
        else o.latitude
      end as cand_lat,
      case
        when rl.responder_id is not null
          and public.org_location_is_fresh(rl.recorded_at, rl.location_source, 168)
          and rl.latitude between -90 and 90
          and rl.longitude between -180 and 180
        then rl.longitude
        else o.longitude
      end as cand_lon,
      case
        when public.parse_radius_km(o.max_response_radius) is not null
        then least(rp.response_radius_km, public.parse_radius_km(o.max_response_radius))
        else rp.response_radius_km
      end as effective_radius_km
    from public.user_roles ur
    join public.responder_profiles rp
      on rp.user_id = ur.user_id
     and rp.approved = true
     and rp.active = true
    join public.organizations o
      on o.id = rp.organization_id
     and o.approval_status = 'APPROVED'
     and o.is_active = true
     and o.is_available = true
    join public.organization_members om
      on om.organization_id = o.id
     and om.user_id = rp.user_id
     and om.approved = true
    left join public.responder_locations rl
      on rl.responder_id = rp.user_id
    left join org_workload ow
      on ow.organization_id = o.id
    where lower(ur.role::text) = lower(p_assistance::text)
      and ur.is_active = true
      and ur.approval_status = 'APPROVED'
      and (
        o.organization_type = p_assistance
        or exists (
          select 1 from public.organization_services os
          where os.organization_id = o.id
            and os.service_type = p_assistance
            and os.approval_status = 'APPROVED'
            and os.is_active = true
            and os.is_available = true
        )
      )
      and public.org_operating_hours_open(o.operating_hours, o.response_availability)
      and exists (
        select 1 from public.availability av
        where av.responder_id = rp.user_id
          and av.available = true
          and now() between av.starts_at and av.ends_at
      )
      and (o.max_active_cases is null or coalesce(ow.active_count, 0) < o.max_active_cases)
      and not exists (
        select 1
        from public.case_assignments prior
        left join public.responder_profiles prp on prp.user_id = prior.responder_id
        where prior.case_id = p_case_id
          and prior.assistance_type = p_assistance
          and (
            prior.responder_id = rp.user_id
            or prior.organization_id = o.id
            or prp.organization_id = o.id
          )
      )
  ),
  evaluated as (
    select
      cand.*,
      array(
        select s
        from unnest(cand.org_services) s
        where s = any(v_req_services)
      ) as matched_services,
      public.distance_km(c.latitude, c.longitude, cand.cand_lat, cand.cand_lon) as km
    from candidates cand
    where cand.cand_lat is not null
      and cand.cand_lon is not null
  ),
  eligible as (
    select
      ev.*,
      (
        coalesce(array_length(ev.matched_services, 1), 0)
        = coalesce(array_length(v_req_services, 1), 0)
      ) as full_service_match,
      coalesce(array_length(ev.matched_services, 1), 0) as matched_count,
      public.org_covers_case_area(
        ev.organization_id,
        c.latitude,
        c.longitude,
        c.location_label,
        ev.km,
        ev.effective_radius_km
      ) as area_match_type
    from evaluated ev
    where coalesce(array_length(ev.matched_services, 1), 0) > 0
  )
  select
    el.user_id,
    el.organization_id,
    el.km,
    jsonb_build_object(
      'engine', 'rule_based_org_routing_v1',
      'rerouted', true,
      'required_services', to_jsonb(v_req_services),
      'matched_services', to_jsonb(el.matched_services),
      'full_service_match', el.full_service_match,
      'area_match_type', el.area_match_type,
      'active_workload', el.active_workload
    )
    into next_user, next_org_id, next_km, next_meta
  from eligible el
  where el.area_match_type is not null
  order by
    el.full_service_match desc,
    el.matched_count desc,
    case el.area_match_type
      when 'AREA_GEO' then 0
      when 'AREA_NAME' then 1
      else 2
    end asc,
    el.active_workload asc,
    el.km asc,
    el.organization_id asc,
    el.user_id asc
  limit 1;

  if next_user is null then return null; end if;

  begin
    insert into public.case_assignments(
      case_id,
      responder_id,
      organization_id,
      assistance_type,
      distance_km,
      routing_metadata
    )
    values (
      p_case_id,
      next_user,
      next_org_id,
      p_assistance,
      round(next_km::numeric, 2),
      next_meta
    );

    if not exists (
      select 1 from public.notification_preferences np
      where np.user_id = next_user and np.type in ('ORG_ASSIGNMENT', 'ASSIGNMENT') and np.enabled = false
    ) then
      insert into public.notifications(user_id, case_id, title, body, type)
      values (
        next_user,
        p_case_id,
        'Verified case referral available',
        'A verified child-welfare case matching your approved services requires assistance.',
        'ORG_ASSIGNMENT'
      );
    end if;
    return next_user;
  exception
    when unique_violation then
      return null;
  end;
end;
$$;

revoke all on function public.organization_effective_services(uuid, public.assistance_type) from public, anon, authenticated;
revoke all on function public.org_covers_case_area(uuid, numeric, numeric, text, numeric, numeric) from public, anon, authenticated;
revoke all on function public.route_org_assistance(uuid) from public, anon, authenticated;
revoke all on function public.reroute_assistance(uuid, public.assistance_type) from public, anon, authenticated;

grant execute on function public.organization_effective_services(uuid, public.assistance_type) to service_role;
grant execute on function public.org_covers_case_area(uuid, numeric, numeric, text, numeric, numeric) to service_role;
grant execute on function public.route_org_assistance(uuid) to service_role;
grant execute on function public.reroute_assistance(uuid, public.assistance_type) to service_role;
