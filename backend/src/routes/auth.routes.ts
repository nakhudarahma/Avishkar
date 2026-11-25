import { Router } from 'express';
import { z } from 'zod';
import { env } from '../config/env.js';
import { requireAuth } from '../middleware/auth.js';
import { authRateLimiter } from '../middleware/rate-limiter.js';
import {
  cancelEmailOtpChallenge,
  issueEmailOtpChallenge,
  OtpServiceError,
  resendEmailOtpChallenge,
  revokePendingChallengesForUser,
  verifyEmailOtpChallenge,
} from '../services/email-otp.service.js';
import { audit } from '../utils/audit.js';
import { GoogleTokenError, verifyGoogleIdToken } from '../utils/google-auth.js';
import { admin, createAuthClient } from '../utils/supabase.js';

export const authRouter = Router();

authRouter.post('/auth/register', authRateLimiter(), (_req, res) => {
  return res.status(410).json({
    error:
      'Email/password registration has been disabled. Continue with Google and complete Gmail OTP verification.',
  });
});

authRouter.post('/auth/login', authRateLimiter(), (_req, res) => {
  return res.status(410).json({
    error:
      'Email/password sign-in has been disabled. Continue with Google and complete Gmail OTP verification.',
  });
});

authRouter.post('/auth/logout', requireAuth, async (req, res) => {
  try {
    await Promise.all([
      admin.auth.admin.signOut(req.actor!.token).catch(() => {}),
      revokePendingChallengesForUser({ userId: req.actor!.id, email: req.actor!.email }),
    ]);
  } catch {
    // Best-effort revocation; caller session still clears client-side
  }
  await audit(req.actor!.id, 'USER_LOGOUT', 'user', req.actor!.id);
  return res.status(204).end();
});

authRouter.post('/auth/password-reset', authRateLimiter(), (_req, res) => {
  return res.status(410).json({
    error:
      'Password reset has been disabled because NIRIKSHAN uses Google authentication with Gmail OTP verification.',
  });
});

// Direct OAuth redirects without mandatory OTP verification are disabled.
authRouter.get('/auth/google', (_req, res) => {
  return res.status(410).json({
    error:
      'Direct Google OAuth redirect without email OTP verification is disabled. Use Google Sign-In followed by OTP verification.',
  });
});

// Step 1 of mandatory login/signup: Verify Google identity token & send 6-digit OTP to the Google email.
// NEVER mints an application session or creates a user/profile before OTP verification succeeds.
authRouter.post('/auth/google', authRateLimiter(), async (req, res) => {
  const input = z
    .object({
      id_token: z.string().min(20),
      nonce: z.string().min(8).max(256).optional(),
    })
    .safeParse(req.body);
  if (!input.success) {
    return res.status(400).json({ error: 'Valid Google id_token is required' });
  }

  const googleClientId = process.env.GOOGLE_CLIENT_ID || env.GOOGLE_CLIENT_ID;
  if (!googleClientId) {
    return res.status(503).json({ error: 'Google login is not configured on the server' });
  }

  let verified;
  try {
    verified = await verifyGoogleIdToken(input.data.id_token, googleClientId, {
      expectedNonce: input.data.nonce,
    });
  } catch (err) {
    if (err instanceof GoogleTokenError) {
      return res.status(401).json({ error: 'Invalid or expired Google sign-in token' });
    }
    return res.status(401).json({ error: 'Invalid or expired Google sign-in token' });
  }

  const { data: lookupData, error: lookupErr } = await admin.rpc(
    'lookup_google_identity_account',
    {
      p_email: verified.email,
      p_google_sub: verified.sub,
    },
  );
  if (lookupErr) {
    return res.status(500).json({ error: 'Unable to check existing account identity' });
  }

  const matchRow = (Array.isArray(lookupData) ? lookupData[0] : lookupData) as
    | {
        match_type: string;
        matched_user_id: string | null;
        matched_email: string | null;
        email_confirmed: boolean;
        existing_google_sub: string | null;
      }
    | undefined;

  const matchType = matchRow?.match_type ?? 'NONE';
  if (matchType === 'CONFLICT_OTHER_GOOGLE_SUB') {
    return res.status(409).json({
      error:
        'This email is already linked to a different Google identity. Sign in with the original Google account.',
    });
  }
  if (matchType === 'CONFLICT_UNCONFIRMED_EMAIL') {
    return res.status(409).json({
      error: 'An unconfirmed account conflict exists for this email. Contact support.',
    });
  }

  let isAccountLinking = false;
  if (matchType === 'CONFLICT_PASSWORD_ACCOUNT') {
    const isSyntheticDomain =
      verified.email.endsWith('@nirikshan.demo') || verified.email.endsWith('@nirikshan.local');
    if (
      isSyntheticDomain ||
      !matchRow?.email_confirmed ||
      Boolean(matchRow?.existing_google_sub) ||
      !matchRow?.matched_user_id
    ) {
      return res.status(409).json({
        error:
          'This existing account cannot be linked automatically to Google. Contact support to migrate your account.',
      });
    }
    isAccountLinking = true;
  }

  const matchedUserId = matchRow?.matched_user_id ?? null;
  if (matchedUserId) {
    const { data: roleRows, error: roleErr } = await admin
      .from('user_roles')
      .select('role,is_active,approval_status')
      .eq('user_id', matchedUserId);
    if (roleErr) {
      return res.status(500).json({ error: 'Unable to load account roles' });
    }
    const existingRoles = roleRows ?? [];
    if (
      existingRoles.length > 0 &&
      !existingRoles.some((r) => r.is_active === true && r.approval_status === 'APPROVED')
    ) {
      return res.status(403).json({ error: 'Account has no active approved role' });
    }
  }

  try {
    const challenge = await issueEmailOtpChallenge({
      userId: matchedUserId,
      googleSubject: verified.sub,
      email: verified.email,
      fullName: verified.fullName,
      avatarUrl: verified.picture,
      operation: 'GOOGLE_AUTH',
      clientIp: req.ip,
    });
    if (matchedUserId) {
      await audit(
        matchedUserId,
        isAccountLinking ? 'GOOGLE_ACCOUNT_LINK_OTP_ISSUED' : 'GOOGLE_AUTH_OTP_ISSUED',
        'user',
        matchedUserId,
      );
    }
    return res.json({
      ...challenge,
      ...(isAccountLinking ? { account_linking_pending: true } : {}),
    });
  } catch (err) {
    if (err instanceof OtpServiceError) {
      return res.status(err.statusCode).json({
        error: err.message,
        ...(err.retryAfterSeconds ? { retry_after_seconds: err.retryAfterSeconds } : {}),
      });
    }
    return res.status(500).json({ error: 'Unable to initiate email verification' });
  }
});

// Step 2: Verify 6-digit OTP atomically, provision new user if needed, and issue active Supabase session.
authRouter.post('/auth/otp/verify', authRateLimiter(), async (req, res) => {
  const input = z
    .object({
      challenge_token: z.string().min(20).max(256),
      otp: z.string().trim().regex(/^\d{6}$/, 'Enter a valid 6-digit code'),
    })
    .safeParse(req.body);
  if (!input.success) {
    return res.status(400).json({ error: 'Valid challenge_token and 6-digit otp are required' });
  }

  let verifiedChallenge;
  try {
    verifiedChallenge = await verifyEmailOtpChallenge({
      challengeToken: input.data.challenge_token,
      otp: input.data.otp,
      expectedOperation: 'GOOGLE_AUTH',
    });
  } catch (err) {
    if (err instanceof OtpServiceError) {
      return res.status(err.statusCode).json({ error: err.message });
    }
    return res.status(400).json({ error: 'Invalid or expired verification code' });
  }

  let targetUserId = verifiedChallenge.userId;
  const hadExistingUser = Boolean(targetUserId);
  const email = verifiedChallenge.emailNormalized;

  if (verifiedChallenge.operation === 'GOOGLE_AUTH' && !targetUserId) {
    const createRes = await admin.auth.admin.createUser({
      email,
      email_confirm: true,
      user_metadata: {
        full_name: verifiedChallenge.fullName ?? email.split('@')[0],
        avatar_url: verifiedChallenge.avatarUrl ?? null,
        google_sub: verifiedChallenge.googleSubject,
        auth_provider: 'google',
      },
    });
    if (createRes.data?.user?.id) {
      targetUserId = createRes.data.user.id;
    } else {
      const { data: retryLookup } = await admin.rpc('lookup_google_identity_account', {
        p_email: email,
        p_google_sub: verifiedChallenge.googleSubject ?? '',
      });
      const retryRow = (Array.isArray(retryLookup) ? retryLookup[0] : retryLookup) as
        | { matched_user_id: string | null }
        | undefined;
      if (!retryRow?.matched_user_id) {
        return res.status(500).json({ error: 'Unable to complete account creation after OTP' });
      }
      targetUserId = retryRow.matched_user_id;
    }
  }

  if (!targetUserId) {
    return res.status(400).json({ error: 'Account could not be resolved for this verification' });
  }

  let accountLinked = false;
  if (hadExistingUser && verifiedChallenge.googleSubject) {
    const { data: recheckData, error: recheckErr } = await admin.rpc(
      'lookup_google_identity_account',
      {
        p_email: email,
        p_google_sub: verifiedChallenge.googleSubject,
      },
    );
    if (recheckErr) {
      return res.status(500).json({ error: 'Unable to verify account linking state' });
    }
    const recheckRow = (Array.isArray(recheckData) ? recheckData[0] : recheckData) as
      | {
          match_type: string;
          matched_user_id: string | null;
          email_confirmed: boolean;
          existing_google_sub: string | null;
        }
      | undefined;

    if (
      recheckRow?.match_type === 'CONFLICT_OTHER_GOOGLE_SUB' ||
      recheckRow?.match_type === 'CONFLICT_UNCONFIRMED_EMAIL'
    ) {
      return res.status(409).json({
        error: 'Account linking conflict detected. Contact support.',
      });
    }

    if (
      (recheckRow?.match_type === 'CONFLICT_PASSWORD_ACCOUNT' ||
        recheckRow?.match_type === 'EMAIL_LINKABLE') &&
      recheckRow.matched_user_id === targetUserId &&
      !recheckRow.existing_google_sub
    ) {
      const existingUserRes =
        typeof admin.auth.admin.getUserById === 'function'
          ? await admin.auth.admin.getUserById(targetUserId).catch(() => null)
          : null;
      const existingMetadata =
        (existingUserRes?.data?.user?.user_metadata as Record<string, unknown> | undefined) ?? {};

      const { error: linkMetaErr } = await admin.auth.admin.updateUserById(targetUserId, {
        user_metadata: {
          ...existingMetadata,
          full_name: existingMetadata.full_name ?? verifiedChallenge.fullName ?? email.split('@')[0],
          avatar_url: verifiedChallenge.avatarUrl ?? existingMetadata.avatar_url ?? null,
          google_sub: verifiedChallenge.googleSubject,
          auth_provider: 'google',
          google_linked_at: new Date().toISOString(),
        },
      });
      if (linkMetaErr) {
        return res.status(500).json({ error: 'Unable to link Google identity to existing account' });
      }
      await audit(targetUserId, 'GOOGLE_ACCOUNT_LINKED', 'user', targetUserId, {
        previous_match_type: recheckRow.match_type,
      });
      accountLinked = true;
    }
  }

  let isNewUser = false;
  if (verifiedChallenge.operation === 'GOOGLE_AUTH') {
    const { data: existingProfile, error: profLookupErr } = await admin
      .from('profiles')
      .select('id,full_name')
      .eq('id', targetUserId)
      .maybeSingle();
    if (profLookupErr) {
      return res.status(500).json({ error: 'Unable to load user profile' });
    }

    if (!existingProfile) {
      const { error: profInsertErr } = await admin.from('profiles').insert({
        id: targetUserId,
        full_name: verifiedChallenge.fullName ?? email.split('@')[0] ?? 'NIRIKSHAN User',
        consent_terms: true,
        consent_reporting: true,
      });
      if (profInsertErr) {
        return res.status(500).json({ error: 'Unable to provision user profile' });
      }
      isNewUser = true;
    }
  }

  const { data: roleRows, error: rolesLookupErr } = await admin
    .from('user_roles')
    .select('role,is_active,approval_status')
    .eq('user_id', targetUserId);
  if (rolesLookupErr) {
    return res.status(500).json({ error: 'Unable to load account roles' });
  }

  const existingRoles = roleRows ?? [];
  if (existingRoles.length === 0 && verifiedChallenge.operation === 'GOOGLE_AUTH') {
    const { error: roleInsertErr } = await admin.from('user_roles').insert({
      user_id: targetUserId,
      role: 'citizen',
      is_active: true,
      approval_status: 'APPROVED',
    });
    if (roleInsertErr) {
      return res.status(500).json({ error: 'Unable to assign default user role' });
    }
  } else {
    const hasActiveApproved = existingRoles.some(
      (r) => r.is_active === true && r.approval_status === 'APPROVED',
    );
    if (!hasActiveApproved) {
      return res.status(403).json({ error: 'Account has no active approved role' });
    }
  }

  const { data: linkData, error: linkErr } = await admin.auth.admin.generateLink({
    type: 'magiclink',
    email,
  });
  if (linkErr || !linkData?.properties?.hashed_token) {
    return res.status(500).json({ error: 'Unable to issue verified session' });
  }

  const authClient = createAuthClient();
  const { data: sessionData, error: otpErr } = await authClient.auth.verifyOtp({
    token_hash: linkData.properties.hashed_token,
    type: 'magiclink',
  });
  if (otpErr || !sessionData?.session || !sessionData?.user) {
    return res.status(500).json({ error: 'Unable to establish verified session' });
  }

  await audit(sessionData.user.id, 'EMAIL_OTP_VERIFIED', 'user', sessionData.user.id, {
    operation: verifiedChallenge.operation,
    challenge_id: verifiedChallenge.challengeId,
  });
  await audit(
    sessionData.user.id,
    verifiedChallenge.operation === 'GOOGLE_AUTH' ? 'USER_LOGIN_GOOGLE' : 'USER_LOGIN',
    'user',
    sessionData.user.id,
  );

  return res.json({
    access_token: sessionData.session.access_token,
    refresh_token: sessionData.session.refresh_token,
    expires_at: sessionData.session.expires_at,
    user: { id: sessionData.user.id, email: sessionData.user.email ?? email },
    is_new_user: isNewUser,
    ...(accountLinked ? { account_linked: true } : {}),
  });
});

authRouter.post('/auth/otp/resend', authRateLimiter(), async (req, res) => {
  const input = z
    .object({ challenge_token: z.string().min(20).max(256) })
    .safeParse(req.body);
  if (!input.success) {
    return res.status(400).json({ error: 'Valid challenge_token is required' });
  }

  try {
    const resent = await resendEmailOtpChallenge({ challengeToken: input.data.challenge_token });
    return res.json(resent);
  } catch (err) {
    if (err instanceof OtpServiceError) {
      return res.status(err.statusCode).json({
        error: err.message,
        ...(err.retryAfterSeconds ? { retry_after_seconds: err.retryAfterSeconds } : {}),
      });
    }
    return res.status(500).json({ error: 'Unable to resend verification code' });
  }
});

authRouter.post('/auth/otp/cancel', authRateLimiter(), async (req, res) => {
  const input = z
    .object({ challenge_token: z.string().min(20).max(256) })
    .safeParse(req.body);
  if (!input.success) {
    return res.status(400).json({ error: 'Valid challenge_token is required' });
  }

  await cancelEmailOtpChallenge(input.data.challenge_token);
  return res.status(204).end();
});

authRouter.post('/auth/refresh', async (req, res) => {
  const input = z.object({ refresh_token: z.string().min(1) }).safeParse(req.body);
  if (!input.success) return res.status(400).json({ error: 'Refresh token is required' });

  const authClient = createAuthClient();
  const { data, error } = await authClient.auth.refreshSession({
    refresh_token: input.data.refresh_token,
  });
  if (error || !data.session) {
    return res.status(401).json({ error: 'Invalid or expired refresh token' });
  }

  return res.json({
    access_token: data.session.access_token,
    refresh_token: data.session.refresh_token,
    expires_at: data.session.expires_at,
    user: { id: data.user?.id, email: data.user?.email },
  });
});

authRouter.post('/auth/password-reset/confirm', (_req, res) => {
  return res.status(410).json({
    error:
      'Password reset has been disabled because NIRIKSHAN uses Google authentication with Gmail OTP verification.',
  });
});

const DEMO_ROLE_EMAILS = {
  citizen: 'citizen@nirikshan.demo',
  pcrn_l1: 'pcrn1@nirikshan.demo',
  pcrn_l2: 'pcrn2@nirikshan.demo',
  pcrn_l3: 'pcrn_l3@nirikshan.demo',
  ngo: 'ngo@nirikshan.demo',
} as const;

type DemoRoleKey = keyof typeof DEMO_ROLE_EMAILS;

function isDemoLoginEnabled(): boolean {
  const nodeEnv = process.env.NODE_ENV || env.NODE_ENV;
  const rawFlag = process.env.ALLOW_DEMO_LOGIN;
  const parsedFlag =
    rawFlag !== undefined && rawFlag !== ''
      ? rawFlag !== 'false' && rawFlag !== '0'
      : env.ALLOW_DEMO_LOGIN;
  if (nodeEnv === 'production') {
    return parsedFlag === true;
  }
  return parsedFlag !== false;
}

// Explicit non-production showcase demo login restricted strictly to 5 allowlisted @nirikshan.demo accounts.
// Never accepts arbitrary emails or admin role, and never relaxes OTP verification on /auth/login or /auth/google.
authRouter.post('/auth/demo-login', authRateLimiter(), async (req, res) => {
  if (!isDemoLoginEnabled()) {
    return res.status(403).json({ error: 'Demo login is disabled in this environment' });
  }

  const input = z
    .object({
      role: z.enum(['citizen', 'pcrn_l1', 'pcrn_l2', 'pcrn_l3', 'ngo']),
    })
    .strict()
    .safeParse(req.body);

  if (!input.success) {
    return res.status(400).json({ error: 'Valid demo role is required' });
  }

  const requestedRole: DemoRoleKey = input.data.role;
  const demoEmail = DEMO_ROLE_EMAILS[requestedRole];

  const { data: linkData, error: linkErr } = await admin.auth.admin.generateLink({
    type: 'magiclink',
    email: demoEmail,
  });

  if (linkErr || !linkData?.properties?.hashed_token || !linkData?.user?.id) {
    return res.status(404).json({ error: 'Demo account is not provisioned in this environment' });
  }

  const { data: roleRow, error: roleErr } = await admin
    .from('user_roles')
    .select('role,is_active,approval_status')
    .eq('user_id', linkData.user.id)
    .eq('role', requestedRole)
    .eq('is_active', true)
    .eq('approval_status', 'APPROVED')
    .maybeSingle();

  if (roleErr || !roleRow) {
    return res.status(403).json({ error: 'Demo account does not hold an active approved role' });
  }

  const authClient = createAuthClient();
  const { data: sessionData, error: otpErr } = await authClient.auth.verifyOtp({
    token_hash: linkData.properties.hashed_token,
    type: 'magiclink',
  });

  if (otpErr || !sessionData?.session || !sessionData?.user) {
    return res.status(500).json({ error: 'Unable to establish demo session' });
  }

  // Keep seeded demo responder freshness active during citizen/PCRN demo sessions so live dispatch matches immediately.
  if (requestedRole === 'citizen' || requestedRole === 'pcrn_l1' || requestedRole === 'pcrn_l2') {
    const nowIso = new Date().toISOString();
    try {
      await admin
        .from('responder_locations')
        .update({ recorded_at: nowIso, updated_at: nowIso })
        .eq('location_source', 'DEMO');
    } catch {
      // Best-effort readiness refresh only; never block demo sign-in
    }
  }

  await audit(sessionData.user.id, 'DEMO_ROLE_LOGIN', 'user', sessionData.user.id, {
    role: requestedRole,
  });

  return res.json({
    access_token: sessionData.session.access_token,
    refresh_token: sessionData.session.refresh_token,
    expires_at: sessionData.session.expires_at,
    user: { id: sessionData.user.id, email: sessionData.user.email ?? demoEmail },
    demo_role: requestedRole,
    is_demo: true,
  });
});
