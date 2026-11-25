-- Migration 020: Partner NGO-Controlled Level 3 Professional Management
-- Safe, additive, idempotent, reversible migration preserving all seeded rows,
-- existing RLS guarantees, and the mandatory PCRN human-verification gate.

-- 1. Extend public.organization_members for explicit NGO authorization & identity separation
do $$
begin
  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'organization_members' and column_name = 'member_role'
  ) then
    alter table public.organization_members
      add column member_role text not null default 'ngo_staff';
  end if;

  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'organization_members' and column_name = 'authorization_status'
  ) then
    alter table public.organization_members
      add column authorization_status text not null default 'APPROVED';
  end if;

  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'organization_members' and column_name = 'is_active'
  ) then
    alter table public.organization_members
      add column is_active boolean not null default true;
  end if;

  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'organization_members' and column_name = 'specialization'
  ) then
    alter table public.organization_members
      add column specialization text;
  end if;

  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'organization_members' and column_name = 'credentials_summary'
  ) then
    alter table public.organization_members
      add column credentials_summary text;
  end if;

  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'organization_members' and column_name = 'identity_verification_status'
  ) then
    alter table public.organization_members
      add column identity_verification_status text not null default 'UNVERIFIED';
  end if;

  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'organization_members' and column_name = 'authorized_by'
  ) then
    alter table public.organization_members
      add column authorized_by uuid references auth.users(id);
  end if;

  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'organization_members' and column_name = 'authorized_at'
  ) then
    alter table public.organization_members
      add column authorized_at timestamptz;
  end if;

  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'organization_members' and column_name = 'revoked_by'
  ) then
    alter table public.organization_members
      add column revoked_by uuid references auth.users(id);
  end if;

  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'organization_members' and column_name = 'revoked_at'
  ) then
    alter table public.organization_members
      add column revoked_at timestamptz;
  end if;

  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'organization_members' and column_name = 'revocation_reason'
  ) then
    alter table public.organization_members
      add column revocation_reason text;
  end if;

  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'organization_members' and column_name = 'updated_at'
  ) then
    alter table public.organization_members
      add column updated_at timestamptz not null default now();
  end if;
end $$;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'org_members_member_role_check') then
    alter table public.organization_members
      add constraint org_members_member_role_check
      check (member_role in ('ngo_admin', 'ngo_staff', 'pcrn_l3'));
  end if;

  if not exists (select 1 from pg_constraint where conname = 'org_members_authorization_status_check') then
    alter table public.organization_members
      add constraint org_members_authorization_status_check
      check (authorization_status in ('PENDING_AUTHORIZATION', 'APPROVED', 'REJECTED', 'REVOKED'));
  end if;

  if not exists (select 1 from pg_constraint where conname = 'org_members_identity_status_check') then
    alter table public.organization_members
      add constraint org_members_identity_status_check
      check (identity_verification_status in ('UNVERIFIED', 'SIMULATED_DIGILOCKER', 'VERIFIED'));
  end if;
end $$;

-- Backfill existing memberships cleanly without dropping or overwriting seeded accounts
update public.organization_members
   set authorization_status = 'PENDING_AUTHORIZATION',
       is_active = false
 where approved = false
   and authorization_status = 'APPROVED';

update public.organization_members om
   set member_role = 'ngo_admin'
 where om.approved = true
   and om.member_role = 'ngo_staff'
   and exists (
     select 1 from public.user_roles ur
      where ur.user_id = om.user_id
        and ur.role = 'ngo'
        and ur.is_active = true
        and ur.approval_status = 'APPROVED'
   );

update public.organization_members om
   set member_role = 'pcrn_l3'
 where exists (
     select 1 from public.user_roles ur
      where ur.user_id = om.user_id
        and ur.role = 'pcrn_l3'
   )
   and not exists (
     select 1 from public.user_roles ur
      where ur.user_id = om.user_id
        and ur.role in ('ngo', 'hospital', 'police')
        and ur.is_active = true
        and ur.approval_status = 'APPROVED'
   );

drop trigger if exists org_members_touch on public.organization_members;
create trigger org_members_touch
  before update on public.organization_members
  for each row execute function public.touch_updated_at();

create index if not exists org_members_org_role_status_idx
  on public.organization_members (organization_id, member_role, authorization_status, is_active);

create index if not exists org_members_user_active_idx
  on public.organization_members (user_id, authorization_status, is_active);

-- 2. Secure Level 3 Professional Invitations table (SHA-256 hashed tokens only; never raw secrets)
create table if not exists public.ngo_professional_invitations (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  invited_by uuid not null references auth.users(id),
  invited_email text not null,
  invited_name text not null,
  invited_user_id uuid references auth.users(id) on delete set null,
  member_title text not null default 'Child-Welfare Professional',
  specialization text,
  credentials_summary text,
  token_hash text not null unique,
  status text not null default 'PENDING',
  expires_at timestamptz not null,
  accepted_at timestamptz,
  accepted_by uuid references auth.users(id),
  declined_at timestamptz,
  revoked_at timestamptz,
  revoked_by uuid references auth.users(id),
  revocation_reason text,
  delivery_channel text not null default 'IN_APP_MANUAL_LINK',
  delivery_status text not null default 'LINK_GENERATED',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint ngo_prof_invites_email_lower_check check (invited_email = lower(btrim(invited_email))),
  constraint ngo_prof_invites_status_check check (status in ('PENDING', 'ACCEPTED', 'DECLINED', 'REVOKED', 'EXPIRED')),
  constraint ngo_prof_invites_delivery_status_check check (delivery_status in ('IN_APP_NOTIFIED', 'LINK_GENERATED'))
);

create unique index if not exists ngo_prof_invites_one_pending_idx
  on public.ngo_professional_invitations (organization_id, lower(invited_email))
  where status = 'PENDING';

create index if not exists ngo_prof_invites_org_status_idx
  on public.ngo_professional_invitations (organization_id, status, created_at desc);

create index if not exists ngo_prof_invites_email_status_idx
  on public.ngo_professional_invitations (lower(invited_email), status);

create index if not exists ngo_prof_invites_user_status_idx
  on public.ngo_professional_invitations (invited_user_id, status)
  where invited_user_id is not null;

drop trigger if exists npi_touch on public.ngo_professional_invitations;
create trigger npi_touch
  before update on public.ngo_professional_invitations
  for each row execute function public.touch_updated_at();

alter table public.ngo_professional_invitations enable row level security;

drop policy if exists npi_admin_all on public.ngo_professional_invitations;
create policy npi_admin_all
  on public.ngo_professional_invitations
  for all
  using (public.is_admin())
  with check (public.is_admin());

drop policy if exists npi_select_org on public.ngo_professional_invitations;
create policy npi_select_org
  on public.ngo_professional_invitations
  for select
  using (
    exists (
      select 1 from public.organization_members om
      where om.organization_id = ngo_professional_invitations.organization_id
        and om.user_id = auth.uid()
        and om.approved = true
        and om.is_active = true
        and om.authorization_status = 'APPROVED'
        and om.member_role in ('ngo_admin', 'ngo_staff')
    )
  );

drop policy if exists npi_select_invitee on public.ngo_professional_invitations;
create policy npi_select_invitee
  on public.ngo_professional_invitations
  for select
  using (invited_user_id = auth.uid());

-- 3. Extend public.ngo_professional_assignments & add immutable reassignment history
do $$
begin
  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'ngo_professional_assignments' and column_name = 'status'
  ) then
    alter table public.ngo_professional_assignments
      add column status text not null default 'ACTIVE';
  end if;

  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'ngo_professional_assignments' and column_name = 'reassigned_from_user_id'
  ) then
    alter table public.ngo_professional_assignments
      add column reassigned_from_user_id uuid references auth.users(id);
  end if;

  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'ngo_professional_assignments' and column_name = 'reassignment_reason'
  ) then
    alter table public.ngo_professional_assignments
      add column reassignment_reason text;
  end if;
end $$;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'npa_status_check') then
    alter table public.ngo_professional_assignments
      add constraint npa_status_check
      check (status in ('ACTIVE', 'REASSIGNED', 'COMPLETED', 'REVOKED'));
  end if;
end $$;

create unique index if not exists npa_one_active_per_case_org_idx
  on public.ngo_professional_assignments (case_id, organization_id)
  where status = 'ACTIVE';

create index if not exists npa_prof_status_idx
  on public.ngo_professional_assignments (professional_user_id, status);

create table if not exists public.ngo_professional_assignment_history (
  id uuid primary key default gen_random_uuid(),
  assignment_id uuid not null references public.ngo_professional_assignments(id) on delete cascade,
  case_id uuid not null references public.cases(id) on delete cascade,
  organization_id uuid not null references public.organizations(id) on delete cascade,
  previous_professional_user_id uuid references auth.users(id),
  new_professional_user_id uuid references auth.users(id),
  changed_by uuid not null references auth.users(id),
  action text not null,
  reason text,
  created_at timestamptz not null default now(),
  constraint npah_action_check check (action in ('ASSIGNED', 'REASSIGNED', 'COMPLETED', 'REVOKED'))
);

create index if not exists npah_case_idx
  on public.ngo_professional_assignment_history (case_id, created_at desc);

create index if not exists npah_assignment_idx
  on public.ngo_professional_assignment_history (assignment_id, created_at desc);

create index if not exists npah_org_idx
  on public.ngo_professional_assignment_history (organization_id, created_at desc);

alter table public.ngo_professional_assignment_history enable row level security;

drop policy if exists npah_admin_all on public.ngo_professional_assignment_history;
create policy npah_admin_all
  on public.ngo_professional_assignment_history
  for all
  using (public.is_admin())
  with check (public.is_admin());

drop policy if exists npah_select_org on public.ngo_professional_assignment_history;
create policy npah_select_org
  on public.ngo_professional_assignment_history
  for select
  using (
    exists (
      select 1 from public.organization_members om
      where om.organization_id = ngo_professional_assignment_history.organization_id
        and om.user_id = auth.uid()
        and om.approved = true
        and om.is_active = true
        and om.authorization_status = 'APPROVED'
        and om.member_role in ('ngo_admin', 'ngo_staff')
    )
  );

drop policy if exists npah_select_l3 on public.ngo_professional_assignment_history;
create policy npah_select_l3
  on public.ngo_professional_assignment_history
  for select
  using (
    new_professional_user_id = auth.uid()
    or previous_professional_user_id = auth.uid()
  );

-- Harden ngo_professional_assignments RLS so unapproved/pending/L3 members cannot mutate NGO assignments
drop policy if exists npa_select_org on public.ngo_professional_assignments;
create policy npa_select_org
  on public.ngo_professional_assignments
  for select
  using (
    exists (
      select 1 from public.organization_members om
      where om.organization_id = ngo_professional_assignments.organization_id
        and om.user_id = auth.uid()
        and om.approved = true
        and om.is_active = true
        and om.authorization_status = 'APPROVED'
        and om.member_role in ('ngo_admin', 'ngo_staff')
    )
  );

drop policy if exists npa_select_assigned_l3 on public.ngo_professional_assignments;
create policy npa_select_assigned_l3
  on public.ngo_professional_assignments
  for select
  using (
    professional_user_id = auth.uid()
    and exists (
      select 1 from public.organization_members om
      where om.organization_id = ngo_professional_assignments.organization_id
        and om.user_id = auth.uid()
        and om.approved = true
        and om.is_active = true
        and om.authorization_status = 'APPROVED'
    )
  );

drop policy if exists npa_insert_org on public.ngo_professional_assignments;
create policy npa_insert_org
  on public.ngo_professional_assignments
  for insert
  with check (
    exists (
      select 1 from public.organization_members om
      where om.organization_id = ngo_professional_assignments.organization_id
        and om.user_id = auth.uid()
        and om.approved = true
        and om.is_active = true
        and om.authorization_status = 'APPROVED'
        and om.member_role in ('ngo_admin', 'ngo_staff')
    )
  );

drop policy if exists npa_update_org on public.ngo_professional_assignments;
create policy npa_update_org
  on public.ngo_professional_assignments
  for update
  using (
    exists (
      select 1 from public.organization_members om
      where om.organization_id = ngo_professional_assignments.organization_id
        and om.user_id = auth.uid()
        and om.approved = true
        and om.is_active = true
        and om.authorization_status = 'APPROVED'
        and om.member_role in ('ngo_admin', 'ngo_staff')
    )
  );

-- 4. Service-role-only helper to resolve an existing auth user UUID by normalized email
create or replace function public.find_user_id_by_email(p_email text)
returns uuid
language sql
stable
security definer
set search_path = auth, public
as $$
  select id
  from auth.users
  where lower(email) = lower(btrim(p_email))
    and deleted_at is null
  order by created_at asc
  limit 1;
$$;

revoke all on function public.find_user_id_by_email(text) from public, anon, authenticated;
grant execute on function public.find_user_id_by_email(text) to service_role;

notify pgrst, 'reload schema';
