import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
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

describe('POST /api/auth/demo-login & mandatory OTP preservation', () => {
  const app = createApp();
  const originalAllowDemo = process.env.ALLOW_DEMO_LOGIN;
  const originalNodeEnv = process.env.NODE_ENV;

  beforeEach(() => {
    supabaseStub.reset();
    delete process.env.ALLOW_DEMO_LOGIN;
    process.env.NODE_ENV = 'test';
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    if (originalAllowDemo === undefined) delete process.env.ALLOW_DEMO_LOGIN;
    else process.env.ALLOW_DEMO_LOGIN = originalAllowDemo;
    if (originalNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = originalNodeEnv;
    setEmailSenderForTest(null);
  });

  it('rejects disallowed roles such as admin and arbitrary emails', async () => {
    const adminAttempt = await request(app)
      .post('/api/auth/demo-login')
      .send({ role: 'admin' });
    expect(adminAttempt.status).toBe(400);

    const extraFieldAttempt = await request(app)
      .post('/api/auth/demo-login')
      .send({ role: 'citizen', email: 'realuser@gmail.com' });
    expect(extraFieldAttempt.status).toBe(400);
  });

  it('blocks demo-login with 403 when disabled or in production without explicit opt-in', async () => {
    process.env.ALLOW_DEMO_LOGIN = 'false';
    const disabledRes = await request(app)
      .post('/api/auth/demo-login')
      .send({ role: 'citizen' });
    expect(disabledRes.status).toBe(403);

    delete process.env.ALLOW_DEMO_LOGIN;
    process.env.NODE_ENV = 'production';
    const prodRes = await request(app)
      .post('/api/auth/demo-login')
      .send({ role: 'citizen' });
    expect(prodRes.status).toBe(403);
  });

  it('issues a real Supabase session for allowlisted @nirikshan.demo roles when enabled', async () => {
    supabaseStub.setGenerateLinkHandler(async ({ email }) => ({
      data: {
        properties: { hashed_token: 'demo-magic-hash' },
        user: { id: 'demo-l1-id', email },
      },
      error: null,
    }));
    supabaseStub.onTable('user_roles', () => ({
      data: { role: 'pcrn_l1', is_active: true, approval_status: 'APPROVED' },
      error: null,
    }));
    supabaseStub.onTable('responder_locations', () => ({ data: [], error: null }));
    supabaseStub.setVerifyOtpHandler(async () => ({
      data: {
        session: {
          access_token: 'demo-access-jwt',
          refresh_token: 'demo-refresh-jwt',
          expires_at: 9999999999,
        },
        user: { id: 'demo-l1-id', email: 'pcrn1@nirikshan.demo' },
      },
      error: null,
    }));

    const res = await request(app)
      .post('/api/auth/demo-login')
      .send({ role: 'pcrn_l1' });

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      access_token: 'demo-access-jwt',
      refresh_token: 'demo-refresh-jwt',
      demo_role: 'pcrn_l1',
      is_demo: true,
      user: { id: 'demo-l1-id', email: 'pcrn1@nirikshan.demo' },
    });
  });

  it('keeps /api/auth/login disabled (410) and never relaxes Google auth OTP validation when demo-login is enabled', async () => {
    const loginRes = await request(app)
      .post('/api/auth/login')
      .send({ email: 'realuser@gmail.com', password: 'Password123!' });
    expect(loginRes.status).toBe(410);
    expect(loginRes.body.access_token).toBeUndefined();

    const googleInvalid = await request(app)
      .post('/api/auth/google')
      .send({ id_token: 'invalid-token-value-1234567890' });
    expect([401, 503]).toContain(googleInvalid.status);
    expect(googleInvalid.body.access_token).toBeUndefined();
  });
});
