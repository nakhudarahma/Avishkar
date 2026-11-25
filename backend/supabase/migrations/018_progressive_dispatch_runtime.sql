-- Migration 018: Progressive Dispatch Runtime Worker Leasing, Outbox Claiming & Escalation Uniqueness
-- Safe, additive, reversible companion to Migration 016.

-- 1. Durable worker leasing & error-backoff columns on public.dispatch_requests
do $$
begin
  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'dispatch_requests' and column_name = 'lease_owner'
  ) then
    alter table public.dispatch_requests add column lease_owner text;
  end if;

  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'dispatch_requests' and column_name = 'lease_expires_at'
  ) then
    alter table public.dispatch_requests add column lease_expires_at timestamptz;
  end if;

  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'dispatch_requests' and column_name = 'processing_attempts'
  ) then
    alter table public.dispatch_requests add column processing_attempts integer not null default 0;
  end if;

  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'dispatch_requests' and column_name = 'last_error'
  ) then
    alter table public.dispatch_requests add column last_error text;
  end if;
end $$;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'dispatch_requests_processing_attempts_check'
  ) then
    alter table public.dispatch_requests
      add constraint dispatch_requests_processing_attempts_check check (processing_attempts >= 0);
  end if;
end $$;

-- Partial index optimized for claiming due active dispatches with expired or absent leases
create index if not exists dispatch_requests_due_claim_idx
  on public.dispatch_requests (next_expansion_at asc nulls first, lease_expires_at asc nulls first)
  where status in ('PENDING', 'SEARCHING', 'EXPANDING');

-- 2. Partial unique indexes preventing duplicate active or dispatch-linked L2 escalations
create unique index if not exists case_escalations_one_active_per_case_idx
  on public.case_escalations (case_id)
  where status in ('OPEN', 'IN_PROGRESS');

create unique index if not exists case_escalations_unique_dispatch_idx
  on public.case_escalations (dispatch_request_id)
  where dispatch_request_id is not null;

-- 3. Multi-instance safe worker lease-claiming RPC using FOR UPDATE SKIP LOCKED
create or replace function public.claim_due_dispatch_requests(
  p_worker_id text,
  p_lease_seconds integer default 30,
  p_limit integer default 10
)
returns setof public.dispatch_requests
language plpgsql
security definer
set search_path = public
as $$
declare
  v_now timestamptz := now();
  v_lease_secs integer := greatest(5, least(coalesce(p_lease_seconds, 30), 300));
  v_limit integer := greatest(1, least(coalesce(p_limit, 10), 100));
begin
  if p_worker_id is null or btrim(p_worker_id) = '' then
    raise exception 'p_worker_id must be a non-empty string' using errcode = '22023';
  end if;

  return query
  with due as (
    select dr.id
    from public.dispatch_requests dr
    join public.cases c on c.id = dr.case_id
    where dr.status in ('PENDING', 'SEARCHING', 'EXPANDING')
      and (dr.next_expansion_at is null or dr.next_expansion_at <= v_now)
      and (dr.lease_expires_at is null or dr.lease_expires_at <= v_now)
    order by
      case c.emergency_level
        when 'IMMEDIATE' then 0
        when 'URGENT' then 1
        else 2
      end asc,
      dr.next_expansion_at asc nulls first,
      dr.created_at asc
    for update of dr skip locked
    limit v_limit
  )
  update public.dispatch_requests dr
  set
    lease_owner = btrim(p_worker_id),
    lease_expires_at = v_now + make_interval(secs => v_lease_secs),
    processing_attempts = dr.processing_attempts + 1,
    updated_at = v_now
  from due
  where dr.id = due.id
  returning dr.*;
end;
$$;

-- 4. Multi-instance safe outbox claiming RPC using FOR UPDATE SKIP LOCKED
create or replace function public.claim_due_outbox_events(
  p_limit integer default 20,
  p_event_type text default null
)
returns setof public.outbox_events
language plpgsql
security definer
set search_path = public
as $$
declare
  v_now timestamptz := now();
  v_limit integer := greatest(1, least(coalesce(p_limit, 20), 100));
begin
  return query
  with due as (
    select oe.id
    from public.outbox_events oe
    where oe.status = 'PENDING'
      and coalesce(oe.next_attempt_at, oe.available_at) <= v_now
      and (p_event_type is null or oe.event_type = p_event_type)
    order by coalesce(oe.next_attempt_at, oe.available_at) asc, oe.created_at asc
    for update of oe skip locked
    limit v_limit
  )
  update public.outbox_events oe
  set
    status = 'PROCESSING',
    attempts = oe.attempts + 1
  from due
  where oe.id = due.id
  returning oe.*;
end;
$$;

revoke all on function public.claim_due_dispatch_requests(text, integer, integer) from public, anon, authenticated;
grant execute on function public.claim_due_dispatch_requests(text, integer, integer) to service_role;

revoke all on function public.claim_due_outbox_events(integer, text) from public, anon, authenticated;
grant execute on function public.claim_due_outbox_events(integer, text) to service_role;

-- 5. Clock-skew-safe PostgreSQL helper to mark a dispatch due immediately when all active offers are declined
create or replace function public.nudge_dispatch_due(
  p_dispatch_id uuid
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_updated uuid;
begin
  update public.dispatch_requests dr
  set
    next_expansion_at = now(),
    updated_at = now()
  where dr.id = p_dispatch_id
    and dr.status in ('PENDING', 'SEARCHING', 'EXPANDING')
    and dr.assigned_responder_id is null
    and not exists (
      select 1 from public.dispatch_offers dof
      where dof.dispatch_id = dr.id
        and dof.status = 'OFFERED'
        and dof.expires_at > now()
    )
  returning dr.id into v_updated;

  return v_updated is not null;
end;
$$;

revoke all on function public.nudge_dispatch_due(uuid) from public, anon, authenticated;
grant execute on function public.nudge_dispatch_due(uuid) to service_role;
