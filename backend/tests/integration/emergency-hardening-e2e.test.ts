import { randomUUID } from 'node:crypto';
import path from 'node:path';
import dotenv from 'dotenv';
import pg from 'pg';
import request from 'supertest';
import { createClient } from '@supabase/supabase-js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

dotenv.config({ path: path.resolve(process.cwd(), '.env') });

import { createApp } from '../../src/app.js';
import {
  processDueDispatches,
  processNotificationOutbox,
  setNotificationDelivererForTest,
} from '../../src/services/dispatch.service.js';
import { routeOrganizationsAfterVerification } from '../../src/services/routing.service.js';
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

type TestUser = { id: string; token: string; email: string };

describe.skipIf(!canRunLiveE2E)(
  'Phase 2 Task 9: Emergency Contacts, Regional Config & Workflow Hardening (Live Supabase)',
  () => {
    const app = createApp();
    const poolConfig = { connectionString: connStr, connectionTimeoutMillis: 15000 };
    const runTag = `TEST_T9EM_${Date.now()}_${randomUUID().slice(0, 6)}`;
    const testPassword = `NirikshanT9!${randomUUID().slice(0, 8)}`;

    const createdUserIds: string[] = [];
    const createdCaseIds: string[] = [];
    const createdContactIds: string[] = [];

    let baselineCases = 0;
    let baselineUsers = 0;
    let baselineOrgs = 0;

    let adminUser!: TestUser;
    let citizenA!: TestUser;
    let citizenB!: TestUser;
    let l1User!: TestUser;
    let l2User!: TestUser;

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
      role: 'admin' | 'citizen' | 'pcrn_l1' | 'pcrn_l2',
      label: string,
    ): Promise<TestUser> {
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
           VALUES ($1, $2, $3, 'Mumbai', 'Maharashtra')
           ON CONFLICT (id) DO UPDATE SET full_name = excluded.full_name`,
          [id, `${runTag} ${label}`, `+9198500${Math.floor(10000 + Math.random() * 89999)}`],
        );
        await db.query(
          `INSERT INTO public.user_roles (user_id, role, is_active, approval_status)
           VALUES ($1, $2::public.app_role, true, 'APPROVED')
           ON CONFLICT (user_id, role) DO UPDATE SET is_active = true, approval_status = 'APPROVED'`,
          [id, role],
        );
        if (role === 'pcrn_l1' || role === 'pcrn_l2') {
          await db.query(
            `INSERT INTO public.responder_profiles (user_id, response_radius_km, active, approved, id_type, certification_name, assessment_score)
             VALUES ($1, 10, true, true, 'Aadhaar', 'Field Safeguarding Cert', 95)
             ON CONFLICT (user_id) DO UPDATE SET active = true, approved = true`,
            [id],
          );
        }
      });

      const token = await loginWithRetry(email);
      return { id, token, email };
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

      adminUser = await createTempUser('admin', 'admin');
      citizenA = await createTempUser('citizen', 'cit_a');
      citizenB = await createTempUser('citizen', 'cit_b');
      l1User = await createTempUser('pcrn_l1', 'l1');
      l2User = await createTempUser('pcrn_l2', 'l2');
    }, 45000);

    afterAll(async () => {
      setNotificationDelivererForTest(null);

      await withDb(async (db) => {
        for (const cid of createdCaseIds) {
          await db.query(`DELETE FROM public.outbox_events WHERE payload->'notification'->>'case_id' = $1`, [cid]).catch(() => {});
          await db.query(`DELETE FROM public.dead_letters WHERE payload->'notification'->>'case_id' = $1`, [cid]).catch(() => {});
          await db.query('DELETE FROM public.emergency_events WHERE case_id = $1', [cid]).catch(() => {});
          await db.query('DELETE FROM public.notifications WHERE case_id = $1', [cid]).catch(() => {});
          await db.query('DELETE FROM public.dispatch_events WHERE case_id = $1', [cid]).catch(() => {});
          await db.query('DELETE FROM public.dispatch_offers WHERE case_id = $1', [cid]).catch(() => {});
          await db.query('DELETE FROM public.case_escalations WHERE case_id = $1', [cid]).catch(() => {});
          await db.query('DELETE FROM public.dispatch_requests WHERE case_id = $1', [cid]).catch(() => {});
          await db.query('DELETE FROM public.case_assignments WHERE case_id = $1', [cid]).catch(() => {});
          await db.query('DELETE FROM public.case_verifications WHERE case_id = $1', [cid]).catch(() => {});
          await db.query('DELETE FROM public.case_status_history WHERE case_id = $1', [cid]).catch(() => {});
          await db.query('DELETE FROM public.case_assistance WHERE case_id = $1', [cid]).catch(() => {});
          await db.query('DELETE FROM public.audit_logs WHERE entity_id = $1', [cid]).catch(() => {});
          await db.query('DELETE FROM public.cases WHERE id = $1', [cid]).catch(() => {});
        }
        for (const contactId of createdContactIds) {
          await db.query('DELETE FROM public.audit_logs WHERE entity_id = $1', [contactId]).catch(() => {});
          await db.query('DELETE FROM public.emergency_contacts WHERE id = $1', [contactId]).catch(() => {});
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

    it('serves verified national 112/1098/100 publicly, enforces regional/fallback rules, and locks management to admins', async () => {
      // 1-3 & 5: Public unauthenticated access works, exposes 112 primary, 1098 Child Helpline, 100 compatibility, fallback
      const pubRes = await request(app).get('/api/emergency/contacts?state=UnknownTestState');
      expect(pubRes.status).toBe(200);
      expect(pubRes.body.regional_coverage).toBe('NATIONAL_FALLBACK_ONLY');
      expect(pubRes.body.disclaimer).toMatch(/does not replace ERSS-112/i);

      const natNums = (pubRes.body.national_contacts as Array<{ phone_number: string }>).map(
        (c) => c.phone_number,
      );
      expect(natNums).toContain('112');
      expect(natNums).toContain('1098');
      expect(natNums).toContain('100');
      const legacy100 = (pubRes.body.national_contacts as Array<{ phone_number: string; is_primary?: boolean }>).find(
        (c) => c.phone_number === '100',
      );
      expect(legacy100?.is_primary).toBe(false);

      // 8: Unauthorized requests blocked on management endpoints
      for (const actorToken of [null, citizenA.token, l1User.token, l2User.token]) {
        const reqPost = request(app)
          .post('/api/emergency/contacts')
          .send({
            contact_name: 'Unauthorized Helpline',
            phone_number: '112',
            agency_type: 'POLICE',
            scope: 'NATIONAL',
            source_url: 'https://www.mha.gov.in/emergency-response-support-system-erss',
          });
        const r = actorToken ? await reqPost.set('Authorization', `Bearer ${actorToken}`) : await reqPost;
        expect([401, 403]).toContain(r.status);
      }

      // Admin creates verified state contact + unverified + expired + inactive contacts (test only)
      const stateVerifiedRes = await request(app)
        .post('/api/emergency/contacts')
        .set('Authorization', `Bearer ${adminUser.token}`)
        .send({
          contact_name: `${runTag} State Child Protection Helpline`,
          phone_number: '1800119001',
          agency_type: 'CHILD_PROTECTION',
          service_category: 'CHILD_HELPLINE',
          scope: 'STATE',
          state: 'TestStateT9',
          source_url: 'https://www.wcd.gov.in/child/child-helpline',
          verification_status: 'UNVERIFIED',
        });
      expect(stateVerifiedRes.status).toBe(201);
      const stateContactId = stateVerifiedRes.body.id as string;
      createdContactIds.push(stateContactId);

      // 6: Unverified contact must NOT be returned publicly
      const beforeVerify = await request(app).get('/api/emergency/contacts?state=TestStateT9');
      expect(beforeVerify.status).toBe(200);
      expect(
        (beforeVerify.body.regional_contacts as Array<{ id: string }>).some((c) => c.id === stateContactId),
      ).toBe(false);

      // Admin verifies it -> audit trail recorded & now returned for TestStateT9
      const verifyPatch = await request(app)
        .patch(`/api/emergency/contacts/${stateContactId}`)
        .set('Authorization', `Bearer ${adminUser.token}`)
        .send({ verification_status: 'VERIFIED' });
      expect(verifyPatch.status).toBe(200);
      expect(verifyPatch.body.verification_status).toBe('VERIFIED');
      expect(verifyPatch.body.verified_by).toBe(adminUser.id);

      const historyRes = await request(app)
        .get(`/api/emergency/contacts/${stateContactId}/history`)
        .set('Authorization', `Bearer ${adminUser.token}`);
      expect(historyRes.status).toBe(200);
      expect((historyRes.body as Array<{ action: string }>).map((a) => a.action)).toContain(
        'EMERGENCY_CONTACT_CREATED',
      );
      expect((historyRes.body as Array<{ action: string }>).map((a) => a.action)).toContain(
        'EMERGENCY_CONTACT_UPDATED',
      );

      // Expired contact excluded
      const expiredRes = await request(app)
        .post('/api/emergency/contacts')
        .set('Authorization', `Bearer ${adminUser.token}`)
        .send({
          contact_name: `${runTag} Expired Contact`,
          phone_number: '1800119002',
          agency_type: 'CHILD_PROTECTION',
          scope: 'DISTRICT',
          state: 'TestStateT9',
          district: 'TestDistT9',
          source_url: 'https://www.india.gov.in/directory/helpline',
          verification_status: 'VERIFIED',
          expires_at: '2020-01-01T00:00:00.000Z',
        });
      expect(expiredRes.status).toBe(201);
      createdContactIds.push(expiredRes.body.id as string);

      // Inactive contact excluded
      const inactiveRes = await request(app)
        .post('/api/emergency/contacts')
        .set('Authorization', `Bearer ${adminUser.token}`)
        .send({
          contact_name: `${runTag} Inactive Contact`,
          phone_number: '1800119003',
          agency_type: 'CHILD_PROTECTION',
          scope: 'DISTRICT',
          state: 'TestStateT9',
          district: 'TestDistT9',
          source_url: 'https://www.india.gov.in/directory/helpline',
          verification_status: 'VERIFIED',
          is_active: false,
        });
      expect(inactiveRes.status).toBe(201);
      createdContactIds.push(inactiveRes.body.id as string);

      // 4 & 7: Only active, verified, non-expired regional contact returned
      const regLookup = await request(app).get(
        '/api/emergency/contacts?state=TestStateT9&district=TestDistT9',
      );
      expect(regLookup.status).toBe(200);
      expect(regLookup.body.regional_coverage).toBe('VERIFIED_REGIONAL_AVAILABLE');
      const regIds = (regLookup.body.regional_contacts as Array<{ id: string }>).map((c) => c.id);
      expect(regIds).toContain(stateContactId);
      expect(regIds).not.toContain(expiredRes.body.id);
      expect(regIds).not.toContain(inactiveRes.body.id);

      // RLS check via Supabase client directly (non-admin citizen cannot see expired/inactive contacts)
      const citClient = createClient(supabaseUrl!, supabaseAnonKey!, {
        auth: { persistSession: false, autoRefreshToken: false },
        global: { headers: { Authorization: `Bearer ${citizenA.token}` } },
      });
      const rlsExpired = await citClient
        .from('emergency_contacts')
        .select('id')
        .eq('id', expiredRes.body.id as string)
        .maybeSingle();
      expect(rlsExpired.data).toBeNull();
    });

    it(
      'hardens IMMEDIATE reporting, cannot_call_emergency, L1->L2 timeout bypass, human-verification gate, and outbox retries',
      async () => {
        const sensitiveChildText = `Sensitive detail ${runTag}: child observed near Gate 4`;

        // 9-11 & 20-21: IMMEDIATE report in remote location (-75, 10) where 0 L1 responders exist near pin
        const createRes = await request(app)
          .post('/api/cases')
          .set('Authorization', `Bearer ${citizenA.token}`)
          .set('Idempotency-Key', `t9-imm-${randomUUID()}`)
          .send({
            child_description: sensitiveChildText,
            latitude: -75.1234,
            longitude: 10.5678,
            location_label: 'Isolated Test Sector',
            emergency_level: 'IMMEDIATE',
            assistance_types: ['PCRN', 'NGO'],
            report_details: {
              age_band: '5–10',
              child_count: '1',
              still_present: 'Yes',
              can_stay: 'No',
              state: 'Maharashtra',
              district: 'Mumbai',
            },
          });

        expect(createRes.status).toBe(201);
        const caseId = createRes.body.id as string;
        createdCaseIds.push(caseId);

        // Emergency guidance returned cleanly; status is NOT automatically marked VERIFIED
        expect(createRes.body.status).toBe('ROUTING');
        expect(createRes.body.dispatch?.escalation_status).toBe('ESCALATED_L2');
        expect(createRes.body.dispatch?.escalation_id).toBeTruthy();
        expect(createRes.body.emergency_guidance?.national_contacts?.length).toBeGreaterThanOrEqual(3);

        // Organization routing remains blocked by human-verification gate
        const orgRouteBlocked = await routeOrganizationsAfterVerification(caseId, adminUser.id, ['NGO']);
        expect(orgRouteBlocked.offeredCount).toBe(0);
        expect(String(orgRouteBlocked.error)).toMatch(/Human verification is required/i);

        // emergency_events & persisted L2 notification created immediately without sensitive child text
        const { events, l2Notifs, escCount } = await withDb(async (db) => {
          const ev = await db.query(
            'SELECT kind, new_level FROM public.emergency_events WHERE case_id = $1',
            [caseId],
          );
          const nf = await db.query(
            `SELECT title, body, type FROM public.notifications WHERE case_id = $1 AND user_id = $2`,
            [caseId, l2User.id],
          );
          const es = await db.query(
            `SELECT count(*)::int AS n FROM public.case_escalations WHERE case_id = $1 AND status IN ('OPEN', 'IN_PROGRESS')`,
            [caseId],
          );
          return {
            events: ev.rows,
            l2Notifs: nf.rows,
            escCount: Number(es.rows[0]?.n ?? 0),
          };
        });
        expect(events.some((e) => e.kind === 'IMMEDIATE_REPORT_CREATED' && e.new_level === 'IMMEDIATE')).toBe(true);
        expect(escCount).toBe(1);
        expect(l2Notifs.length).toBe(1);
        expect(String(l2Notifs[0]!.body)).not.toContain(sensitiveChildText);

        // Attach an OFFERED dispatch offer to verify associated L1 notifications on emergency-flag
        await withDb(async (db) => {
          await db.query(
            `INSERT INTO public.dispatch_offers (dispatch_id, case_id, responder_id, radius_m, distance_m, responder_latitude, responder_longitude, location_recorded_at, expires_at)
             VALUES ($1, $2, $3, 1000, 350, -75.1235, 10.5679, NOW(), NOW() + interval '5 minutes')`,
            [createRes.body.dispatch.id, caseId, l1User.id],
          );
        });

        // 12-15: cannot_call_emergency flag + unauthorized rejection + repeat idempotency
        const nonReporterDenied = await request(app)
          .post(`/api/cases/${caseId}/emergency-flag`)
          .set('Authorization', `Bearer ${citizenB.token}`);
        expect(nonReporterDenied.status).toBe(404);

        const flagRes = await request(app)
          .post(`/api/cases/${caseId}/emergency-flag`)
          .set('Authorization', `Bearer ${citizenA.token}`);
        expect(flagRes.status).toBe(200);
        expect(flagRes.body.cannot_call_emergency).toBe(true);
        expect(flagRes.body.already_flagged).toBe(false);
        expect(flagRes.body.delivery_summary?.persisted_db_count).toBeGreaterThanOrEqual(2);
        expect(flagRes.body.delivery_summary?.external_channel_status).toBe(
          'IN_APP_ONLY_NO_SMS_PROVIDER_CONFIGURED',
        );

        // Repeat flag does NOT duplicate emergency_events or notifications
        const repeatFlagRes = await request(app)
          .post(`/api/cases/${caseId}/emergency-flag`)
          .set('Authorization', `Bearer ${citizenA.token}`);
        expect(repeatFlagRes.status).toBe(200);
        expect(repeatFlagRes.body.already_flagged).toBe(true);

        const { flagEvents, auditCount, l1FlagNotifs } = await withDb(async (db) => {
          const ev = await db.query(
            `SELECT id FROM public.emergency_events WHERE case_id = $1 AND kind = 'CANNOT_CALL_EMERGENCY'`,
            [caseId],
          );
          const au = await db.query(
            `SELECT id FROM public.audit_logs WHERE entity_id = $1 AND action = 'EMERGENCY_FLAGGED'`,
            [caseId],
          );
          const nf = await db.query(
            `SELECT body, type FROM public.notifications WHERE case_id = $1 AND user_id = $2 AND type = 'EMERGENCY_FLAG'`,
            [caseId, l1User.id],
          );
          return {
            flagEvents: ev.rows,
            auditCount: au.rowCount ?? 0,
            l1FlagNotifs: nf.rows,
          };
        });
        expect(flagEvents.length).toBe(1);
        expect(auditCount).toBe(1);
        expect(l1FlagNotifs.length).toBe(1);
        expect(String(l1FlagNotifs[0]!.body)).not.toContain(sensitiveChildText);

        // 18 & 19: Progressive worker due tick preserves ESCALATED_L2 without duplicate escalation, and state survives fresh createApp()
        await withDb(async (db) => {
          await db.query(
            `UPDATE public.dispatch_requests SET next_expansion_at = NOW() - interval '10 seconds' WHERE id = $1`,
            [createRes.body.dispatch.id],
          );
        });
        await processDueDispatches(`test-worker-${runTag}`);

        const afterWorker = await withDb(async (db) => {
          const dr = await db.query(
            'SELECT escalation_status, escalation_id FROM public.dispatch_requests WHERE id = $1',
            [createRes.body.dispatch.id],
          );
          const es = await db.query(
            `SELECT count(*)::int AS n FROM public.case_escalations WHERE case_id = $1 AND status IN ('OPEN', 'IN_PROGRESS')`,
            [caseId],
          );
          return {
            escalationStatus: dr.rows[0]?.escalation_status,
            escCount: Number(es.rows[0]?.n ?? 0),
          };
        });
        expect(afterWorker.escalationStatus).toBe('ESCALATED_L2');
        expect(afterWorker.escCount).toBe(1);

        const freshApp = createApp();
        const afterRefresh = await request(freshApp)
          .get(`/api/cases/${caseId}`)
          .set('Authorization', `Bearer ${citizenA.token}`);
        expect(afterRefresh.status).toBe(200);
        expect(afterRefresh.body.cannot_call_emergency).toBe(true);
        expect(afterRefresh.body.emergency_level).toBe('IMMEDIATE');

        // 17: Notification provider failure -> durable outbox queued -> retried cleanly without duplicates
        const outageCaseRes = await withDb(async (db) => {
          const res = await db.query(
            `INSERT INTO public.cases (case_code, reported_by, child_description, latitude, longitude, location_label, emergency_level, status)
             VALUES ($1, $2, 'Task 9 provider outage retry case', 19.076, 72.8777, 'Mumbai Test', 'IMMEDIATE', 'ROUTING')
             RETURNING id`,
            [`NR-T9OUT-${randomUUID().slice(0, 6).toUpperCase()}`, citizenA.id],
          );
          return res.rows[0].id as string;
        });
        createdCaseIds.push(outageCaseRes);

        setNotificationDelivererForTest(async () => {
          throw new Error('Simulated transient notification outage');
        });
        const outageFlag = await request(app)
          .post(`/api/cases/${outageCaseRes}/emergency-flag`)
          .set('Authorization', `Bearer ${citizenA.token}`);
        expect(outageFlag.status).toBe(200);
        expect(outageFlag.body.delivery_summary.queued_for_retry_count).toBeGreaterThanOrEqual(1);
        expect(outageFlag.body.delivery_summary.persisted_db_count).toBe(0);

        setNotificationDelivererForTest(null);
        const retryStats = await processNotificationOutbox(50);
        expect(retryStats.completed).toBeGreaterThanOrEqual(1);

        const retriedNotifCount = await withDb(async (db) => {
          const res = await db.query(
            `SELECT count(*)::int AS n FROM public.notifications WHERE case_id = $1 AND user_id = $2 AND type = 'EMERGENCY_FLAG'`,
            [outageCaseRes, l2User.id],
          );
          return Number(res.rows[0]?.n ?? 0);
        });
        expect(retriedNotifCount).toBe(1);
      },
      30000,
    );
  },
);
