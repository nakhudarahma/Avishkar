-- Rollback Migration 019: Intelligent NGO & Organization Routing Engine

-- 1. Restore Migration 011 definitions for route_org_assistance and reroute_assistance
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
  select * into c from public.cases where id = p_case_id;
  if not found or c.status not in ('VERIFIED', 'ORG_PENDING') then return 0; end if;

  select v.status into latest_verification_status
  from public.case_verifications v
  where v.case_id = p_case_id
  order by v.created_at desc, v.id desc
  limit 1;
  if latest_verification_status is distinct from 'VERIFIED' then return 0; end if;

  update public.cases set status = 'ORG_PENDING' where id = p_case_id;

  for a in
    with org_types as (
      select distinct assistance_type
      from public.case_assistance
      where case_id = p_case_id and status = 'PENDING'
        and assistance_type in ('NGO', 'HOSPITAL', 'POLICE')
    ), eligible as (
      select t.assistance_type, rp.user_id, rl.latitude, rl.longitude,
        rp.response_radius_km,
        public.distance_km(c.latitude, c.longitude, rl.latitude, rl.longitude) as km
      from org_types t
      join public.user_roles ur on lower(ur.role::text) = lower(t.assistance_type::text)
      join public.responder_profiles rp on rp.user_id = ur.user_id
      join public.organizations o on o.id = rp.organization_id
      join public.organization_members om on om.organization_id = o.id and om.user_id = rp.user_id
      join public.responder_locations rl on rl.responder_id = rp.user_id
      where o.approval_status = 'APPROVED'
        and o.organization_type = t.assistance_type
        and om.approved
        and rp.approved and rp.active
        and ur.is_active and ur.approval_status = 'APPROVED'
        and exists (
          select 1 from public.availability av
          where av.responder_id = rp.user_id and av.available
            and now() between av.starts_at and av.ends_at
        )
        and not exists (
          select 1 from public.case_assignments prior
          where prior.case_id = p_case_id
            and prior.responder_id = rp.user_id
            and prior.assistance_type = t.assistance_type
        )
    ), ranked as (
      select assistance_type, user_id, km,
        row_number() over (partition by assistance_type order by km, user_id) as rank
      from eligible
      where km <= response_radius_km
    )
    select assistance_type, user_id, km
    from ranked where rank = 1
  loop
    insert into public.case_assignments(case_id, responder_id, assistance_type, distance_km)
      values (p_case_id, a.user_id, a.assistance_type, a.km);
    if not exists (
      select 1 from public.notification_preferences np
      where np.user_id = a.user_id
        and np.type in ('ORG_ASSIGNMENT', 'ASSIGNMENT') and np.enabled = false
    ) then
      insert into public.notifications(user_id, case_id, title, body, type)
      values (a.user_id, p_case_id, 'Verified case assigned',
        'A verified child-welfare case requires your assistance.', 'ORG_ASSIGNMENT');
    end if;
    offered_count := offered_count + 1;
  end loop;
  return offered_count;
end;
$$;

create or replace function public.reroute_assistance(p_case_id uuid, p_assistance public.assistance_type)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  c public.cases%rowtype;
  latest_verification_status text;
  next_user uuid;
  next_km numeric;
begin
  select * into c from public.cases where id = p_case_id;
  if not found then return null; end if;

  if p_assistance = 'PCRN' then
    if c.status not in ('PENDING_ROUTING', 'ROUTING', 'ASSIGNED', 'ACCEPTED', 'VERIFICATION', 'NEEDS_SUPPORT') then
      return null;
    end if;
  else
    if c.status not in ('VERIFIED', 'ORG_PENDING', 'INTERVENTION', 'FOLLOW_UP') then return null; end if;
    select v.status into latest_verification_status
    from public.case_verifications v
    where v.case_id = p_case_id
    order by v.created_at desc, v.id desc
    limit 1;
    if latest_verification_status is distinct from 'VERIFIED' then return null; end if;
  end if;

  select rp.user_id, public.distance_km(c.latitude, c.longitude, rl.latitude, rl.longitude)
    into next_user, next_km
  from public.user_roles ur
  join public.responder_profiles rp on rp.user_id = ur.user_id
  join public.responder_locations rl on rl.responder_id = rp.user_id
  left join public.organizations o on o.id = rp.organization_id
  where (
      (p_assistance = 'PCRN' and ur.role in ('pcrn_l1', 'pcrn_l2'))
      or (p_assistance <> 'PCRN' and lower(ur.role::text) = lower(p_assistance::text)
        and o.approval_status = 'APPROVED' and o.organization_type = p_assistance
        and exists (
          select 1 from public.organization_members om
          where om.organization_id = o.id and om.user_id = rp.user_id and om.approved
        ))
    )
    and rp.approved and rp.active and ur.is_active and ur.approval_status = 'APPROVED'
    and exists (
      select 1 from public.availability av where av.responder_id = rp.user_id
        and av.available and now() between av.starts_at and av.ends_at
    )
    and not exists (
      select 1 from public.case_assignments prior where prior.case_id = p_case_id
        and prior.responder_id = rp.user_id and prior.assistance_type = p_assistance
    )
    and public.distance_km(c.latitude, c.longitude, rl.latitude, rl.longitude) <= rp.response_radius_km
  order by next_km, rp.user_id
  limit 1;

  if next_user is null then return null; end if;
  insert into public.case_assignments(case_id, responder_id, assistance_type, distance_km)
    values (p_case_id, next_user, p_assistance, next_km);
  if not exists (
    select 1 from public.notification_preferences np
    where np.user_id = next_user and np.type in ('CASE_ASSIGNMENT', 'ASSIGNMENT') and np.enabled = false
  ) then
    insert into public.notifications(user_id, case_id, title, body, type)
    values (next_user, p_case_id, 'New case available', 'A nearby request is available.', 'CASE_ASSIGNMENT');
  end if;
  return next_user;
end;
$$;

revoke all on function public.route_org_assistance(uuid) from public, anon, authenticated;
revoke all on function public.reroute_assistance(uuid, public.assistance_type) from public, anon, authenticated;
grant execute on function public.route_org_assistance(uuid) to service_role;
grant execute on function public.reroute_assistance(uuid, public.assistance_type) to service_role;

-- 2. Drop new SQL helpers
drop function if exists public.org_covers_case_area(uuid, numeric, numeric, text, numeric, numeric);
drop function if exists public.org_operating_hours_open(text, text);
drop function if exists public.org_location_is_fresh(timestamptz, text, integer);
drop function if exists public.organization_effective_services(uuid, public.assistance_type);
drop function if exists public.derive_case_required_services(public.assistance_type, text[], text, text[]);
drop function if exists public.normalize_org_service_code(text);
drop function if exists public.parse_radius_km(text);

-- 3. Drop new indexes & columns on case_assignments / case_assistance / ngo_areas_served
drop index if exists public.case_assignments_org_status_idx;
drop index if exists public.case_assignments_one_active_org_offer_per_type_idx;

alter table if exists public.case_assignments
  drop column if exists routing_metadata,
  drop column if exists organization_id;

alter table if exists public.case_assistance
  drop column if exists required_services;

alter table if exists public.ngo_areas_served
  drop constraint if exists ngo_areas_geo_tuple_check,
  drop constraint if exists ngo_areas_radius_check,
  drop constraint if exists ngo_areas_lon_check,
  drop constraint if exists ngo_areas_lat_check,
  drop column if exists radius_km,
  drop column if exists longitude,
  drop column if exists latitude;

-- 4. Restore organization_services RLS and constraints
drop policy if exists org_services_member_submit_pending on public.organization_services;
drop policy if exists org_services_admin_all on public.organization_services;
create policy org_services_manage
  on public.organization_services
  for all
  using (
    exists (
      select 1 from public.organization_members om
      where om.organization_id = organization_services.organization_id
        and om.user_id = auth.uid()
        and om.approved = true
    ) or public.is_admin()
  );

drop index if exists public.org_services_routing_idx;
alter table if exists public.organization_services
  drop constraint if exists organization_services_org_type_code_key,
  drop constraint if exists organization_services_code_check,
  drop column if exists notes,
  drop column if exists is_available,
  drop column if exists approved_at,
  drop column if exists approved_by,
  drop column if exists approval_status,
  drop column if exists service_code;

-- 5. Drop additive columns on organizations
alter table if exists public.organizations
  drop constraint if exists organizations_lon_check,
  drop constraint if exists organizations_lat_check,
  drop constraint if exists organizations_max_active_cases_check,
  drop column if exists location_updated_at,
  drop column if exists longitude,
  drop column if exists latitude,
  drop column if exists max_active_cases,
  drop column if exists operating_hours,
  drop column if exists is_available,
  drop column if exists is_active;
