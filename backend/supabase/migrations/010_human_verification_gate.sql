-- Enforce the human-verification prerequisite at the database boundary.
-- Source only: review and apply through the normal approved migration process.

create or replace function public.enforce_case_human_verification_gate()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  latest_verification_status text;
  valid_transition boolean := false;
begin
  if new.status = old.status then
    return new;
  end if;

  if new.status = 'VERIFIED' then
    valid_transition := old.status in ('ACCEPTED', 'VERIFICATION', 'NEEDS_SUPPORT');
  elsif new.status = 'ORG_PENDING' then
    valid_transition := old.status in ('VERIFIED', 'ORG_PENDING');
  elsif new.status = 'INTERVENTION' then
    valid_transition := old.status in ('VERIFIED', 'ORG_PENDING', 'INTERVENTION', 'FOLLOW_UP');
  elsif new.status = 'FOLLOW_UP' then
    valid_transition := old.status in ('INTERVENTION', 'FOLLOW_UP');
  elsif new.status = 'CLOSED' then
    valid_transition := old.status in ('VERIFIED', 'ORG_PENDING', 'INTERVENTION', 'FOLLOW_UP');
  end if;

  if new.status in ('VERIFIED', 'ORG_PENDING', 'INTERVENTION', 'FOLLOW_UP', 'CLOSED') then
    if not valid_transition then
      raise exception 'Invalid case status transition: % -> %', old.status, new.status
        using errcode = '23514';
    end if;

    select v.status into latest_verification_status
    from public.case_verifications v
    where v.case_id = new.id
    order by v.created_at desc, v.id desc
    limit 1;

    if latest_verification_status is distinct from 'VERIFIED' then
      raise exception 'A current human verification is required before this case status'
        using errcode = '23514';
    end if;
  end if;

  return new;
end;
$$;

drop trigger if exists cases_human_verification_gate on public.cases;
create trigger cases_human_verification_gate
before update of status on public.cases
for each row
execute function public.enforce_case_human_verification_gate();
