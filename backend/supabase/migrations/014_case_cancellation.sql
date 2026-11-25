-- Cancellation is a terminal, auditable state. Existing rows and evidence are
-- retained; this only extends the status enum.
alter type public.case_status add value if not exists 'CANCELLED';
