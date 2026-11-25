-- ============================================================
-- MIGRATION 009: Security fixes (audit B9/B10/B3) + indexes + notification preferences
-- Additive and non-destructive: policies are replaced with stricter versions,
-- the radius check is relaxed (wider, never narrower), functions are recreated.
-- ============================================================

-- -----------------------------------------------------------
-- 1. B9: Fix chat_insert RLS precedence (A AND B OR C bug)
--    Previously: sender_id=auth.uid() AND is_reporter OR has_assignment
--    => ANY user with an assignment could insert messages AS another sender.
-- -----------------------------------------------------------
drop policy if exists chat_insert on public.chat_messages;
create policy chat_insert on public.chat_messages for insert with check (
  sender_id = auth.uid()
  and (
    exists(select 1 from cases c where c.id = case_id and c.reported_by = auth.uid())
    or exists(select 1 from case_assignments a where a.case_id = chat_messages.case_id and a.responder_id = auth.uid())
    or exists(select 1 from case_escalations e where e.case_id = chat_messages.case_id and e.handled_by = auth.uid())
    or public.is_admin()
  )
);

-- -----------------------------------------------------------
-- 2. B10: Tighten permissive insert policies so a user can only write
--    workflow rows for cases they are actually involved in.
-- -----------------------------------------------------------

-- Status history: reporter / assigned responder / escalation handler / admin
drop policy if exists history_insert_self on public.case_status_history;
create policy history_insert_involved on public.case_status_history for insert with check (
  changed_by = auth.uid()
  and (
    exists(select 1 from cases c where c.id = case_status_history.case_id and c.reported_by = auth.uid())
    or exists(select 1 from case_assignments a where a.case_id = case_status_history.case_id and a.responder_id = auth.uid())
    or exists(select 1 from case_escalations e where e.case_id = case_status_history.case_id and e.handled_by = auth.uid())
    or public.is_admin()
  )
);

-- Verifications: accepted PCRN assignment / handled escalation / admin
drop policy if exists verification_insert_self on public.case_verifications;
create policy verification_insert_involved on public.case_verifications for insert with check (
  verifier_id = auth.uid()
  and (
    exists(
      select 1 from case_assignments a
      where a.case_id = case_verifications.case_id
        and a.responder_id = auth.uid()
        and a.status = 'ACCEPTED'
        and a.assistance_type = 'PCRN'
    )
    or exists(select 1 from case_escalations e where e.case_id = case_verifications.case_id and e.handled_by = auth.uid())
    or public.is_admin()
  )
);

-- Escalations: accepted PCRN assignment (L1 request path) / admin
drop policy if exists escalation_insert_self on public.case_escalations;
create policy escalation_insert_involved on public.case_escalations for insert with check (
  requested_by = auth.uid()
  and (
    exists(
      select 1 from case_assignments a
      where a.case_id = case_escalations.case_id
        and a.responder_id = auth.uid()
        and a.status = 'ACCEPTED'
        and a.assistance_type = 'PCRN'
    )
    or public.is_admin()
  )
);

-- Interventions: accepted org-type assignment matching the caller's role / admin
drop policy if exists intervention_insert_self on public.case_interventions;
create policy intervention_insert_involved on public.case_interventions for insert with check (
  updated_by = auth.uid()
  and (
    exists(
      select 1
      from case_assignments a
      join user_roles ur on ur.user_id = a.responder_id
      where a.case_id = case_interventions.case_id
        and a.responder_id = auth.uid()
        and a.status = 'ACCEPTED'
        and a.assistance_type in ('NGO', 'HOSPITAL', 'POLICE')
        and lower(ur.role::text) = lower(a.assistance_type::text)
        and ur.is_active
        and ur.approval_status = 'APPROVED'
    )
    or public.is_admin()
  )
);

-- Follow-ups: accepted NGO assignment / admin
drop policy if exists followup_insert_self on public.case_followups;
create policy followup_insert_involved on public.case_followups for insert with check (
  created_by = auth.uid()
  and (
    exists(
      select 1
      from case_assignments a
      join user_roles ur on ur.user_id = a.responder_id
      where a.case_id = case_followups.case_id
        and a.responder_id = auth.uid()
        and a.status = 'ACCEPTED'
        and a.assistance_type = 'NGO'
        and ur.role = 'ngo'
        and ur.is_active
        and ur.approval_status = 'APPROVED'
    )
    or public.is_admin()
  )
);

-- Verification evidence: same involvement rule as verifications
drop policy if exists ve_insert_own on public.verification_evidence;
create policy ve_insert_involved on public.verification_evidence for insert with check (
  verifier_id = auth.uid()
  and (
    exists(
      select 1 from case_assignments a
      where a.case_id = verification_evidence.case_id
        and a.responder_id = auth.uid()
        and a.status = 'ACCEPTED'
    )
    or exists(select 1 from case_escalations e where e.case_id = verification_evidence.case_id and e.handled_by = auth.uid())
    or public.is_admin()
  )
);

-- -----------------------------------------------------------
-- 3. B3: Relax responder radius check (API allows 1-50 km; old check only
--    permitted 1/3/5/10 and rejected valid applications).
-- -----------------------------------------------------------
alter table public.responder_profiles
  drop constraint if exists responder_profiles_response_radius_km_check;
alter table public.responder_profiles
  add constraint responder_profiles_response_radius_km_check
  check (response_radius_km >= 1 and response_radius_km <= 100);

-- -----------------------------------------------------------
-- 4. Missing indexes (audit)
-- -----------------------------------------------------------
create index if not exists case_status_history_case_idx
  on public.case_status_history(case_id, created_at);
create index if not exists case_assignments_responder_idx
  on public.case_assignments(responder_id, status);
create index if not exists organization_members_user_idx
  on public.organization_members(user_id);
create index if not exists availability_responder_idx
  on public.availability(responder_id, available, starts_at, ends_at);
create index if not exists audit_logs_actor_idx
  on public.audit_logs(actor_id, created_at desc);
create index if not exists notifications_user_unread_idx
  on public.notifications(user_id) where read_at is null;

-- -----------------------------------------------------------
-- 5. B11: Route functions honour notification_preferences.
--    (Recreated verbatim from 004 with a preference guard on each insert;
--    a missing preference row means "enabled by default".)
-- -----------------------------------------------------------

drop function if exists public.route_case(uuid);
create or replace function public.route_case(p_case_id uuid)
returns integer
language plpgsql
security definer
set search_path=public
as $$
declare
  c record;
  a record;
  offered_count integer := 0;
begin
  select * into c from cases where id = p_case_id;
  if not found then
    return 0;
  end if;

  update cases set status = 'ROUTING' where id = p_case_id and status = 'PENDING_ROUTING';

  for a in
    with pcrn_types as (
      select distinct assistance_type
      from case_assistance
      where case_id = p_case_id
        and status = 'PENDING'
        and assistance_type = 'PCRN'
    ),
    eligible as (
      select
        t.assistance_type,
        rp.user_id,
        rl.latitude,
        rl.longitude,
        rp.response_radius_km,
        distance_km(c.latitude, c.longitude, rl.latitude, rl.longitude) as km
      from pcrn_types t
      join user_roles up
        on (up.role in ('pcrn_l1', 'pcrn_l2'))
      join responder_profiles rp on rp.user_id = up.user_id
      join responder_locations rl on rl.responder_id = rp.user_id
      where rp.approved and rp.active and up.is_active
        and up.approval_status = 'APPROVED'
        and exists(
          select 1 from availability av
          where av.responder_id = rp.user_id
            and av.available
            and now() between av.starts_at and av.ends_at
        )
        and not exists(
          select 1 from case_assignments ex
          where ex.case_id = p_case_id
            and ex.responder_id = rp.user_id
            and ex.assistance_type = t.assistance_type
        )
    ),
    ranked as (
      select
        assistance_type, user_id, latitude, longitude, response_radius_km, km,
        row_number() over (partition by assistance_type order by km asc) as rn
      from eligible
      where km <= response_radius_km
    )
    select assistance_type, user_id, latitude, longitude, km
    from ranked
    where rn = 1
  loop
    insert into case_assignments(case_id, responder_id, assistance_type, distance_km)
      values (p_case_id, a.user_id, a.assistance_type, a.km);
    if not exists (
      select 1 from notification_preferences np
      where np.user_id = a.user_id
        and np.type in ('CASE_ASSIGNMENT', 'ASSIGNMENT')
        and np.enabled = false
    ) then
      insert into notifications(user_id, case_id, title, body, type)
        values (a.user_id, p_case_id, 'New case available',
                'A nearby human-verification request is available.', 'CASE_ASSIGNMENT');
    end if;
    offered_count := offered_count + 1;
  end loop;

  return offered_count;
end
$$;

create or replace function public.route_org_assistance(p_case_id uuid)
returns integer
language plpgsql
security definer
set search_path=public
as $$
declare
  c record;
  a record;
  offered_count integer := 0;
begin
  select * into c from cases where id = p_case_id;
  if not found then
    return 0;
  end if;

  if c.status not in ('VERIFIED', 'ORG_PENDING') then
    return 0;
  end if;

  update cases set status = 'ORG_PENDING' where id = p_case_id;

  for a in
    with org_types as (
      select distinct assistance_type
      from case_assistance
      where case_id = p_case_id
        and status = 'PENDING'
        and assistance_type in ('NGO', 'HOSPITAL', 'POLICE')
    ),
    eligible as (
      select
        t.assistance_type,
        rp.user_id,
        rl.latitude,
        rl.longitude,
        rp.response_radius_km,
        distance_km(c.latitude, c.longitude, rl.latitude, rl.longitude) as km
      from org_types t
      join user_roles up
        on lower(up.role::text) = lower(t.assistance_type::text)
      join responder_profiles rp on rp.user_id = up.user_id
      join responder_locations rl on rl.responder_id = rp.user_id
      where rp.approved and rp.active and up.is_active
        and up.approval_status = 'APPROVED'
        and exists(
          select 1 from availability av
          where av.responder_id = rp.user_id
            and av.available
            and now() between av.starts_at and av.ends_at
        )
        and not exists(
          select 1 from case_assignments ex
          where ex.case_id = p_case_id
            and ex.responder_id = rp.user_id
            and ex.assistance_type = t.assistance_type
        )
    ),
    ranked as (
      select
        assistance_type, user_id, latitude, longitude, response_radius_km, km,
        row_number() over (partition by assistance_type order by km asc) as rn
      from eligible
      where km <= response_radius_km
    )
    select assistance_type, user_id, latitude, longitude, km
    from ranked
    where rn = 1
  loop
    insert into case_assignments(case_id, responder_id, assistance_type, distance_km)
      values (p_case_id, a.user_id, a.assistance_type, a.km);
    if not exists (
      select 1 from notification_preferences np
      where np.user_id = a.user_id
        and np.type in ('ORG_ASSIGNMENT', 'ASSIGNMENT')
        and np.enabled = false
    ) then
      insert into notifications(user_id, case_id, title, body, type)
        values (a.user_id, p_case_id, 'Verified case assigned',
                'A verified child-welfare case requires your assistance.', 'ORG_ASSIGNMENT');
    end if;
    offered_count := offered_count + 1;
  end loop;

  return offered_count;
end
$$;

drop function if exists public.reroute_assistance(uuid, assistance_type);
create or replace function public.reroute_assistance(p_case_id uuid, p_assistance assistance_type)
returns uuid
language plpgsql
security definer
set search_path=public
as $$
declare
  c record;
  next_user uuid;
  next_km numeric;
begin
  select * into c from cases where id = p_case_id;
  if not found then
    return null;
  end if;

  select rp.user_id, distance_km(c.latitude, c.longitude, rl.latitude, rl.longitude) as km
    into next_user, next_km
  from user_roles up
  join responder_profiles rp on rp.user_id = up.user_id
  join responder_locations rl on rl.responder_id = rp.user_id
  where ( lower(up.role::text) = lower(p_assistance::text)
          or (p_assistance = 'PCRN' and up.role in ('pcrn_l1','pcrn_l2')) )
    and rp.approved and rp.active and up.is_active
    and up.approval_status = 'APPROVED'
    and exists(
      select 1 from availability av
      where av.responder_id = rp.user_id
        and av.available
        and now() between av.starts_at and av.ends_at
    )
    and not exists(
      select 1 from case_assignments ex
      where ex.case_id = p_case_id
        and ex.responder_id = rp.user_id
        and ex.assistance_type = p_assistance
    )
    and distance_km(c.latitude, c.longitude, rl.latitude, rl.longitude) <= rp.response_radius_km
  order by km asc
  limit 1;

  if next_user is null then
    return null;
  end if;

  insert into case_assignments(case_id, responder_id, assistance_type, distance_km)
    values (p_case_id, next_user, p_assistance, next_km);
  if not exists (
    select 1 from notification_preferences np
    where np.user_id = next_user
      and np.type in ('CASE_ASSIGNMENT', 'ASSIGNMENT')
      and np.enabled = false
  ) then
    insert into notifications(user_id, case_id, title, body, type)
      values (next_user, p_case_id, 'New case available',
              'A nearby request is available.', 'CASE_ASSIGNMENT');
  end if;

  return next_user;
end
$$;
