-- Migration 011: align deployed RLS with actor-scoped API access.
-- Apply only after migration 010_target_schema_additions.sql has been reviewed/applied.
-- This file is source only; it has not been executed against Supabase.

-- Case reads: citizens see their own cases, accepted PCRN responders see assigned
-- cases, and organizations see only cases with a persisted VERIFIED outcome.
drop policy if exists cases_citizen on public.cases;
drop policy if exists cases_involved_read on public.cases;
create policy cases_involved_read on public.cases for select using (
  reported_by = auth.uid()
  or public.is_admin()
  or exists (
    select 1
    from public.case_assignments a
    join public.user_roles ur on ur.user_id = a.responder_id
    where a.case_id = cases.id
      and a.responder_id = auth.uid()
      and a.status = 'ACCEPTED'
      and a.assistance_type = 'PCRN'
      and ur.role in ('pcrn_l1', 'pcrn_l2', 'pcrn_l3')
      and ur.is_active
      and ur.approval_status = 'APPROVED'
  )
  or exists (
    select 1 from public.case_escalations e
    join public.user_roles ur on ur.user_id = e.handled_by
    where e.case_id = cases.id and e.handled_by = auth.uid()
      and ur.role in ('pcrn_l1', 'pcrn_l2', 'pcrn_l3')
      and ur.is_active and ur.approval_status = 'APPROVED'
  )
  or (
    status in ('VERIFIED', 'ORG_PENDING', 'INTERVENTION', 'FOLLOW_UP', 'CLOSED')
    and exists (
      select 1 from public.case_verifications v
      where v.case_id = cases.id and v.status = 'VERIFIED'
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
          and o.approval_status = 'APPROVED'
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
          and a.status = 'ACCEPTED'
          and a.assistance_type in ('NGO', 'HOSPITAL', 'POLICE')
          and lower(ur.role::text) = lower(a.assistance_type::text)
          and ur.is_active
          and ur.approval_status = 'APPROVED'
          and om.user_id = auth.uid()
          and om.approved
          and o.approval_status = 'APPROVED'
      )
    )
  )
);

-- Workflow updates are limited to accepted PCRN responders, verified assigned
-- organization professionals, escalation handlers, and admins.
drop policy if exists cases_update_involved on public.cases;
create policy cases_update_involved on public.cases for update
using (
  public.is_admin()
  or exists (
    select 1 from public.case_assignments a
    join public.user_roles ur on ur.user_id = a.responder_id
    where a.case_id = cases.id and a.responder_id = auth.uid()
      and a.status = 'ACCEPTED' and a.assistance_type = 'PCRN'
      and ur.role in ('pcrn_l1', 'pcrn_l2', 'pcrn_l3')
      and ur.is_active and ur.approval_status = 'APPROVED'
  )
  or exists (
    select 1 from public.case_escalations e
    where e.case_id = cases.id and e.handled_by = auth.uid()
  )
  or (
    status in ('VERIFIED', 'ORG_PENDING', 'INTERVENTION', 'FOLLOW_UP', 'CLOSED')
    and exists (select 1 from public.case_verifications v where v.case_id = cases.id and v.status = 'VERIFIED')
    and (
      exists (
        select 1 from public.ngo_professional_assignments npa
        join public.organizations o on o.id = npa.organization_id
        join public.organization_members om on om.organization_id = o.id
        where npa.case_id = cases.id and npa.professional_user_id = auth.uid()
          and om.user_id = auth.uid() and om.approved and o.approval_status = 'APPROVED'
      )
      or exists (
        select 1 from public.case_assignments a
        join public.user_roles ur on ur.user_id = a.responder_id
        join public.responder_profiles rp on rp.user_id = a.responder_id
        join public.organizations o on o.id = rp.organization_id
        join public.organization_members om on om.organization_id = o.id
        where a.case_id = cases.id and a.responder_id = auth.uid()
          and a.status = 'ACCEPTED' and a.assistance_type in ('NGO', 'HOSPITAL', 'POLICE')
          and lower(ur.role::text) = lower(a.assistance_type::text)
          and ur.is_active and ur.approval_status = 'APPROVED'
          and om.user_id = auth.uid() and om.approved and o.approval_status = 'APPROVED'
      )
    )
  )
)
with check (
  public.is_admin()
  or exists (
    select 1 from public.case_assignments a
    join public.user_roles ur on ur.user_id = a.responder_id
    where a.case_id = cases.id and a.responder_id = auth.uid()
      and a.status = 'ACCEPTED' and a.assistance_type = 'PCRN'
      and ur.role in ('pcrn_l1', 'pcrn_l2', 'pcrn_l3')
      and ur.is_active and ur.approval_status = 'APPROVED'
  )
  or exists (
    select 1 from public.case_escalations e
    where e.case_id = cases.id and e.handled_by = auth.uid()
  )
  or (
    status in ('VERIFIED', 'ORG_PENDING', 'INTERVENTION', 'FOLLOW_UP', 'CLOSED')
    and exists (select 1 from public.case_verifications v where v.case_id = cases.id and v.status = 'VERIFIED')
    and (
      exists (
        select 1 from public.ngo_professional_assignments npa
        join public.organizations o on o.id = npa.organization_id
        join public.organization_members om on om.organization_id = o.id
        where npa.case_id = cases.id and npa.professional_user_id = auth.uid()
          and om.user_id = auth.uid() and om.approved and o.approval_status = 'APPROVED'
      )
      or exists (
        select 1 from public.case_assignments a
        join public.user_roles ur on ur.user_id = a.responder_id
        join public.responder_profiles rp on rp.user_id = a.responder_id
        join public.organizations o on o.id = rp.organization_id
        join public.organization_members om on om.organization_id = o.id
        where a.case_id = cases.id and a.responder_id = auth.uid()
          and a.status = 'ACCEPTED' and a.assistance_type in ('NGO', 'HOSPITAL', 'POLICE')
          and lower(ur.role::text) = lower(a.assistance_type::text)
          and ur.is_active and ur.approval_status = 'APPROVED'
          and om.user_id = auth.uid() and om.approved and o.approval_status = 'APPROVED'
      )
    )
  )
);

-- Internal notes are not visible to reporters or organizations. Only case
-- participants can add notes; only PCRN/admin can add internal notes.
drop policy if exists case_notes_select on public.case_notes;
create policy case_notes_select on public.case_notes for select using (
  public.is_admin()
  or (
    not is_internal
    and exists (select 1 from public.cases c where c.id = case_notes.case_id and c.reported_by = auth.uid())
  )
  or exists (
    select 1 from public.case_assignments a
    join public.user_roles ur on ur.user_id = a.responder_id
    where a.case_id = case_notes.case_id and a.responder_id = auth.uid()
      and a.status = 'ACCEPTED' and a.assistance_type = 'PCRN'
      and ur.role in ('pcrn_l1', 'pcrn_l2', 'pcrn_l3')
      and ur.is_active and ur.approval_status = 'APPROVED'
  )
  or exists (
    select 1 from public.case_escalations e
    join public.user_roles ur on ur.user_id = e.handled_by
    where e.case_id = case_notes.case_id and e.handled_by = auth.uid()
      and ur.role in ('pcrn_l1', 'pcrn_l2', 'pcrn_l3')
      and ur.is_active and ur.approval_status = 'APPROVED'
  )
  or exists (
    select 1 from public.ngo_professional_assignments npa
    join public.cases c on c.id = npa.case_id
    join public.case_verifications v on v.case_id = c.id and v.status = 'VERIFIED'
    join public.organizations o on o.id = npa.organization_id and o.approval_status = 'APPROVED'
    join public.organization_members om on om.organization_id = o.id and om.user_id = auth.uid() and om.approved
    where npa.case_id = case_notes.case_id and npa.professional_user_id = auth.uid()
      and c.status in ('VERIFIED', 'ORG_PENDING', 'INTERVENTION', 'FOLLOW_UP', 'CLOSED')
  )
);

drop policy if exists case_notes_insert on public.case_notes;
create policy case_notes_insert on public.case_notes for insert with check (
  created_by = auth.uid()
  and (
    public.is_admin()
    or exists (select 1 from public.cases c where c.id = case_notes.case_id and c.reported_by = auth.uid() and not is_internal)
    or (
      not is_internal
      and exists (
        select 1 from public.ngo_professional_assignments npa
        join public.cases c on c.id = npa.case_id
        join public.case_verifications v on v.case_id = c.id and v.status = 'VERIFIED'
        join public.organizations o on o.id = npa.organization_id and o.approval_status = 'APPROVED'
        join public.organization_members om on om.organization_id = o.id and om.user_id = auth.uid() and om.approved
        where npa.case_id = case_notes.case_id and npa.professional_user_id = auth.uid()
          and c.status in ('VERIFIED', 'ORG_PENDING', 'INTERVENTION', 'FOLLOW_UP', 'CLOSED')
      )
    )
    or exists (
      select 1 from public.case_assignments a
      join public.user_roles ur on ur.user_id = a.responder_id
      where a.case_id = case_notes.case_id and a.responder_id = auth.uid()
        and a.status = 'ACCEPTED' and a.assistance_type = 'PCRN'
        and ur.role in ('pcrn_l1', 'pcrn_l2', 'pcrn_l3')
        and ur.is_active and ur.approval_status = 'APPROVED'
    )
    or exists (
      select 1 from public.case_escalations e
      join public.user_roles ur on ur.user_id = e.handled_by
      where e.case_id = case_notes.case_id and e.handled_by = auth.uid()
        and ur.role in ('pcrn_l1', 'pcrn_l2', 'pcrn_l3')
        and ur.is_active and ur.approval_status = 'APPROVED'
    )
  )
);

-- Replace broad assigned-responder reads so organization assignments cannot
-- expose unverified case evidence/history/verification details.
drop policy if exists evidence_assigned_responder on public.case_evidence;
create policy evidence_assigned_pcrn on public.case_evidence for select using (
  exists (
    select 1 from public.case_assignments a
    join public.user_roles ur on ur.user_id = a.responder_id
    where a.case_id = case_evidence.case_id and a.responder_id = auth.uid()
      and a.status = 'ACCEPTED' and a.assistance_type = 'PCRN'
      and ur.role in ('pcrn_l1', 'pcrn_l2', 'pcrn_l3')
      and ur.is_active and ur.approval_status = 'APPROVED'
  )
  or exists (
    select 1 from public.case_escalations e
    join public.user_roles ur on ur.user_id = e.handled_by
    where e.case_id = case_evidence.case_id and e.handled_by = auth.uid()
      and ur.role in ('pcrn_l1', 'pcrn_l2', 'pcrn_l3')
      and ur.is_active and ur.approval_status = 'APPROVED'
  )
  or exists (
    select 1 from public.ngo_professional_assignments npa
    join public.cases c on c.id = npa.case_id
    join public.case_verifications v on v.case_id = c.id and v.status = 'VERIFIED'
    join public.organizations o on o.id = npa.organization_id and o.approval_status = 'APPROVED'
    join public.organization_members om on om.organization_id = o.id and om.user_id = auth.uid() and om.approved
    where npa.case_id = case_evidence.case_id and npa.professional_user_id = auth.uid()
      and c.status in ('VERIFIED', 'ORG_PENDING', 'INTERVENTION', 'FOLLOW_UP', 'CLOSED')
  )
);

drop policy if exists history_assigned_responder on public.case_status_history;
create policy history_assigned_responder on public.case_status_history for select using (
  exists (
    select 1 from public.case_assignments a
    join public.user_roles ur on ur.user_id = a.responder_id
    where a.case_id = case_status_history.case_id and a.responder_id = auth.uid()
      and a.status = 'ACCEPTED' and a.assistance_type = 'PCRN'
      and ur.role in ('pcrn_l1', 'pcrn_l2', 'pcrn_l3')
      and ur.is_active and ur.approval_status = 'APPROVED'
  )
  or exists (
    select 1 from public.case_escalations e
    join public.user_roles ur on ur.user_id = e.handled_by
    where e.case_id = case_status_history.case_id and e.handled_by = auth.uid()
      and ur.role in ('pcrn_l1', 'pcrn_l2', 'pcrn_l3')
      and ur.is_active and ur.approval_status = 'APPROVED'
  )
  or exists (
    select 1 from public.ngo_professional_assignments npa
    join public.cases c on c.id = npa.case_id
    join public.case_verifications v on v.case_id = c.id and v.status = 'VERIFIED'
    join public.organizations o on o.id = npa.organization_id and o.approval_status = 'APPROVED'
    join public.organization_members om on om.organization_id = o.id and om.user_id = auth.uid() and om.approved
    where npa.case_id = case_status_history.case_id and npa.professional_user_id = auth.uid()
      and c.status in ('VERIFIED', 'ORG_PENDING', 'INTERVENTION', 'FOLLOW_UP', 'CLOSED')
  )
);

drop policy if exists verifications_assigned_responder on public.case_verifications;
drop policy if exists verification_self on public.case_verifications;
create policy verification_read_pcrn_involved on public.case_verifications for select using (
  public.is_admin()
  or verifier_id = auth.uid()
  or exists (
    select 1 from public.case_assignments a
    join public.user_roles ur on ur.user_id = a.responder_id
    where a.case_id = case_verifications.case_id and a.responder_id = auth.uid()
      and a.status = 'ACCEPTED' and a.assistance_type = 'PCRN'
      and ur.role in ('pcrn_l1', 'pcrn_l2', 'pcrn_l3')
      and ur.is_active and ur.approval_status = 'APPROVED'
  )
  or exists (
    select 1 from public.case_escalations e
    join public.user_roles ur on ur.user_id = e.handled_by
    where e.case_id = case_verifications.case_id and e.handled_by = auth.uid()
      and ur.role in ('pcrn_l1', 'pcrn_l2', 'pcrn_l3')
      and ur.is_active and ur.approval_status = 'APPROVED'
  )
);

-- Server-side admin writes now run with the authenticated role and claims.
drop policy if exists organizations_insert_admin on public.organizations;
create policy organizations_insert_admin on public.organizations for insert
with check (public.is_admin());

drop policy if exists user_roles_insert_self on public.user_roles;
create policy user_roles_insert_self on public.user_roles for insert with check (
  user_id = auth.uid()
  and (
    (role = 'citizen' and is_active and approval_status = 'APPROVED')
    or (role <> 'citizen' and not is_active and approval_status = 'PENDING')
  )
);

drop policy if exists user_roles_update_admin on public.user_roles;
create policy user_roles_update_admin on public.user_roles for update
using (public.is_admin()) with check (public.is_admin());

-- Private Storage access follows database assignment rules. Owners/reporters keep
-- their existing access; PCRN can access assigned evidence; organizations only
-- receive case evidence after a verified outcome and approved assignment.
drop policy if exists case_evidence_assigned_pcrn_storage_read on storage.objects;
create policy case_evidence_assigned_pcrn_storage_read on storage.objects for select using (
  bucket_id = 'case-evidence'
  and (
    exists (
      select 1 from public.case_assignments a
      join public.user_roles ur on ur.user_id = a.responder_id
      where a.case_id::text = (storage.foldername(name))[2]
        and a.responder_id = auth.uid() and a.status = 'ACCEPTED'
        and a.assistance_type = 'PCRN'
        and ur.role in ('pcrn_l1', 'pcrn_l2', 'pcrn_l3')
        and ur.is_active and ur.approval_status = 'APPROVED'
    )
    or exists (
      select 1 from public.case_escalations e
      join public.user_roles ur on ur.user_id = e.handled_by
      where e.case_id::text = (storage.foldername(name))[2]
        and e.handled_by = auth.uid()
        and ur.role in ('pcrn_l1', 'pcrn_l2', 'pcrn_l3')
        and ur.is_active and ur.approval_status = 'APPROVED'
    )
  )
);

drop policy if exists case_evidence_verified_org_storage_read on storage.objects;
create policy case_evidence_verified_org_storage_read on storage.objects for select using (
  bucket_id = 'case-evidence'
  and exists (
    select 1 from public.ngo_professional_assignments npa
    join public.cases c on c.id = npa.case_id
    join public.case_verifications v on v.case_id = c.id and v.status = 'VERIFIED'
    join public.organizations o on o.id = npa.organization_id and o.approval_status = 'APPROVED'
    join public.organization_members om on om.organization_id = o.id and om.user_id = auth.uid() and om.approved
    where npa.professional_user_id = auth.uid()
      and npa.case_id::text = (storage.foldername(name))[2]
      and c.status in ('VERIFIED', 'ORG_PENDING', 'INTERVENTION', 'FOLLOW_UP', 'CLOSED')
  )
);

drop policy if exists verification_evidence_assigned_pcrn_storage_read on storage.objects;
create policy verification_evidence_assigned_pcrn_storage_read on storage.objects for select using (
  bucket_id = 'verification-evidence'
  and (
    exists (
      select 1 from public.case_assignments a
      join public.user_roles ur on ur.user_id = a.responder_id
      where a.case_id::text = (storage.foldername(name))[2]
        and a.responder_id = auth.uid() and a.status = 'ACCEPTED'
        and a.assistance_type = 'PCRN'
        and ur.role in ('pcrn_l1', 'pcrn_l2', 'pcrn_l3')
        and ur.is_active and ur.approval_status = 'APPROVED'
    )
    or exists (
      select 1 from public.case_escalations e
      join public.user_roles ur on ur.user_id = e.handled_by
      where e.case_id::text = (storage.foldername(name))[2]
        and e.handled_by = auth.uid()
        and ur.role in ('pcrn_l1', 'pcrn_l2', 'pcrn_l3')
        and ur.is_active and ur.approval_status = 'APPROVED'
    )
  )
);
