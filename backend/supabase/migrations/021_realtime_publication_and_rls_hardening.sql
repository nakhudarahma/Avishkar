-- Phase 2, Task 8: Safely enable Realtime publication on dispatch & L3 assignment tables
-- and tighten RLS policies so revoked/inactive professionals and cross-NGO peers stay isolated.

begin;

-- 1. Idempotently add RLS-protected dispatch and L3 assignment tables to supabase_realtime
do $$
declare
  tbl text;
begin
  foreach tbl in array array['dispatch_offers', 'dispatch_requests', 'ngo_professional_assignments']
  loop
    if not exists (
      select 1
      from pg_publication_tables
      where pubname = 'supabase_realtime'
        and schemaname = 'public'
        and tablename = tbl
    ) then
      execute format('alter publication supabase_realtime add table public.%I', tbl);
    end if;
  end loop;
end $$;

-- 2. Tighten cases_involved_read SELECT policy so revoked/inactive/reassigned L3 professionals lose cases visibility
drop policy if exists cases_involved_read on public.cases;
create policy cases_involved_read
  on public.cases
  for select
  using (
    (reported_by = auth.uid())
    or public.is_admin()
    or (
      exists (
        select 1
        from public.case_assignments a
        join public.user_roles ur on ur.user_id = a.responder_id
        where a.case_id = cases.id
          and a.responder_id = auth.uid()
          and a.status = 'ACCEPTED'::text
          and a.assistance_type = 'PCRN'::public.assistance_type
          and ur.role = any (array['pcrn_l1'::public.app_role, 'pcrn_l2'::public.app_role, 'pcrn_l3'::public.app_role])
          and ur.is_active
          and ur.approval_status = 'APPROVED'::public.approval_state
      )
    )
    or (
      exists (
        select 1
        from public.case_escalations e
        join public.user_roles ur on ur.user_id = e.handled_by
        where e.case_id = cases.id
          and e.handled_by = auth.uid()
          and ur.role = any (array['pcrn_l1'::public.app_role, 'pcrn_l2'::public.app_role, 'pcrn_l3'::public.app_role])
          and ur.is_active
          and ur.approval_status = 'APPROVED'::public.approval_state
      )
    )
    or (
      (status = any (array['VERIFIED'::public.case_status, 'ORG_PENDING'::public.case_status, 'INTERVENTION'::public.case_status, 'FOLLOW_UP'::public.case_status, 'CLOSED'::public.case_status]))
      and exists (
        select 1
        from public.case_verifications v
        where v.case_id = cases.id
          and v.status = 'VERIFIED'::text
      )
      and (
        exists (
          select 1
          from public.ngo_professional_assignments npa
          join public.organizations o on o.id = npa.organization_id
          join public.organization_members om on om.organization_id = o.id
          where npa.case_id = cases.id
            and npa.professional_user_id = auth.uid()
            and npa.status = 'ACTIVE'::text
            and om.user_id = auth.uid()
            and om.approved = true
            and om.is_active = true
            and om.authorization_status = 'APPROVED'::text
            and o.approval_status = 'APPROVED'::public.approval_state
        )
        or exists (
          select 1
          from public.case_assignments a
          join public.user_roles ur on ur.user_id = a.responder_id
          join public.responder_profiles rp on rp.user_id = a.responder_id
          join public.organizations o on o.id = rp.organization_id
          join public.organization_members om on om.organization_id = o.id
          where a.case_id = cases.id
            and a.responder_id = auth.uid()
            and a.status = 'ACCEPTED'::text
            and a.assistance_type = any (array['NGO'::public.assistance_type, 'HOSPITAL'::public.assistance_type, 'POLICE'::public.assistance_type])
            and lower(ur.role::text) = lower(a.assistance_type::text)
            and ur.is_active
            and ur.approval_status = 'APPROVED'::public.approval_state
            and om.user_id = auth.uid()
            and om.approved = true
            and o.approval_status = 'APPROVED'::public.approval_state
        )
      )
    )
  );

-- 3. Narrowly scope case_assignments org referral visibility to approved active org staff/admins of that exact organization
drop policy if exists assignments_org_members_select on public.case_assignments;
create policy assignments_org_members_select
  on public.case_assignments
  for select
  using (
    organization_id is not null
    and exists (
      select 1
      from public.organizations o
      join public.organization_members om on om.organization_id = o.id
      where o.id = case_assignments.organization_id
        and o.approval_status = 'APPROVED'::public.approval_state
        and om.user_id = auth.uid()
        and om.approved = true
        and om.is_active = true
        and om.authorization_status = 'APPROVED'::text
        and om.member_role = any (array['ngo_admin'::text, 'ngo_staff'::text])
    )
  );

commit;
