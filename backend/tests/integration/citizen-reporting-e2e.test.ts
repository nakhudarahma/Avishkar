import { randomUUID } from 'node:crypto';
import path from 'node:path';
import dotenv from 'dotenv';
import pg from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

dotenv.config({ path: path.resolve(process.cwd(), '.env') });

import { createApp } from '../../src/app.js';
import { env } from '../../src/config/env.js';
import { admin, createAuthClient } from '../../src/utils/supabase.js';

const connStr = process.env.DIRECT_URL || process.env.DATABASE_URL;
const canRunLiveE2E = Boolean(
  connStr &&
    !connStr.includes('placeholder') &&
    process.env.SUPABASE_URL &&
    !process.env.SUPABASE_URL.includes('placeholder'),
);

interface TestActor {
  id: string;
  email: string;
  token: string;
  role: string;
}

describe.skipIf(!canRunLiveE2E)(
  'Phase 1 Task 2: Citizen Reporting Location, Emergency Levels, Idempotency & Signed Evidence (Live Supabase)',
  () => {
    const app = createApp();
    const poolConfig = { connectionString: connStr, connectionTimeoutMillis: 15000 };
    const runTag = `rep2-${Date.now()}-${randomUUID().slice(0, 6)}`;
    const testPassword = `NirikshanTask2!${randomUUID().slice(0, 8)}`;

    const createdUserIds: string[] = [];
    const createdCaseIds: string[] = [];
    const createdStoragePaths: string[] = [];

    let citizenA!: TestActor;
    let citizenB!: TestActor;
    let baselineCasesCount = 0;
    let baselineUsersCount = 0;
    let baselineEvidenceCount = 0;

    async function createIsolatedCitizen(label: string): Promise<TestActor> {
      const email = `${runTag}.${label}@nirikshan-test.example.com`;
      const created = await admin.auth.admin.createUser({
        email,
        password: testPassword,
        email_confirm: true,
        user_metadata: { full_name: `Task2 ${label}` },
      });
      if (created.error || !created.data.user) {
        throw new Error(`Failed creating test citizen ${label}: ${created.error?.message}`);
      }
      const userId = created.data.user.id;
      createdUserIds.push(userId);

      const dbClient = new pg.Client(poolConfig);
      await dbClient.connect();
      try {
        await dbClient.query(
          `insert into public.profiles (id, full_name, mobile_number, city_district, state)
           values ($1, $2, $3, 'Mumbai', 'Maharashtra')
           on conflict (id) do update set full_name = excluded.full_name`,
          [userId, `Task2 ${label}`, `+9198000${Math.floor(10000 + Math.random() * 89999)}`],
        );
        await dbClient.query(
          `insert into public.user_roles (user_id, role, is_active, approval_status)
           values ($1, 'citizen'::public.app_role, true, 'APPROVED')
           on conflict (user_id, role) do update
           set is_active = true, approval_status = 'APPROVED'`,
          [userId],
        );
      } finally {
        await dbClient.end();
      }

      const authClient = createAuthClient();
      const signed = await authClient.auth.signInWithPassword({
        email,
        password: testPassword,
      });
      if (signed.error || !signed.data.session?.access_token) {
        throw new Error(`Failed signing in test citizen ${label}: ${signed.error?.message}`);
      }

      return { id: userId, email, token: signed.data.session.access_token, role: 'citizen' };
    }

    beforeAll(async () => {
      const dbClient = new pg.Client(poolConfig);
      await dbClient.connect();
      try {
        const counts = await dbClient.query<{
          cases_cnt: number;
          users_cnt: number;
          ev_cnt: number;
        }>(
          `select
             (select count(*)::int from public.cases) as cases_cnt,
             (select count(*)::int from auth.users) as users_cnt,
             (select count(*)::int from public.case_evidence) as ev_cnt`,
        );
        baselineCasesCount = counts.rows[0]!.cases_cnt;
        baselineUsersCount = counts.rows[0]!.users_cnt;
        baselineEvidenceCount = counts.rows[0]!.ev_cnt;
      } finally {
        await dbClient.end();
      }

      citizenA = await createIsolatedCitizen('citA');
      citizenB = await createIsolatedCitizen('citB');
    }, 45000);

    afterAll(async () => {
      if (createdStoragePaths.length > 0) {
        await admin.storage.from(env.STORAGE_BUCKET).remove(createdStoragePaths).catch(() => {});
      }

      const dbClient = new pg.Client(poolConfig);
      await dbClient.connect();
      try {
        if (createdCaseIds.length > 0) {
          const caseIdTexts = createdCaseIds.map(String);
          await dbClient.query(
            `delete from public.outbox_events where (payload->'notification'->>'case_id') = any($1::text[])`,
            [caseIdTexts],
          );
          await dbClient.query(`delete from public.cases where id = any($1::uuid[])`, [
            createdCaseIds,
          ]);
        }
        if (createdUserIds.length > 0) {
          for (const uid of createdUserIds) {
            await dbClient.query(`delete from public.idempotency_keys where scope like $1`, [
              `%:${uid}`,
            ]);
          }
          await dbClient.query(`delete from public.cases where reported_by = any($1::uuid[])`, [
            createdUserIds,
          ]);
          await dbClient.query(`delete from public.audit_logs where actor_id = any($1::uuid[])`, [
            createdUserIds,
          ]);
          await dbClient.query(`delete from public.access_logs where actor_id = any($1::uuid[])`, [
            createdUserIds,
          ]);
          await dbClient.query(`delete from public.notifications where user_id = any($1::uuid[])`, [
            createdUserIds,
          ]);
          await dbClient.query(`delete from public.user_roles where user_id = any($1::uuid[])`, [
            createdUserIds,
          ]);
          await dbClient.query(`delete from public.profiles where id = any($1::uuid[])`, [
            createdUserIds,
          ]);
        }
      } finally {
        await dbClient.end();
      }

      for (const uid of createdUserIds) {
        await admin.auth.admin.deleteUser(uid).catch(() => {});
      }

      const verifyClient = new pg.Client(poolConfig);
      await verifyClient.connect();
      try {
        const after = await verifyClient.query<{
          cases_cnt: number;
          users_cnt: number;
          ev_cnt: number;
        }>(
          `select
             (select count(*)::int from public.cases) as cases_cnt,
             (select count(*)::int from auth.users) as users_cnt,
             (select count(*)::int from public.case_evidence) as ev_cnt`,
        );
        expect(after.rows[0]!.cases_cnt).toBe(baselineCasesCount);
        expect(after.rows[0]!.users_cnt).toBe(baselineUsersCount);
        expect(after.rows[0]!.ev_cnt).toBe(baselineEvidenceCount);
      } finally {
        await verifyClient.end();
      }
    }, 45000);

    it('persists manual map/coordinate location, supports URGENT level without IMMEDIATE override, enforces sequential & simultaneous idempotency, and permits new keys', async () => {
      const manualLat = -11.432109;
      const manualLon = 44.123456;
      const idemKey1 = `rep-${runTag}-seq-race`;
      const payload1 = {
        child_description: 'Task2 E2E manual pin URGENT case requiring prioritized review',
        latitude: manualLat,
        longitude: manualLon,
        location_label: 'Isolated Manual Sector',
        emergency_level: 'URGENT',
        assistance_types: ['PCRN', 'NGO'],
      };

      // (12) Simultaneous duplicate requests with same Idempotency-Key -> only ONE case created!
      const [r1, r2] = await Promise.all([
        request(app)
          .post('/api/cases')
          .set('Authorization', `Bearer ${citizenA.token}`)
          .set('Idempotency-Key', idemKey1)
          .send(payload1),
        request(app)
          .post('/api/cases')
          .set('Authorization', `Bearer ${citizenA.token}`)
          .set('Idempotency-Key', idemKey1)
          .send(payload1),
      ]);

      expect(r1.status).toBe(201);
      expect(r2.status).toBe(201);
      expect(r1.body.id).toBe(r2.body.id);
      expect(r1.body.case_code).toBe(r2.body.case_code);
      const caseId1 = r1.body.id as string;
      createdCaseIds.push(caseId1);

      // Exactly ONE of the concurrent calls ran fresh & the other was replayed
      const replayHeaders = [r1.headers['idempotency-replayed'], r2.headers['idempotency-replayed']];
      expect(replayHeaders.filter((v) => v === 'true')).toHaveLength(1);

      // (11) Sequential replay returns identical cached response & 0 extra cases
      const r3 = await request(app)
        .post('/api/cases')
        .set('Authorization', `Bearer ${citizenA.token}`)
        .set('Idempotency-Key', idemKey1)
        .send(payload1);
      expect(r3.status).toBe(201);
      expect(r3.headers['idempotency-replayed']).toBe('true');
      expect(r3.body.id).toBe(caseId1);

      // Verify exact DB state: 1 case, exact coords, URGENT (NOT IMMEDIATE), 1 dispatch (NOT auto-VERIFIED)
      const dbClient = new pg.Client(poolConfig);
      await dbClient.connect();
      try {
        const caseRow = await dbClient.query<{
          latitude: string;
          longitude: string;
          emergency_level: string;
          status: string;
        }>(
          `select latitude::text, longitude::text, emergency_level, status::text
           from public.cases where id = $1`,
          [caseId1],
        );
        expect(Number(caseRow.rows[0]!.latitude)).toBeCloseTo(manualLat, 5);
        expect(Number(caseRow.rows[0]!.longitude)).toBeCloseTo(manualLon, 5);
        expect(caseRow.rows[0]!.emergency_level).toBe('URGENT');
        expect(caseRow.rows[0]!.status).toBe('ROUTING');

        // URGENT does NOT trigger an immediate L2 escalation without exhaustion
        const escRows = await dbClient.query(
          `select id from public.case_escalations where case_id = $1`,
          [caseId1],
        );
        expect(escRows.rows).toHaveLength(0);

        const drRows = await dbClient.query(
          `select id, config_id from public.dispatch_requests where case_id = $1`,
          [caseId1],
        );
        expect(drRows.rows).toHaveLength(1);
        expect(drRows.rows[0]!.config_id).toBe('pcrn_l1_default');

        // Verify ALL submissions by citizenA for that payload produced strictly 1 DB case
        const totalCitCases = await dbClient.query<{ cnt: number }>(
          `select count(*)::int as cnt from public.cases where reported_by = $1`,
          [citizenA.id],
        );
        expect(totalCitCases.rows[0]!.cnt).toBe(1);
      } finally {
        await dbClient.end();
      }

      // (13) A genuinely new key permits creating a second distinct report (+ tests IMMEDIATE intact)
      const idemKey2 = `rep-${runTag}-imm-new`;
      const rNew = await request(app)
        .post('/api/cases')
        .set('Authorization', `Bearer ${citizenA.token}`)
        .set('Idempotency-Key', idemKey2)
        .send({
          ...payload1,
          emergency_level: 'IMMEDIATE',
          child_description: 'Task2 E2E IMMEDIATE case verifies emergency override intact',
        });
      expect(rNew.status).toBe(201);
      expect(rNew.body.id).not.toBe(caseId1);
      expect(rNew.body.dispatch.escalation_status).toBe('ESCALATED_L2');
      createdCaseIds.push(rNew.body.id);
    }, 45000);

    it('enforces idempotent evidence upload, blocks unauthorized citizen retrieval, returns private short-lived signed URLs, and supports URL refresh', async () => {
      const createRes = await request(app)
        .post('/api/cases')
        .set('Authorization', `Bearer ${citizenA.token}`)
        .set('Idempotency-Key', `rep-${runTag}-ev-case`)
        .send({
          child_description: 'Task2 E2E signed evidence retrieval & authorization test',
          latitude: -11.555555,
          longitude: 44.555555,
          location_label: 'Evidence Verification Point',
          emergency_level: 'STANDARD',
          assistance_types: ['PCRN'],
        });
      expect(createRes.status).toBe(201);
      const caseId = createRes.body.id as string;
      const caseCode = createRes.body.case_code as string;
      createdCaseIds.push(caseId);

      // Minimal valid JPEG signature + EOI marker
      const validJpeg = Buffer.from([
        0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00,
        0x01, 0x00, 0x01, 0x00, 0x00, 0xff, 0xd9,
      ]);

      const evKey = `rep-${runTag}-ev-upload`;
      const up1 = await request(app)
        .post(`/api/cases/${caseId}/evidence`)
        .set('Authorization', `Bearer ${citizenA.token}`)
        .set('Idempotency-Key', evKey)
        .attach('file', validJpeg, { filename: 'scene-check.jpg', contentType: 'image/jpeg' });
      expect(up1.status).toBe(201);

      // Retry with same Idempotency-Key -> replayed without uploading duplicate blob/row
      const upRetry = await request(app)
        .post(`/api/cases/${caseId}/evidence`)
        .set('Authorization', `Bearer ${citizenA.token}`)
        .set('Idempotency-Key', evKey)
        .attach('file', validJpeg, { filename: 'scene-check.jpg', contentType: 'image/jpeg' });
      expect(upRetry.status).toBe(201);
      expect(upRetry.headers['idempotency-replayed']).toBe('true');
      expect(upRetry.body.id).toBe(up1.body.id);

      const dbClient = new pg.Client(poolConfig);
      await dbClient.connect();
      try {
        const evRows = await dbClient.query<{ id: string; storage_path: string }>(
          `select id, storage_path from public.case_evidence where case_id = $1`,
          [caseId],
        );
        expect(evRows.rows).toHaveLength(1);
        createdStoragePaths.push(evRows.rows[0]!.storage_path);
      } finally {
        await dbClient.end();
      }

      // (14) Unauthorized citizen B MUST be blocked with 403
      const unauthGet = await request(app)
        .get(`/api/cases/${caseId}/evidence`)
        .set('Authorization', `Bearer ${citizenB.token}`);
      expect(unauthGet.status).toBe(403);

      // (15) Authorized citizen A retrieves private short-lived signed URLs (by UUID or case_code) without storage_path
      const authGet = await request(app)
        .get(`/api/cases/${caseCode}/evidence`)
        .set('Authorization', `Bearer ${citizenA.token}`);
      expect(authGet.status).toBe(200);
      expect(authGet.body).toHaveLength(1);
      const evItem = authGet.body[0];
      expect(evItem.original_name).toBe('scene-check.jpg');
      expect(evItem.unavailable).toBe(false);
      expect(typeof evItem.signed_url).toBe('string');
      expect(evItem.signed_url).toContain('token=');
      expect(evItem.expires_in_seconds).toBe(env.SIGNED_URL_TTL_SECONDS);
      expect(evItem).not.toHaveProperty('storage_path');

      // (16) Refreshing produces a valid signed URL & verifies fetch returns HTTP 200
      const mediaFetch = await fetch(evItem.signed_url);
      expect(mediaFetch.status).toBe(200);
      const refreshGet = await request(app)
        .get(`/api/cases/${caseId}/evidence`)
        .set('Authorization', `Bearer ${citizenA.token}`);
      expect(refreshGet.status).toBe(200);
      expect(typeof refreshGet.body[0].signed_url).toBe('string');
    }, 45000);
  },
);
