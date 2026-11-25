-- Rollback Migration 020: Partner NGO-Controlled Level 3 Professional Management

revoke all on function public.find_user_id_by_email(text) from public, anon, authenticated, service_role;
drop function if exists public.find_user_id_by_email(text);

-- Restore original ngo_professional_assignments RLS policies
drop policy if exists npa_select_assigned_l3 on public.ngo_professional_assignments;
drop policy if exists npa_select_org on public.ngo_professional_assignments;
create policy npa_select_org on public.ngo_professional_assignments for select
  using (exists(
    select 1 from public.organization_members om
    where om.organization_id = ngo_professional_assignments.organization_id
      and om.user_id = auth.uid()
  ));

drop policy if exists npa_insert_org on public.ngo_professional_assignments;
create policy npa_insert_org on public.ngo_professional_assignments for insert
  with check (exists(
    select 1 from public.organization_members om
    where om.organization_id = ngo_professional_assignments.organization_id
      and om.user_id = auth.uid()
  ));

drop policy if exists npa_update_org on public.ngo_professional_assignments;
create policy npa_update_org on public.ngo_professional_assignments for update
  using (exists(
    select 1 from public.organization_members om
    where om.organization_id = ngo_professional_assignments.organization_id
      and om.user_id = auth.uid()
  ));

-- Drop history table & new assignment columns/indexes
drop table if exists public.ngo_professional_assignment_history;
drop index if exists public.npa_prof_status_idx;
drop index if exists public.npa_one_active_per_case_org_idx;
alter table if exists public.ngo_professional_assignments
  drop constraint if exists npa_status_check,
  drop column if exists reassignment_reason,
  drop column if exists reassigned_from_user_id,
  drop column if exists status;

-- Drop invitations table
drop table if exists public.ngo_professional_invitations;

-- Drop additive organization_members columns/indexes/trigger
drop trigger if exists org_members_touch on public.organization_members;
drop index if exists public.org_members_user_active_idx;
drop index if exists public.org_members_org_role_status_idx;
alter table if exists public.organization_members
  drop constraint if exists org_members_identity_status_check,
  drop constraint if exists org_members_authorization_status_check,
  drop constraint if exists org_members_member_role_check,
  drop column if exists updated_at,
  drop column if exists revocation_reason,
  drop column if exists revoked_at,
  drop column if exists revoked_by,
  drop column if exists authorized_at,
  drop column if exists authorized_by,
  drop column if exists identity_verification_status,
  drop column if exists credentials_summary,
  drop column if exists specialization,
  drop column if exists is_active,
  drop column if exists authorization_status,
  drop column if exists member_role;

notify pgrst, 'reload schema';
