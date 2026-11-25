-- Migration 024: Gmail / email OTP challenge table, atomic verification/resend RPCs,
-- safe Google identity lookup without email-only account takeover, and zero client RLS exposure.

BEGIN;

CREATE TABLE IF NOT EXISTS public.email_otp_challenges (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid REFERENCES auth.users(id) ON DELETE CASCADE,
  google_subject text,
  email_normalized text NOT NULL,
  full_name text,
  avatar_url text,
  otp_hash text NOT NULL,
  challenge_token_hash text NOT NULL UNIQUE,
  operation text NOT NULL CHECK (operation IN ('GOOGLE_AUTH', 'PASSWORD_LOGIN')),
  ip_hash text,
  expires_at timestamptz NOT NULL,
  attempt_count integer NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  max_attempts integer NOT NULL DEFAULT 5 CHECK (max_attempts >= 1),
  resend_count integer NOT NULL DEFAULT 0 CHECK (resend_count >= 0),
  max_resends integer NOT NULL DEFAULT 3 CHECK (max_resends >= 0),
  resend_after timestamptz NOT NULL,
  consumed_at timestamptz,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_email_otp_challenges_email_recent
  ON public.email_otp_challenges (email_normalized, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_email_otp_challenges_ip_recent
  ON public.email_otp_challenges (ip_hash, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_email_otp_challenges_active_subject
  ON public.email_otp_challenges (google_subject, email_normalized)
  WHERE consumed_at IS NULL AND revoked_at IS NULL;

-- Lock down table completely from client/PostgREST/Realtime roles; service_role only.
ALTER TABLE public.email_otp_challenges ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.email_otp_challenges FROM PUBLIC, anon, authenticated;

-- Lookup existing user by verified Google subject first, then safely check email conflicts.
-- Never automatically merge a Google login into an existing password account without Google binding.
CREATE OR REPLACE FUNCTION public.lookup_google_identity_account(
  p_email text,
  p_google_sub text
)
RETURNS TABLE (
  match_type text,
  matched_user_id uuid,
  matched_email text,
  email_confirmed boolean,
  existing_google_sub text
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
DECLARE
  v_email text := lower(btrim(p_email));
  v_sub text := btrim(p_google_sub);
  v_user_id uuid;
  v_user_email text;
  v_confirmed boolean;
  v_existing_sub text;
  v_has_password boolean;
BEGIN
  -- 1. Exact Google subject match via auth.identities or user_metadata
  SELECT
    u.id,
    lower(u.email),
    (u.email_confirmed_at IS NOT NULL),
    COALESCE(
      (
        SELECT i.provider_id
        FROM auth.identities i
        WHERE i.user_id = u.id AND i.provider = 'google'
        ORDER BY i.created_at ASC
        LIMIT 1
      ),
      NULLIF(u.raw_user_meta_data->>'google_sub', '')
    )
  INTO v_user_id, v_user_email, v_confirmed, v_existing_sub
  FROM auth.users u
  WHERE (
    EXISTS (
      SELECT 1
      FROM auth.identities i
      WHERE i.user_id = u.id
        AND i.provider = 'google'
        AND (i.provider_id = v_sub OR i.identity_data->>'sub' = v_sub)
    )
    OR u.raw_user_meta_data->>'google_sub' = v_sub
  )
  ORDER BY u.created_at ASC
  LIMIT 1;

  IF v_user_id IS NOT NULL THEN
    RETURN QUERY SELECT 'GOOGLE_SUB'::text, v_user_id, v_user_email, v_confirmed, v_existing_sub;
    RETURN;
  END IF;

  -- 2. Email lookup to guard against conflicting Google subject or unlinked password account
  SELECT
    u.id,
    lower(u.email),
    (u.email_confirmed_at IS NOT NULL),
    COALESCE(
      (
        SELECT i.provider_id
        FROM auth.identities i
        WHERE i.user_id = u.id AND i.provider = 'google'
        ORDER BY i.created_at ASC
        LIMIT 1
      ),
      NULLIF(u.raw_user_meta_data->>'google_sub', '')
    ),
    (u.encrypted_password IS NOT NULL AND length(u.encrypted_password) > 0)
  INTO v_user_id, v_user_email, v_confirmed, v_existing_sub, v_has_password
  FROM auth.users u
  WHERE lower(u.email) = v_email
  ORDER BY u.created_at ASC
  LIMIT 1;

  IF v_user_id IS NULL THEN
    RETURN QUERY SELECT 'NONE'::text, NULL::uuid, NULL::text, false, NULL::text;
    RETURN;
  END IF;

  IF v_existing_sub IS NOT NULL AND v_existing_sub <> '' AND v_existing_sub <> v_sub THEN
    RETURN QUERY SELECT 'CONFLICT_OTHER_GOOGLE_SUB'::text, v_user_id, v_user_email, v_confirmed, v_existing_sub;
    RETURN;
  END IF;

  IF NOT v_confirmed THEN
    RETURN QUERY SELECT 'CONFLICT_UNCONFIRMED_EMAIL'::text, v_user_id, v_user_email, v_confirmed, v_existing_sub;
    RETURN;
  END IF;

  IF v_has_password THEN
    RETURN QUERY SELECT 'CONFLICT_PASSWORD_ACCOUNT'::text, v_user_id, v_user_email, v_confirmed, v_existing_sub;
    RETURN;
  END IF;

  RETURN QUERY SELECT 'EMAIL_LINKABLE'::text, v_user_id, v_user_email, v_confirmed, v_existing_sub;
END;
$$;

-- Atomic single-use OTP verification with row-level locking against concurrent replay races.
CREATE OR REPLACE FUNCTION public.verify_email_otp_challenge_atomic(
  p_challenge_token_hash text,
  p_otp_hash text,
  p_expected_operation text DEFAULT NULL
)
RETURNS TABLE (
  result_status text,
  challenge_id uuid,
  out_user_id uuid,
  out_google_subject text,
  out_email_normalized text,
  out_full_name text,
  out_avatar_url text,
  out_operation text,
  attempts_remaining integer
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_row public.email_otp_challenges%ROWTYPE;
  v_next_attempts integer;
  v_now timestamptz := now();
BEGIN
  SELECT c.*
  INTO v_row
  FROM public.email_otp_challenges c
  WHERE c.challenge_token_hash = p_challenge_token_hash
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN QUERY SELECT 'NOT_FOUND'::text, NULL::uuid, NULL::uuid, NULL::text, NULL::text, NULL::text, NULL::text, NULL::text, 0;
    RETURN;
  END IF;

  IF p_expected_operation IS NOT NULL AND v_row.operation <> p_expected_operation THEN
    RETURN QUERY SELECT 'INVALID_OPERATION'::text, v_row.id, NULL::uuid, NULL::text, NULL::text, NULL::text, NULL::text, v_row.operation, 0;
    RETURN;
  END IF;

  IF v_row.revoked_at IS NOT NULL THEN
    RETURN QUERY SELECT 'REVOKED'::text, v_row.id, NULL::uuid, NULL::text, NULL::text, NULL::text, NULL::text, v_row.operation, 0;
    RETURN;
  END IF;

  IF v_row.consumed_at IS NOT NULL THEN
    RETURN QUERY SELECT 'ALREADY_CONSUMED'::text, v_row.id, NULL::uuid, NULL::text, NULL::text, NULL::text, NULL::text, v_row.operation, 0;
    RETURN;
  END IF;

  IF v_row.expires_at <= v_now THEN
    RETURN QUERY SELECT 'EXPIRED'::text, v_row.id, NULL::uuid, NULL::text, NULL::text, NULL::text, NULL::text, v_row.operation, 0;
    RETURN;
  END IF;

  IF v_row.attempt_count >= v_row.max_attempts THEN
    UPDATE public.email_otp_challenges
    SET revoked_at = COALESCE(revoked_at, v_now), updated_at = v_now
    WHERE id = v_row.id;
    RETURN QUERY SELECT 'MAX_ATTEMPTS'::text, v_row.id, NULL::uuid, NULL::text, NULL::text, NULL::text, NULL::text, v_row.operation, 0;
    RETURN;
  END IF;

  IF v_row.otp_hash <> p_otp_hash THEN
    v_next_attempts := v_row.attempt_count + 1;
    UPDATE public.email_otp_challenges
    SET
      attempt_count = v_next_attempts,
      revoked_at = CASE WHEN v_next_attempts >= v_row.max_attempts THEN v_now ELSE revoked_at END,
      updated_at = v_now
    WHERE id = v_row.id;

    RETURN QUERY SELECT
      (CASE WHEN v_next_attempts >= v_row.max_attempts THEN 'MAX_ATTEMPTS' ELSE 'INVALID_CODE' END)::text,
      v_row.id,
      NULL::uuid,
      NULL::text,
      NULL::text,
      NULL::text,
      NULL::text,
      v_row.operation,
      GREATEST(0, v_row.max_attempts - v_next_attempts);
    RETURN;
  END IF;

  UPDATE public.email_otp_challenges
  SET consumed_at = v_now, updated_at = v_now
  WHERE id = v_row.id;

  RETURN QUERY SELECT
    'VERIFIED'::text,
    v_row.id,
    v_row.user_id,
    v_row.google_subject,
    v_row.email_normalized,
    v_row.full_name,
    v_row.avatar_url,
    v_row.operation,
    GREATEST(0, v_row.max_attempts - v_row.attempt_count);
END;
$$;

-- Atomic resend guard enforcing cooldown & maximum resends per challenge.
CREATE OR REPLACE FUNCTION public.resend_email_otp_challenge_atomic(
  p_challenge_token_hash text,
  p_new_otp_hash text,
  p_new_expires_at timestamptz,
  p_new_resend_after timestamptz
)
RETURNS TABLE (
  result_status text,
  challenge_id uuid,
  out_email_normalized text,
  out_operation text,
  resend_count integer,
  max_resends integer,
  retry_after_seconds integer
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_row public.email_otp_challenges%ROWTYPE;
  v_now timestamptz := now();
  v_wait integer;
BEGIN
  SELECT c.*
  INTO v_row
  FROM public.email_otp_challenges c
  WHERE c.challenge_token_hash = p_challenge_token_hash
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN QUERY SELECT 'NOT_FOUND'::text, NULL::uuid, NULL::text, NULL::text, 0, 0, 0;
    RETURN;
  END IF;

  IF v_row.revoked_at IS NOT NULL THEN
    RETURN QUERY SELECT 'REVOKED'::text, v_row.id, NULL::text, v_row.operation, v_row.resend_count, v_row.max_resends, 0;
    RETURN;
  END IF;

  IF v_row.consumed_at IS NOT NULL THEN
    RETURN QUERY SELECT 'ALREADY_CONSUMED'::text, v_row.id, NULL::text, v_row.operation, v_row.resend_count, v_row.max_resends, 0;
    RETURN;
  END IF;

  IF v_row.resend_count >= v_row.max_resends THEN
    RETURN QUERY SELECT 'MAX_RESENDS'::text, v_row.id, v_row.email_normalized, v_row.operation, v_row.resend_count, v_row.max_resends, 0;
    RETURN;
  END IF;

  IF v_row.resend_after > v_now THEN
    v_wait := GREATEST(1, ceil(extract(epoch FROM (v_row.resend_after - v_now)))::integer);
    RETURN QUERY SELECT 'COOLDOWN'::text, v_row.id, v_row.email_normalized, v_row.operation, v_row.resend_count, v_row.max_resends, v_wait;
    RETURN;
  END IF;

  UPDATE public.email_otp_challenges
  SET
    otp_hash = p_new_otp_hash,
    expires_at = p_new_expires_at,
    resend_after = p_new_resend_after,
    resend_count = v_row.resend_count + 1,
    attempt_count = 0,
    updated_at = v_now
  WHERE id = v_row.id;

  RETURN QUERY SELECT
    'RESENT'::text,
    v_row.id,
    v_row.email_normalized,
    v_row.operation,
    v_row.resend_count + 1,
    v_row.max_resends,
    0;
END;
$$;

CREATE OR REPLACE FUNCTION public.cleanup_expired_email_otp_challenges(
  p_older_than_hours integer DEFAULT 24
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_deleted integer := 0;
BEGIN
  DELETE FROM public.email_otp_challenges
  WHERE (
    consumed_at IS NOT NULL
    OR revoked_at IS NOT NULL
    OR expires_at < now()
  )
  AND updated_at < now() - make_interval(hours => GREATEST(1, p_older_than_hours));
  GET DIAGNOSTICS v_deleted = ROW_COUNT;
  RETURN v_deleted;
END;
$$;

REVOKE ALL ON FUNCTION public.lookup_google_identity_account(text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.lookup_google_identity_account(text, text) TO service_role;

REVOKE ALL ON FUNCTION public.verify_email_otp_challenge_atomic(text, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.verify_email_otp_challenge_atomic(text, text, text) TO service_role;

REVOKE ALL ON FUNCTION public.resend_email_otp_challenge_atomic(text, text, timestamptz, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.resend_email_otp_challenge_atomic(text, text, timestamptz, timestamptz) TO service_role;

REVOKE ALL ON FUNCTION public.cleanup_expired_email_otp_challenges(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cleanup_expired_email_otp_challenges(integer) TO service_role;

COMMIT;
