-- Down migration for 024_email_otp_challenges.sql

BEGIN;

DROP FUNCTION IF EXISTS public.cleanup_expired_email_otp_challenges(integer);
DROP FUNCTION IF EXISTS public.resend_email_otp_challenge_atomic(text, text, timestamptz, timestamptz);
DROP FUNCTION IF EXISTS public.verify_email_otp_challenge_atomic(text, text, text);
DROP FUNCTION IF EXISTS public.lookup_google_identity_account(text, text);

DROP TABLE IF EXISTS public.email_otp_challenges;

COMMIT;
