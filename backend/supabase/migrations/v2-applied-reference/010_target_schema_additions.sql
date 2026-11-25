-- ============================================================
-- Migration 010: NIRIKSHAN Target Architecture Additions
-- Non-destructive additive migration.
-- Generated for Phase 6 review - DO NOT APPLY WITHOUT EXPLICIT APPROVAL.
--
-- Adds:
--  1. cases.deleted_at (soft deletion support)
--  2. role_permissions (permission matrix)
--  3. organization_services (org multi-capability)
--  4. case_notes (append-only internal case timeline notes)
--  5. routing_runs & routing_candidates (routing explainability)
--  6. emergency_events (emergency dispatch event timeline)
--  7. emergency_contacts (district-level CWC/police contacts)
--  8. notification_deliveries (per-channel delivery ledger)
--  9. access_logs (audit & evidence access forensics)
-- 10. idempotency_keys (mutation idempotency protection)
-- 11. outbox_events & dead_letters (reliable event backbone)
-- 12. analytics & intelligence foundations
-- ============================================================

-- 1. Soft-deletion support on cases
do $$
begin
  if not exists (
    select 1 from information_schema.columns
    where table_name = 'cases' and column_name = 'deleted_at'
  ) then
    alter table public.cases add column deleted_at timestamptz;
  end if;
end $$;

-- 2. Role Permissions table
create table if not exists public.role_permissions (
  role public.app_role not null,
  permission text not null,
  created_at timestamptz not null default now(),
  primary key (role, permission)
);
alter table public.role_permissions enable row level security;
create policy role_permissions_read on public.role_permissions
  for select using (true);

-- 3. Organization Services table
create table if not exists public.organization_services (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  service_type public.assistance_type not null,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, service_type)
);
create index if not exists org_services_type_idx on public.organization_services(service_type, is_active);
alter table public.organization_services enable row level security;
create policy org_services_select on public.organization_services
  for select using (true);
create policy org_services_manage on public.organization_services
  for all using (
    exists(
      select 1 from public.organization_members om
      where om.organization_id = organization_services.organization_id
        and om.user_id = auth.uid()
        and om.approved = true
    ) or public.is_admin()
  );

-- 4. Case Notes table
create table if not exists public.case_notes (
  id uuid primary key default gen_random_uuid(),
  case_id uuid not null references public.cases(id) on delete cascade,
  created_by uuid not null references auth.users(id),
  note text not null check(char_length(note) between 1 and 4000),
  is_internal boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists case_notes_case_idx on public.case_notes(case_id, created_at);
create index if not exists case_notes_created_by_idx on public.case_notes(created_by);
alter table public.case_notes enable row level security;
create policy case_notes_select on public.case_notes
  for select using (
    exists(select 1 from public.cases c where c.id = case_id and c.reported_by = auth.uid() and not is_internal)
    or exists(select 1 from public.case_assignments a where a.case_id = case_notes.case_id and a.responder_id = auth.uid())
    or exists(select 1 from public.case_escalations e where e.case_id = case_notes.case_id and e.handled_by = auth.uid())
    or public.is_admin()
  );
create policy case_notes_insert on public.case_notes
  for insert with check (
    created_by = auth.uid()
    and (
      exists(select 1 from public.cases c where c.id = case_id and c.reported_by = auth.uid())
      or exists(select 1 from public.case_assignments a where a.case_id = case_notes.case_id and a.responder_id = auth.uid())
      or exists(select 1 from public.case_escalations e where e.case_id = case_notes.case_id and e.handled_by = auth.uid())
      or public.is_admin()
    )
  );

-- 5. Routing Runs & Candidates (Explainable routing audit trail)
create table if not exists public.routing_runs (
  id uuid primary key default gen_random_uuid(),
  case_id uuid not null references public.cases(id) on delete cascade,
  attempt integer not null default 1,
  status text not null default 'PENDING' check(status in ('PENDING','COMPLETED','FAILED')),
  triggered_by text,
  strategy text not null default 'DISTANCE_CAPABILITY',
  selected_organization_id uuid references public.organizations(id),
  failure_reason text,
  created_at timestamptz not null default now(),
  completed_at timestamptz,
  unique (case_id, attempt)
);
create index if not exists routing_runs_status_idx on public.routing_runs(status, created_at);
alter table public.routing_runs enable row level security;
create policy routing_runs_admin_only on public.routing_runs
  for select using (public.is_admin());

create table if not exists public.routing_candidates (
  id uuid primary key default gen_random_uuid(),
  run_id uuid not null references public.routing_runs(id) on delete cascade,
  organization_id uuid not null references public.organizations(id) on delete cascade,
  rank integer not null,
  score numeric(8,2) not null,
  eligibility_passed boolean not null default true,
  rejection_reasons jsonb not null default '[]'::jsonb,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  unique (run_id, organization_id)
);
create index if not exists routing_candidates_rank_idx on public.routing_candidates(run_id, rank);
alter table public.routing_candidates enable row level security;
create policy routing_candidates_admin_only on public.routing_candidates
  for select using (public.is_admin());

-- 6. Emergency Events table
create table if not exists public.emergency_events (
  id uuid primary key default gen_random_uuid(),
  case_id uuid not null references public.cases(id) on delete cascade,
  triggered_by uuid not null references auth.users(id),
  kind text not null,
  old_level text,
  new_level text not null,
  reason text not null,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index if not exists emergency_events_case_idx on public.emergency_events(case_id, created_at);
create index if not exists emergency_events_kind_idx on public.emergency_events(kind);
alter table public.emergency_events enable row level security;
create policy emergency_events_involved on public.emergency_events
  for select using (
    exists(select 1 from public.cases c where c.id = case_id and c.reported_by = auth.uid())
    or exists(select 1 from public.case_assignments a where a.case_id = emergency_events.case_id and a.responder_id = auth.uid())
    or exists(select 1 from public.case_escalations e where e.case_id = emergency_events.case_id and e.handled_by = auth.uid())
    or public.is_admin()
  );
create policy emergency_events_insert on public.emergency_events
  for insert with check (
    triggered_by = auth.uid()
    and (
      exists(select 1 from public.cases c where c.id = case_id and c.reported_by = auth.uid())
      or exists(select 1 from public.case_assignments a where a.case_id = emergency_events.case_id and a.responder_id = auth.uid())
      or public.is_admin()
    )
  );

-- 7. Emergency Contacts table (Static district directory)
create table if not exists public.emergency_contacts (
  id uuid primary key default gen_random_uuid(),
  state text not null,
  district text not null,
  contact_name text not null,
  agency_type text not null,
  phone_number text not null,
  alternate_phone text,
  email text,
  is_active boolean not null default true,
  created_at timestamptz not null default now()
);
create index if not exists emergency_contacts_geo_idx on public.emergency_contacts(state, district, agency_type);
alter table public.emergency_contacts enable row level security;
create policy emergency_contacts_select on public.emergency_contacts
  for select using (is_active = true);

-- 8. Notification Deliveries ledger
create table if not exists public.notification_deliveries (
  id uuid primary key default gen_random_uuid(),
  notification_id uuid not null references public.notifications(id) on delete cascade,
  channel text not null,
  status text not null default 'PENDING' check(status in ('PENDING','SENT','FAILED')),
  attempts integer not null default 0,
  error_message text,
  delivered_at timestamptz,
  created_at timestamptz not null default now(),
  unique (notification_id, channel)
);
create index if not exists notification_deliveries_status_idx on public.notification_deliveries(status);
alter table public.notification_deliveries enable row level security;
create policy notification_deliveries_self on public.notification_deliveries
  for select using (
    exists(select 1 from public.notifications n where n.id = notification_id and n.user_id = auth.uid())
    or public.is_admin()
  );

-- 9. Access Logs table (forensics for downloads and sensitive views)
create table if not exists public.access_logs (
  id uuid primary key default gen_random_uuid(),
  actor_id uuid references auth.users(id),
  action text not null,
  resource_type text not null,
  resource_id text,
  ip_address text,
  user_agent text,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index if not exists access_logs_actor_idx on public.access_logs(actor_id, created_at desc);
create index if not exists access_logs_resource_idx on public.access_logs(resource_type, resource_id);
alter table public.access_logs enable row level security;
create policy access_logs_admin_only on public.access_logs
  for select using (public.is_admin());

-- 10. Idempotency Keys table
create table if not exists public.idempotency_keys (
  id uuid primary key default gen_random_uuid(),
  key text not null,
  scope text not null,
  status_code integer,
  response_body jsonb,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  unique (scope, key)
);
create index if not exists idempotency_keys_expires_idx on public.idempotency_keys(expires_at);
alter table public.idempotency_keys enable row level security;
-- System service usage only; no public client access

-- 11. Outbox Events & Dead Letters table
create table if not exists public.outbox_events (
  id uuid primary key default gen_random_uuid(),
  event_id uuid unique not null default gen_random_uuid(),
  event_type text not null,
  payload jsonb not null,
  status text not null default 'PENDING' check(status in ('PENDING','PROCESSING','COMPLETED','FAILED')),
  attempts integer not null default 0 check(attempts >= 0),
  available_at timestamptz not null default now(),
  next_attempt_at timestamptz,
  dedupe_key text unique,
  created_at timestamptz not null default now(),
  processed_at timestamptz
);
create index if not exists outbox_events_poll_idx on public.outbox_events(status, available_at);
alter table public.outbox_events enable row level security;

create table if not exists public.dead_letters (
  id uuid primary key default gen_random_uuid(),
  event_id uuid not null,
  reason text not null,
  last_error text,
  payload jsonb not null,
  failed_at timestamptz not null default now()
);
create index if not exists dead_letters_event_idx on public.dead_letters(event_id);
alter table public.dead_letters enable row level security;

-- 12. Analytics & Intelligence foundations
create table if not exists public.analytics_snapshots (
  id uuid primary key default gen_random_uuid(),
  snapshot_type text not null,
  period text not null,
  data jsonb not null,
  generated_at timestamptz not null default now()
);
create index if not exists analytics_snapshots_type_period_idx on public.analytics_snapshots(snapshot_type, period);
alter table public.analytics_snapshots enable row level security;
create policy analytics_snapshots_read on public.analytics_snapshots
  for select using (auth.role() = 'authenticated');

create table if not exists public.baseline_metrics (
  id uuid primary key default gen_random_uuid(),
  region text not null,
  period text not null,
  metric_type text not null,
  baseline_value numeric(12,4) not null,
  metadata jsonb not null default '{}'::jsonb,
  recorded_at timestamptz not null default now(),
  unique (region, period, metric_type)
);
alter table public.baseline_metrics enable row level security;
create policy baseline_metrics_read on public.baseline_metrics
  for select using (auth.role() = 'authenticated');

create table if not exists public.corroboration_records (
  id uuid primary key default gen_random_uuid(),
  cell_id text not null,
  time_window text not null,
  case_a_id uuid not null references public.cases(id) on delete cascade,
  case_b_id uuid not null references public.cases(id) on delete cascade,
  confidence_score numeric(5,2) not null,
  created_at timestamptz not null default now()
);
create index if not exists corroboration_cell_window_idx on public.corroboration_records(cell_id, time_window);
alter table public.corroboration_records enable row level security;
create policy corroboration_read on public.corroboration_records
  for select using (public.is_admin());

create table if not exists public.observation_coverage (
  id uuid primary key default gen_random_uuid(),
  cell_id text unique not null,
  coverage_score numeric(5,2) not null,
  incident_count integer not null default 0,
  last_observed_at timestamptz
);
alter table public.observation_coverage enable row level security;
create policy observation_coverage_read on public.observation_coverage
  for select using (auth.role() = 'authenticated');

