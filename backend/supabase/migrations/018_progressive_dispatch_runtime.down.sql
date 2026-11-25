-- Rollback Migration 018: Progressive Dispatch Runtime Worker Leasing & Escalation Indexes

revoke all on function public.nudge_dispatch_due(uuid) from service_role;
drop function if exists public.nudge_dispatch_due(uuid);

revoke all on function public.claim_due_outbox_events(integer, text) from service_role;
drop function if exists public.claim_due_outbox_events(integer, text);

revoke all on function public.claim_due_dispatch_requests(text, integer, integer) from service_role;
drop function if exists public.claim_due_dispatch_requests(text, integer, integer);

drop index if exists public.case_escalations_unique_dispatch_idx;
drop index if exists public.case_escalations_one_active_per_case_idx;
drop index if exists public.dispatch_requests_due_claim_idx;

alter table if exists public.dispatch_requests
  drop constraint if exists dispatch_requests_processing_attempts_check,
  drop column if exists last_error,
  drop column if exists processing_attempts,
  drop column if exists lease_expires_at,
  drop column if exists lease_owner;
