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

const DEEP_ENDPOINTS = [
  '/api/analytics/vulnerability-baseline',
  '/api/analytics/spatiotemporal-patterns',
  '/api/analytics/corroboration',
  '/api/analytics/vulnerability-map',
  '/api/analytics/blind-spots',
  '/api/analytics/response-times',
  '/api/analytics/intervention-effectiveness',
  '/api/analytics/intervention-displacement',
];

describe.skipIf(!canRunLiveE2E)(
  'Phase 2 Task 6: Deep Analytics Live Supabase Integration & Privacy Validation',
  () => {
    const app = createApp();
    const poolConfig = { connectionString: connStr, connectionTimeoutMillis: 15000 };
    const runTag = `TEST_ANALYTICS_${Date.now()}_${randomUUID().slice(0, 6)}`;
    const testPassword = `NirikshanAna!${randomUUID().slice(0, 8)}`;

    const createdUserIds: string[] = [];
    let citizenToken = '';
    let ngoToken = '';
    let l3Token = '';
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

    async function createTempUser(role: 'citizen' | 'ngo' | 'pcrn_l3'): Promise<string> {
      const email = `${runTag.toLowerCase()}.${role}@nirikshan-test.example.com`;
      const created = await admin.auth.admin.createUser({
        email,
        password: testPassword,
        email_confirm: true,
        user_metadata: { full_name: `${runTag} ${role}` },
      });
      if (created.error || !created.data.user) {
        throw new Error(`Failed creating test ${role}: ${created.error?.message}`);
      }
      const userId = created.data.user.id;
      createdUserIds.push(userId);

      await withDb(async (db) => {
        await db.query(
          `INSERT INTO public.profiles (id, full_name, mobile_number, city_district, state)
           VALUES ($1, $2, $3, 'AnalyticsE2EDistrict', 'Maharashtra')
           ON CONFLICT (id) DO UPDATE SET full_name = excluded.full_name`,
          [userId, `${runTag} ${role}`, `+9198000${Math.floor(10000 + Math.random() * 89999)}`],
        );
        await db.query(
          `INSERT INTO public.user_roles (user_id, role, is_active, approval_status)
           VALUES ($1, $2::public.app_role, true, 'APPROVED')
           ON CONFLICT (user_id, role) DO UPDATE
           SET is_active = true, approval_status = 'APPROVED'`,
          [userId, role],
        );
      });

      // Retry transient network failures (e.g. "fetch failed") during long full-suite runs
      let lastError = '';
      for (let attempt = 1; attempt <= 3; attempt++) {
        const authClient = createAuthClient();
        const loginRes = await authClient.auth.signInWithPassword({ email, password: testPassword });
        if (!loginRes.error && loginRes.data.session) {
          return loginRes.data.session.access_token;
        }
        lastError = loginRes.error?.message ?? 'no session';
        await new Promise((r) => setTimeout(r, 1000 * attempt));
      }
      throw new Error(`Login failed for ${role}: ${lastError}`);
    }

    beforeAll(async () => {
      baselineCases = await withDb(async (db) => {
        const res = await db.query('SELECT count(*)::int AS n FROM public.cases');
        return Number(res.rows[0]?.n ?? 0);
      });
      citizenToken = await createTempUser('citizen');
      ngoToken = await createTempUser('ngo');
      l3Token = await createTempUser('pcrn_l3');
    }, 30000);

    afterAll(async () => {
      for (const uid of createdUserIds) {
        await withDb(async (db) => {
          await db.query('DELETE FROM public.user_roles WHERE user_id = $1', [uid]);
          await db.query('DELETE FROM public.profiles WHERE id = $1', [uid]);
        }).catch(() => {});
        await admin.auth.admin.deleteUser(uid).catch(() => {});
      }
      const afterCases = await withDb(async (db) => {
        const res = await db.query('SELECT count(*)::int AS n FROM public.cases');
        return Number(res.rows[0]?.n ?? 0);
      });
      expect(afterCases).toBe(baselineCases);
    }, 30000);

    it('serves citizen summary cleanly tagged as SYNTHETIC_DEMO without exposing coordinates', async () => {
      const res = await request(app)
        .get('/api/analytics/summary?window_days=365')
        .set('Authorization', `Bearer ${citizenToken}`);

      expect(res.status).toBe(200);
      expect(res.body.sampleSize).toBeGreaterThan(0);
      expect(['SYNTHETIC_DEMO', 'LIVE_PILOT']).toContain(res.headers['x-data-origin']);
      expect(JSON.stringify(res.body)).not.toContain('latitude');
      expect(JSON.stringify(res.body)).not.toContain('longitude');
    });

    it('rejects citizen and NGO roles with 403 on all 8 deep analytics endpoints', async () => {
      for (const token of [citizenToken, ngoToken]) {
        for (const ep of DEEP_ENDPOINTS) {
          const res = await request(app).get(ep).set('Authorization', `Bearer ${token}`);
          expect(res.status, `Expected 403 on ${ep}`).toBe(403);
        }
      }
    }, 25000);

    it('returns real aggregated structures across all 8 deep analytics endpoints for authorized L3 professionals', async () => {
      for (const ep of DEEP_ENDPOINTS) {
        const res = await request(app)
          .get(`${ep}?window_days=365`)
          .set('Authorization', `Bearer ${l3Token}`);
        expect(res.status, `Expected 200 on ${ep}, got ${res.status}`).toBe(200);
        expect(res.headers['x-suppression-k']).toBe('5');
      }

      const mapRes = await request(app)
        .get('/api/analytics/vulnerability-map?window_days=365&cell_size=0.05')
        .set('Authorization', `Bearer ${l3Token}`);
      expect(mapRes.status).toBe(200);
      expect(Array.isArray(mapRes.body)).toBe(true);
      expect(mapRes.body.length).toBeGreaterThan(0);

      for (const cell of mapRes.body) {
        if (cell.suppressed) {
          expect(cell.observation_count).toBeNull();
          expect(cell.verified_count).toBeNull();
        } else {
          expect(cell.observation_count).toBeGreaterThanOrEqual(5);
        }
      }

      const rtRes = await request(app)
        .get('/api/analytics/response-times?window_days=365')
        .set('Authorization', `Bearer ${l3Token}`);
      expect(rtRes.status).toBe(200);
      expect(Array.isArray(rtRes.body.stage_breakdown)).toBe(true);
      expect(rtRes.body.stage_breakdown.length).toBeGreaterThanOrEqual(8);
      expect(rtRes.body.pending_counts).toBeDefined();

      const liveOnly = await request(app)
        .get('/api/analytics/vulnerability-map?data_source=LIVE')
        .set('Authorization', `Bearer ${l3Token}`);
      expect(liveOnly.status).toBe(200);
      expect(liveOnly.headers['x-data-origin']).toBe('NO_LIVE_DATA');
      expect(liveOnly.body).toEqual([]);
    }, 30000);
  },
);
