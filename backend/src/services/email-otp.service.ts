import crypto from 'node:crypto';
import { env } from '../config/env.js';
import { logger } from '../utils/logger.js';
import { admin } from '../utils/supabase.js';
import { sendOtpEmail } from './email.service.js';

export type OtpChallengeOperation = 'GOOGLE_AUTH' | 'PASSWORD_LOGIN';

export interface OtpChallengeResponse {
  otp_required: true;
  challenge_token: string;
  masked_email: string;
  expires_at: string;
  resend_after: string;
  ttl_seconds: number;
  resend_cooldown_seconds: number;
  max_attempts: number;
  max_resends: number;
  resends_remaining: number;
  operation: OtpChallengeOperation;
}

export interface VerifiedOtpChallenge {
  challengeId: string;
  userId: string | null;
  googleSubject: string | null;
  emailNormalized: string;
  fullName: string | null;
  avatarUrl: string | null;
  operation: OtpChallengeOperation;
}

export class OtpServiceError extends Error {
  readonly statusCode: number;
  readonly retryAfterSeconds?: number;

  constructor(statusCode: number, message: string, retryAfterSeconds?: number) {
    super(message);
    this.name = 'OtpServiceError';
    this.statusCode = statusCode;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

const MAX_CHALLENGES_PER_EMAIL_15M = 5;
const MAX_CHALLENGES_PER_IP_15M = 15;
const EPHEMERAL_NON_PROD_OTP_SECRET = crypto.randomBytes(32).toString('hex');

function getOtpSettings() {
  const ttlSeconds = Number(process.env.OTP_TTL_SECONDS || env.OTP_TTL_SECONDS) || 300;
  const resendCooldownSeconds =
    Number(process.env.OTP_RESEND_COOLDOWN_SECONDS || env.OTP_RESEND_COOLDOWN_SECONDS) || 60;
  const maxAttempts = Number(process.env.OTP_MAX_ATTEMPTS || env.OTP_MAX_ATTEMPTS) || 5;
  const maxResends = Number(process.env.OTP_MAX_RESENDS || env.OTP_MAX_RESENDS) || 3;
  return { ttlSeconds, resendCooldownSeconds, maxAttempts, maxResends };
}

function getOtpHashSecret(): string {
  const configured = (process.env.OTP_HASH_SECRET || env.OTP_HASH_SECRET || '').trim();
  if (configured.length >= 16) {
    return configured;
  }
  const nodeEnv = (process.env.NODE_ENV || env.NODE_ENV || 'development').toLowerCase();
  if (nodeEnv === 'production') {
    throw new OtpServiceError(
      503,
      'Server OTP security secret is not configured. Contact the platform administrator.',
    );
  }
  // Random ephemeral process-scoped secret strictly outside production when OTP_HASH_SECRET is not set
  return EPHEMERAL_NON_PROD_OTP_SECRET;
}

export function generateSixDigitOtp(): string {
  return crypto.randomInt(0, 1_000_000).toString().padStart(6, '0');
}

export function generateOpaqueChallengeToken(): string {
  return crypto.randomBytes(32).toString('base64url');
}

export function hashChallengeToken(challengeToken: string): string {
  return crypto.createHash('sha256').update(challengeToken, 'utf8').digest('hex');
}

export function hashOtp(otp: string, challengeTokenHash: string): string {
  const secret = getOtpHashSecret();
  return crypto
    .createHmac('sha256', secret)
    .update(`${challengeTokenHash}:${otp}`, 'utf8')
    .digest('hex');
}

export function hashClientIp(ip?: string | null): string | null {
  if (!ip) return null;
  return crypto.createHash('sha256').update(ip.trim(), 'utf8').digest('hex');
}

export function maskEmail(email: string): string {
  const parts = email.trim().toLowerCase().split('@');
  if (parts.length !== 2) return '***';
  const [local, domain] = parts as [string, string];
  if (local.length <= 2) return `${local[0] ?? '*'}***@${domain}`;
  return `${local[0]}***${local[local.length - 1]}@${domain}`;
}

async function enforceMultiInstanceIssueRateLimit(
  emailNormalized: string,
  ipHash: string | null,
): Promise<void> {
  const nodeEnv = (process.env.NODE_ENV || env.NODE_ENV || 'development').toLowerCase();
  if (nodeEnv === 'test' && process.env.TEST_RATE_LIMIT !== '1') {
    return;
  }

  const windowStartIso = new Date(Date.now() - 15 * 60 * 1000).toISOString();
  const [{ count: emailCount }, ipRes] = await Promise.all([
    admin
      .from('email_otp_challenges')
      .select('id', { count: 'exact', head: true })
      .eq('email_normalized', emailNormalized)
      .gte('created_at', windowStartIso),
    ipHash
      ? admin
          .from('email_otp_challenges')
          .select('id', { count: 'exact', head: true })
          .eq('ip_hash', ipHash)
          .gte('created_at', windowStartIso)
      : Promise.resolve({ count: 0 }),
  ]);

  if ((emailCount ?? 0) >= MAX_CHALLENGES_PER_EMAIL_15M) {
    throw new OtpServiceError(
      429,
      'Too many verification requests for this email. Please wait before trying again.',
      120,
    );
  }
  if ((ipRes.count ?? 0) >= MAX_CHALLENGES_PER_IP_15M) {
    throw new OtpServiceError(
      429,
      'Too many authentication attempts from this network. Please wait before trying again.',
      120,
    );
  }
}

export async function issueEmailOtpChallenge(input: {
  userId: string | null;
  googleSubject: string | null;
  email: string;
  fullName?: string | null;
  avatarUrl?: string | null;
  operation: OtpChallengeOperation;
  clientIp?: string | null;
}): Promise<OtpChallengeResponse> {
  const emailNormalized = input.email.trim().toLowerCase();
  const ipHash = hashClientIp(input.clientIp);
  const { ttlSeconds, resendCooldownSeconds, maxAttempts, maxResends } = getOtpSettings();

  await enforceMultiInstanceIssueRateLimit(emailNormalized, ipHash);

  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const expiresAtIso = new Date(nowMs + ttlSeconds * 1000).toISOString();
  const resendAfterIso = new Date(nowMs + resendCooldownSeconds * 1000).toISOString();

  // Invalidate any previously pending open challenges for the same email & operation
  await admin
    .from('email_otp_challenges')
    .update({ revoked_at: nowIso, updated_at: nowIso })
    .eq('email_normalized', emailNormalized)
    .eq('operation', input.operation)
    .is('consumed_at', null)
    .is('revoked_at', null);

  const challengeToken = generateOpaqueChallengeToken();
  const challengeTokenHash = hashChallengeToken(challengeToken);
  const otp = generateSixDigitOtp();
  const otpHash = hashOtp(otp, challengeTokenHash);

  const { data: created, error: insertErr } = await admin
    .from('email_otp_challenges')
    .insert({
      user_id: input.userId,
      google_subject: input.googleSubject,
      email_normalized: emailNormalized,
      full_name: input.fullName ?? null,
      avatar_url: input.avatarUrl ?? null,
      otp_hash: otpHash,
      challenge_token_hash: challengeTokenHash,
      operation: input.operation,
      ip_hash: ipHash,
      expires_at: expiresAtIso,
      max_attempts: maxAttempts,
      max_resends: maxResends,
      resend_after: resendAfterIso,
    })
    .select('id')
    .single();

  if (insertErr || !created) {
    logger.error('Failed to create email OTP challenge row', {
      operation: input.operation,
      reason: insertErr?.message ?? 'unknown',
    });
    throw new OtpServiceError(500, 'Unable to initiate email verification. Please try again.');
  }

  const emailResult = await sendOtpEmail({
    to: emailNormalized,
    otp,
    ttlMinutes: Math.max(1, Math.round(ttlSeconds / 60)),
  });

  if (!emailResult.delivered) {
    // Revoke challenge immediately so an undelivered OTP cannot sit pending
    await admin
      .from('email_otp_challenges')
      .update({ revoked_at: new Date().toISOString(), updated_at: new Date().toISOString() })
      .eq('id', created.id);

    throw new OtpServiceError(
      503,
      emailResult.notConfigured
        ? 'Email verification service is temporarily unconfigured. Contact support.'
        : 'Unable to send verification code email right now. Please try again shortly.',
    );
  }

  return {
    otp_required: true,
    challenge_token: challengeToken,
    masked_email: maskEmail(emailNormalized),
    expires_at: expiresAtIso,
    resend_after: resendAfterIso,
    ttl_seconds: ttlSeconds,
    resend_cooldown_seconds: resendCooldownSeconds,
    max_attempts: maxAttempts,
    max_resends: maxResends,
    resends_remaining: maxResends,
    operation: input.operation,
  };
}

export async function verifyEmailOtpChallenge(input: {
  challengeToken: string;
  otp: string;
  expectedOperation?: OtpChallengeOperation;
}): Promise<VerifiedOtpChallenge> {
  const cleanedOtp = input.otp.trim();
  if (!/^\d{6}$/.test(cleanedOtp)) {
    throw new OtpServiceError(400, 'Enter a valid 6-digit verification code.');
  }

  const challengeTokenHash = hashChallengeToken(input.challengeToken.trim());
  const otpHash = hashOtp(cleanedOtp, challengeTokenHash);

  const { data, error } = await admin.rpc('verify_email_otp_challenge_atomic', {
    p_challenge_token_hash: challengeTokenHash,
    p_otp_hash: otpHash,
    p_expected_operation: input.expectedOperation ?? null,
  });

  if (error) {
    logger.error('Atomic OTP verification RPC failed', { reason: error.message });
    throw new OtpServiceError(500, 'Unable to verify code right now. Please try again.');
  }

  const row = (Array.isArray(data) ? data[0] : data) as
    | {
        result_status: string;
        challenge_id: string | null;
        out_user_id: string | null;
        out_google_subject: string | null;
        out_email_normalized: string | null;
        out_full_name: string | null;
        out_avatar_url: string | null;
        out_operation: OtpChallengeOperation | null;
        attempts_remaining: number;
      }
    | undefined;

  if (!row) {
    throw new OtpServiceError(400, 'Invalid or expired verification challenge.');
  }

  switch (row.result_status) {
    case 'VERIFIED':
      return {
        challengeId: row.challenge_id!,
        userId: row.out_user_id,
        googleSubject: row.out_google_subject,
        emailNormalized: row.out_email_normalized!,
        fullName: row.out_full_name,
        avatarUrl: row.out_avatar_url,
        operation: row.out_operation!,
      };
    case 'EXPIRED':
      throw new OtpServiceError(400, 'Verification code expired. Request a new code or sign in again.');
    case 'ALREADY_CONSUMED':
    case 'REVOKED':
    case 'NOT_FOUND':
    case 'INVALID_OPERATION':
      throw new OtpServiceError(400, 'Verification challenge is no longer valid. Please sign in again.');
    case 'MAX_ATTEMPTS':
      throw new OtpServiceError(
        429,
        'Maximum verification attempts exceeded. Please restart sign-in.',
      );
    case 'INVALID_CODE':
      throw new OtpServiceError(
        400,
        row.attempts_remaining > 0
          ? `Incorrect verification code. ${row.attempts_remaining} attempt(s) remaining.`
          : 'Incorrect verification code.',
      );
    default:
      throw new OtpServiceError(400, 'Unable to verify code.');
  }
}

export async function resendEmailOtpChallenge(input: {
  challengeToken: string;
}): Promise<{
  challenge_token: string;
  masked_email: string;
  expires_at: string;
  resend_after: string;
  ttl_seconds: number;
  resend_cooldown_seconds: number;
  resends_remaining: number;
}> {
  const challengeToken = input.challengeToken.trim();
  const challengeTokenHash = hashChallengeToken(challengeToken);
  const { ttlSeconds, resendCooldownSeconds } = getOtpSettings();

  const nowMs = Date.now();
  const nextExpiresIso = new Date(nowMs + ttlSeconds * 1000).toISOString();
  const nextResendAfterIso = new Date(nowMs + resendCooldownSeconds * 1000).toISOString();
  const newOtp = generateSixDigitOtp();
  const newOtpHash = hashOtp(newOtp, challengeTokenHash);

  const { data, error } = await admin.rpc('resend_email_otp_challenge_atomic', {
    p_challenge_token_hash: challengeTokenHash,
    p_new_otp_hash: newOtpHash,
    p_new_expires_at: nextExpiresIso,
    p_new_resend_after: nextResendAfterIso,
  });

  if (error) {
    logger.error('Atomic OTP resend RPC failed', { reason: error.message });
    throw new OtpServiceError(500, 'Unable to resend verification code.');
  }

  const row = (Array.isArray(data) ? data[0] : data) as
    | {
        result_status: string;
        challenge_id: string | null;
        out_email_normalized: string | null;
        resend_count: number;
        max_resends: number;
        retry_after_seconds: number;
      }
    | undefined;

  if (!row) {
    throw new OtpServiceError(400, 'Invalid verification challenge.');
  }

  if (row.result_status === 'COOLDOWN') {
    throw new OtpServiceError(
      429,
      `Please wait ${row.retry_after_seconds} seconds before requesting another code.`,
      row.retry_after_seconds,
    );
  }
  if (row.result_status === 'MAX_RESENDS') {
    throw new OtpServiceError(
      429,
      'Maximum resend limit reached for this verification challenge. Please restart sign-in.',
    );
  }
  if (row.result_status !== 'RESENT' || !row.out_email_normalized) {
    throw new OtpServiceError(400, 'Verification challenge is no longer active. Please sign in again.');
  }

  const emailResult = await sendOtpEmail({
    to: row.out_email_normalized,
    otp: newOtp,
    ttlMinutes: Math.max(1, Math.round(ttlSeconds / 60)),
  });

  if (!emailResult.delivered) {
    throw new OtpServiceError(
      503,
      'Unable to send new verification code right now. Please try again shortly.',
    );
  }

  return {
    challenge_token: challengeToken,
    masked_email: maskEmail(row.out_email_normalized),
    expires_at: nextExpiresIso,
    resend_after: nextResendAfterIso,
    ttl_seconds: ttlSeconds,
    resend_cooldown_seconds: resendCooldownSeconds,
    resends_remaining: Math.max(0, row.max_resends - row.resend_count),
  };
}

export async function cancelEmailOtpChallenge(challengeToken: string): Promise<void> {
  if (!challengeToken || !challengeToken.trim()) return;
  const challengeTokenHash = hashChallengeToken(challengeToken.trim());
  const nowIso = new Date().toISOString();
  await admin
    .from('email_otp_challenges')
    .update({ revoked_at: nowIso, updated_at: nowIso })
    .eq('challenge_token_hash', challengeTokenHash)
    .is('consumed_at', null)
    .is('revoked_at', null);
}

export async function revokePendingChallengesForUser(input: {
  userId?: string | null;
  email?: string | null;
}): Promise<void> {
  const nowIso = new Date().toISOString();
  if (input.userId) {
    await admin
      .from('email_otp_challenges')
      .update({ revoked_at: nowIso, updated_at: nowIso })
      .eq('user_id', input.userId)
      .is('consumed_at', null)
      .is('revoked_at', null);
  }
  if (input.email) {
    await admin
      .from('email_otp_challenges')
      .update({ revoked_at: nowIso, updated_at: nowIso })
      .eq('email_normalized', input.email.trim().toLowerCase())
      .is('consumed_at', null)
      .is('revoked_at', null);
  }
}
