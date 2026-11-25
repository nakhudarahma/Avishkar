-- ============================================================
-- Migration 015: Stabilization, Concurrency & Routing Hardening
-- REVIEW ONLY — DO NOT EXECUTE WITHOUT EXPLICIT APPROVAL.
-- Does not alter existing rows or delete records by default.
-- ============================================================

-- 1. Concurrency guard: at most one ACCEPTED assignment per (case_id, assistance_type).
--    If duplicate historical ACCEPTED rows exist, deduplicate before applying.
create unique index if not exists case_assignments_one_accepted_per_type_idx
  on public.case_assignments (case_id, assistance_type)
  where status = 'ACCEPTED';

-- 2. Explicit status constraints (NOT VALID so historical rows do not block deployment;
--    run VALIDATE CONSTRAINT separately after auditing historical rows).
do $$
begin
  if not exists (
    select 1 from pg_constraint where conname = 'case_escalations_status_check'
  ) then
    alter table public.case_escalations
      add constraint case_escalations_status_check
      check (status in ('OPEN', 'IN_PROGRESS', 'RESOLVED', 'CLOSED', 'CANCELLED')) not valid;
  end if;

  if not exists (
    select 1 from pg_constraint where conname = 'case_assistance_status_check'
  ) then
    alter table public.case_assistance
      add constraint case_assistance_status_check
      check (status in ('PENDING', 'OFFERED', 'ACCEPTED', 'DECLINED', 'EXPIRED', 'COMPLETED', 'CANCELLED')) not valid;
  end if;
end $$;

-- 3. Enhanced eligibility-first organization routing RPC:
--    - Requires non-deleted case in VERIFIED or ORG_PENDING state
--    - Requires latest human verification outcome = 'VERIFIED'
--    - Prevents duplicate offers when an OFFERED or ACCEPTED assignment already exists
--    - Matches organization primary type OR active organization_services row
--    - Honors numeric organizations.max_response_radius ceiling before distance ranking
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
  if not found or c.deleted_at is not null or c.status not in ('VERIFIED', 'ORG_PENDING') then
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
    with org_types as (
      select distinct ca.assistance_type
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
    ), eligible as (
      select
        t.assistance_type,
        rp.user_id,
        case
          when o.max_response_radius is not null
            and trim(o.max_response_radius) ~ '^[0-9]+(\.[0-9]+)?$'
            and trim(o.max_response_radius)::numeric > 0
          then least(rp.response_radius_km, trim(o.max_response_radius)::numeric)
          else rp.response_radius_km
        end as effective_radius_km,
        public.distance_km(c.latitude, c.longitude, rl.latitude, rl.longitude) as km
      from org_types t
      join public.user_roles ur on lower(ur.role::text) = lower(t.assistance_type::text)
      join public.responder_profiles rp on rp.user_id = ur.user_id
      join public.organizations o on o.id = rp.organization_id
      join public.organization_members om on om.organization_id = o.id and om.user_id = rp.user_id
      join public.responder_locations rl on rl.responder_id = rp.user_id
      where o.approval_status = 'APPROVED'
        and (
          o.organization_type = t.assistance_type
          or exists (
            select 1
            from public.organization_services os
            where os.organization_id = o.id
              and os.service_type = t.assistance_type
              and os.is_active = true
          )
        )
        and om.approved
        and rp.approved and rp.active
        and ur.is_active and ur.approval_status = 'APPROVED'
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
            and prior.assistance_type = t.assistance_type
        )
    ), ranked as (
      select
        assistance_type,
        user_id,
        km,
        row_number() over (partition by assistance_type order by km, user_id) as rank
      from eligible
      where km <= effective_radius_km
    )
    select assistance_type, user_id, km
    from ranked
    where rank = 1
  loop
    insert into public.case_assignments(case_id, responder_id, assistance_type, distance_km)
      values (p_case_id, a.user_id, a.assistance_type, a.km);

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
        'Verified case assigned',
        'A verified child-welfare case requires your assistance.',
        'ORG_ASSIGNMENT'
      );
    end if;
    offered_count := offered_count + 1;
  end loop;

  return offered_count;
end;
$$;

revoke all on function public.route_org_assistance(uuid) from public, anon, authenticated;
grant execute on function public.route_org_assistance(uuid) to service_role;

-- 4. COMMENTED-OUT MANUAL CLEANUP FOR LEGACY PRE-009 UNVERIFIED ORG OFFERS
--    Live audit observed 11 legacy pre-009 OFFERED org assignments on unverified cases.
--    Review affected case IDs before uncommenting and running manually.
--
-- update public.case_assignments ca
-- set status = 'EXPIRED',
--     decision_reason = coalesce(ca.decision_reason, 'Expired legacy pre-009 unverified organization offer'),
--     responded_at = coalesce(ca.responded_at, now())
-- where ca.assistance_type in ('NGO', 'HOSPITAL', 'POLICE')
--   and ca.status = 'OFFERED'
--   and not exists (
--     select 1
--     from public.case_verifications v
--     where v.case_id = ca.case_id
--       and v.status = 'VERIFIED'
--   );
