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
import { hasValidMediaMagicBytes } from '../../src/utils/upload.js';

describe('Security regressions: S-C2, S-H4, upload magic bytes, PostgREST injection, and admin safety', () => {
  const app = createApp();
  const caseId = '66666666-6666-4666-8666-666666666666';

  beforeEach(() => {
    supabaseStub.reset();
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  function asUser(role: string, userId = `u-${role}`) {
    supabaseStub.setAuthUserResolver(async () => ({
      data: { user: { id: userId, email: `${role}@example.com` } },
      error: null,
    }));
    supabaseStub.onTable('user_roles', () => ({ data: [{ role }], error: null }));
  }

  it('S-C2: hides unverified cases from PCRN L3 on GET /cases/:id and blocks professional-update with 409', async () => {
    asUser('pcrn_l3', 'l3-1');
    supabaseStub.onTable('cases', () => ({
      data: { id: caseId, status: 'ACCEPTED', reported_by: 'citizen-other' },
      error: null,
    }));
    supabaseStub.onTable('case_verifications', () => ({
      data: { status: 'NEEDS_SUPPORT' },
      error: null,
    }));

    const getRes = await request(app)
      .get(`/api/cases/${caseId}`)
      .set('Authorization', 'Bearer jwt');
    expect(getRes.status).toBe(404);

    const updateRes = await request(app)
      .post(`/api/cases/${caseId}/professional-update`)
      .set('Authorization', 'Bearer jwt')
      .send({ action: 'REVIEWED', notes: 'Attempt on unverified case' });
    expect(updateRes.status).toBe(409);
  });

  it('S-H4: blocks non-participants from reading or writing GET/POST /cases/:id/chat with 403', async () => {
    asUser('citizen', 'stranger-user');
    supabaseStub.onTable('cases', () => ({
      data: { id: caseId, status: 'VERIFIED', reported_by: 'victim-reporter' },
      error: null,
    }));
    supabaseStub.onTable('case_assignments', () => ({ data: [], error: null }));
    supabaseStub.onTable('case_escalations', () => ({ data: [], error: null }));

    const readRes = await request(app)
      .get(`/api/cases/${caseId}/chat`)
      .set('Authorization', 'Bearer jwt');
    expect(readRes.status).toBe(403);

    const writeRes = await request(app)
      .post(`/api/cases/${caseId}/chat`)
      .set('Authorization', 'Bearer jwt')
      .send({ text: 'Unauthorized chat probe' });
    expect(writeRes.status).toBe(403);
  });

  it('validates media magic bytes to block MIME-spoofed uploads', () => {
    const htmlPayload = Buffer.from('<html><script>alert(1)</script></html>', 'utf8');
    const exePayload = Buffer.from([0x4d, 0x5a, 0x90, 0x00, 0x03, 0, 0, 0, 0, 0, 0, 0]);
    const validJpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1]);
    const validPng = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
    const validWebp = Buffer.from('RIFF\x24\x00\x00\x00WEBP', 'latin1');
    const validMp4 = Buffer.from([0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70, 0x6d, 0x70, 0x34, 0x32]);

    expect(hasValidMediaMagicBytes(htmlPayload, 'image/jpeg')).toBe(false);
    expect(hasValidMediaMagicBytes(exePayload, 'image/png')).toBe(false);
    expect(hasValidMediaMagicBytes(validJpeg, 'image/png')).toBe(false);
    expect(hasValidMediaMagicBytes(validJpeg, 'image/jpeg')).toBe(true);
    expect(hasValidMediaMagicBytes(validPng, 'image/png')).toBe(true);
    expect(hasValidMediaMagicBytes(validWebp, 'image/webp')).toBe(true);
    expect(hasValidMediaMagicBytes(validMp4, 'video/mp4')).toBe(true);
  });

  it('strips PostgREST filter metacharacters in /admin/users/search and protects last admin', async () => {
    asUser('admin', 'admin-1');

    supabaseStub.onTable('profiles', () => ({ data: [{ id: 'target-1' }], error: null }));
    supabaseStub.queueTable('user_roles', () => ({ data: [{ role: 'admin' }], error: null }));
    supabaseStub.queueTable('user_roles', () => ({ data: [], error: null }));

    const searchRes = await request(app)
      .get('/api/admin/users/search?q=alice,id.eq.bad()%25')
      .set('Authorization', 'Bearer jwt');
    expect(searchRes.status).toBe(200);

    const profileQuery = supabaseStub.calls.from.find(
      (c) => c.table === 'profiles' && c.filters.some((f) => f.kind === 'or'),
    );
    const orExpr = String(profileQuery?.filters.find((f) => f.kind === 'or')?.val ?? '');
    expect(orExpr).not.toContain(',id.eq');
    expect(orExpr).not.toContain('(');
    expect(orExpr.split(',').length).toBe(2);

    // Last active admin protection (count = 1)
    supabaseStub.reset();
    asUser('admin', 'admin-1');
    supabaseStub.queueTable('user_roles', () => ({ data: [{ role: 'admin' }], error: null }));
    supabaseStub.queueTable('user_roles', () => ({ data: null, count: 1, error: null }));

    const delRes = await request(app)
      .delete('/api/admin/users/77777777-7777-4777-8777-777777777777/roles/admin')
      .set('Authorization', 'Bearer jwt');
    expect(delRes.status).toBe(409);
    expect(delRes.body.error).toContain('last active administrator');
  });

  it('denies GET /cases/:id/evidence to uninvolved users and grants signed URLs to reporter with access logging', async () => {
    asUser('citizen', 'stranger-citizen');
    supabaseStub.onTable('cases', () => ({
      data: { id: caseId, status: 'VERIFIED', reported_by: 'real-reporter' },
      error: null,
    }));
    supabaseStub.onTable('case_assignments', () => ({ data: [], error: null }));
    supabaseStub.onTable('case_escalations', () => ({ data: [], error: null }));

    const denied = await request(app)
      .get(`/api/cases/${caseId}/evidence`)
      .set('Authorization', 'Bearer jwt');
    expect(denied.status).toBe(403);

    supabaseStub.reset();
    asUser('citizen', 'real-reporter');
    supabaseStub.onTable('cases', () => ({
      data: { id: caseId, status: 'VERIFIED', reported_by: 'real-reporter' },
      error: null,
    }));
    supabaseStub.onTable('case_evidence', () => ({
      data: [
        {
          id: 'ev-1',
          case_id: caseId,
          storage_path: `${caseId}/photo.jpg`,
          original_name: 'photo.jpg',
          mime_type: 'image/jpeg',
          size_bytes: 1234,
          created_at: new Date().toISOString(),
        },
      ],
      error: null,
    }));

    const allowed = await request(app)
      .get(`/api/cases/${caseId}/evidence`)
      .set('Authorization', 'Bearer jwt');
    expect(allowed.status).toBe(200);
    expect(allowed.body[0]).toMatchObject({
      id: 'ev-1',
      signed_url: `https://signed.example/case-evidence/${caseId}/photo.jpg`,
    });
    expect(supabaseStub.calls.from.some((c) => c.table === 'access_logs' && c.op === 'insert')).toBe(
      true,
    );
  });
});
