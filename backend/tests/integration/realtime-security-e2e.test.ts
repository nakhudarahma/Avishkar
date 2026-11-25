import { randomUUID } from 'node:crypto';
import path from 'node:path';
import dotenv from 'dotenv';
import pg from 'pg';
import request from 'supertest';
import { createClient } from '@supabase/supabase-js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

dotenv.config({ path: path.resolve(process.cwd(), '.env') });

import { createApp } from '../../src/app.js';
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

interface CapturedEvent {
  table: string;
  eventType: string;
  newRow: Record<string, unknown> | null;
  oldRow: Record<string, unknown> | null;
}

describe.skipIf(!canRunLiveE2E)(
  'Phase 2 Task 8: Supabase Realtime Publication, RLS Isolation & Role Event Delivery (Live)',
  () => {
    const app = createApp();
    const poolConfig = { connectionString: connStr, connectionTimeoutMillis: 15000 };
    const runTag = `TEST_T8RT_${Date.now()}_${randomUUID().slice(0, 6)}`;
    const testPassword = `NirikshanT8!${randomUUID().slice(0, 8)}`;

    const createdUserIds: string[] = [];
    const createdOrgIds: string[] = [];
    const createdCaseIds: string[] = [];
    const createdEscalationIds: string[] = [];
    const createdDispatchRequestIds: string[] = [];
    const createdOfferIds: string[] = [];
    const createdAssignmentIds: string[] = [];
    const createdProfAssignmentIds: string[] = [];
    const createdNotificationIds: string[] = [];

    let baselineCases = 0;
    let baselineUsers = 0;
    let baselineOrgs = 0;

    let citizenA!: TestUser;
    let citizenB!: TestUser;
    let l1UserA!: TestUser;
    let l1UserB!: TestUser;
    let l2User!: TestUser;
    let ngoOrgAId = '';
    let ngoOrgBId = '';
    let ngoUserA!: TestUser;
    let ngoUserB!: TestUser;
    let l3User!: TestUser;
    let l3OtherUser!: TestUser;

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
      role: 'citizen' | 'pcrn_l1' | 'pcrn_l2' | 'pcrn_l3' | 'ngo',
      label: string,
      opts: { orgId?: string } = {},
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
          [id, `${runTag} ${label}`, `+9198600${Math.floor(10000 + Math.random() * 89999)}`],
        );
        await db.query(
          `INSERT INTO public.user_roles (user_id, role, is_active, approval_status)
           VALUES ($1, $2::public.app_role, true, 'APPROVED')
           ON CONFLICT (user_id, role) DO UPDATE SET is_active = true, approval_status = 'APPROVED'`,
          [id, role],
        );
        if (role === 'pcrn_l1' || role === 'pcrn_l2' || role === 'pcrn_l3') {
          await db.query(
            `INSERT INTO public.responder_profiles (user_id, organization_id, response_radius_km, active, approved, id_type, certification_name, assessment_score)
             VALUES ($1, $2, 10, true, true, 'Aadhaar', 'Field Safeguarding Cert', 92)
             ON CONFLICT (user_id) DO UPDATE SET active = true, approved = true`,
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
             VALUES ($1, $2, 'NGO Coordinator', 'ngo_admin', true, 'APPROVED', true)
             ON CONFLICT (organization_id, user_id) DO UPDATE SET approved = true, authorization_status = 'APPROVED', is_active = true`,
            [opts.orgId, id],
          );
        }
      });

      const token = await loginWithRetry(email);
      return { id, token, email };
    }

    async function subscribeUserToTables(
      user: TestUser,
      channelLabel: string,
      tables: Array<{ table: string; filter?: string }>,
    ) {
      const client = createClient(supabaseUrl!, supabaseAnonKey!, {
        auth: { persistSession: false, autoRefreshToken: false },
        global: { headers: { Authorization: `Bearer ${user.token}` } },
      });
      await client.realtime.setAuth(user.token);

      const events: CapturedEvent[] = [];
      const channel = client.channel(`${runTag}:${channelLabel}:${randomUUID().slice(0, 6)}`);

      for (const spec of tables) {
        channel.on(
          'postgres_changes',
          {
            event: '*',
            schema: 'public',
            table: spec.table,
            ...(spec.filter ? { filter: spec.filter } : {}),
          },
          (payload) => {
            events.push({
              table: payload.table,
              eventType: payload.eventType,
              newRow: (payload.new as Record<string, unknown>) || null,
              oldRow: (payload.old as Record<string, unknown>) || null,
            });
          },
        );
      }

      await new Promise<void>((resolve, reject) => {
        const timeout = setTimeout(
          () => reject(new Error(`Timed out subscribing ${channelLabel}`)),
          10000,
        );
        channel.subscribe((status, err) => {
          if (status === 'SUBSCRIBED') {
            clearTimeout(timeout);
            setTimeout(resolve, 350);
          } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
            clearTimeout(timeout);
            reject(err ?? new Error(`Subscription failed (${status}) for ${channelLabel}`));
          }
        });
      });

      return {
        events,
        async waitFor(predicate: (e: CapturedEvent) => boolean, timeoutMs = 12000) {
          const deadline = Date.now() + timeoutMs;
          while (Date.now() < deadline) {
            const match = events.find(predicate);
            if (match) return match;
            await new Promise((r) => setTimeout(r, 120));
          }
          return null;
        },
        async cleanup() {
          await channel.unsubscribe().catch(() => {});
          await client.removeAllChannels().catch(() => {});
          try {
            client.realtime.disconnect();
          } catch {
            // ignore disconnect errors
          }
        },
      };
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

      const orgIds = await withDb(async (db) => {
        const insA = await db.query(
          `INSERT INTO public.organizations (name, organization_type, approval_status, is_active, state_district, address, pin_code, official_email, official_contact)
           VALUES ($1, 'NGO', 'APPROVED', true, 'Mumbai', 'Test Wing A', '400001', $2, '+919900011001')
           RETURNING id`,
          [`${runTag} Org A`, `${runTag.toLowerCase()}.orga@nirikshan-test.example.com`],
        );
        const insB = await db.query(
          `INSERT INTO public.organizations (name, organization_type, approval_status, is_active, state_district, address, pin_code, official_email, official_contact)
           VALUES ($1, 'NGO', 'APPROVED', true, 'Pune', 'Test Wing B', '411001', $2, '+919900011002')
           RETURNING id`,
          [`${runTag} Org B`, `${runTag.toLowerCase()}.orgb@nirikshan-test.example.com`],
        );
        return [insA.rows[0].id as string, insB.rows[0].id as string];
      });
      ngoOrgAId = orgIds[0];
      ngoOrgBId = orgIds[1];
      createdOrgIds.push(ngoOrgAId, ngoOrgBId);

      citizenA = await createTempUser('citizen', 'cit_a');
      citizenB = await createTempUser('citizen', 'cit_b');
      l1UserA = await createTempUser('pcrn_l1', 'l1_a');
      l1UserB = await createTempUser('pcrn_l1', 'l1_b');
      l2User = await createTempUser('pcrn_l2', 'l2');
      ngoUserA = await createTempUser('ngo', 'ngo_a', { orgId: ngoOrgAId });
      ngoUserB = await createTempUser('ngo', 'ngo_b', { orgId: ngoOrgBId });
      l3User = await createTempUser('pcrn_l3', 'l3_a', { orgId: ngoOrgAId });
      l3OtherUser = await createTempUser('pcrn_l3', 'l3_b', { orgId: ngoOrgBId });
    }, 45000);

    afterAll(async () => {
      await withDb(async (db) => {
        for (const id of createdNotificationIds) {
          await db.query('DELETE FROM public.notifications WHERE id = $1', [id]).catch(() => {});
        }
        for (const cid of createdCaseIds) {
          await db.query('DELETE FROM public.notifications WHERE case_id = $1', [cid]).catch(() => {});
          await db.query('DELETE FROM public.case_status_history WHERE case_id = $1', [cid]).catch(() => {});
          await db.query('DELETE FROM public.verification_evidence WHERE case_id = $1', [cid]).catch(() => {});
          await db.query('DELETE FROM public.case_verifications WHERE case_id = $1', [cid]).catch(() => {});
          await db.query('DELETE FROM public.chat_messages WHERE case_id = $1', [cid]).catch(() => {});
          await db.query('DELETE FROM public.ngo_professional_assignments WHERE case_id = $1', [cid]).catch(() => {});
          await db.query('DELETE FROM public.case_assignments WHERE case_id = $1', [cid]).catch(() => {});
          await db.query('DELETE FROM public.case_escalations WHERE case_id = $1', [cid]).catch(() => {});
          await db.query('DELETE FROM public.dispatch_offers WHERE case_id = $1', [cid]).catch(() => {});
          await db.query('DELETE FROM public.dispatch_requests WHERE case_id = $1', [cid]).catch(() => {});
          await db.query('DELETE FROM public.audit_logs WHERE entity_id = $1', [cid]).catch(() => {});
          await db.query('DELETE FROM public.cases WHERE id = $1', [cid]).catch(() => {});
        }
        for (const id of createdOfferIds) {
          await db.query('DELETE FROM public.dispatch_offers WHERE id = $1', [id]).catch(() => {});
        }
        for (const id of createdDispatchRequestIds) {
          await db.query('DELETE FROM public.dispatch_requests WHERE id = $1', [id]).catch(() => {});
        }
        for (const id of createdEscalationIds) {
          await db.query('DELETE FROM public.case_escalations WHERE id = $1', [id]).catch(() => {});
        }
        for (const id of createdProfAssignmentIds) {
          await db.query('DELETE FROM public.ngo_professional_assignments WHERE id = $1', [id]).catch(() => {});
        }
        for (const id of createdAssignmentIds) {
          await db.query('DELETE FROM public.case_assignments WHERE id = $1', [id]).catch(() => {});
        }
        for (const uid of createdUserIds) {
          await db.query('DELETE FROM public.notifications WHERE user_id = $1', [uid]).catch(() => {});
          await db.query('DELETE FROM public.audit_logs WHERE actor_id = $1 OR entity_id = $1', [uid]).catch(() => {});
          await db.query('DELETE FROM public.organization_members WHERE user_id = $1', [uid]).catch(() => {});
          await db.query('DELETE FROM public.responder_profiles WHERE user_id = $1', [uid]).catch(() => {});
          await db.query('DELETE FROM public.user_roles WHERE user_id = $1', [uid]).catch(() => {});
          await db.query('DELETE FROM public.profiles WHERE id = $1', [uid]).catch(() => {});
        }
      });

      for (const uid of createdUserIds) {
        await admin.auth.admin.deleteUser(uid).catch(() => {});
      }
      await withDb(async (db) => {
        for (const oid of createdOrgIds) {
          await db.query('DELETE FROM public.audit_logs WHERE entity_id = $1', [oid]).catch(() => {});
          await db.query('DELETE FROM public.organizations WHERE id = $1', [oid]).catch(() => {});
        }
      });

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

    it('confirms all 9 realtime tables are published with RLS enabled', async () => {
      const rows = await withDb(async (db) => {
        const res = await db.query(
          `SELECT pt.tablename, c.relrowsecurity
           FROM pg_publication_tables pt
           JOIN pg_class c ON c.relname = pt.tablename
           JOIN pg_namespace n ON n.oid = c.relnamespace AND n.nspname = pt.schemaname
           WHERE pt.pubname = 'supabase_realtime' AND pt.schemaname = 'public'
           ORDER BY pt.tablename`,
        );
        return res.rows;
      });
      const expectedTables = [
        'case_assignments',
        'case_escalations',
        'cases',
        'chat_messages',
        'dispatch_offers',
        'dispatch_requests',
        'ngo_professional_assignments',
        'notifications',
        'verification_evidence',
      ];
      const byName = new Map(rows.map((r) => [r.tablename as string, Boolean(r.relrowsecurity)]));
      for (const t of expectedTables) {
        expect(byName.has(t)).toBe(true);
        expect(byName.get(t)).toBe(true);
      }
    });

    it('protects GET /api/realtime/config with auth and exposes only public anon credentials', async () => {
      const unauth = await request(app).get('/api/realtime/config');
      expect(unauth.status).toBe(401);

      const authed = await request(app)
        .get('/api/realtime/config')
        .set('Authorization', `Bearer ${citizenA.token}`);
      expect(authed.status).toBe(200);
      expect(authed.body.enabled).toBe(true);
      expect(authed.body.supabase_url).toBe(supabaseUrl);
      expect(authed.body.supabase_anon_key).toBe(supabaseAnonKey);
      expect(JSON.stringify(authed.body)).not.toContain(process.env.SUPABASE_SERVICE_ROLE_KEY!);
      expect(authed.body.tables).toContain('notifications');
      expect(authed.body.tables).toContain('dispatch_offers');
    });

    it(
      'enforces Citizen RLS isolation over live WebSockets and persists notification read state',
      async () => {
        const subA = await subscribeUserToTables(citizenA, 'cit-a', [
          { table: 'notifications', filter: `user_id=eq.${citizenA.id}` },
          { table: 'cases', filter: `reported_by=eq.${citizenA.id}` },
        ]);
        const subB = await subscribeUserToTables(citizenB, 'cit-b-unfiltered', [
          { table: 'notifications' },
          { table: 'cases' },
        ]);

        try {
          const caseCode = `NR-T8-${randomUUID().slice(0, 6).toUpperCase()}`;
          const caseId = await withDb(async (db) => {
            const res = await db.query(
              `INSERT INTO public.cases (case_code, reported_by, child_description, latitude, longitude, location_label, status)
               VALUES ($1, $2, 'Task 8 realtime citizen isolation check', 19.0760, 72.8777, 'Dadar Test', 'SUBMITTED')
               RETURNING id`,
              [caseCode, citizenA.id],
            );
            return res.rows[0].id as string;
          });
          createdCaseIds.push(caseId);

          const notifId = await withDb(async (db) => {
            const res = await db.query(
              `INSERT INTO public.notifications (user_id, case_id, type, title, body)
               VALUES ($1, $2, 'CASE_STATUS_UPDATE', 'Case Received', 'Report logged cleanly.')
               RETURNING id`,
              [citizenA.id, caseId],
            );
            return res.rows[0].id as string;
          });
          createdNotificationIds.push(notifId);

          const citACaseEvt = await subA.waitFor(
            (e) => e.table === 'cases' && e.newRow?.id === caseId,
          );
          const citANotifEvt = await subA.waitFor(
            (e) => e.table === 'notifications' && e.newRow?.id === notifId,
          );
          expect(citACaseEvt).not.toBeNull();
          expect(citANotifEvt).not.toBeNull();

          // Citizen B (even subscribed without filters!) MUST NOT receive Citizen A's case or notification
          await new Promise((r) => setTimeout(r, 800));
          expect(subB.events.some((e) => e.newRow?.id === caseId || e.newRow?.id === notifId)).toBe(false);

          // Mark notification read persistently via backend API
          const markRes = await request(app)
            .patch(`/api/notifications/${notifId}/read`)
            .set('Authorization', `Bearer ${citizenA.token}`);
          expect(markRes.status).toBe(200);

          const listRes = await request(app)
            .get('/api/notifications')
            .set('Authorization', `Bearer ${citizenA.token}`);
          expect(listRes.status).toBe(200);
          const found = (listRes.body as Array<{ id: string; read_at: string | null }>).find(
            (n) => n.id === notifId,
          );
          expect(Boolean(found?.read_at)).toBe(true);
        } finally {
          await subA.cleanup();
          await subB.cleanup();
        }
      },
      30000,
    );

    it(
      'delivers L1 dispatch offers, L2 open escalations, and cross-NGO/revoked-L3 RLS boundaries in real time',
      async () => {
        const caseId = await withDb(async (db) => {
          const res = await db.query(
            `INSERT INTO public.cases (case_code, reported_by, child_description, latitude, longitude, location_label, status)
             VALUES ($1, $2, 'Task 8 multi-role workflow realtime security check', 19.0760, 72.8777, 'Andheri West', 'VERIFIED')
             RETURNING id`,
            [`NR-T8M-${randomUUID().slice(0, 6).toUpperCase()}`, citizenA.id],
          );
          const cid = res.rows[0].id as string;
          await db.query(
            `INSERT INTO public.case_verifications (case_id, verifier_id, status, notes)
             VALUES ($1, $2, 'VERIFIED', 'Human verification recorded for Task 8 realtime test')`,
            [cid, l1UserA.id],
          );
          return cid;
        });
        createdCaseIds.push(caseId);

        const subL1A = await subscribeUserToTables(l1UserA, 'l1-a', [{ table: 'dispatch_offers' }]);
        const subL1B = await subscribeUserToTables(l1UserB, 'l1-b', [{ table: 'dispatch_offers' }]);
        const subL2 = await subscribeUserToTables(l2User, 'l2', [{ table: 'case_escalations' }]);
        const subNgoA = await subscribeUserToTables(ngoUserA, 'ngo-a', [
          { table: 'case_assignments' },
          { table: 'ngo_professional_assignments' },
          { table: 'notifications', filter: `user_id=eq.${ngoUserA.id}` },
        ]);
        const subNgoB = await subscribeUserToTables(ngoUserB, 'ngo-b-unfiltered', [
          { table: 'case_assignments' },
          { table: 'ngo_professional_assignments' },
          { table: 'cases' },
        ]);
        const subL3A = await subscribeUserToTables(l3User, 'l3-a', [
          { table: 'ngo_professional_assignments' },
          { table: 'cases' },
        ]);

        try {
          // 1. Progressive L1 Dispatch offer ONLY reaches targeted responder L1 A (not L1 B)
          const { reqId, offerId } = await withDb(async (db) => {
            const rq = await db.query(
              `INSERT INTO public.dispatch_requests (case_id, status, current_radius_m, max_radius_m, radii_meters, stage_timeouts_seconds, case_latitude, case_longitude)
               VALUES ($1, 'SEARCHING', 1000, 10000, ARRAY[1000,3000,10000], ARRAY[120,120,180], 19.0760, 72.8777)
               RETURNING id`,
              [caseId],
            );
            const of = await db.query(
              `INSERT INTO public.dispatch_offers (dispatch_id, case_id, responder_id, radius_m, distance_m, responder_latitude, responder_longitude, location_recorded_at, expires_at)
               VALUES ($1, $2, $3, 1000, 420, 19.0780, 72.8790, NOW(), NOW() + interval '5 minutes')
               RETURNING id`,
              [rq.rows[0].id, caseId, l1UserA.id],
            );
            return { reqId: rq.rows[0].id as string, offerId: of.rows[0].id as string };
          });
          createdDispatchRequestIds.push(reqId);
          createdOfferIds.push(offerId);

          const l1AOfferEvt = await subL1A.waitFor(
            (e) => e.table === 'dispatch_offers' && e.newRow?.id === offerId,
          );
          expect(l1AOfferEvt).not.toBeNull();
          await new Promise((r) => setTimeout(r, 500));
          expect(subL1B.events.some((e) => e.newRow?.id === offerId)).toBe(false);

          // 2. L2 Open Escalation reaches L2 in real time
          const escId = await withDb(async (db) => {
            const res = await db.query(
              `INSERT INTO public.case_escalations (case_id, requested_by, reason, status)
               VALUES ($1, $2, 'Requires NGO & specialist support', 'OPEN')
               RETURNING id`,
              [caseId, l1UserA.id],
            );
            return res.rows[0].id as string;
          });
          createdEscalationIds.push(escId);

          const l2EscEvt = await subL2.waitFor(
            (e) => e.table === 'case_escalations' && e.newRow?.id === escId,
          );
          expect(l2EscEvt).not.toBeNull();

          // 3. Intelligent NGO routing referral & L3 assignment ONLY reach Org A (never Org B!)
          const assignId = await withDb(async (db) => {
            const res = await db.query(
              `INSERT INTO public.case_assignments (case_id, responder_id, assistance_type, organization_id, status, decision_reason)
               VALUES ($1, $2, 'NGO', $3, 'ACCEPTED', 'Task 8 routing test')
               RETURNING id`,
              [caseId, ngoUserA.id, ngoOrgAId],
            );
            await db.query(`UPDATE public.cases SET status = 'INTERVENTION' WHERE id = $1`, [caseId]);
            return res.rows[0].id as string;
          });
          createdAssignmentIds.push(assignId);

          const profAssignId = await withDb(async (db) => {
            const res = await db.query(
              `INSERT INTO public.ngo_professional_assignments (case_id, organization_id, professional_user_id, assigned_by, status)
               VALUES ($1, $2, $3, $4, 'ACTIVE')
               RETURNING id`,
              [caseId, ngoOrgAId, l3User.id, ngoUserA.id],
            );
            return res.rows[0].id as string;
          });
          createdProfAssignmentIds.push(profAssignId);

          const ngoAEsc = await subNgoA.waitFor(
            (e) => e.table === 'case_assignments' && e.newRow?.id === assignId,
          );
          const l3AssignEvt = await subL3A.waitFor(
            (e) => e.table === 'ngo_professional_assignments' && e.newRow?.id === profAssignId,
          );
          expect(ngoAEsc).not.toBeNull();
          expect(l3AssignEvt).not.toBeNull();

          // Org B and unassigned L3 from Org B NEVER receive Org A's referral, assignment, or case update
          expect(
            subNgoB.events.some(
              (e) =>
                e.newRow?.id === assignId ||
                e.newRow?.id === profAssignId ||
                e.newRow?.id === caseId,
            ),
          ).toBe(false);
          const l3OtherDenied = await request(app)
            .get(`/api/cases/${caseId}`)
            .set('Authorization', `Bearer ${l3OtherUser.token}`);
          expect([403, 404]).toContain(l3OtherDenied.status);

          // 4. L3 intervention update triggers live notification to overseeing NGO officer & Citizen
          const profUpdateRes = await request(app)
            .post(`/api/cases/${caseId}/professional-update`)
            .set('Authorization', `Bearer ${l3User.token}`)
            .send({
              action: 'INTERVENTION_STARTED',
              notes: 'Initial child protection counseling session recorded.',
            });
          expect(profUpdateRes.status).toBe(201);

          const ngoNotifEvt = await subNgoA.waitFor(
            (e) =>
              e.table === 'notifications' &&
              e.newRow?.case_id === caseId &&
              e.newRow?.type === 'INTERVENTION_UPDATE',
          );
          expect(ngoNotifEvt).not.toBeNull();

          // 5. Revoked L3 immediately loses case access on API & tightened cases_involved_read RLS
          await withDb(async (db) => {
            await db.query(
              `UPDATE public.ngo_professional_assignments SET status = 'REASSIGNED', reassignment_reason = 'Task 8 revoke check' WHERE id = $1`,
              [profAssignId],
            );
          });
          subL3A.events.length = 0;
          await withDb(async (db) => {
            await db.query(`UPDATE public.cases SET location_label = 'Updated After Revoke' WHERE id = $1`, [
              caseId,
            ]);
          });
          await new Promise((r) => setTimeout(r, 700));
          expect(subL3A.events.some((e) => e.table === 'cases' && e.newRow?.id === caseId)).toBe(false);

          const l3Denied = await request(app)
            .get(`/api/cases/${caseId}`)
            .set('Authorization', `Bearer ${l3User.token}`);
          expect([403, 404]).toContain(l3Denied.status);
        } finally {
          await Promise.all([
            subL1A.cleanup(),
            subL1B.cleanup(),
            subL2.cleanup(),
            subNgoA.cleanup(),
            subNgoB.cleanup(),
            subL3A.cleanup(),
          ]);
        }
      },
      30000,
    );
  },
);
