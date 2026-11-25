-- Add explicit, human-reviewed case closure requests. This is additive and
-- preserves all existing case and RLS policy data.

create table if not exists public.case_closure_requests (
  id uuid primary key default gen_random_uuid(),
  case_id uuid not null references public.cases(id) on delete cascade,
  assignment_id uuid not null references public.case_assignments(id) on delete restrict,
  organization_id uuid not null references public.organizations(id) on delete restrict,
  requested_by uuid not null references auth.users(id),
  request_note text not null check (char_length(trim(request_note)) between 5 and 2000),
  status text not null default 'OPEN' check (status in ('OPEN', 'APPROVED', 'REJECTED')),
  reviewed_by uuid references auth.users(id),
  reviewed_at timestamptz,
  review_note text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check ((status = 'OPEN' and reviewed_by is null and reviewed_at is null)
      or (status <> 'OPEN' and reviewed_by is not null and reviewed_at is not null))
);

create unique index if not exists case_closure_requests_one_open_per_assignment_idx
  on public.case_closure_requests (assignment_id) where status = 'OPEN';
create index if not exists case_closure_requests_case_status_idx
  on public.case_closure_requests (case_id, status, created_at desc);

alter table public.case_closure_requests enable row level security;
revoke all on public.case_closure_requests from public, anon, authenticated;
grant all on public.case_closure_requests to service_role;

create or replace function public.review_case_closure_request(
  p_request_id uuid,
  p_reviewer_id uuid,
  p_decision text,
  p_review_note text
)
returns table (case_id uuid, request_status text, case_status public.case_status, reviewed_at timestamptz)
language plpgsql
security definer
set search_path = public
as $$
declare
  r public.case_closure_requests%rowtype;
  c public.cases%rowtype;
  latest_verification_status text;
  now_at timestamptz := now();
begin
  if p_decision not in ('APPROVED', 'REJECTED') then
    raise exception 'Decision must be APPROVED or REJECTED' using errcode = '22023';
  end if;
  if char_length(trim(coalesce(p_review_note, ''))) < 5 then
    raise exception 'A review note of at least five characters is required' using errcode = '22023';
  end if;
  if not exists (
    select 1 from public.user_roles ur
    where ur.user_id = p_reviewer_id and ur.role in ('admin', 'pcrn_l3')
      and ur.is_active and ur.approval_status = 'APPROVED'
  ) then
    raise exception 'An approved Level 3 reviewer or administrator is required' using errcode = '42501';
  end if;

  select * into r from public.case_closure_requests
  where id = p_request_id for update;
  if not found then raise exception 'Closure request not found' using errcode = 'P0002'; end if;
  if r.status <> 'OPEN' then raise exception 'Closure request has already been reviewed' using errcode = '40001'; end if;

  select * into c from public.cases where id = r.case_id for update;
  if not found then raise exception 'Case not found' using errcode = 'P0002'; end if;
  if c.status not in ('INTERVENTION', 'FOLLOW_UP') then
    raise exception 'Case is not awaiting closure' using errcode = '40001';
  end if;

  select v.status into latest_verification_status
  from public.case_verifications v where v.case_id = r.case_id
  order by v.created_at desc, v.id desc limit 1;
  if latest_verification_status is distinct from 'VERIFIED' then
    raise exception 'A current human verification is required' using errcode = '23514';
  end if;

  if p_decision = 'APPROVED' and exists (
    select 1 from public.case_followups f
    where f.case_id = r.case_id and f.outcome is null
  ) then
    raise exception 'All scheduled follow-ups need an outcome before closure' using errcode = '23514';
  end if;

  update public.case_closure_requests set status = p_decision,
    reviewed_by = p_reviewer_id, reviewed_at = now_at,
    review_note = trim(p_review_note), updated_at = now_at
  where id = r.id;

  if p_decision = 'APPROVED' then
    update public.cases set status = 'CLOSED' where id = r.case_id;
    insert into public.case_status_history(case_id, status, changed_by, note)
    values (r.case_id, 'CLOSED', p_reviewer_id, 'Closure request approved: ' || trim(p_review_note));
  else
    insert into public.case_status_history(case_id, status, changed_by, note)
    values (r.case_id, c.status, p_reviewer_id, 'Closure request rejected: ' || trim(p_review_note));
  end if;

  insert into public.audit_logs(actor_id, action, entity_type, entity_id, metadata)
  values (p_reviewer_id, 'CASE_CLOSURE_REQUEST_' || p_decision, 'case', r.case_id,
    jsonb_build_object('request_id', r.id, 'assignment_id', r.assignment_id));

  return query select r.case_id, p_decision,
    case when p_decision = 'APPROVED' then 'CLOSED'::public.case_status else c.status end,
    now_at;
end;
$$;

revoke all on function public.review_case_closure_request(uuid, uuid, text, text) from public, anon, authenticated;
grant execute on function public.review_case_closure_request(uuid, uuid, text, text) to service_role;
