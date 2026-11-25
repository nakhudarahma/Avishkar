-- Migration 023: Extend emergency_contacts for official national/regional verification metadata,
-- harden RLS against unverified/expired exposure or self-publishing, and seed official
-- verified Indian national emergency helplines (112, 1098, and legacy 100 compatibility).

BEGIN;

ALTER TABLE public.emergency_contacts
  ALTER COLUMN state DROP NOT NULL,
  ALTER COLUMN district DROP NOT NULL;

ALTER TABLE public.emergency_contacts
  ADD COLUMN IF NOT EXISTS scope text NOT NULL DEFAULT 'DISTRICT'
    CHECK (scope IN ('NATIONAL', 'STATE', 'DISTRICT')),
  ADD COLUMN IF NOT EXISTS service_category text NOT NULL DEFAULT 'GENERAL_EMERGENCY',
  ADD COLUMN IF NOT EXISTS description text,
  ADD COLUMN IF NOT EXISTS priority integer NOT NULL DEFAULT 50
    CHECK (priority >= 1 AND priority <= 1000),
  ADD COLUMN IF NOT EXISTS source_url text,
  ADD COLUMN IF NOT EXISTS verification_status text NOT NULL DEFAULT 'UNVERIFIED'
    CHECK (verification_status IN ('VERIFIED', 'UNVERIFIED', 'EXPIRED')),
  ADD COLUMN IF NOT EXISTS verified_at timestamptz,
  ADD COLUMN IF NOT EXISTS expires_at timestamptz,
  ADD COLUMN IF NOT EXISTS verified_by uuid REFERENCES auth.users(id),
  ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();

ALTER TABLE public.emergency_contacts
  DROP CONSTRAINT IF EXISTS emergency_contacts_scope_geo_check;

ALTER TABLE public.emergency_contacts
  ADD CONSTRAINT emergency_contacts_scope_geo_check CHECK (
    (scope = 'NATIONAL')
    OR (scope = 'STATE' AND state IS NOT NULL AND length(btrim(state)) > 0)
    OR (
      scope = 'DISTRICT'
      AND state IS NOT NULL
      AND length(btrim(state)) > 0
      AND district IS NOT NULL
      AND length(btrim(district)) > 0
    )
  );

CREATE UNIQUE INDEX IF NOT EXISTS idx_emergency_contacts_unique_scope_num
  ON public.emergency_contacts (
    scope,
    COALESCE(lower(btrim(state)), ''),
    COALESCE(lower(btrim(district)), ''),
    btrim(phone_number)
  );

CREATE INDEX IF NOT EXISTS idx_emergency_contacts_lookup
  ON public.emergency_contacts (is_active, verification_status, scope, lower(state), lower(district));

-- Tighten RLS: public may read ONLY active, verified, non-expired official contacts;
-- authorized admins maintain official emergency contact rows.
ALTER TABLE public.emergency_contacts ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS emergency_contacts_select ON public.emergency_contacts;
CREATE POLICY emergency_contacts_select
  ON public.emergency_contacts
  FOR SELECT
  TO public
  USING (
    (
      is_active = true
      AND verification_status = 'VERIFIED'
      AND (expires_at IS NULL OR expires_at > now())
    )
    OR public.is_admin()
  );

DROP POLICY IF EXISTS emergency_contacts_admin_write ON public.emergency_contacts;
CREATE POLICY emergency_contacts_admin_write
  ON public.emergency_contacts
  FOR ALL
  TO authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

-- Idempotently seed ONLY verified official Indian national emergency helplines.
-- Do NOT fabricate regional numbers or mix NGO service numbers into official helplines.
INSERT INTO public.emergency_contacts (
  state,
  district,
  scope,
  contact_name,
  agency_type,
  service_category,
  phone_number,
  description,
  priority,
  source_url,
  verification_status,
  verified_at,
  is_active
)
VALUES
  (
    NULL,
    NULL,
    'NATIONAL',
    'Emergency Response Support System (ERSS-112)',
    'UNIFIED_EMERGENCY',
    'UNIFIED_EMERGENCY',
    '112',
    'India primary unified emergency response helpline coordinating police, medical, fire, and rescue services.',
    1,
    'https://www.mha.gov.in/emergency-response-support-system-erss',
    'VERIFIED',
    now(),
    true
  ),
  (
    NULL,
    NULL,
    'NATIONAL',
    'Child Helpline 1098 (Mission Vatsalya)',
    'CHILD_HELPLINE',
    'CHILD_HELPLINE',
    '1098',
    '24x7 national child protection helpline under Mission Vatsalya, integrated with ERSS-112.',
    2,
    'https://www.wcd.gov.in/child/child-helpline',
    'VERIFIED',
    now(),
    true
  ),
  (
    NULL,
    NULL,
    'NATIONAL',
    'Police Helpline (Legacy Compatibility)',
    'POLICE',
    'POLICE',
    '100',
    'Legacy police helpline retained for compatibility. Prefer ERSS-112 as India primary unified emergency number.',
    10,
    'https://www.india.gov.in/directory/helpline',
    'VERIFIED',
    now(),
    true
  )
ON CONFLICT (
  scope,
  COALESCE(lower(btrim(state)), ''),
  COALESCE(lower(btrim(district)), ''),
  btrim(phone_number)
)
DO UPDATE SET
  contact_name = EXCLUDED.contact_name,
  agency_type = EXCLUDED.agency_type,
  service_category = EXCLUDED.service_category,
  description = EXCLUDED.description,
  priority = EXCLUDED.priority,
  source_url = EXCLUDED.source_url,
  verification_status = 'VERIFIED',
  verified_at = COALESCE(public.emergency_contacts.verified_at, EXCLUDED.verified_at),
  expires_at = NULL,
  is_active = true,
  updated_at = now();

COMMIT;
