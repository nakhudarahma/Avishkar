-- Preserve existing reports while making citizen-submitted categories and
-- report context queryable as structured fields.
alter table public.cases
  add column if not exists report_categories text[] not null default array['OTHER']::text[],
  add column if not exists report_details jsonb not null default '{}'::jsonb;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'cases_report_categories_allowed_check') then
    alter table public.cases add constraint cases_report_categories_allowed_check
      check (
        cardinality(report_categories) between 1 and 8
        and report_categories <@ array[
          'LOST', 'UNATTENDED', 'EXPLOITATION', 'MEDICAL',
          'LABOUR', 'UNSAFE', 'MISSING', 'OTHER'
        ]::text[]
      );
  end if;
  if not exists (select 1 from pg_constraint where conname = 'cases_report_details_object_check') then
    alter table public.cases add constraint cases_report_details_object_check
      check (jsonb_typeof(report_details) = 'object');
  end if;
end $$;

create index if not exists cases_report_categories_gin_idx
  on public.cases using gin (report_categories);
