import crypto from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { supabaseStub } from './helpers/supabase-stub.js';

vi.mock('../../src/utils/supabase.js', async () => {
  const { supabaseStub: stub } = await import('./helpers/supabase-stub.js');
  return {
    admin: stub.admin,
    createAuthClient: stub.createAuthClient,
    clientForToken: stub.clientForToken,
  };
});

import { createApp } from '../../src/app.js';
import { setEmailSenderForTest } from '../../src/services/email.service.js';
import {
  clearGoogleJwksCache,
  GoogleTokenError,
  verifyGoogleIdToken,
} from '../../src/utils/google-auth.js';

const CLIENT_ID = '49036102086-qct8b9iv4c5c9lfn6mj5bkhg7gu1mdsn.apps.googleusercontent.com';

const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', {
  modulusLength: 2048,
});
const publicJwk = {
  ...(publicKey.export({ format: 'jwk' }) as Record<string, unknown>),
  kid: 'test-google-kid-1',
  alg: 'RS256',
  use: 'sig',
};

function signGoogleJwt(
  payloadOverrides: Record<string, unknown> = {},
  headerOverrides: Record<string, unknown> = {},
): string {
  const nowSec = Math.floor(Date.now() / 1000);
  const header = { alg: 'RS256', typ: 'JWT', kid: 'test-google-kid-1', ...headerOverrides };
  const payload = {
    iss: 'https://accounts.google.com',
    aud: CLIENT_ID,
    sub: 'google-sub-123',
    email: 'Alice.Citizen@gmail.com',
    email_verified: true,
    name: 'Alice Citizen',
    picture: 'https://lh3.googleusercontent.com/a/example',
    iat: nowSec - 60,
    exp: nowSec + 3600,
    ...payloadOverrides,
  };
  const h = Buffer.from(JSON.stringify(header)).toString('base64url');
  const p = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig = crypto
    .sign('RSA-SHA256', Buffer.from(`${h}.${p}`, 'utf8'), privateKey)
    .toString('base64url');
  return `${h}.${p}.${sig}`;
}

function makeJwksFetch(keys = [publicJwk]) {
  return vi.fn(async () => ({
    ok: true,
    headers: { get: () => 'public, max-age=3600' },
    json: async () => ({ keys }),
  })) as unknown as typeof fetch;
}

describe('Google ID token verifier (JWKS + RS256 + Nonce)', () => {
  beforeEach(() => {
    clearGoogleJwksCache();
  });

  it('verifies a valid RS256 Google ID token and validates nonce when provided', async () => {
    const rawNonce = 'nonce-secret-12345';
    const hashedNonce = crypto.createHash('sha256').update(rawNonce, 'utf8').digest('hex');
    const token = signGoogleJwt({ nonce: hashedNonce });
    const fetchMock = makeJwksFetch();

    const verified = await verifyGoogleIdToken(token, CLIENT_ID, {
      fetchImpl: fetchMock,
      expectedNonce: rawNonce,
    });

    expect(verified).toEqual({
      sub: 'google-sub-123',
      email: 'alice.citizen@gmail.com',
      fullName: 'Alice Citizen',
      picture: 'https://lh3.googleusercontent.com/a/example',
      nonce: hashedNonce,
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    await expect(
      verifyGoogleIdToken(token, CLIENT_ID, {
        fetchImpl: fetchMock,
        expectedNonce: 'wrong-nonce-99999',
      }),
    ).rejects.toThrow('nonce mismatch');
  });

  it('rejects tokens with wrong audience, bad issuer, expired exp, unverified email, or tampered signature', async () => {
    const fetchMock = makeJwksFetch();

    await expect(
      verifyGoogleIdToken(signGoogleJwt({ aud: 'other-client.apps.googleusercontent.com' }), CLIENT_ID, {
        fetchImpl: fetchMock,
      }),
    ).rejects.toThrow(GoogleTokenError);

    await expect(
      verifyGoogleIdToken(signGoogleJwt({ iss: 'https://evil.example.com' }), CLIENT_ID, {
        fetchImpl: fetchMock,
      }),
    ).rejects.toThrow(GoogleTokenError);

    await expect(
      verifyGoogleIdToken(signGoogleJwt({ exp: Math.floor(Date.now() / 1000) - 30 }), CLIENT_ID, {
        fetchImpl: fetchMock,
      }),
    ).rejects.toThrow(GoogleTokenError);

    await expect(
      verifyGoogleIdToken(signGoogleJwt({ email_verified: false }), CLIENT_ID, {
        fetchImpl: fetchMock,
      }),
    ).rejects.toThrow(GoogleTokenError);

    const valid = signGoogleJwt();
    const parts = valid.split('.');
    const tamperedPayload = Buffer.from(
      JSON.stringify({
        iss: 'https://accounts.google.com',
        aud: CLIENT_ID,
        sub: 'attacker',
        email: 'attacker@gmail.com',
        email_verified: true,
        exp: Math.floor(Date.now() / 1000) + 3600,
      }),
    ).toString('base64url');
    await expect(
      verifyGoogleIdToken(`${parts[0]}.${tamperedPayload}.${parts[2]}`, CLIENT_ID, {
        fetchImpl: fetchMock,
      }),
    ).rejects.toThrow(GoogleTokenError);
  });
});

describe('POST /api/auth/google -> Mandatory Email OTP -> POST /api/auth/otp/verify', () => {
  const app = createApp();
  const originalClientId = process.env.GOOGLE_CLIENT_ID;
  const originalFetch = globalThis.fetch;

  let sentEmails: Array<{ to: string; otp: string; ttlMinutes: number }> = [];
  let storedChallenges: Array<Record<string, unknown>> = [];

  beforeEach(() => {
    clearGoogleJwksCache();
    supabaseStub.reset();
    sentEmails = [];
    storedChallenges = [];
    process.env.GOOGLE_CLIENT_ID = CLIENT_ID;
    globalThis.fetch = makeJwksFetch();
    setEmailSenderForTest(async (input) => {
      sentEmails.push(input);
      return { delivered: true, provider: 'mock', messageId: `mock-${sentEmails.length}` };
    });

    supabaseStub.onTable('email_otp_challenges', (ctx) => {
      if (ctx.op === 'select') return { data: null, count: 0, error: null };
      if (ctx.op === 'insert') {
        const row = { id: `chal-${storedChallenges.length + 1}`, ...(ctx.payload as Record<string, unknown>) };
        storedChallenges.push(row);
        return { data: row, error: null };
      }
      return { data: null, error: null };
    });

    supabaseStub.onRpc('verify_email_otp_challenge_atomic', (args) => {
      const target = storedChallenges.find(
        (c) => c.challenge_token_hash === args.p_challenge_token_hash && !c.consumed_at && !c.revoked_at,
      );
      if (!target) return { data: [{ result_status: 'NOT_FOUND', attempts_remaining: 0 }], error: null };
      if (target.otp_hash !== args.p_otp_hash) {
        return { data: [{ result_status: 'INVALID_CODE', challenge_id: target.id, attempts_remaining: 4 }], error: null };
      }
      target.consumed_at = new Date().toISOString();
      return {
        data: [
          {
            result_status: 'VERIFIED',
            challenge_id: target.id,
            out_user_id: target.user_id,
            out_google_subject: target.google_subject,
            out_email_normalized: target.email_normalized,
            out_full_name: target.full_name,
            out_avatar_url: target.avatar_url,
            out_operation: target.operation,
            attempts_remaining: 5,
          },
        ],
        error: null,
      };
    });

    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterAll(() => {
    setEmailSenderForTest(null);
    process.env.GOOGLE_CLIENT_ID = originalClientId;
    globalThis.fetch = originalFetch;
  });

  it('rejects invalid Google tokens with 401 and returns 410 on disabled password, reset, and GET /auth/google routes', async () => {
    const res = await request(app)
      .post('/api/auth/google')
      .send({ id_token: 'invalid.jwt.token_segment_long_enough' });
    expect(res.status).toBe(401);
    expect(res.body.error).toContain('Invalid or expired Google sign-in token');

    const [getRes, loginRes, regRes, resetRes, resetConfirmRes] = await Promise.all([
      request(app).get('/api/auth/google'),
      request(app).post('/api/auth/login').send({ email: 'a@gmail.com', password: 'pw' }),
      request(app).post('/api/auth/register').send({ email: 'a@gmail.com' }),
      request(app).post('/api/auth/password-reset').send({ email: 'a@gmail.com' }),
      request(app).post('/api/auth/password-reset/confirm').send({ password: 'newpassword1' }),
    ]);
    expect(getRes.status).toBe(410);
    expect(loginRes.status).toBe(410);
    expect(regRes.status).toBe(410);
    expect(resetRes.status).toBe(410);
    expect(resetConfirmRes.status).toBe(410);
  });

  it('does NOT issue session or create profile on POST /auth/google; provisions citizen only after OTP verify', async () => {
    supabaseStub.onRpc('lookup_google_identity_account', () => ({
      data: [{ match_type: 'NONE', matched_user_id: null, matched_email: null, email_confirmed: false, existing_google_sub: null }],
      error: null,
    }));
    supabaseStub.onTable('profiles', (ctx) => {
      if (ctx.op === 'select') return { data: null, error: null };
      return { data: { id: 'google-user-1' }, error: null };
    });
    supabaseStub.onTable('user_roles', (ctx) => {
      if (ctx.op === 'select') return { data: [], error: null };
      return { data: { user_id: 'google-user-1', role: 'citizen' }, error: null };
    });
    supabaseStub.setVerifyOtpHandler(async () => ({
      data: {
        session: { access_token: 'supa-access-new', refresh_token: 'supa-ref-new', expires_at: 9999999999 },
        user: { id: 'google-user-1', email: 'alice.citizen@gmail.com' },
      },
      error: null,
    }));

    const googleRes = await request(app)
      .post('/api/auth/google')
      .send({ id_token: signGoogleJwt() });

    expect(googleRes.status).toBe(200);
    expect(googleRes.body.otp_required).toBe(true);
    expect(googleRes.body.access_token).toBeUndefined();
    expect(googleRes.body.refresh_token).toBeUndefined();
    expect(googleRes.body.challenge_token).toBeTruthy();
    expect(sentEmails.length).toBe(1);
    expect(sentEmails[0]!.to).toBe('alice.citizen@gmail.com');
    expect(sentEmails[0]!.otp).toMatch(/^\d{6}$/);

    // No profile or role inserted before OTP verification
    expect(supabaseStub.calls.from.some((c) => c.table === 'profiles' && c.op === 'insert')).toBe(false);
    expect(supabaseStub.calls.from.some((c) => c.table === 'user_roles' && c.op === 'insert')).toBe(false);

    // Complete OTP verification -> provisions user, profile, citizen role, and issues session
    const verifyRes = await request(app)
      .post('/api/auth/otp/verify')
      .send({ challenge_token: googleRes.body.challenge_token, otp: sentEmails[0]!.otp });

    expect(verifyRes.status).toBe(200);
    expect(verifyRes.body).toEqual({
      access_token: 'supa-access-new',
      refresh_token: 'supa-ref-new',
      expires_at: 9999999999,
      user: { id: 'google-user-1', email: 'alice.citizen@gmail.com' },
      is_new_user: true,
    });
    expect(supabaseStub.calls.from.some((c) => c.table === 'profiles' && c.op === 'insert')).toBe(true);
    const roleInsert = supabaseStub.calls.from.find(
      (c) => c.table === 'user_roles' && c.op === 'insert',
    );
    expect(roleInsert?.payload).toMatchObject({
      user_id: 'google-user-1',
      role: 'citizen',
      is_active: true,
      approval_status: 'APPROVED',
    });
  });

  it('preserves existing pcrn_l1 role across Google + OTP login and returns is_new_user=false', async () => {
    supabaseStub.onRpc('lookup_google_identity_account', () => ({
      data: [{ match_type: 'GOOGLE_SUB', matched_user_id: 'l1-user-9', matched_email: 'responder@gmail.com', email_confirmed: true, existing_google_sub: 'google-sub-123' }],
      error: null,
    }));
    supabaseStub.onTable('profiles', () => ({
      data: { id: 'l1-user-9', full_name: 'Existing Responder' },
      error: null,
    }));
    supabaseStub.onTable('user_roles', () => ({
      data: [{ role: 'pcrn_l1', is_active: true, approval_status: 'APPROVED' }],
      error: null,
    }));
    supabaseStub.setVerifyOtpHandler(async () => ({
      data: {
        session: { access_token: 'supa-access-l1', refresh_token: 'supa-ref-l1', expires_at: 9999999999 },
        user: { id: 'l1-user-9', email: 'responder@gmail.com' },
      },
      error: null,
    }));

    const googleRes = await request(app)
      .post('/api/auth/google')
      .send({ id_token: signGoogleJwt({ email: 'responder@gmail.com' }) });
    expect(googleRes.status).toBe(200);
    expect(googleRes.body.otp_required).toBe(true);

    const verifyRes = await request(app)
      .post('/api/auth/otp/verify')
      .send({ challenge_token: googleRes.body.challenge_token, otp: sentEmails[0]!.otp });

    expect(verifyRes.status).toBe(200);
    expect(verifyRes.body.is_new_user).toBe(false);
    expect(verifyRes.body.access_token).toBe('supa-access-l1');
    expect(supabaseStub.calls.from.find((c) => c.table === 'user_roles' && c.op === 'insert')).toBeUndefined();
  });

  it('safely links confirmed password accounts ONLY after OTP verify, and blocks sub/unconfirmed/demo conflicts (409) & pending roles (403)', async () => {
    // 1. Confirmed legacy password account can initiate verified-OTP Google linking without early metadata mutation
    supabaseStub.onRpc('lookup_google_identity_account', () => ({
      data: [{ match_type: 'CONFLICT_PASSWORD_ACCOUNT', matched_user_id: 'pw-user-1', matched_email: 'pw@gmail.com', email_confirmed: true, existing_google_sub: null }],
      error: null,
    }));
    supabaseStub.onTable('profiles', () => ({
      data: { id: 'pw-user-1', full_name: 'Legacy Password User' },
      error: null,
    }));
    supabaseStub.onTable('user_roles', () => ({
      data: [{ role: 'pcrn_l1', is_active: true, approval_status: 'APPROVED' }],
      error: null,
    }));
    supabaseStub.setGetUserByIdHandler(async (uid) => ({
      data: { user: { id: uid, email: 'pw@gmail.com', user_metadata: { full_name: 'Legacy Password User' } } },
      error: null,
    }));
    supabaseStub.setVerifyOtpHandler(async () => ({
      data: {
        session: { access_token: 'supa-access-linked', refresh_token: 'supa-ref-linked', expires_at: 9999999999 },
        user: { id: 'pw-user-1', email: 'pw@gmail.com' },
      },
      error: null,
    }));

    const linkInitRes = await request(app)
      .post('/api/auth/google')
      .send({ id_token: signGoogleJwt({ email: 'pw@gmail.com', sub: 'google-sub-pw-1' }) });
    expect(linkInitRes.status).toBe(200);
    expect(linkInitRes.body.otp_required).toBe(true);
    expect(linkInitRes.body.account_linking_pending).toBe(true);
    expect(supabaseStub.calls.userUpdates).toHaveLength(0);
    expect(sentEmails.length).toBe(1);

    const linkVerifyRes = await request(app)
      .post('/api/auth/otp/verify')
      .send({ challenge_token: linkInitRes.body.challenge_token, otp: sentEmails[0]!.otp });
    expect(linkVerifyRes.status).toBe(200);
    expect(linkVerifyRes.body.account_linked).toBe(true);
    expect(linkVerifyRes.body.is_new_user).toBe(false);
    expect(supabaseStub.calls.userUpdates).toHaveLength(1);
    expect(supabaseStub.calls.userUpdates[0]!.userId).toBe('pw-user-1');
    expect(supabaseStub.calls.userUpdates[0]!.attrs.user_metadata).toMatchObject({
      full_name: 'Legacy Password User',
      google_sub: 'google-sub-pw-1',
      auth_provider: 'google',
    });
    expect(supabaseStub.calls.from.find((c) => c.table === 'user_roles' && c.op === 'insert')).toBeUndefined();

    // 2. Conflicting sub, unconfirmed email, and @nirikshan.demo accounts return 409 before sending OTP
    sentEmails = [];
    supabaseStub.onRpc('lookup_google_identity_account', () => ({
      data: [{ match_type: 'CONFLICT_OTHER_GOOGLE_SUB', matched_user_id: 'pw-user-1', matched_email: 'pw@gmail.com', email_confirmed: true, existing_google_sub: 'other-sub-999' }],
      error: null,
    }));
    const otherSubRes = await request(app)
      .post('/api/auth/google')
      .send({ id_token: signGoogleJwt({ email: 'pw@gmail.com' }) });
    expect(otherSubRes.status).toBe(409);

    supabaseStub.onRpc('lookup_google_identity_account', () => ({
      data: [{ match_type: 'CONFLICT_UNCONFIRMED_EMAIL', matched_user_id: 'unconf-1', matched_email: 'unconf@gmail.com', email_confirmed: false, existing_google_sub: null }],
      error: null,
    }));
    const unconfRes = await request(app)
      .post('/api/auth/google')
      .send({ id_token: signGoogleJwt({ email: 'unconf@gmail.com' }) });
    expect(unconfRes.status).toBe(409);

    supabaseStub.onRpc('lookup_google_identity_account', () => ({
      data: [{ match_type: 'CONFLICT_PASSWORD_ACCOUNT', matched_user_id: 'demo-1', matched_email: 'citizen@nirikshan.demo', email_confirmed: true, existing_google_sub: null }],
      error: null,
    }));
    const demoConflictRes = await request(app)
      .post('/api/auth/google')
      .send({ id_token: signGoogleJwt({ email: 'citizen@nirikshan.demo' }) });
    expect(demoConflictRes.status).toBe(409);
    expect(sentEmails.length).toBe(0);

    // 3. Inactive / unapproved roles return 403 before sending OTP
    supabaseStub.onRpc('lookup_google_identity_account', () => ({
      data: [{ match_type: 'GOOGLE_SUB', matched_user_id: 'pending-user-2', matched_email: 'pending@gmail.com', email_confirmed: true, existing_google_sub: 'google-sub-123' }],
      error: null,
    }));
    supabaseStub.onTable('user_roles', () => ({
      data: [{ role: 'pcrn_l1', is_active: false, approval_status: 'PENDING' }],
      error: null,
    }));

    const pendingRes = await request(app)
      .post('/api/auth/google')
      .send({ id_token: signGoogleJwt({ email: 'pending@gmail.com' }) });

    expect(pendingRes.status).toBe(403);
    expect(pendingRes.body.error).toContain('no active approved role');
    expect(sentEmails.length).toBe(0);
  });
});
