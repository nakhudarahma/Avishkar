-- Phase 1 hardening. Additive function/trigger updates only; no rows are deleted
-- and existing RLS policies are left unchanged. Apply only after review.

-- Recheck protected states even when an update assigns the same status. This
-- closes the same-status ORG_PENDING path that could otherwise bypass 010.
create or replace function public.enforce_case_human_verification_gate()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  latest_verification_status text;
  valid_transition boolean := false;
begin
  if new.status is distinct from old.status then
    if new.status = 'VERIFIED' then
      valid_transition := old.status in ('ACCEPTED', 'VERIFICATION', 'NEEDS_SUPPORT');
    elsif new.status = 'ORG_PENDING' then
      valid_transition := old.status in ('VERIFIED', 'ORG_PENDING');
    elsif new.status = 'INTERVENTION' then
      valid_transition := old.status in ('VERIFIED', 'ORG_PENDING', 'INTERVENTION', 'FOLLOW_UP');
    elsif new.status = 'FOLLOW_UP' then
      valid_transition := old.status in ('INTERVENTION', 'FOLLOW_UP');
    elsif new.status = 'CLOSED' then
      valid_transition := old.status in ('VERIFIED', 'ORG_PENDING', 'INTERVENTION', 'FOLLOW_UP');
    end if;

    if new.status in ('VERIFIED', 'ORG_PENDING', 'INTERVENTION', 'FOLLOW_UP', 'CLOSED')
       and not valid_transition then
      raise exception 'Invalid case status transition: % -> %', old.status, new.status
        using errcode = '23514';
    end if;
  end if;

  if new.status in ('VERIFIED', 'ORG_PENDING', 'INTERVENTION', 'FOLLOW_UP', 'CLOSED') then
    select v.status into latest_verification_status
    from public.case_verifications v
    where v.case_id = new.id
    order by v.created_at desc, v.id desc
    limit 1;

    if latest_verification_status is distinct from 'VERIFIED' then
      raise exception 'A current human verification is required before this case status'
        using errcode = '23514';
    end if;
  end if;
  return new;
end;
$$;

-- Organization routing filters approval, membership, type, activity,
-- availability and radius before ranking candidates by distance.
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

-- Re-routing organization offers has the same verification and eligibility gates.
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

-- The API invokes these SECURITY DEFINER functions using its service client.
-- End users must never invoke routing RPCs directly.
revoke all on function public.route_case(uuid) from public, anon, authenticated;
revoke all on function public.route_org_assistance(uuid) from public, anon, authenticated;
revoke all on function public.reroute_assistance(uuid, public.assistance_type) from public, anon, authenticated;
grant execute on function public.route_case(uuid) to service_role;
grant execute on function public.route_org_assistance(uuid) to service_role;
grant execute on function public.reroute_assistance(uuid, public.assistance_type) to service_role;
