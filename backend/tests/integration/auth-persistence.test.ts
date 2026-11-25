import crypto from 'node:crypto';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import dotenv from 'dotenv';
import pg from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.js';
import { env } from '../../src/config/env.js';
import { setEmailSenderForTest } from '../../src/services/email.service.js';
import { clearGoogleJwksCache } from '../../src/utils/google-auth.js';
import { admin } from '../../src/utils/supabase.js';

dotenv.config({ path: path.resolve(process.cwd(), '.env') });

const connStr = process.env.DIRECT_URL || process.env.DATABASE_URL;
const canRunLiveAuthTests = Boolean(
  connStr &&
    !connStr.includes('placeholder') &&
    process.env.SUPABASE_URL &&
    !process.env.SUPABASE_URL.includes('placeholder') &&
    process.env.SUPABASE_SERVICE_ROLE_KEY &&
    !process.env.SUPABASE_SERVICE_ROLE_KEY.includes('placeholder'),
);

const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', {
  modulusLength: 2048,
});
const testJwk = {
  ...(publicKey.export({ format: 'jwk' }) as Record<string, unknown>),
  kid: 'phase8-google-kid',
  alg: 'RS256',
  use: 'sig',
};

function signMockGoogleJwt(
  clientId: string,
  overrides: Record<string, unknown> = {},
): string {
  const nowSec = Math.floor(Date.now() / 1000);
  const header = { alg: 'RS256', typ: 'JWT', kid: 'phase8-google-kid' };
  const payload = {
    iss: 'https://accounts.google.com',
    aud: clientId,
    sub: `sub-p8-${randomUUID().slice(0, 8)}`,
    email: 'phase8-default@gmail.com',
    email_verified: true,
    name: 'Phase8 Persistence Citizen',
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

describe.skipIf(!canRunLiveAuthTests)(
  'Phase 8: Persistent Google + Gmail OTP Auth, Session Lifecycle, Multi-Device & RBAC (Live Supabase)',
  () => {
    const app = createApp();
    const poolConfig = { connectionString: connStr, connectionTimeoutMillis: 15000 };

    const uniqueTag = randomUUID().slice(0, 8);
    const testEmail = `phase8.${uniqueTag}@gmail.com`;
    const testGoogleSub = `phase8-sub-${uniqueTag}`;
    const testMobile = '9988776655';
    const googleClientId =
      process.env.GOOGLE_CLIENT_ID ||
      env.GOOGLE_CLIENT_ID ||
      '49036102086-phase8client.apps.googleusercontent.com';
    const originalGoogleClientId = process.env.GOOGLE_CLIENT_ID;
    const originalFetch = globalThis.fetch;

    let sentEmails: Array<{ to: string; otp: string; ttlMinutes: number }> = [];
    let createdUserId: string | null = null;
    let firstAccessToken = '';
    let firstRefreshToken = '';
    let secondAccessToken = '';
    let baselineAuthUsersCount = 0;

    async function completeGoogleOtpLogin(email: string, sub: string) {
      sentEmails = [];
      const googleRes = await request(app)
        .post('/api/auth/google')
        .send({ id_token: signMockGoogleJwt(googleClientId, { email, sub, name: 'Phase8 Persistence Citizen' }) });
      expect(googleRes.status).toBe(200);
      expect(googleRes.body.otp_required).toBe(true);
      expect(googleRes.body.access_token).toBeUndefined();
      expect(sentEmails.length).toBe(1);

      return request(app)
        .post('/api/auth/otp/verify')
        .send({ challenge_token: googleRes.body.challenge_token, otp: sentEmails[0]!.otp });
    }

    beforeAll(async () => {
      const client = new pg.Client(poolConfig);
      await client.connect();
      try {
        const res = await client.query<{ cnt: number }>('select count(*)::int as cnt from auth.users');
        baselineAuthUsersCount = res.rows[0]?.cnt ?? 0;
      } finally {
        await client.end();
      }

      clearGoogleJwksCache();
      process.env.GOOGLE_CLIENT_ID = googleClientId;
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
        return { delivered: true, provider: 'mock', messageId: `p8-${sentEmails.length}` };
      });
    });

    afterAll(async () => {
      setEmailSenderForTest(null);
      process.env.GOOGLE_CLIENT_ID = originalGoogleClientId;
      globalThis.fetch = originalFetch;

      if (!canRunLiveAuthTests || !createdUserId) return;
      const client = new pg.Client(poolConfig);
      await client.connect();
      try {
        await client.query('delete from public.email_otp_challenges where email_normalized = $1', [testEmail]);
        await client.query('delete from public.audit_logs where actor_id = $1 or entity_id = $1', [createdUserId]);
        await client.query('delete from public.notifications where user_id = $1', [createdUserId]);
        await client.query('delete from public.responder_profiles where user_id = $1', [createdUserId]);
        await client.query('delete from public.user_roles where user_id = $1', [createdUserId]);
        await client.query('delete from public.profiles where id = $1', [createdUserId]);
      } finally {
        await client.end();
      }
      await admin.auth.admin.deleteUser(createdUserId).catch(() => {});
    });

    it('Scenario 1: rejects legacy password routes (410) and provisions Google + OTP user cleanly', async () => {
      const [disLogin, disReg] = await Promise.all([
        request(app).post('/api/auth/login').send({ email: testEmail, password: 'Password123!' }),
        request(app).post('/api/auth/register').send({ email: testEmail }),
      ]);
      expect(disLogin.status).toBe(410);
      expect(disReg.status).toBe(410);

      const verifyRes = await completeGoogleOtpLogin(testEmail, testGoogleSub);
      expect(verifyRes.status).toBe(200);
      expect(verifyRes.body.is_new_user).toBe(true);
      expect(typeof verifyRes.body.access_token).toBe('string');
      expect(typeof verifyRes.body.refresh_token).toBe('string');

      createdUserId = verifyRes.body.user.id;
      firstAccessToken = verifyRes.body.access_token;
      firstRefreshToken = verifyRes.body.refresh_token;

      const client = new pg.Client(poolConfig);
      await client.connect();
      try {
        const authRow = await client.query<{ id: string; email: string }>(
          'select id, email from auth.users where id = $1',
          [createdUserId],
        );
        expect(authRow.rows).toEqual([{ id: createdUserId, email: testEmail }]);

        const profRow = await client.query<{ id: string; full_name: string }>(
          'select id, full_name from public.profiles where id = $1',
          [createdUserId],
        );
        expect(profRow.rows).toEqual([{ id: createdUserId, full_name: 'Phase8 Persistence Citizen' }]);

        const roleRow = await client.query<{
          role: string;
          is_active: boolean;
          approval_status: string;
        }>('select role::text, is_active, approval_status::text from public.user_roles where user_id = $1', [
          createdUserId,
        ]);
        expect(roleRow.rows).toEqual([
          { role: 'citizen', is_active: true, approval_status: 'APPROVED' },
        ]);
      } finally {
        await client.end();
      }
    });

    it('Scenario 2: fetches profile, saves onboarding fields, logs out, and invalidates session', async () => {
      const patchRes = await request(app)
        .patch('/api/profile')
        .set('Authorization', `Bearer ${firstAccessToken}`)
        .send({ mobile_number: testMobile, city_district: 'Pune', state: 'Maharashtra' });
      expect(patchRes.status).toBe(200);

      const profRes = await request(app)
        .get('/api/profile')
        .set('Authorization', `Bearer ${firstAccessToken}`);
      expect(profRes.status).toBe(200);
      expect(profRes.body.id).toBe(createdUserId);
      expect(profRes.body.role).toBe('citizen');
      expect(profRes.body.mobile).toBe(testMobile);

      const logoutRes = await request(app)
        .post('/api/auth/logout')
        .set('Authorization', `Bearer ${firstAccessToken}`);
      expect(logoutRes.status).toBe(204);

      const postLogoutProf = await request(app)
        .get('/api/profile')
        .set('Authorization', `Bearer ${firstAccessToken}`);
      expect(postLogoutProf.status).toBe(401);
    });

    it('Scenarios 3 & 4: same user logs in again via Google + OTP, persists profile edits, and restores/refreshes session', async () => {
      const reloginRes = await completeGoogleOtpLogin(testEmail.toUpperCase(), testGoogleSub);

      expect(reloginRes.status).toBe(200);
      expect(reloginRes.body.is_new_user).toBe(false);
      expect(reloginRes.body.user.id).toBe(createdUserId);
      secondAccessToken = reloginRes.body.access_token;
      const secondRefreshToken = reloginRes.body.refresh_token;

      const patchRes = await request(app)
        .patch('/api/profile')
        .set('Authorization', `Bearer ${secondAccessToken}`)
        .send({ city_district: 'Nagpur' });
      expect(patchRes.status).toBe(200);

      // Simulate page refresh (token re-hydrates /profile + /auth/refresh)
      const refreshRes = await request(app)
        .post('/api/auth/refresh')
        .send({ refresh_token: secondRefreshToken });
      expect(refreshRes.status).toBe(200);
      expect(typeof refreshRes.body.access_token).toBe('string');
      secondAccessToken = refreshRes.body.access_token;

      const restoredProf = await request(app)
        .get('/api/profile')
        .set('Authorization', `Bearer ${secondAccessToken}`);
      expect(restoredProf.status).toBe(200);
      expect(restoredProf.body).toMatchObject({
        id: createdUserId,
        email: testEmail,
        mobile: testMobile,
        city: 'Nagpur',
        state: 'Maharashtra',
        role: 'citizen',
      });
    });

    it('Scenarios 5 & 9: another-device Google + OTP login retrieves persisted updates without duplicating profiles or roles', async () => {
      const otherDeviceRes = await completeGoogleOtpLogin(testEmail, testGoogleSub);

      expect(otherDeviceRes.status).toBe(200);
      expect(otherDeviceRes.body.user.id).toBe(createdUserId);

      const otherDeviceProfile = await request(app)
        .get('/api/profile')
        .set('Authorization', `Bearer ${otherDeviceRes.body.access_token}`);
      expect(otherDeviceProfile.status).toBe(200);
      expect(otherDeviceProfile.body.city).toBe('Nagpur');

      const client = new pg.Client(poolConfig);
      await client.connect();
      try {
        const counts = await client.query<{ profiles_cnt: number; roles_cnt: number }>(
          `select
             (select count(*)::int from public.profiles where id = $1) as profiles_cnt,
             (select count(*)::int from public.user_roles where user_id = $1 and role = 'citizen') as roles_cnt`,
          [createdUserId],
        );
        expect(counts.rows[0]).toEqual({ profiles_cnt: 1, roles_cnt: 1 });
      } finally {
        await client.end();
      }
    });

    it('Scenarios 7 & 8: rejects conflicting Google identity (409) and expired/invalid tokens or refresh tokens', async () => {
      sentEmails = [];
      const conflictGoogleRes = await request(app)
        .post('/api/auth/google')
        .send({ id_token: signMockGoogleJwt(googleClientId, { email: testEmail, sub: `other-${uniqueTag}` }) });
      expect(conflictGoogleRes.status).toBe(409);
      expect(sentEmails.length).toBe(0);

      const badJwtRes = await request(app)
        .get('/api/profile')
        .set('Authorization', 'Bearer expired.invalid.jwt');
      expect(badJwtRes.status).toBe(401);

      const revokedRefreshRes = await request(app)
        .post('/api/auth/refresh')
        .send({ refresh_token: `${firstRefreshToken}-invalid` });
      expect(revokedRefreshRes.status).toBe(401);
    });

    it('Scenarios 10 & 11: blocks citizen from privileged portals and keeps pending L1 applications unprivileged', async () => {
      for (const route of [
        '/api/dashboard/l1',
        '/api/dashboard/l2',
        '/api/dashboard/l3',
        '/api/dashboard/ngo',
        '/api/admin/overview',
        '/api/responders/queue',
      ]) {
        const res = await request(app)
          .get(route)
          .set('Authorization', `Bearer ${secondAccessToken}`);
        expect(res.status).toBe(403);
      }

      // Citizen submits L1 application -> PENDING, is_active = false -> still blocked from L1 APIs
      const l1ApplyRes = await request(app)
        .post('/api/l1/register')
        .set('Authorization', `Bearer ${secondAccessToken}`)
        .send({
          id_type: 'Aadhaar',
          id_number: '1234-5678',
          motivation: 'Community protection verification',
          availability: ['Morning'],
          response_radius_km: 5,
          emergency_contact: {
            name: 'Emergency Contact',
            relationship: 'Parent',
            phone: '9876543210',
          },
          code_of_conduct_accepted: true,
        });
      expect(l1ApplyRes.status).toBe(201);

      const client = new pg.Client(poolConfig);
      await client.connect();
      try {
        const roleRow = await client.query<{ is_active: boolean; approval_status: string }>(
          `select is_active, approval_status::text
           from public.user_roles
           where user_id = $1 and role = 'pcrn_l1'`,
          [createdUserId],
        );
        expect(roleRow.rows).toEqual([{ is_active: false, approval_status: 'PENDING' }]);
      } finally {
        await client.end();
      }

      const l1AfterApply = await request(app)
        .get('/api/dashboard/l1')
        .set('Authorization', `Bearer ${secondAccessToken}`);
      expect(l1AfterApply.status).toBe(403);
    });

    it('Scenario 12: pre-existing consolidated accounts remain intact without orphaned profiles or roles', async () => {
      const client = new pg.Client(poolConfig);
      await client.connect();
      try {
        const check = await client.query<{
          total_users: number;
          orphan_profiles: number;
          missing_profiles: number;
          missing_roles: number;
        }>(`
          select
            (select count(*)::int from auth.users) as total_users,
            (select count(*)::int from public.profiles p where not exists (select 1 from auth.users u where u.id = p.id)) as orphan_profiles,
            (select count(*)::int from auth.users u where not exists (select 1 from public.profiles p where p.id = u.id)) as missing_profiles,
            (select count(*)::int from auth.users u where not exists (select 1 from public.user_roles r where r.user_id = u.id)) as missing_roles
        `);
        expect(check.rows[0]?.total_users).toBeGreaterThanOrEqual(baselineAuthUsersCount);
        expect(check.rows[0]?.orphan_profiles).toBe(0);
        expect(check.rows[0]?.missing_profiles).toBe(0);
        expect(check.rows[0]?.missing_roles).toBe(0);
      } finally {
        await client.end();
      }
    });
  },
);
