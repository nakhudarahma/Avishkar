import { randomUUID } from 'node:crypto';
import path from 'node:path';
import dotenv from 'dotenv';
import pg from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

dotenv.config({ path: path.resolve(process.cwd(), '.env') });

import { createApp } from '../../src/app.js';
import { admin, createAuthClient } from '../../src/utils/supabase.js';

const connStr = process.env.DIRECT_URL || process.env.DATABASE_URL;
const canRunLiveE2E = Boolean(
  connStr &&
    !connStr.includes('placeholder') &&
    process.env.SUPABASE_URL &&
    !process.env.SUPABASE_URL.includes('placeholder'),
);

const SEEDED_NGO_ID = 'f5ad62a2-6e4b-44ac-848b-fb3e7ee1e634';

describe.skipIf(!canRunLiveE2E)(
  'Phase 2 Task 7: Authenticated Profiles & Organization-Scoped NGO Impact (Live Supabase)',
  () => {
    const app = createApp();
    const poolConfig = { connectionString: connStr, connectionTimeoutMillis: 15000 };
    const runTag = `TEST_TASK7_${Date.now()}_${randomUUID().slice(0, 6)}`;
    const testPassword = `NirikshanT7!${randomUUID().slice(0, 8)}`;

    const createdUserIds: string[] = [];
    const createdOrgIds: string[] = [];

    let l1User!: { id: string; token: string; email: string };
    let l2User!: { id: string; token: string; email: string };
    let l3User!: { id: string; token: string; email: string };
    let ngoOtherUser!: { id: string; token: string; orgId: string };
    let baselineCases = 0;

    async function withDb<T>(fn: (c: pg.Client) => Promise<T>): Promise<T> {
      const db = new pg.Client(poolConfig);
      await db.connect();
      try {
        return await fn(db);
      } finally {
        await db.end();
      }
    }

    async function loginWithRetry(email: string): Promise<string> {
      let lastError = '';
      for (let attempt = 1; attempt <= 3; attempt++) {
        const authClient = createAuthClient();
        const res = await authClient.auth.signInWithPassword({ email, password: testPassword });
        if (!res.error && res.data.session) return res.data.session.access_token;
        lastError = res.error?.message ?? 'no session';
        await new Promise((r) => setTimeout(r, 800 * attempt));
      }
      throw new Error(`Login failed for ${email}: ${lastError}`);
    }

    async function createTempUser(
      role: 'pcrn_l1' | 'pcrn_l2' | 'pcrn_l3' | 'ngo',
      label: string,
      opts: { orgId?: string } = {},
    ) {
      const email = `${runTag.toLowerCase()}.${label}@nirikshan-test.example.com`;
      const created = await admin.auth.admin.createUser({
        email,
        password: testPassword,
        email_confirm: true,
        user_metadata: { full_name: `${runTag} ${label}` },
      });
      if (created.error || !created.data.user) {
        throw new Error(`Failed creating ${label}: ${created.error?.message}`);
      }
      const id = created.data.user.id;
      createdUserIds.push(id);

      await withDb(async (db) => {
        await db.query(
          `INSERT INTO public.profiles (id, full_name, mobile_number, city_district, state)
           VALUES ($1, $2, $3, 'Thane', 'Maharashtra')
           ON CONFLICT (id) DO UPDATE SET full_name = excluded.full_name`,
          [id, `${runTag} ${label}`, `+9198700${Math.floor(10000 + Math.random() * 89999)}`],
        );
        await db.query(
          `INSERT INTO public.user_roles (user_id, role, is_active, approval_status)
           VALUES ($1, $2::public.app_role, true, 'APPROVED')
           ON CONFLICT (user_id, role) DO UPDATE SET is_active = true, approval_status = 'APPROVED'`,
          [id, role],
        );
        if (role !== 'ngo') {
          await db.query(
            `INSERT INTO public.responder_profiles (user_id, organization_id, response_radius_km, active, approved, id_type, certification_name, assessment_score)
             VALUES ($1, $2, 10, true, true, 'Aadhaar', 'Field Safeguarding Cert', 90)
             ON CONFLICT (user_id) DO UPDATE SET response_radius_km = 10, active = true, approved = true`,
            [id, opts.orgId ?? null],
          );
        }
        if (opts.orgId && role === 'pcrn_l3') {
          await db.query(
            `INSERT INTO public.organization_members (organization_id, user_id, member_title, member_role, approved, authorization_status, is_active, identity_verification_status)
             VALUES ($1, $2, 'Child Counselor', 'pcrn_l3', true, 'APPROVED', true, 'VERIFIED')
             ON CONFLICT (organization_id, user_id) DO UPDATE SET approved = true, authorization_status = 'APPROVED', is_active = true`,
            [opts.orgId, id],
          );
        }
        if (opts.orgId && role === 'ngo') {
          await db.query(
            `INSERT INTO public.organization_members (organization_id, user_id, member_title, member_role, approved, authorization_status, is_active)
             VALUES ($1, $2, 'NGO Director', 'ngo_admin', true, 'APPROVED', true)
             ON CONFLICT (organization_id, user_id) DO UPDATE SET approved = true, authorization_status = 'APPROVED', is_active = true`,
            [opts.orgId, id],
          );
        }
      });

      const token = await loginWithRetry(email);
      return { id, token, email };
    }

    beforeAll(async () => {
      baselineCases = await withDb(async (db) => {
        const res = await db.query('SELECT count(*)::int AS n FROM public.cases');
        return Number(res.rows[0]?.n ?? 0);
      });

      // Isolated Organization B for cross-NGO isolation & org impact checks
      const orgBId = await withDb(async (db) => {
        const ins = await db.query(
          `INSERT INTO public.organizations (name, organization_type, approval_status, is_active, state_district, address, pin_code, official_email, official_contact)
           VALUES ($1, 'NGO', 'APPROVED', true, 'Pune', 'Isolated Test Wing', '411001', $2, '+919900011223')
           RETURNING id`,
          [`${runTag} Org B`, `${runTag.toLowerCase()}.orgb@nirikshan-test.example.com`],
        );
        return ins.rows[0].id as string;
      });
      createdOrgIds.push(orgBId);

      l1User = await createTempUser('pcrn_l1', 'l1');
      l2User = await createTempUser('pcrn_l2', 'l2');
      l3User = await createTempUser('pcrn_l3', 'l3', { orgId: SEEDED_NGO_ID });
      const ngoB = await createTempUser('ngo', 'ngob', { orgId: orgBId });
      ngoOtherUser = { ...ngoB, orgId: orgBId };
    }, 35000);

    afterAll(async () => {
      for (const uid of createdUserIds) {
        await withDb(async (db) => {
          await db.query('DELETE FROM public.audit_logs WHERE actor_id = $1 OR entity_id = $1', [uid]);
          await db.query('DELETE FROM public.organization_members WHERE user_id = $1', [uid]);
          await db.query('DELETE FROM public.responder_profiles WHERE user_id = $1', [uid]);
          await db.query('DELETE FROM public.user_roles WHERE user_id = $1', [uid]);
          await db.query('DELETE FROM public.profiles WHERE id = $1', [uid]);
        }).catch(() => {});
        await admin.auth.admin.deleteUser(uid).catch(() => {});
      }
      for (const oid of createdOrgIds) {
        await withDb(async (db) => {
          await db.query('DELETE FROM public.organizations WHERE id = $1', [oid]);
        }).catch(() => {});
      }
      const afterCases = await withDb(async (db) => {
        const res = await db.query('SELECT count(*)::int AS n FROM public.cases');
        return Number(res.rows[0]?.n ?? 0);
      });
      expect(afterCases).toBe(baselineCases);
    }, 35000);

    it('returns and persists authenticated L1, L2, and L3 profiles across requests without leaking data across users', async () => {
      const l1Res = await request(app).get('/api/profile').set('Authorization', `Bearer ${l1User.token}`);
      expect(l1Res.status).toBe(200);
      expect(l1Res.body.email).toBe(l1User.email);
      expect(l1Res.body.role_statuses.some((r: { role: string }) => r.role === 'pcrn_l1')).toBe(true);
      expect(l1Res.body.responder?.id_type).toBe('Aadhaar');

      const patchL1 = await request(app)
        .patch('/api/profile')
        .set('Authorization', `Bearer ${l1User.token}`)
        .send({ full_name: `${runTag} L1 Updated`, city_district: 'Navi Mumbai', response_radius_km: 18 });
      expect(patchL1.status).toBe(200);

      // Re-fetch simulates page refresh
      const l1AfterRefresh = await request(app).get('/api/profile').set('Authorization', `Bearer ${l1User.token}`);
      expect(l1AfterRefresh.status).toBe(200);
      expect(l1AfterRefresh.body.name).toBe(`${runTag} L1 Updated`);
      expect(l1AfterRefresh.body.city).toBe('Navi Mumbai');
      expect(l1AfterRefresh.body.responder?.response_radius_km).toBe(18);

      // L2 sees ONLY L2's own data + L2 dashboard
      const l2Res = await request(app).get('/api/profile').set('Authorization', `Bearer ${l2User.token}`);
      expect(l2Res.status).toBe(200);
      expect(l2Res.body.email).toBe(l2User.email);
      expect(l2Res.body.name).not.toBe(`${runTag} L1 Updated`);
      expect(l2Res.body.responder?.certification_name).toBe('Field Safeguarding Cert');

      // L3 sees affiliated organization and authorization status
      const l3Res = await request(app).get('/api/profile').set('Authorization', `Bearer ${l3User.token}`);
      expect(l3Res.status).toBe(200);
      expect(l3Res.body.professional_affiliations.length).toBeGreaterThanOrEqual(1);
      expect(l3Res.body.professional_affiliations[0].organization_id).toBe(SEEDED_NGO_ID);
      expect(l3Res.body.professional_affiliations[0].authorization_status).toBe('APPROVED');
    });

    it('enforces strict org ownership on NGOImpact and returns real scoped metrics for authorized NGO/Org', async () => {
      // Non-NGO roles get 403
      for (const token of [l1User.token, l2User.token, l3User.token]) {
        const denied = await request(app)
          .get(`/api/organizations/${SEEDED_NGO_ID}/impact`)
          .set('Authorization', `Bearer ${token}`);
        expect(denied.status).toBe(403);
      }

      // Cross-NGO isolation: Org B NGO user cannot read Seeded NGO A's impact
      const crossOrgDenied = await request(app)
        .get(`/api/organizations/${SEEDED_NGO_ID}/impact`)
        .set('Authorization', `Bearer ${ngoOtherUser.token}`);
      expect(crossOrgDenied.status).toBe(403);

      // Org B NGO user reads their OWN empty Org B impact cleanly (zero fabricated stats)
      const orgBOwn = await request(app)
        .get(`/api/organizations/${ngoOtherUser.orgId}/impact`)
        .set('Authorization', `Bearer ${ngoOtherUser.token}`);
      expect(orgBOwn.status).toBe(200);
      expect(orgBOwn.body.organization.id).toBe(ngoOtherUser.orgId);
      expect(orgBOwn.body.referrals.received).toBe(0);
      expect(orgBOwn.body.referrals.avg_response_minutes).toBeNull();
      expect(orgBOwn.body.outcomes.confirmed_outcome_rate_pct).toBeNull();
      expect(orgBOwn.body.monthly_activity).toEqual([]);
    });
  },
);
