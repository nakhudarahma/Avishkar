import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';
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

describe('Authentication, token revocation, per-request auth clients, and multi-role RBAC', () => {
  const app = createApp();

  beforeEach(() => {
    supabaseStub.reset();
    setEmailSenderForTest(async () => ({
      delivered: true,
      provider: 'mock',
      messageId: 'unit-auth-msg',
    }));
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  it('serves identical API routes under both /api and /api/v1 prefixes', async () => {
    const [rApi, rV1] = await Promise.all([
      request(app).get('/api/health'),
      request(app).get('/api/v1/health'),
    ]);

    expect(rApi.status).toBe(200);
    expect(rV1.status).toBe(200);
    expect(rApi.body).toMatchObject({ ok: true, status: 'healthy' });
    expect(rV1.body).toMatchObject({ ok: true, status: 'healthy' });
  });

  it('runs requireAuth once per request on protected admin routes and returns 404 for unknown routes', async () => {
    supabaseStub.setAuthUserResolver(async () => ({
      data: { user: { id: 'user-1', email: 'u1@example.com' } },
      error: null,
    }));
    supabaseStub.onTable('user_roles', () => ({ data: [{ role: 'admin' }], error: null }));
    supabaseStub.onTable('cases', () => ({ data: null, count: 0, error: null }));

    const adminRes = await request(app)
      .get('/api/admin/overview')
      .set('Authorization', 'Bearer admin-jwt');
    expect(adminRes.status).toBe(200);
    expect(supabaseStub.admin.auth.getUser).toHaveBeenCalledTimes(1);

    supabaseStub.onTable('user_roles', () => ({ data: [{ role: 'citizen' }], error: null }));
    const notFoundRes = await request(app)
      .get('/api/does-not-exist')
      .set('Authorization', 'Bearer citizen-jwt');
    expect(notFoundRes.status).toBe(404);
  });

  it('rejects unauthenticated requests with 401 before reaching protected routes', async () => {
    const res = await request(app).get('/api/profile');
    expect(res.status).toBe(401);
    expect(res.body.error).toContain('Authentication required');
  });

  it('rejects accounts with no active approved roles with 403', async () => {
    supabaseStub.setAuthUserResolver(async () => ({
      data: { user: { id: 'pending-user', email: 'pending@example.com' } },
      error: null,
    }));
    supabaseStub.onTable('user_roles', () => ({ data: [], error: null }));

    const res = await request(app)
      .get('/api/profile')
      .set('Authorization', 'Bearer valid-jwt-token');

    expect(res.status).toBe(403);
    expect(res.body.error).toContain('no active approved role');
  });

  it('supports multi-role actors across both primary and secondary approved roles', async () => {
    supabaseStub.setAuthUserResolver(async () => ({
      data: { user: { id: 'multi-user', email: 'multi@example.com' } },
      error: null,
    }));
    supabaseStub.onTable('user_roles', () => ({
      data: [{ role: 'pcrn_l1' }, { role: 'citizen' }],
      error: null,
    }));
    supabaseStub.onTable('profiles', () => ({
      data: {
        id: 'multi-user',
        full_name: 'Multi Role User',
        mobile_number: '+911111100001',
        city_district: 'Mumbai',
        state: 'MH',
      },
      error: null,
    }));
    supabaseStub.onTable('cases', (ctx) => {
      if (ctx.op === 'insert') {
        return { data: { id: 'case-1', case_code: 'NR-MULTI001', status: 'SUBMITTED' }, error: null };
      }
      return { data: { id: 'case-1' }, error: null };
    });

    // Primary role pcrn_l1 passes L1 dashboard check
    const l1Res = await request(app)
      .get('/api/dashboard/l1')
      .set('Authorization', 'Bearer multi-token');
    expect(l1Res.status).toBe(200);

    // Secondary role citizen still passes citizen-only POST /cases route guard
    const createRes = await request(app)
      .post('/api/v1/cases')
      .set('Authorization', 'Bearer multi-token')
      .send({
        child_description: 'Minor spotted alone outside station platform late evening.',
        latitude: 19.076,
        longitude: 72.8777,
        emergency_level: 'STANDARD',
        assistance_types: ['PCRN'],
      });
    expect(createRes.status).toBe(201);
  });

  it('revokes session via admin.auth.admin.signOut on POST /auth/logout', async () => {
    supabaseStub.setAuthUserResolver(async () => ({
      data: { user: { id: 'citizen-1', email: 'c@example.com' } },
      error: null,
    }));
    supabaseStub.onTable('user_roles', () => ({ data: [{ role: 'citizen' }], error: null }));

    const res = await request(app)
      .post('/api/auth/logout')
      .set('Authorization', 'Bearer session-jwt-99');

    expect(res.status).toBe(204);
    expect(supabaseStub.calls.signOuts).toEqual([{ jwt: 'session-jwt-99' }]);
  });

  it('returns 410 Gone on disabled password login, registration, and password-reset endpoints', async () => {
    const [loginRes, registerRes, resetRes, resetConfirmRes] = await Promise.all([
      request(app).post('/api/auth/login').send({ email: 'a@example.com', password: 'pw1' }),
      request(app).post('/api/auth/register').send({ email: 'b@example.com', password: 'pw2' }),
      request(app).post('/api/auth/password-reset').send({ email: 'a@example.com' }),
      request(app).post('/api/auth/password-reset/confirm').send({ password: 'newpassword1' }),
    ]);

    expect(loginRes.status).toBe(410);
    expect(registerRes.status).toBe(410);
    expect(resetRes.status).toBe(410);
    expect(resetConfirmRes.status).toBe(410);
    expect(loginRes.body.access_token).toBeUndefined();
    expect(supabaseStub.calls.authLogins).toHaveLength(0);
  });
});
