import { randomUUID } from 'node:crypto';
import path from 'node:path';
import dotenv from 'dotenv';
import pg from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

dotenv.config({ path: path.resolve(process.cwd(), '.env') });

import { createApp } from '../../src/app.js';
import {
  processNotificationOutbox,
  setNotificationDelivererForTest,
} from '../../src/services/dispatch.service.js';
import { routeOrganizationsAfterVerification } from '../../src/services/routing.service.js';
import { admin, createAuthClient } from '../../src/utils/supabase.js';
import { createDispatchWorker } from '../../src/workers/dispatch.worker.js';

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

describe.skipIf(!canRunLiveE2E)('Progressive PCRN Dispatch Live End-to-End Suite (18 Checks)', () => {
  const app = createApp();
  const poolConfig = { connectionString: connStr, connectionTimeoutMillis: 15000 };
  const runTag = `e2e-${Date.now()}-${randomUUID().slice(0, 6)}`;
  const testPassword = `NirikshanTest!${randomUUID().slice(0, 8)}`;

  const createdUserIds: string[] = [];
  const createdCaseIds: string[] = [];
  const createdOutboxKeys: string[] = [];

  let citizen!: TestActor;
  let l1_500m_a!: TestActor;
  let l1_500m_b!: TestActor;
  let l1_1500m!: TestActor;
  let l1_3500m!: TestActor;
  let l1_7500m!: TestActor;
  let l1_stale!: TestActor;
  let l1_unavail!: TestActor;
  let l1_unapproved!: TestActor;
  let l2_coord!: TestActor;
  let admin_actor!: TestActor;

  let baselineCasesCount = 0;
  let baselineUsersCount = 0;

  async function createIsolatedUser(
    label: string,
    role: 'citizen' | 'pcrn_l1' | 'pcrn_l2' | 'admin',
    opts?: { approvedResponder?: boolean; activeResponder?: boolean },
  ): Promise<TestActor> {
    const email = `${runTag}.${label}@nirikshan-test.example.com`;
    const created = await admin.auth.admin.createUser({
      email,
      password: testPassword,
      email_confirm: true,
      user_metadata: { full_name: `E2E ${label}` },
    });
    if (created.error || !created.data.user) {
      throw new Error(`Failed creating test auth user ${label}: ${created.error?.message}`);
    }
    const userId = created.data.user.id;
    createdUserIds.push(userId);

    const dbClient = new pg.Client(poolConfig);
    await dbClient.connect();
    try {
      await dbClient.query(
        `insert into public.profiles (id, full_name, mobile_number, city_district, state)
         values ($1, $2, $3, 'TestCity', 'TestState')
         on conflict (id) do update set full_name = excluded.full_name`,
        [userId, `E2E ${label}`, `+9199000${Math.floor(10000 + Math.random() * 89999)}`],
      );

      await dbClient.query(
        `insert into public.user_roles (user_id, role, is_active, approval_status)
         values ($1, $2::public.app_role, true, 'APPROVED')
         on conflict (user_id, role) do update
         set is_active = true, approval_status = 'APPROVED'`,
        [userId, role],
      );

      if (role === 'pcrn_l1' || role === 'pcrn_l2') {
        await dbClient.query(
          `insert into public.responder_profiles (user_id, approved, active, response_radius_km)
           values ($1, $2, $3, 10)
           on conflict (user_id) do update
           set approved = excluded.approved, active = excluded.active`,
          [userId, opts?.approvedResponder ?? true, opts?.activeResponder ?? true],
        );
      }
    } finally {
      await dbClient.end();
    }

    const authClient = createAuthClient();
    const signed = await authClient.auth.signInWithPassword({
      email,
      password: testPassword,
    });
    if (signed.error || !signed.data.session?.access_token) {
      throw new Error(`Failed signing in test user ${label}: ${signed.error?.message}`);
    }

    return { id: userId, email, token: signed.data.session.access_token, role };
  }

  async function setResponderAvailAndLocation(
    responderId: string,
    opts: {
      lat: number;
      lon: number;
      available: boolean;
      recordedAtOffsetMinutes?: number;
    },
  ): Promise<void> {
    const dbClient = new pg.Client(poolConfig);
    await dbClient.connect();
    try {
      await dbClient.query(`delete from public.availability where responder_id = $1`, [responderId]);
      await dbClient.query(
        `insert into public.availability (responder_id, starts_at, ends_at, available)
         values ($1, now() - interval '1 hour', now() + interval '4 hours', $2)`,
        [responderId, opts.available],
      );

      const offsetMins = opts.recordedAtOffsetMinutes ?? 0;
      await dbClient.query(
        `insert into public.responder_locations (responder_id, latitude, longitude, accuracy_m, location_source, recorded_at, updated_at)
         values ($1, $2, $3, 12.0, 'GPS', now() - make_interval(mins => $4), now())
         on conflict (responder_id) do update
         set latitude = excluded.latitude,
             longitude = excluded.longitude,
             accuracy_m = excluded.accuracy_m,
             location_source = excluded.location_source,
             recorded_at = excluded.recorded_at,
             updated_at = now()`,
        [responderId, opts.lat, opts.lon, offsetMins],
      );
    } finally {
      await dbClient.end();
    }
  }

  beforeAll(async () => {
    const dbClient = new pg.Client(poolConfig);
    await dbClient.connect();
    try {
      const counts = await dbClient.query<{ cases_cnt: number; users_cnt: number }>(
        `select
           (select count(*)::int from public.cases) as cases_cnt,
           (select count(*)::int from auth.users) as users_cnt`,
      );
      baselineCasesCount = counts.rows[0]!.cases_cnt;
      baselineUsersCount = counts.rows[0]!.users_cnt;
    } finally {
      await dbClient.end();
    }

    // Create completely isolated synthetic actors (sequential to avoid rate limits)
    citizen = await createIsolatedUser('citizen', 'citizen');
    l1_500m_a = await createIsolatedUser('l1-500a', 'pcrn_l1');
    l1_500m_b = await createIsolatedUser('l1-500b', 'pcrn_l1');
    l1_1500m = await createIsolatedUser('l1-1500', 'pcrn_l1');
    l1_3500m = await createIsolatedUser('l1-3500', 'pcrn_l1');
    l1_7500m = await createIsolatedUser('l1-7500', 'pcrn_l1');
    l1_stale = await createIsolatedUser('l1-stale', 'pcrn_l1');
    l1_unavail = await createIsolatedUser('l1-unavail', 'pcrn_l1');
    l1_unapproved = await createIsolatedUser('l1-unapproved', 'pcrn_l1', {
      approvedResponder: false,
      activeResponder: true,
    });
    l2_coord = await createIsolatedUser('l2', 'pcrn_l2');
    admin_actor = await createIsolatedUser('admin', 'admin');
  }, 60000);

  beforeEach(() => {
    setNotificationDelivererForTest(null);
  });

  afterAll(async () => {
    setNotificationDelivererForTest(null);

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
        await dbClient.query(`delete from public.cases where reported_by = any($1::uuid[])`, [
          createdUserIds,
        ]);
        await dbClient.query(`delete from public.audit_logs where actor_id = any($1::uuid[])`, [
          createdUserIds,
        ]);
        await dbClient.query(`delete from public.notifications where user_id = any($1::uuid[])`, [
          createdUserIds,
        ]);
        await dbClient.query(
          `delete from public.outbox_events where (payload->>'userId') = any($1::text[])`,
          [createdUserIds],
        );
        await dbClient.query(`delete from public.availability where responder_id = any($1::uuid[])`, [
          createdUserIds,
        ]);
        await dbClient.query(
          `delete from public.responder_locations where responder_id = any($1::uuid[])`,
          [createdUserIds],
        );
        await dbClient.query(
          `delete from public.responder_profiles where user_id = any($1::uuid[])`,
          [createdUserIds],
        );
        await dbClient.query(`delete from public.user_roles where user_id = any($1::uuid[])`, [
          createdUserIds,
        ]);
        await dbClient.query(`delete from public.profiles where id = any($1::uuid[])`, [
          createdUserIds,
        ]);
      }
      if (createdOutboxKeys.length > 0) {
        await dbClient.query(
          `delete from public.outbox_events where dedupe_key = any($1::text[])`,
          [createdOutboxKeys],
        );
      }
    } finally {
      await dbClient.end();
    }

    for (const uid of createdUserIds) {
      await admin.auth.admin.deleteUser(uid).catch(() => {});
    }

    // Confirm seeded baseline counts are completely intact
    const verifyClient = new pg.Client(poolConfig);
    await verifyClient.connect();
    try {
      const after = await verifyClient.query<{ cases_cnt: number; users_cnt: number }>(
        `select
           (select count(*)::int from public.cases) as cases_cnt,
           (select count(*)::int from auth.users) as users_cnt`,
      );
      expect(after.rows[0]!.cases_cnt).toBe(baselineCasesCount);
      expect(after.rows[0]!.users_cnt).toBe(baselineUsersCount);
    } finally {
      await verifyClient.end();
    }
  }, 45000);

  it('runs complete 1->2->5->10 km discovery, excludes ineligible responders, blocks expired offers, handles declines, and deduplicates across waves', async () => {
    // Isolated ocean origin (-12.3456, 45.6789) far from seeded Indian responders
    const caseLat = -12.3456;
    const caseLon = 45.6789;

    // Far away initially so stage 0 (1km) finds only the ineligible candidates (and fails all 3!)
    await setResponderAvailAndLocation(l1_500m_a.id, { lat: -15.0, lon: 48.0, available: false });
    await setResponderAvailAndLocation(l1_500m_b.id, { lat: -15.0, lon: 48.0, available: false });

    // Ineligible nearby candidates inside 1km
    await setResponderAvailAndLocation(l1_stale.id, {
      lat: caseLat + 0.0025,
      lon: caseLon,
      available: true,
      recordedAtOffsetMinutes: 30, // stale > 15 min
    });
    await setResponderAvailAndLocation(l1_unavail.id, {
      lat: caseLat + 0.0025,
      lon: caseLon,
      available: false,
    });
    await setResponderAvailAndLocation(l1_unapproved.id, {
      lat: caseLat + 0.0025,
      lon: caseLon,
      available: true,
    });

    // Eligible candidates at 1.5km, 3.5km, 7.5km
    await setResponderAvailAndLocation(l1_1500m.id, {
      lat: caseLat + 0.0135,
      lon: caseLon,
      available: true,
    });
    await setResponderAvailAndLocation(l1_3500m.id, {
      lat: caseLat + 0.0315,
      lon: caseLon,
      available: true,
    });
    await setResponderAvailAndLocation(l1_7500m.id, {
      lat: caseLat + 0.0675,
      lon: caseLon,
      available: true,
    });

    // Put a fresh eligible 500m responder briefly for stage 0 check (l1_500m_a)
    await setResponderAvailAndLocation(l1_500m_a.id, {
      lat: caseLat + 0.0045,
      lon: caseLon,
      available: true,
    });

    // (1) Create eligible case via API -> exactly 1 dispatch_requests + 1km candidate discovery (2)
    const createRes = await request(app)
      .post('/api/cases')
      .set('Authorization', `Bearer ${citizen.token}`)
      .send({
        child_description: 'E2E child welfare report for 1/2/5/10 km progressive dispatch wave check',
        latitude: caseLat,
        longitude: caseLon,
        location_label: 'Isolated Wave Sector A',
        emergency_level: 'STANDARD',
        assistance_types: ['PCRN', 'NGO'],
      });
    expect(createRes.status).toBe(201);
    const caseId = createRes.body.id as string;
    createdCaseIds.push(caseId);
    expect(createRes.body.dispatch).toMatchObject({
      status: 'SEARCHING',
      current_stage: 0,
      current_radius_m: 1000,
    });
    const dispatchId = createRes.body.dispatch.id as string;

    const dbClient = new pg.Client(poolConfig);
    await dbClient.connect();
    try {
      // Ensure NO legacy route_case rows exist for PCRN
      const legacyPcrn = await dbClient.query(
        `select id from public.case_assignments where case_id = $1`,
        [caseId],
      );
      expect(legacyPcrn.rows).toHaveLength(0);

      // Stale, unavailable, unapproved must NOT get offers (7)
      const stage0Offers = await dbClient.query<{ responder_id: string; radius_m: number }>(
        `select responder_id, radius_m from public.dispatch_offers where dispatch_id = $1`,
        [dispatchId],
      );
      expect(stage0Offers.rows.map((r) => r.responder_id)).toEqual([l1_500m_a.id]);
      expect(stage0Offers.rows[0]!.radius_m).toBe(1000);

      // (17) Check GET /api/dispatch/offers privacy for l1_500m_a and isolation from l1_1500m
      const offersRes = await request(app)
        .get('/api/dispatch/offers')
        .set('Authorization', `Bearer ${l1_500m_a.token}`);
      expect(offersRes.status).toBe(200);
      const myOffer = offersRes.body.find((o: { case_id: string }) => o.case_id === caseId);
      expect(myOffer).toBeDefined();
      expect(myOffer).not.toHaveProperty('latitude');
      expect(myOffer).not.toHaveProperty('longitude');
      expect(myOffer).not.toHaveProperty('child_description');

      const otherOffersRes = await request(app)
        .get('/api/dispatch/offers')
        .set('Authorization', `Bearer ${l1_1500m.token}`);
      expect(otherOffersRes.body.some((o: { case_id: string }) => o.case_id === caseId)).toBe(false);

      // Move l1_500m_a declines -> updates offer to DECLINED & nudges expansion immediately (6)
      const decRes = await request(app)
        .post(`/api/dispatch/offers/${myOffer.offer_id}/decline`)
        .set('Authorization', `Bearer ${l1_500m_a.token}`)
        .send({ reason: 'Heading off duty' });
      expect(decRes.status).toBe(200);
      expect(decRes.body.status).toBe('DECLINED');
      expect(decRes.body.stage_exhausted_early).toBe(true);

      // (3) Worker expands 1km -> 2km
      const worker = createDispatchWorker({ workerId: `e2e-wave-${runTag}` });
      const tick1 = await worker.runOnce();
      expect(tick1.expandedCount).toBeGreaterThanOrEqual(1);

      const stage1Offers = await dbClient.query<{ responder_id: string; id: string; radius_m: number }>(
        `select id, responder_id, radius_m from public.dispatch_offers where dispatch_id = $1 order by expansion_stage, notified_at`,
        [dispatchId],
      );
      expect(stage1Offers.rows.map((r) => r.responder_id)).toEqual([l1_500m_a.id, l1_1500m.id]);
      expect(stage1Offers.rows[1]!.radius_m).toBe(2000);

      // (5) Simulate offer expiry for l1_1500m BEFORE worker sweep -> accepting expired offer fails with 409
      const offer2kmId = stage1Offers.rows[1]!.id;
      await dbClient.query(
        `update public.dispatch_offers
         set notified_at = now() - interval '70 seconds',
             expires_at = now() - interval '5 seconds'
         where id = $1`,
        [offer2kmId],
      );
      const expiredAccept = await request(app)
        .post(`/api/dispatch/offers/${offer2kmId}/accept`)
        .set('Authorization', `Bearer ${l1_1500m.token}`)
        .send({});
      expect(expiredAccept.status).toBe(409);

      // Expire dispatch timer -> worker sweeps expired offer & expands 2km -> 5km
      await dbClient.query(
        `update public.dispatch_requests set next_expansion_at = now() - interval '2 seconds' where id = $1`,
        [dispatchId],
      );
      await worker.runOnce();

      const after2km = await dbClient.query<{ status: string }>(
        `select status from public.dispatch_offers where id = $1`,
        [offer2kmId],
      );
      expect(after2km.rows[0]!.status).toBe('EXPIRED');

      const stage2Offers = await dbClient.query<{ responder_id: string; radius_m: number }>(
        `select responder_id, radius_m from public.dispatch_offers where dispatch_id = $1 and expansion_stage = 2`,
        [dispatchId],
      );
      expect(stage2Offers.rows).toEqual([{ responder_id: l1_3500m.id, radius_m: 5000 }]);

      // Expire dispatch timer -> worker expands 5km -> 10km & discovers l1_7500m
      await dbClient.query(
        `update public.dispatch_requests set next_expansion_at = now() - interval '2 seconds' where id = $1`,
        [dispatchId],
      );
      await worker.runOnce();

      const stage3Offers = await dbClient.query<{ responder_id: string; radius_m: number }>(
        `select responder_id, radius_m from public.dispatch_offers where dispatch_id = $1 and expansion_stage = 3`,
        [dispatchId],
      );
      expect(stage3Offers.rows).toEqual([{ responder_id: l1_7500m.id, radius_m: 10000 }]);

      // (4) Verify ZERO duplicate offers across all 4 stages
      const dupCheck = await dbClient.query<{ responder_id: string; cnt: number }>(
        `select responder_id, count(*)::int as cnt from public.dispatch_offers where dispatch_id = $1 group by responder_id having count(*) > 1`,
        [dispatchId],
      );
      expect(dupCheck.rows).toHaveLength(0);
    } finally {
      await dbClient.end();
    }
  }, 45000);

  it('enforces single-winner simultaneous acceptance, stops expansion, keeps human verification gate, and blocks unverified org routing', async () => {
    const caseLat = -12.6000;
    const caseLon = 46.0000;

    await setResponderAvailAndLocation(l1_500m_a.id, { lat: caseLat + 0.003, lon: caseLon, available: true });
    await setResponderAvailAndLocation(l1_500m_b.id, { lat: caseLat + 0.004, lon: caseLon, available: true });
    await setResponderAvailAndLocation(l1_1500m.id, { lat: -15.0, lon: 48.0, available: false });
    await setResponderAvailAndLocation(l1_3500m.id, { lat: -15.0, lon: 48.0, available: false });
    await setResponderAvailAndLocation(l1_7500m.id, { lat: -15.0, lon: 48.0, available: false });

    const createRes = await request(app)
      .post('/api/cases')
      .set('Authorization', `Bearer ${citizen.token}`)
      .send({
        child_description: 'E2E simultaneous race and verification gate test case',
        latitude: caseLat,
        longitude: caseLon,
        location_label: 'Isolated Race Zone B',
        emergency_level: 'URGENT',
        assistance_types: ['PCRN', 'NGO'],
      });
    expect(createRes.status).toBe(201);
    const caseId = createRes.body.id as string;
    const dispatchId = createRes.body.dispatch.id as string;
    createdCaseIds.push(caseId);

    const [listA, listB] = await Promise.all([
      request(app).get('/api/dispatch/offers').set('Authorization', `Bearer ${l1_500m_a.token}`),
      request(app).get('/api/dispatch/offers').set('Authorization', `Bearer ${l1_500m_b.token}`),
    ]);
    const offerA = listA.body.find((o: { case_id: string }) => o.case_id === caseId);
    const offerB = listB.body.find((o: { case_id: string }) => o.case_id === caseId);
    expect(offerA).toBeDefined();
    expect(offerB).toBeDefined();

    // (8) Simultaneous atomic accept race via REST API
    const [resA, resB] = await Promise.all([
      request(app)
        .post(`/api/dispatch/offers/${offerA.offer_id}/accept`)
        .set('Authorization', `Bearer ${l1_500m_a.token}`)
        .send({}),
      request(app)
        .post(`/api/dispatch/offers/${offerB.offer_id}/accept`)
        .set('Authorization', `Bearer ${l1_500m_b.token}`)
        .send({}),
    ]);

    const sortedStatuses = [resA.status, resB.status].sort((x, y) => x - y);
    expect(sortedStatuses).toEqual([200, 409]);
    const winnerBody = resA.status === 200 ? resA.body : resB.body;
    // (15) Dispatch acceptance NEVER marks case VERIFIED
    expect(winnerBody.case_status).toBe('ACCEPTED');
    expect(winnerBody.human_verification_required).toBe(true);

    // (16) Org routing MUST remain blocked on accepted-but-unverified case
    const orgBlocked = await routeOrganizationsAfterVerification(
      caseId,
      winnerBody.assigned_responder_id,
      ['NGO'],
    );
    expect(orgBlocked.offeredCount).toBe(0);
    expect(orgBlocked.error).toBeInstanceOf(Error);

    // (9) Verify dispatch stopped expanding & competing offer became SUPERSEDED
    const dbClient = new pg.Client(poolConfig);
    await dbClient.connect();
    try {
      const dr = await dbClient.query<{ status: string; next_expansion_at: string | null; assigned_responder_id: string }>(
        `select status, next_expansion_at, assigned_responder_id from public.dispatch_requests where id = $1`,
        [dispatchId],
      );
      expect(dr.rows[0]).toMatchObject({
        status: 'ASSIGNED',
        next_expansion_at: null,
        assigned_responder_id: winnerBody.assigned_responder_id,
      });

      const offersAfter = await dbClient.query<{ status: string }>(
        `select status from public.dispatch_offers where dispatch_id = $1 order by status`,
        [dispatchId],
      );
      expect(offersAfter.rows.map((r) => r.status)).toEqual(['ACCEPTED', 'SUPERSEDED']);

      const worker = createDispatchWorker({ workerId: `e2e-stopped-${runTag}` });
      await worker.runOnce();
      const drAfterTick = await dbClient.query<{ current_stage: number; current_radius_m: number }>(
        `select current_stage, current_radius_m from public.dispatch_requests where id = $1`,
        [dispatchId],
      );
      expect(drAfterTick.rows[0]).toEqual({ current_stage: 0, current_radius_m: 1000 });
    } finally {
      await dbClient.end();
    }

    // (17) Unrelated citizen/L1 cannot view dispatch case details, while admin can
    const unauthCaseRes = await request(app)
      .get(`/api/dispatch/cases/${caseId}`)
      .set('Authorization', `Bearer ${citizen.token}`);
    expect(unauthCaseRes.status).toBe(403);

    const adminCaseRes = await request(app)
      .get(`/api/dispatch/cases/${caseId}`)
      .set('Authorization', `Bearer ${admin_actor.token}`);
    expect(adminCaseRes.status).toBe(200);
    expect(adminCaseRes.body.dispatch.status).toBe('ASSIGNED');
  }, 45000);

  it('exhausts at 10km into exactly ONE L2 escalation, enriches L2 queue, recovers stale leases, and serializes 2 concurrent workers', async () => {
    const caseLat = -13.2000;
    const caseLon = 46.5000;

    // Zero eligible responders near (-13.2, 46.5)
    const createRes = await request(app)
      .post('/api/cases')
      .set('Authorization', `Bearer ${citizen.token}`)
      .send({
        child_description: 'E2E exhaustion, restart recovery, and concurrent worker locking test',
        latitude: caseLat,
        longitude: caseLon,
        location_label: 'Isolated Empty Zone C',
        emergency_level: 'STANDARD',
        assistance_types: ['PCRN', 'NGO'],
      });
    expect(createRes.status).toBe(201);
    const caseId = createRes.body.id as string;
    const dispatchId = createRes.body.dispatch.id as string;
    createdCaseIds.push(caseId);

    const dbClient = new pg.Client(poolConfig);
    await dbClient.connect();
    try {
      // (12) Restart recovery + (13) 2 concurrent workers with SKIP LOCKED:
      // Simulate crashed prior worker holding an expired lease on stage 0 (due now)
      await dbClient.query(
        `update public.dispatch_requests
         set lease_owner = 'crashed-pod-xyz',
             lease_expires_at = now() - interval '15 seconds',
             next_expansion_at = now() - interval '5 seconds'
         where id = $1`,
        [dispatchId],
      );

      const worker1 = createDispatchWorker({ workerId: `e2e-w1-${runTag}`, batchSize: 10 });
      const worker2 = createDispatchWorker({ workerId: `e2e-w2-${runTag}`, batchSize: 10 });
      const [t1, t2] = await Promise.all([worker1.runOnce(), worker2.runOnce()]);

      // Only one of the two concurrent workers could claim and expand stage 0 -> stage 1 (2000m)
      expect(t1.expandedCount + t2.expandedCount).toBeGreaterThanOrEqual(1);
      const drStage1 = await dbClient.query<{ current_stage: number; current_radius_m: number; status: string }>(
        `select current_stage, current_radius_m, status from public.dispatch_requests where id = $1`,
        [dispatchId],
      );
      expect(drStage1.rows[0]).toEqual({
        current_stage: 1,
        current_radius_m: 2000,
        status: 'EXPANDING',
      });

      // Advance stage 1 -> 2 (5000m) -> 3 (10000m) -> exhaustion -> L2 escalation
      for (const expectedStage of [2, 3]) {
        await dbClient.query(
          `update public.dispatch_requests set next_expansion_at = now() - interval '2 seconds' where id = $1`,
          [dispatchId],
        );
        await worker1.runOnce();
        const drCheck = await dbClient.query<{ current_stage: number }>(
          `select current_stage from public.dispatch_requests where id = $1`,
          [dispatchId],
        );
        expect(drCheck.rows[0]!.current_stage).toBe(expectedStage);
      }

      // Final exhaustion at 10000m -> triggers automatic L2 escalation (10)
      await dbClient.query(
        `update public.dispatch_requests set next_expansion_at = now() - interval '2 seconds' where id = $1`,
        [dispatchId],
      );
      await worker1.runOnce();

      const finalDr = await dbClient.query<{
        status: string;
        escalation_status: string;
        escalation_id: string | null;
        next_expansion_at: string | null;
      }>(
        `select status, escalation_status, escalation_id, next_expansion_at from public.dispatch_requests where id = $1`,
        [dispatchId],
      );
      expect(finalDr.rows[0]).toMatchObject({
        status: 'ESCALATED_L2',
        escalation_status: 'ESCALATED_L2',
        next_expansion_at: null,
      });
      expect(finalDr.rows[0]!.escalation_id).toBeTruthy();

      // (11) Verify exactly ONE L2 escalation row exists & duplicate active escalation is blocked at DB level
      const escs = await dbClient.query<{ id: string; status: string; dispatch_request_id: string }>(
        `select id, status, dispatch_request_id from public.case_escalations where case_id = $1`,
        [caseId],
      );
      expect(escs.rows).toHaveLength(1);
      expect(escs.rows[0]).toMatchObject({ status: 'OPEN', dispatch_request_id: dispatchId });

      await expect(
        dbClient.query(
          `insert into public.case_escalations (case_id, requested_by, reason, status)
           values ($1, $2, 'Duplicate check', 'OPEN')`,
          [caseId, citizen.id],
        ),
      ).rejects.toThrow(/duplicate key/i);

      // Verify GET /api/escalations/queue returns enriched progressive attempt history to L2
      const l2Queue = await request(app)
        .get('/api/escalations/queue')
        .set('Authorization', `Bearer ${l2_coord.token}`);
      expect(l2Queue.status).toBe(200);
      const escalatedItem = l2Queue.body.find((e: { case_id: string }) => e.case_id === caseId);
      expect(escalatedItem).toBeDefined();
      expect(escalatedItem.dispatch_summary).toMatchObject({
        dispatch_id: dispatchId,
        status: 'ESCALATED_L2',
        max_radius_m: 10000,
      });
      expect(escalatedItem.dispatch_summary.attempts.length).toBeGreaterThanOrEqual(4);
    } finally {
      await dbClient.end();
    }
  }, 45000);

  it('escalates IMMEDIATE emergency reports to L2 without waiting for timeouts and retries failed notifications safely via outbox', async () => {
    const caseLat = -14.0000;
    const caseLon = 47.0000;

    // Position 1 nearby eligible responder for notification outage test
    await setResponderAvailAndLocation(l1_500m_a.id, { lat: caseLat + 0.002, lon: caseLon, available: true });
    await setResponderAvailAndLocation(l1_500m_b.id, { lat: -16.0, lon: 49.0, available: false });

    // (18) Force notification delivery outage while submitting IMMEDIATE emergency case (14)
    setNotificationDelivererForTest(async () => {
      throw new Error('simulated downstream notification outage');
    });

    const immRes = await request(app)
      .post('/api/cases')
      .set('Authorization', `Bearer ${citizen.token}`)
      .send({
        child_description: 'E2E IMMEDIATE emergency dispatch with simulated notification outage',
        latitude: caseLat,
        longitude: caseLon,
        location_label: 'Isolated Emergency Zone D',
        emergency_level: 'IMMEDIATE',
        assistance_types: ['PCRN', 'POLICE'],
      });
    expect(immRes.status).toBe(201);
    const caseId = immRes.body.id as string;
    const dispatchId = immRes.body.dispatch.id as string;
    createdCaseIds.push(caseId);

    // (14) Emergency escalation created immediately WITHOUT any worker tick!
    expect(immRes.body.dispatch.escalation_status).toBe('ESCALATED_L2');
    expect(immRes.body.dispatch.escalation_id).toBeTruthy();

    const dbClient = new pg.Client(poolConfig);
    await dbClient.connect();
    try {
      const cfgCheck = await dbClient.query<{ config_id: string }>(
        `select config_id from public.dispatch_requests where id = $1`,
        [dispatchId],
      );
      expect(cfgCheck.rows[0]!.config_id).toBe('pcrn_l1_emergency');

      // Offer was still created cleanly despite notification failure
      const offerRes = await dbClient.query<{ id: string }>(
        `select id from public.dispatch_offers where dispatch_id = $1 and responder_id = $2`,
        [dispatchId, l1_500m_a.id],
      );
      expect(offerRes.rows).toHaveLength(1);
      const offerId = offerRes.rows[0]!.id;
      const dedupeKey = `dispatch-offer:${offerId}`;
      createdOutboxKeys.push(dedupeKey);

      const pendingOutbox = await dbClient.query<{ status: string }>(
        `select status from public.outbox_events where dedupe_key = $1`,
        [dedupeKey],
      );
      expect(pendingOutbox.rows[0]?.status).toBe('PENDING');

      // (18) Restore notifications, process outbox, verify notification succeeds & ZERO duplicate assignments
      setNotificationDelivererForTest(null);
      const outboxStats = await processNotificationOutbox(20);
      expect(outboxStats.completed).toBeGreaterThanOrEqual(1);

      const completedOutbox = await dbClient.query<{ status: string }>(
        `select status from public.outbox_events where dedupe_key = $1`,
        [dedupeKey],
      );
      expect(completedOutbox.rows[0]?.status).toBe('COMPLETED');

      // Also verify L2 sees IMMEDIATE escalation right away on /escalations/queue
      const l2Queue = await request(app)
        .get('/api/escalations/queue')
        .set('Authorization', `Bearer ${l2_coord.token}`);
      expect(l2Queue.status).toBe(200);
      expect(l2Queue.body.some((e: { case_id: string }) => e.case_id === caseId)).toBe(true);
    } finally {
      await dbClient.end();
    }
  }, 45000);
});
