-- Down migration for 023_emergency_contacts_hardening.sql

BEGIN;

DROP POLICY IF EXISTS emergency_contacts_admin_write ON public.emergency_contacts;
DROP POLICY IF EXISTS emergency_contacts_select ON public.emergency_contacts;
CREATE POLICY emergency_contacts_select
  ON public.emergency_contacts
  FOR SELECT
  TO public
  USING (is_active = true);

DELETE FROM public.emergency_contacts WHERE scope = 'NATIONAL' AND phone_number IN ('112', '1098', '100');

DROP INDEX IF EXISTS idx_emergency_contacts_lookup;
DROP INDEX IF EXISTS idx_emergency_contacts_unique_scope_num;

ALTER TABLE public.emergency_contacts
  DROP CONSTRAINT IF EXISTS emergency_contacts_scope_geo_check;

ALTER TABLE public.emergency_contacts
  DROP COLUMN IF EXISTS updated_at,
  DROP COLUMN IF EXISTS verified_by,
  DROP COLUMN IF EXISTS expires_at,
  DROP COLUMN IF EXISTS verified_at,
  DROP COLUMN IF EXISTS verification_status,
  DROP COLUMN IF EXISTS source_url,
  DROP COLUMN IF EXISTS priority,
  DROP COLUMN IF EXISTS description,
  DROP COLUMN IF EXISTS service_category,
  DROP COLUMN IF EXISTS scope;

COMMIT;
