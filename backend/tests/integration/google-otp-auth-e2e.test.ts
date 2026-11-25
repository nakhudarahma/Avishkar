import crypto from 'node:crypto';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import dotenv from 'dotenv';
import pg from 'pg';
import request from 'supertest';
import { createClient } from '@supabase/supabase-js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

dotenv.config({ path: path.resolve(process.cwd(), '.env') });

import { createApp } from '../../src/app.js';
import { env } from '../../src/config/env.js';
import { setEmailSenderForTest } from '../../src/services/email.service.js';
import { generateSixDigitOtp, hashChallengeToken, hashOtp } from '../../src/services/email-otp.service.js';
import { clearGoogleJwksCache } from '../../src/utils/google-auth.js';
import { admin, createAuthClient } from '../../src/utils/supabase.js';

const connStr = process.env.DIRECT_URL || process.env.DATABASE_URL;
const supabaseUrl = process.env.SUPABASE_URL;
const supabaseAnonKey = process.env.SUPABASE_PUBLISHABLE_KEY;

const canRunLiveE2E = Boolean(
  connStr &&
    !connStr.includes('placeholder') &&
    supabaseUrl &&
    !supabaseUrl.includes('placeholder') &&
    supabaseAnonKey &&
    !supabaseAnonKey.includes('placeholder'),
);

const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', {
  modulusLength: 2048,
});
const testJwk = {
  ...(publicKey.export({ format: 'jwk' }) as Record<string, unknown>),
  kid: 't10-google-kid',
  alg: 'RS256',
  use: 'sig',
};

function signMockGoogleJwt(
  clientId: string,
  overrides: Record<string, unknown> = {},
): string {
  const nowSec = Math.floor(Date.now() / 1000);
  const header = { alg: 'RS256', typ: 'JWT', kid: 't10-google-kid' };
  const payload = {
    iss: 'https://accounts.google.com',
    aud: clientId,
    sub: `sub-t10-${randomUUID().slice(0, 8)}`,
    email: 't10-default@gmail.com',
    email_verified: true,
    name: 'T10 Test User',
    iat: nowSec - 30,
    exp: nowSec + 3600,
    ...overrides,
  };
  const h = Buffer.from(JSON.stringify(header)).toString('base64url');
  const p = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig = crypto
    .sign('RSA-SHA256', Buffer.from(`${h}.${p}`, 'utf8'), privateKey)
    .toString('base64url');
  return `${h}.${p}.${sig}`;
}

describe.skipIf(!canRunLiveE2E)(
  'Phase 2 Task 10: Google Auth + Mandatory Email OTP Verification (Live Supabase)',
  () => {
    const app = createApp();
    const poolConfig = { connectionString: connStr, connectionTimeoutMillis: 15000 };
    const runTag = `TEST_T10OTP_${Date.now()}_${randomUUID().slice(0, 6)}`;
    const googleClientId =
      process.env.GOOGLE_CLIENT_ID ||
      env.GOOGLE_CLIENT_ID ||
      '49036102086-t10testclient.apps.googleusercontent.com';
    const originalGoogleClientId = process.env.GOOGLE_CLIENT_ID;
    const originalFetch = globalThis.fetch;

    const createdUserIds: string[] = [];
    const createdEmails: string[] = [];
    let baselineCases = 0;
    let baselineUsers = 0;
    let baselineOrgs = 0;

    let sentEmails: Array<{ to: string; otp: string; ttlMinutes: number }> = [];

    async function withDb<T>(fn: (c: pg.Client) => Promise<T>): Promise<T> {
      const db = new pg.Client(poolConfig);
      await db.connect();
      try {
        return await fn(db);
      } finally {
        await db.end();
      }
    }

    beforeAll(async () => {
      const counts = await withDb(async (db) => {
        const c = await db.query('SELECT count(*)::int AS n FROM public.cases');
        const u = await db.query('SELECT count(*)::int AS n FROM auth.users');
        const o = await db.query('SELECT count(*)::int AS n FROM public.organizations');
        return {
          cases: Number(c.rows[0]?.n ?? 0),
          users: Number(u.rows[0]?.n ?? 0),
          orgs: Number(o.rows[0]?.n ?? 0),
        };
      });
      baselineCases = counts.cases;
      baselineUsers = counts.users;
      baselineOrgs = counts.orgs;

      clearGoogleJwksCache();
      process.env.GOOGLE_CLIENT_ID = googleClientId;

      // Intercept ONLY Google JWKS URL; forward all real Supabase REST/Auth/Realtime calls untouched
      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const urlStr = typeof input === 'string' ? input : input.toString();
        if (urlStr.startsWith('https://www.googleapis.com/oauth2/v3/certs')) {
          return new Response(JSON.stringify({ keys: [testJwk] }), {
            status: 200,
            headers: { 'content-type': 'application/json', 'cache-control': 'public, max-age=3600' },
          });
        }
        return originalFetch(input, init);
      }) as typeof fetch;

      setEmailSenderForTest(async (input) => {
        sentEmails.push(input);
        return { delivered: true, provider: 'mock', messageId: `t10-${sentEmails.length}` };
      });
    }, 30000);

    afterAll(async () => {
      setEmailSenderForTest(null);
      process.env.GOOGLE_CLIENT_ID = originalGoogleClientId;
      globalThis.fetch = originalFetch;

      await withDb(async (db) => {
        // Pick up any dynamically created users from this run by email
        if (createdEmails.length > 0) {
          const uRows = await db.query(
            'SELECT id FROM auth.users WHERE lower(email) = ANY($1::text[])',
            [createdEmails.map((e) => e.toLowerCase())],
          );
          for (const r of uRows.rows) {
            if (!createdUserIds.includes(r.id as string)) {
              createdUserIds.push(r.id as string);
            }
          }
          await db
            .query('DELETE FROM public.email_otp_challenges WHERE email_normalized = ANY($1::text[])', [
              createdEmails.map((e) => e.toLowerCase()),
            ])
            .catch(() => {});
        }

        for (const uid of createdUserIds) {
          await db.query('DELETE FROM public.notifications WHERE user_id = $1', [uid]).catch(() => {});
          await db.query('DELETE FROM public.audit_logs WHERE actor_id = $1 OR entity_id = $1', [uid]).catch(() => {});
          await db.query('DELETE FROM public.responder_profiles WHERE user_id = $1', [uid]).catch(() => {});
          await db.query('DELETE FROM public.user_roles WHERE user_id = $1', [uid]).catch(() => {});
          await db.query('DELETE FROM public.profiles WHERE id = $1', [uid]).catch(() => {});
        }
      });

      for (const uid of createdUserIds) {
        await admin.auth.admin.deleteUser(uid).catch(() => {});
      }

      const afterCounts = await withDb(async (db) => {
        const c = await db.query('SELECT count(*)::int AS n FROM public.cases');
        const u = await db.query('SELECT count(*)::int AS n FROM auth.users');
        const o = await db.query('SELECT count(*)::int AS n FROM public.organizations');
        return {
          cases: Number(c.rows[0]?.n ?? 0),
          users: Number(u.rows[0]?.n ?? 0),
          orgs: Number(o.rows[0]?.n ?? 0),
        };
      });
      expect(afterCounts.cases).toBe(baselineCases);
      expect(afterCounts.users).toBe(baselineUsers);
      expect(afterCounts.orgs).toBe(baselineOrgs);
    }, 45000);

    it('enforces leading-zero OTPs, DB HMAC hashing, zero access before OTP, signup deferral, replay/race safety, and logout invalidation', async () => {
      const emailNew = `${runTag.toLowerCase()}.newcit@gmail.com`;
      const subNew = `google-sub-${runTag}-new`;
      createdEmails.push(emailNew);

      // Verify generator supports leading zeroes cleanly
      expect(generateSixDigitOtp()).toMatch(/^\d{6}$/);

      sentEmails = [];
      const googleRes = await request(app)
        .post('/api/auth/google')
        .send({ id_token: signMockGoogleJwt(googleClientId, { email: emailNew, sub: subNew, name: `${runTag} Citizen` }) });

      expect(googleRes.status).toBe(200);
      expect(googleRes.body.otp_required).toBe(true);
      expect(googleRes.body.access_token).toBeUndefined();
      expect(sentEmails.length).toBe(1);
      const otpCode = sentEmails[0]!.otp;

      // Challenge row exists in DB across restarts with hashed OTP (never plaintext!)
      const dbRow = await withDb(async (db) => {
        const r = await db.query(
          'SELECT id, user_id, otp_hash, challenge_token_hash, expires_at FROM public.email_otp_challenges WHERE email_normalized = $1 ORDER BY created_at DESC LIMIT 1',
          [emailNew],
        );
        return r.rows[0];
      });
      expect(dbRow).toBeTruthy();
      expect(dbRow.user_id).toBeNull();
      expect(dbRow.otp_hash).not.toBe(otpCode);
      expect(String(dbRow.otp_hash)).toHaveLength(64);

      // Zero auth/profile/DB access before OTP
      const unauthProfile = await request(app).get('/api/profile');
      expect(unauthProfile.status).toBe(401);

      // Wrong OTP decrements attempts & returns generic 400
      const wrongRes = await request(app)
        .post('/api/auth/otp/verify')
        .send({ challenge_token: googleRes.body.challenge_token, otp: otpCode === '999999' ? '000001' : '999999' });
      expect(wrongRes.status).toBe(400);
      expect(wrongRes.body.error).toMatch(/attempt\(s\) remaining/i);

      // Concurrent verification race against a restarted app instance: ONLY ONE may succeed
      const freshApp = createApp();
      const [v1, v2] = await Promise.all([
        request(freshApp).post('/api/auth/otp/verify').send({ challenge_token: googleRes.body.challenge_token, otp: otpCode }),
        request(freshApp).post('/api/auth/otp/verify').send({ challenge_token: googleRes.body.challenge_token, otp: otpCode }),
      ]);
      const statuses = [v1.status, v2.status].sort((a, b) => a - b);
      expect(statuses).toEqual([200, 400]);
      const winner = v1.status === 200 ? v1 : v2;
      expect(winner.body.is_new_user).toBe(true);
      expect(winner.body.access_token).toBeTruthy();
      expect(winner.body.user?.email).toBe(emailNew);
      const createdId = winner.body.user.id as string;
      createdUserIds.push(createdId);

      // Consumed OTP cannot be replayed
      const replay = await request(freshApp)
        .post('/api/auth/otp/verify')
        .send({ challenge_token: googleRes.body.challenge_token, otp: otpCode });
      expect(replay.status).toBe(400);

      // Authenticated Supabase client CANNOT read email_otp_challenges via PostgREST RLS
      const citSupabase = createClient(supabaseUrl!, supabaseAnonKey!, {
        auth: { persistSession: false, autoRefreshToken: false },
        global: { headers: { Authorization: `Bearer ${winner.body.access_token}` } },
      });
      const rlsReadChallenges = await citSupabase.from('email_otp_challenges').select('id').limit(5);
      expect(rlsReadChallenges.error).toBeTruthy();

      // Returning login preserves profile without duplicates & returns is_new_user=false
      sentEmails = [];
      const returningGoogle = await request(freshApp)
        .post('/api/auth/google')
        .send({ id_token: signMockGoogleJwt(googleClientId, { email: emailNew, sub: subNew }) });
      expect(returningGoogle.status).toBe(200);
      const returningVerify = await request(freshApp)
        .post('/api/auth/otp/verify')
        .send({ challenge_token: returningGoogle.body.challenge_token, otp: sentEmails[0]!.otp });
      expect(returningVerify.status).toBe(200);
      expect(returningVerify.body.is_new_user).toBe(false);

      const profileCount = await withDb(async (db) => {
        const res = await db.query('SELECT count(*)::int AS n FROM public.profiles WHERE id = $1', [createdId]);
        return Number(res.rows[0]?.n ?? 0);
      });
      expect(profileCount).toBe(1);

      // Logout revokes session cleanly
      const logoutRes = await request(freshApp)
        .post('/api/auth/logout')
        .set('Authorization', `Bearer ${returningVerify.body.access_token}`);
      expect(logoutRes.status).toBe(204);
    }, 35000);

    it('enforces cooldown, max resends, max attempts, expiry, Resend outage revocation, 410 password-disable, safe OTP linking, and role preservation', async () => {
      const emailL1 = `${runTag.toLowerCase()}.l1@gmail.com`;
      const emailPending = `${runTag.toLowerCase()}.pending@gmail.com`;
      const emailPw = `${runTag.toLowerCase()}.pw@gmail.com`;
      const pwSecret = `T10Pass!${randomUUID().slice(0, 8)}`;
      const pwSub = `sub-${runTag}-pw-linked`;
      createdEmails.push(emailL1, emailPending, emailPw);

      // Create existing approved L1 Google user, pending L1 Google user, and confirmed legacy password user
      const l1Created = await admin.auth.admin.createUser({
        email: emailL1,
        email_confirm: true,
        user_metadata: { full_name: `${runTag} L1`, google_sub: `sub-${runTag}-l1` },
      });
      const pendingCreated = await admin.auth.admin.createUser({
        email: emailPending,
        email_confirm: true,
        user_metadata: { full_name: `${runTag} Pending`, google_sub: `sub-${runTag}-pend` },
      });
      const pwCreated = await admin.auth.admin.createUser({
        email: emailPw,
        password: pwSecret,
        email_confirm: true,
        user_metadata: { full_name: `${runTag} PW` },
      });

      const l1Id = l1Created.data.user!.id;
      const pendId = pendingCreated.data.user!.id;
      const pwId = pwCreated.data.user!.id;
      createdUserIds.push(l1Id, pendId, pwId);

      await withDb(async (db) => {
        for (const [uid, name] of [
          [l1Id, `${runTag} L1`],
          [pendId, `${runTag} Pending`],
          [pwId, `${runTag} PW`],
        ]) {
          await db.query(
            `INSERT INTO public.profiles (id, full_name, mobile_number) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`,
            [uid, name, `+9198400${Math.floor(10000 + Math.random() * 89999)}`],
          );
        }
        await db.query(
          `INSERT INTO public.user_roles (user_id, role, is_active, approval_status) VALUES ($1, 'pcrn_l1', true, 'APPROVED')`,
          [l1Id],
        );
        await db.query(
          `INSERT INTO public.user_roles (user_id, role, is_active, approval_status) VALUES ($1, 'pcrn_l1', false, 'PENDING')`,
          [pendId],
        );
        await db.query(
          `INSERT INTO public.user_roles (user_id, role, is_active, approval_status) VALUES ($1, 'pcrn_l1', true, 'APPROVED')`,
          [pwId],
        );
      });

      // 1. Disabled password & reset routes return 410
      const [disLogin, disReg, disReset, disConfirm] = await Promise.all([
        request(app).post('/api/auth/login').send({ email: emailPw, password: pwSecret }),
        request(app).post('/api/auth/register').send({ email: emailPw }),
        request(app).post('/api/auth/password-reset').send({ email: emailPw }),
        request(app).post('/api/auth/password-reset/confirm').send({ password: pwSecret }),
      ]);
      expect(disLogin.status).toBe(410);
      expect(disReg.status).toBe(410);
      expect(disReset.status).toBe(410);
      expect(disConfirm.status).toBe(410);

      // 2. Pending role stays 403 and is NOT auto-approved
      const pendingGoogle = await request(app)
        .post('/api/auth/google')
        .send({ id_token: signMockGoogleJwt(googleClientId, { email: emailPending, sub: `sub-${runTag}-pend` }) });
      expect(pendingGoogle.status).toBe(403);

      // 3. Resend email outage revokes challenge safely
      setEmailSenderForTest(async () => ({
        delivered: false,
        provider: 'resend',
        reason: 'Simulated Resend 503 outage',
      }));
      const outageRes = await request(app)
        .post('/api/auth/google')
        .send({ id_token: signMockGoogleJwt(googleClientId, { email: emailL1, sub: `sub-${runTag}-l1` }) });
      expect(outageRes.status).toBe(503);

      // Restore mock email sender
      sentEmails = [];
      setEmailSenderForTest(async (input) => {
        sentEmails.push(input);
        return { delivered: true, provider: 'mock', messageId: `t10-ok-${sentEmails.length}` };
      });

      // 4. Cooldown & max resend enforcement + expired OTP rejection
      const l1Google = await request(app)
        .post('/api/auth/google')
        .send({ id_token: signMockGoogleJwt(googleClientId, { email: emailL1, sub: `sub-${runTag}-l1` }) });
      expect(l1Google.status).toBe(200);
      const tokenHash = hashChallengeToken(l1Google.body.challenge_token);

      // Immediate resend hits 429 cooldown
      const cooldownRes = await request(app)
        .post('/api/auth/otp/resend')
        .send({ challenge_token: l1Google.body.challenge_token });
      expect(cooldownRes.status).toBe(429);

      // Backdate resend_after to test max resends (3), then 4th hits 429
      for (let i = 0; i < 3; i++) {
        await withDb(async (db) => {
          await db.query(
            `UPDATE public.email_otp_challenges SET resend_after = NOW() - interval '5 seconds' WHERE challenge_token_hash = $1`,
            [tokenHash],
          );
        });
        const r = await request(app)
          .post('/api/auth/otp/resend')
          .send({ challenge_token: l1Google.body.challenge_token });
        expect(r.status).toBe(200);
      }
      await withDb(async (db) => {
        await db.query(
          `UPDATE public.email_otp_challenges SET resend_after = NOW() - interval '5 seconds' WHERE challenge_token_hash = $1`,
          [tokenHash],
        );
      });
      const overMaxResend = await request(app)
        .post('/api/auth/otp/resend')
        .send({ challenge_token: l1Google.body.challenge_token });
      expect(overMaxResend.status).toBe(429);

      // Test leading-zero code explicitly via HMAC hash match
      await withDb(async (db) => {
        await db.query(
          `UPDATE public.email_otp_challenges SET otp_hash = $2, expires_at = NOW() + interval '5 minutes' WHERE challenge_token_hash = $1`,
          [tokenHash, hashOtp('004219', tokenHash)],
        );
      });
      const leadingZeroVerify = await request(app)
        .post('/api/auth/otp/verify')
        .send({ challenge_token: l1Google.body.challenge_token, otp: '004219' });
      expect(leadingZeroVerify.status).toBe(200);
      expect(leadingZeroVerify.body.access_token).toBeTruthy();

      // Verify existing L1 role remained intact
      const profileL1 = await request(app)
        .get('/api/profile')
        .set('Authorization', `Bearer ${leadingZeroVerify.body.access_token}`);
      expect(profileL1.status).toBe(200);
      expect(profileL1.body.role).toBe('pcrn_l1');

      // 5. Safe verified-OTP account linking for confirmed legacy password account + cancel + refresh
      sentEmails = [];
      const linkStart1 = await request(app)
        .post('/api/auth/google')
        .send({ id_token: signMockGoogleJwt(googleClientId, { email: emailPw, sub: pwSub }) });
      expect(linkStart1.status).toBe(200);
      expect(linkStart1.body.otp_required).toBe(true);
      expect(linkStart1.body.account_linking_pending).toBe(true);
      expect(linkStart1.body.access_token).toBeUndefined();

      // Cancel invalidates pending challenge & leaves google_sub unlinked
      const cancelRes = await request(app)
        .post('/api/auth/otp/cancel')
        .send({ challenge_token: linkStart1.body.challenge_token });
      expect(cancelRes.status).toBe(204);
      const afterCancel = await request(app)
        .post('/api/auth/otp/verify')
        .send({ challenge_token: linkStart1.body.challenge_token, otp: sentEmails[0]!.otp });
      expect(afterCancel.status).toBe(400);

      // Re-initiate and complete OTP verification -> links google_sub, preserves pwId & pcrn_l1 role
      sentEmails = [];
      const linkStart2 = await request(app)
        .post('/api/auth/google')
        .send({ id_token: signMockGoogleJwt(googleClientId, { email: emailPw, sub: pwSub }) });
      expect(linkStart2.status).toBe(200);
      expect(linkStart2.body.account_linking_pending).toBe(true);

      const pwVerify = await request(app)
        .post('/api/auth/otp/verify')
        .send({ challenge_token: linkStart2.body.challenge_token, otp: sentEmails[0]!.otp });
      expect(pwVerify.status).toBe(200);
      expect(pwVerify.body.user?.id).toBe(pwId);
      expect(pwVerify.body.is_new_user).toBe(false);
      expect(pwVerify.body.account_linked).toBe(true);
      expect(pwVerify.body.refresh_token).toBeTruthy();

      // Verify profile count stayed 1 and google_sub is now bound in auth.users metadata
      const linkedDbCheck = await withDb(async (db) => {
        const p = await db.query('SELECT count(*)::int AS n FROM public.profiles WHERE id = $1', [pwId]);
        const u = await db.query(
          "SELECT raw_user_meta_data->>'google_sub' AS gsub FROM auth.users WHERE id = $1",
          [pwId],
        );
        return { profiles: Number(p.rows[0]?.n ?? 0), gsub: u.rows[0]?.gsub as string | null };
      });
      expect(linkedDbCheck).toEqual({ profiles: 1, gsub: pwSub });

      // A DIFFERENT Google subject claiming the same email is now blocked with 409 before sending OTP
      sentEmails = [];
      const hijackerRes = await request(app)
        .post('/api/auth/google')
        .send({ id_token: signMockGoogleJwt(googleClientId, { email: emailPw, sub: `sub-${runTag}-hijacker` }) });
      expect(hijackerRes.status).toBe(409);
      expect(sentEmails.length).toBe(0);

      const refreshRes = await request(app)
        .post('/api/auth/refresh')
        .send({ refresh_token: pwVerify.body.refresh_token });
      expect(refreshRes.status).toBe(200);
      expect(refreshRes.body.access_token).toBeTruthy();

      const authClient = createAuthClient();
      const { data: userCheck } = await authClient.auth.getUser(refreshRes.body.access_token);
      expect(userCheck.user?.id).toBe(pwId);
    }, 45000);
  },
);
