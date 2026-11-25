-- Rollback for 021_realtime_publication_and_rls_hardening.sql

begin;

drop policy if exists assignments_org_members_select on public.case_assignments;

-- Restore prior cases_involved_read policy definition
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
            and om.user_id = auth.uid()
            and om.approved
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
            and om.approved
            and o.approval_status = 'APPROVED'::public.approval_state
        )
      )
    )
  );

do $$
declare
  tbl text;
begin
  foreach tbl in array array['dispatch_offers', 'dispatch_requests', 'ngo_professional_assignments']
  loop
    if exists (
      select 1
      from pg_publication_tables
      where pubname = 'supabase_realtime'
        and schemaname = 'public'
        and tablename = tbl
    ) then
      execute format('alter publication supabase_realtime drop table public.%I', tbl);
    end if;
  end loop;
end $$;

commit;
