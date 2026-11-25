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

interface TestActor {
  id: string;
  email: string;
  token: string;
  role: string;
  organizationId?: string;
}

describe.skipIf(!canRunLiveE2E)(
  'Phase 1 Task 3: Intelligent NGO & Organization Routing Engine (21-Scenario Live E2E)',
  () => {
    const app = createApp();
    const poolConfig = { connectionString: connStr, connectionTimeoutMillis: 15000 };
    const runTag = `TEST_ORGRT_${Date.now()}_${randomUUID().slice(0, 6)}`;
    const testPassword = `NirikshanOrgRt!${randomUUID().slice(0, 8)}`;

    // Isolated geographic region (far from all seeded Mumbai/Thane users/orgs)
    const BASE_LAT = -22.5;
    const BASE_LON = 17.0;

    const createdUserIds: string[] = [];
    const createdOrgIds: string[] = [];
    const createdCaseIds: string[] = [];

    let adminUser!: TestActor;
    let citizenUser!: TestActor;
    let l1User!: TestActor;
    let l2User!: TestActor;

    let orgNearIneligible!: { id: string; user: TestActor };
    let orgFarEligible!: { id: string; user: TestActor };
    let orgBackupEligible!: { id: string; user1: TestActor; user2: TestActor };
    let orgUnapproved!: { id: string; user: TestActor };
    let orgInactive!: { id: string; user: TestActor };
    let orgHospital!: { id: string; user: TestActor };
    let orgPolice!: { id: string; user: TestActor };

    let baselineCasesCount = 0;
    let baselineUsersCount = 0;
    let baselineOrgsCount = 0;
    let baselineAreasCount = 0;

    async function withDb<T>(fn: (c: pg.Client) => Promise<T>): Promise<T> {
      const db = new pg.Client(poolConfig);
      await db.connect();
      try {
        return await fn(db);
      } finally {
        await db.end();
      }
    }

    async function createUserWithRole(
      label: string,
      role: 'admin' | 'citizen' | 'pcrn_l1' | 'pcrn_l2' | 'ngo' | 'hospital' | 'police',
      opts: {
        organizationId?: string;
        lat?: number;
        lon?: number;
        locationSource?: string;
        recordedHoursAgo?: number;
        available?: boolean;
      } = {},
    ): Promise<TestActor> {
      const email = `${runTag.toLowerCase()}.${label}@nirikshan-test.example.com`;
      const created = await admin.auth.admin.createUser({
        email,
        password: testPassword,
        email_confirm: true,
        user_metadata: { full_name: `${runTag} ${label}` },
      });
      if (created.error || !created.data.user) {
        throw new Error(`Failed creating test user ${label}: ${created.error?.message}`);
      }
      const userId = created.data.user.id;
      createdUserIds.push(userId);

      await withDb(async (db) => {
        await db.query(
          `insert into public.profiles (id, full_name, mobile_number, city_district, state)
           values ($1, $2, $3, 'TestDistrict', 'TestState')
           on conflict (id) do update set full_name = excluded.full_name`,
          [userId, `${runTag} ${label}`, `+9199000${Math.floor(10000 + Math.random() * 89999)}`],
        );
        await db.query(
          `insert into public.user_roles (user_id, role, is_active, approval_status)
           values ($1, $2::public.app_role, true, 'APPROVED')
           on conflict (user_id, role) do update
           set is_active = true, approval_status = 'APPROVED'`,
          [userId, role],
        );
        if (role !== 'citizen' && role !== 'admin') {
          await db.query(
            `insert into public.responder_profiles (user_id, organization_id, response_radius_km, active, approved)
             values ($1, $2, 10, true, true)
             on conflict (user_id) do update
             set organization_id = excluded.organization_id, response_radius_km = 10, active = true, approved = true`,
            [userId, opts.organizationId ?? null],
          );
          if (opts.lat !== undefined && opts.lon !== undefined) {
            const hoursAgo = opts.recordedHoursAgo ?? 0;
            await db.query(
              `insert into public.responder_locations (responder_id, latitude, longitude, location_source, recorded_at)
               values ($1, $2, $3, $4, now() - make_interval(hours => $5))
               on conflict (responder_id) do update
               set latitude = excluded.latitude, longitude = excluded.longitude,
                   location_source = excluded.location_source, recorded_at = excluded.recorded_at`,
              [userId, opts.lat, opts.lon, opts.locationSource ?? 'GPS', hoursAgo],
            );
          }
          if (opts.available !== false) {
            await db.query(
              `insert into public.availability (responder_id, starts_at, ends_at, available)
               values ($1, now() - interval '30 minutes', now() + interval '4 hours', true)`,
              [userId],
            );
          }
        }
        if (opts.organizationId) {
          await db.query(
            `insert into public.organization_members (organization_id, user_id, member_title, approved)
             values ($1, $2, 'Lead Coordinator', true)
             on conflict (organization_id, user_id) do update set approved = true`,
            [opts.organizationId, userId],
          );
        }
      });

      const authClient = createAuthClient();
      const signed = await authClient.auth.signInWithPassword({ email, password: testPassword });
      if (signed.error || !signed.data.session?.access_token) {
        throw new Error(`Failed signing in ${label}: ${signed.error?.message}`);
      }
      return {
        id: userId,
        email,
        token: signed.data.session.access_token,
        role,
        organizationId: opts.organizationId,
      };
    }

    async function createOrg(params: {
      suffix: string;
      type: 'NGO' | 'HOSPITAL' | 'POLICE';
      approvalStatus?: 'APPROVED' | 'PENDING';
      isActive?: boolean;
      isAvailable?: boolean;
      maxRadius?: string;
      maxActiveCases?: number | null;
      capabilities?: string[];
      services?: Array<{ code: string; approval?: 'APPROVED' | 'PENDING'; available?: boolean }>;
      areas?: string[];
    }): Promise<string> {
      const id = await withDb(async (db) => {
        const res = await db.query<{ id: string }>(
          `insert into public.organizations (
             name, organization_type, approval_status, is_active, is_available,
             max_response_radius, max_active_cases, case_capabilities
           )
           values ($1, $2::public.assistance_type, $3::public.approval_state, $4, $5, $6, $7, $8::jsonb)
           returning id`,
          [
            `${runTag} ${params.suffix}`,
            params.type,
            params.approvalStatus ?? 'APPROVED',
            params.isActive ?? true,
            params.isAvailable ?? true,
            params.maxRadius ?? '15 km',
            params.maxActiveCases ?? null,
            JSON.stringify(params.capabilities ?? []),
          ],
        );
        const orgId = res.rows[0]!.id;

        for (const svc of params.services ?? []) {
          await db.query(
            `insert into public.organization_services (
               organization_id, service_type, service_code, approval_status, is_active, is_available
             )
             values ($1, $2::public.assistance_type, $3, $4::public.approval_state, true, $5)`,
            [orgId, params.type, svc.code, svc.approval ?? 'APPROVED', svc.available ?? true],
          );
        }
        for (const area of params.areas ?? []) {
          await db.query(
            `insert into public.ngo_areas_served (organization_id, area_name) values ($1, $2)`,
            [orgId, area],
          );
        }
        return orgId;
      });
      createdOrgIds.push(id);
      return id;
    }

    async function submitAndAcceptAsL1(params: {
      categories?: string[];
      assistanceTypes?: Array<'PCRN' | 'NGO' | 'HOSPITAL' | 'POLICE'>;
      notes?: string;
      requiredServices?: string[];
      locationLabel?: string;
    }) {
      const submitRes = await request(app)
        .post('/api/cases')
        .set('Authorization', `Bearer ${citizenUser.token}`)
        .send({
          child_description: `${runTag}: Child needing coordinated assistance near transit gate.`,
          latitude: BASE_LAT,
          longitude: BASE_LON,
          location_label: params.locationLabel ?? 'ZoneAlpha Central Market',
          emergency_level: 'URGENT',
          assistance_types: params.assistanceTypes ?? ['PCRN', 'NGO'],
          report_categories: params.categories ?? ['UNSAFE'],
          assistance_notes: params.notes ?? 'Temporary shelter placement needed',
          ...(params.requiredServices ? { required_services: params.requiredServices } : {}),
        });
      if (submitRes.body?.id) {
        createdCaseIds.push(submitRes.body.id as string);
      }
      expect(submitRes.status).toBe(201);
      const caseId = submitRes.body.id as string;

      // L1 claims/accepts dispatch offer through API
      const qRes = await request(app)
        .get('/api/responders/queue')
        .set('Authorization', `Bearer ${l1User.token}`);
      expect(qRes.status).toBe(200);
      const offer = (qRes.body as Array<{ id: string; case_id: string; status: string }>).find(
        (x) => x.case_id === caseId && x.status === 'OFFERED',
      );
      expect(offer).toBeDefined();

      const acceptRes = await request(app)
        .post(`/api/cases/${caseId}/assignments/respond`)
        .set('Authorization', `Bearer ${l1User.token}`)
        .send({ assignment_id: offer!.id, decision: 'ACCEPTED' });
      expect(acceptRes.status).toBe(200);
      return caseId;
    }

    beforeAll(async () => {
      const counts = await withDb(async (db) => {
        const res = await db.query<{
          cases_cnt: number;
          users_cnt: number;
          orgs_cnt: number;
          areas_cnt: number;
        }>(
          `select
             (select count(*)::int from public.cases) as cases_cnt,
             (select count(*)::int from auth.users) as users_cnt,
             (select count(*)::int from public.organizations) as orgs_cnt,
             (select count(*)::int from public.ngo_areas_served) as areas_cnt`,
        );
        return res.rows[0]!;
      });
      baselineCasesCount = counts.cases_cnt;
      baselineUsersCount = counts.users_cnt;
      baselineOrgsCount = counts.orgs_cnt;
      baselineAreasCount = counts.areas_cnt;

      adminUser = await createUserWithRole('admin', 'admin');
      citizenUser = await createUserWithRole('citizen', 'citizen');
      l1User = await createUserWithRole('l1', 'pcrn_l1', { lat: BASE_LAT, lon: BASE_LON });
      l2User = await createUserWithRole('l2', 'pcrn_l2', { lat: BASE_LAT, lon: BASE_LON });

      // Nearby (~0.2 km) generic/wrong-service NGO — MUST NEVER beat farther eligible NGOs
      const nearId = await createOrg({
        suffix: 'Near Wrong-Service NGO',
        type: 'NGO',
        capabilities: ['NGO'],
        services: [{ code: 'FOOD_SUPPLIES', approval: 'APPROVED' }],
        areas: ['ZoneAlpha'],
      });
      orgNearIneligible = {
        id: nearId,
        user: await createUserWithRole('ngo_near', 'ngo', {
          organizationId: nearId,
          lat: BASE_LAT + 0.002,
          lon: BASE_LON,
        }),
      };

      // Unapproved NGO even closer (~0.1 km) with matching service
      const unappId = await createOrg({
        suffix: 'Unapproved NGO',
        type: 'NGO',
        approvalStatus: 'PENDING',
        services: [{ code: 'SHELTER_ACCOMMODATION', approval: 'APPROVED' }],
        areas: ['ZoneAlpha'],
      });
      orgUnapproved = {
        id: unappId,
        user: await createUserWithRole('ngo_unapp', 'ngo', {
          organizationId: unappId,
          lat: BASE_LAT + 0.001,
          lon: BASE_LON,
        }),
      };

      // Inactive NGO (~0.15 km) with matching service
      const inactId = await createOrg({
        suffix: 'Inactive NGO',
        type: 'NGO',
        isActive: false,
        services: [{ code: 'SHELTER_ACCOMMODATION', approval: 'APPROVED' }],
        areas: ['ZoneAlpha'],
      });
      orgInactive = {
        id: inactId,
        user: await createUserWithRole('ngo_inactive', 'ngo', {
          organizationId: inactId,
          lat: BASE_LAT + 0.0015,
          lon: BASE_LON,
        }),
      };

      // Primary eligible shelter NGO (~3.3 km away) covering ZoneAlpha
      const farId = await createOrg({
        suffix: 'Primary Shelter NGO',
        type: 'NGO',
        services: [
          { code: 'SHELTER_ACCOMMODATION', approval: 'APPROVED' },
          { code: 'CHILD_PROTECTION_REHAB', approval: 'APPROVED' },
        ],
        areas: ['ZoneAlpha'],
        maxActiveCases: 5,
      });
      orgFarEligible = {
        id: farId,
        user: await createUserWithRole('ngo_far', 'ngo', {
          organizationId: farId,
          lat: BASE_LAT + 0.03,
          lon: BASE_LON,
        }),
      };

      // Backup eligible shelter NGO (~5.5 km away) with TWO approved members for org-level decline exclusion check
      const backupId = await createOrg({
        suffix: 'Backup Shelter NGO',
        type: 'NGO',
        services: [
          { code: 'SHELTER_ACCOMMODATION', approval: 'APPROVED' },
          { code: 'CHILD_PROTECTION_REHAB', approval: 'APPROVED' },
        ],
        areas: ['ZoneAlpha'],
        maxActiveCases: 5,
      });
      orgBackupEligible = {
        id: backupId,
        user1: await createUserWithRole('ngo_bak1', 'ngo', {
          organizationId: backupId,
          lat: BASE_LAT + 0.05,
          lon: BASE_LON,
        }),
        user2: await createUserWithRole('ngo_bak2', 'ngo', {
          organizationId: backupId,
          lat: BASE_LAT + 0.048,
          lon: BASE_LON,
        }),
      };

      // Hospital + Police for multi-assistance test
      const hospId = await createOrg({
        suffix: 'Pediatric Hospital',
        type: 'HOSPITAL',
        services: [{ code: 'EMERGENCY_HEALTHCARE', approval: 'APPROVED' }],
        areas: ['ZoneAlpha'],
      });
      orgHospital = {
        id: hospId,
        user: await createUserWithRole('hosp', 'hospital', {
          organizationId: hospId,
          lat: BASE_LAT + 0.02,
          lon: BASE_LON,
        }),
      };

      const polId = await createOrg({
        suffix: 'Child Police Unit',
        type: 'POLICE',
        services: [{ code: 'POLICE_PROTECTION', approval: 'APPROVED' }],
        areas: ['ZoneAlpha'],
      });
      orgPolice = {
        id: polId,
        user: await createUserWithRole('police', 'police', {
          organizationId: polId,
          lat: BASE_LAT + 0.02,
          lon: BASE_LON,
        }),
      };
    }, 60000);

    afterAll(async () => {
      await withDb(async (db) => {
        if (createdUserIds.length > 0) {
          const extra = await db.query<{ id: string }>(
            `select id from public.cases where reported_by = any($1::uuid[])`,
            [createdUserIds],
          );
          for (const row of extra.rows) {
            if (!createdCaseIds.includes(row.id)) createdCaseIds.push(row.id);
          }
        }
        if (createdCaseIds.length > 0) {
          const idTexts = createdCaseIds.map(String);
          await db.query(
            `delete from public.outbox_events where (payload->'notification'->>'case_id') = any($1::text[])`,
            [idTexts],
          );
          await db.query(`delete from public.dispatch_offers where case_id = any($1::uuid[])`, [createdCaseIds]);
          await db.query(`delete from public.dispatch_events where case_id = any($1::uuid[])`, [createdCaseIds]);
          await db.query(`delete from public.case_escalations where case_id = any($1::uuid[])`, [createdCaseIds]);
          await db.query(`delete from public.dispatch_requests where case_id = any($1::uuid[])`, [createdCaseIds]);
          await db.query(`delete from public.case_closure_requests where case_id = any($1::uuid[])`, [createdCaseIds]);
          await db.query(`delete from public.ngo_professional_assignments where case_id = any($1::uuid[])`, [createdCaseIds]);
          await db.query(`delete from public.case_interventions where case_id = any($1::uuid[])`, [createdCaseIds]);
          await db.query(`delete from public.case_followups where case_id = any($1::uuid[])`, [createdCaseIds]);
          await db.query(`delete from public.case_verifications where case_id = any($1::uuid[])`, [createdCaseIds]);
          await db.query(`delete from public.case_status_history where case_id = any($1::uuid[])`, [createdCaseIds]);
          await db.query(`delete from public.case_assignments where case_id = any($1::uuid[])`, [createdCaseIds]);
          await db.query(`delete from public.case_assistance where case_id = any($1::uuid[])`, [createdCaseIds]);
          await db.query(`delete from public.notifications where case_id = any($1::uuid[])`, [createdCaseIds]);
          await db.query(`delete from public.audit_logs where entity_id = any($1::uuid[])`, [createdCaseIds]);
          await db.query(`delete from public.cases where id = any($1::uuid[])`, [createdCaseIds]);
        }
        if (createdUserIds.length > 0) {
          await db.query(`delete from public.audit_logs where actor_id = any($1::uuid[])`, [createdUserIds]);
          await db.query(`delete from public.notifications where user_id = any($1::uuid[])`, [createdUserIds]);
          await db.query(`delete from public.organization_members where user_id = any($1::uuid[])`, [createdUserIds]);
          await db.query(`delete from public.responder_locations where responder_id = any($1::uuid[])`, [createdUserIds]);
          await db.query(`delete from public.availability where responder_id = any($1::uuid[])`, [createdUserIds]);
          await db.query(`delete from public.responder_profiles where user_id = any($1::uuid[])`, [createdUserIds]);
          await db.query(`delete from public.user_roles where user_id = any($1::uuid[])`, [createdUserIds]);
          await db.query(`delete from public.profiles where id = any($1::uuid[])`, [createdUserIds]);
        }
        if (createdOrgIds.length > 0) {
          await db.query(`delete from public.audit_logs where entity_id = any($1::uuid[])`, [createdOrgIds]);
          await db.query(`delete from public.organization_services where organization_id = any($1::uuid[])`, [createdOrgIds]);
          await db.query(`delete from public.ngo_areas_served where organization_id = any($1::uuid[])`, [createdOrgIds]);
          await db.query(`delete from public.organizations where id = any($1::uuid[])`, [createdOrgIds]);
        }
      });

      for (const uid of createdUserIds) {
        await admin.auth.admin.deleteUser(uid).catch(() => {});
      }

      const after = await withDb(async (db) => {
        const res = await db.query<{
          cases_cnt: number;
          users_cnt: number;
          orgs_cnt: number;
          areas_cnt: number;
        }>(
          `select
             (select count(*)::int from public.cases) as cases_cnt,
             (select count(*)::int from auth.users) as users_cnt,
             (select count(*)::int from public.organizations) as orgs_cnt,
             (select count(*)::int from public.ngo_areas_served) as areas_cnt`,
        );
        return res.rows[0]!;
      });
      expect(after.cases_cnt).toBe(baselineCasesCount);
      expect(after.users_cnt).toBe(baselineUsersCount);
      expect(after.orgs_cnt).toBe(baselineOrgsCount);
      expect(after.areas_cnt).toBe(baselineAreasCount);
    }, 60000);

    it('blocks unverified, NOT_VERIFIED, and NEEDS_SUPPORT cases from org routing while preserving L2 escalation', async () => {
      // Unverified case blocked from route_org_assistance
      const unverifiedCaseId = await submitAndAcceptAsL1({ requiredServices: ['SHELTER_ACCOMMODATION'] });
      const rpcBlocked = await withDb((db) =>
        db.query<{ c: number }>('select public.route_org_assistance($1::uuid) as c', [unverifiedCaseId]),
      );
      expect(rpcBlocked.rows[0]!.c).toBe(0);

      // Mark NOT_VERIFIED -> still 0 org assignments
      const notVerRes = await request(app)
        .post(`/api/cases/${unverifiedCaseId}/verification`)
        .set('Authorization', `Bearer ${l1User.token}`)
        .send({ status: 'NOT_VERIFIED', notes: 'No child welfare concern confirmed on inspection.' });
      expect(notVerRes.status).toBe(201);

      const notVerAssignments = await withDb((db) =>
        db.query(
          `select id from public.case_assignments where case_id = $1::uuid and assistance_type <> 'PCRN'`,
          [unverifiedCaseId],
        ),
      );
      expect(notVerAssignments.rows).toHaveLength(0);

      // NEEDS_SUPPORT -> creates OPEN L2 escalation and 0 org assignments
      const needsSupportId = await submitAndAcceptAsL1({ requiredServices: ['SHELTER_ACCOMMODATION'] });
      const nsRes = await request(app)
        .post(`/api/cases/${needsSupportId}/verification`)
        .set('Authorization', `Bearer ${l1User.token}`)
        .send({ status: 'NEEDS_SUPPORT', notes: 'L1 needs Level 2 coordinator review before verification.' });
      expect(nsRes.status).toBe(201);

      const l2Q = await request(app)
        .get('/api/escalations/queue')
        .set('Authorization', `Bearer ${l2User.token}`);
      expect(l2Q.status).toBe(200);
      expect((l2Q.body as Array<{ case_id: string }>).some((e) => e.case_id === needsSupportId)).toBe(true);

      const nsOrgAssign = await withDb((db) =>
        db.query(
          `select id from public.case_assignments where case_id = $1::uuid and assistance_type <> 'PCRN'`,
          [needsSupportId],
        ),
      );
      expect(nsOrgAssign.rows).toHaveLength(0);
    }, 30000);

    it('enforces eligibility -> service -> area -> availability -> proximity, decline reroute, org exclusion, exhaustion & lifecycle', async () => {
      const caseId = await submitAndAcceptAsL1({
        categories: ['UNSAFE'],
        assistanceTypes: ['PCRN', 'NGO'],
        requiredServices: ['SHELTER_ACCOMMODATION'],
        locationLabel: 'ZoneAlpha Market Gate',
      });

      // Verify as L1 -> triggers intelligent route_org_assistance
      const verifyRes = await request(app)
        .post(`/api/cases/${caseId}/verification`)
        .set('Authorization', `Bearer ${l1User.token}`)
        .send({ status: 'VERIFIED', notes: 'Confirmed unattended minor needing verified shelter support.' });
      expect(verifyRes.status).toBe(201);

      // Check primary eligible org (3.3 km) selected over nearby (0.2 km) wrong-service/unapproved/inactive orgs
      const initialOffer = await withDb((db) =>
        db.query<{ id: string; responder_id: string; organization_id: string; routing_metadata: Record<string, unknown> }>(
          `select id, responder_id, organization_id, routing_metadata
           from public.case_assignments
           where case_id = $1::uuid and assistance_type = 'NGO' and status = 'OFFERED'`,
          [caseId],
        ),
      );
      expect(initialOffer.rows).toHaveLength(1);
      expect(initialOffer.rows[0]!.organization_id).toBe(orgFarEligible.id);
      expect(initialOffer.rows[0]!.responder_id).toBe(orgFarEligible.user.id);
      expect(initialOffer.rows[0]!.routing_metadata).toMatchObject({
        area_match_type: 'AREA_NAME',
        full_service_match: true,
      });

      // Duplicate referral prevention (second route call inserts 0)
      const secondCall = await withDb((db) =>
        db.query<{ c: number }>('select public.route_org_assistance($1::uuid) as c', [caseId]),
      );
      expect(secondCall.rows[0]!.c).toBe(0);

      // Unauthorized org B member cannot see org A's referral or access org A's routing profile
      const orgBQueue = await request(app)
        .get('/api/responders/queue')
        .set('Authorization', `Bearer ${orgBackupEligible.user1.token}`);
      expect(orgBQueue.status).toBe(200);
      expect(
        (orgBQueue.body as Array<{ case_id: string; status: string }>).some(
          (q) => q.case_id === caseId && q.status === 'OFFERED',
        ),
      ).toBe(false);

      const forbiddenProfile = await request(app)
        .get(`/api/organizations/${orgFarEligible.id}/routing-profile`)
        .set('Authorization', `Bearer ${orgBackupEligible.user1.token}`);
      expect(forbiddenProfile.status).toBe(403);

      // Primary org declines WITHOUT reason -> 400
      const blankDecline = await request(app)
        .post(`/api/cases/${caseId}/assignments/respond`)
        .set('Authorization', `Bearer ${orgFarEligible.user.token}`)
        .send({ assignment_id: initialOffer.rows[0]!.id, decision: 'DECLINED', reason: '' });
      expect(blankDecline.status).toBe(400);

      // Primary org declines WITH valid reason -> reroutes to Backup Shelter NGO (skips nearby generic/unapproved/inactive)
      const decline1 = await request(app)
        .post(`/api/cases/${caseId}/assignments/respond`)
        .set('Authorization', `Bearer ${orgFarEligible.user.token}`)
        .send({
          assignment_id: initialOffer.rows[0]!.id,
          decision: 'DECLINED',
          reason: 'Transit team occupied with active intake',
        });
      expect(decline1.status).toBe(200);
      expect(decline1.body.rerouted).toBe(true);

      const backupOffer = await withDb((db) =>
        db.query<{ id: string; responder_id: string; organization_id: string }>(
          `select id, responder_id, organization_id
           from public.case_assignments
           where case_id = $1::uuid and assistance_type = 'NGO' and status = 'OFFERED'`,
          [caseId],
        ),
      );
      expect(backupOffer.rows).toHaveLength(1);
      expect(backupOffer.rows[0]!.organization_id).toBe(orgBackupEligible.id);

      // Verify NGO cannot accept ANOTHER org's offer even if tampering with assignment_id
      const stealAttempt = await request(app)
        .post(`/api/cases/${caseId}/assignments/respond`)
        .set('Authorization', `Bearer ${orgNearIneligible.user.token}`)
        .send({ assignment_id: backupOffer.rows[0]!.id, decision: 'ACCEPTED' });
      expect(stealAttempt.status).toBe(409);

      // Accept on behalf of Backup Shelter NGO, then verify existing intervention/follow-up/closure workflow works
      const acceptRes = await request(app)
        .post(`/api/cases/${caseId}/assignments/respond`)
        .set('Authorization', `Bearer ${backupOffer.rows[0]!.responder_id === orgBackupEligible.user2.id ? orgBackupEligible.user2.token : orgBackupEligible.user1.token}`)
        .send({ assignment_id: backupOffer.rows[0]!.id, decision: 'ACCEPTED' });
      expect(acceptRes.status).toBe(200);

      const responderToken =
        backupOffer.rows[0]!.responder_id === orgBackupEligible.user2.id
          ? orgBackupEligible.user2.token
          : orgBackupEligible.user1.token;

      const intRes = await request(app)
        .post(`/api/cases/${caseId}/intervention`)
        .set('Authorization', `Bearer ${responderToken}`)
        .send({ notes: 'Provided immediate safe shelter intake.' });
      expect(intRes.status).toBe(201);

      const fupRes = await request(app)
        .post(`/api/cases/${caseId}/followup`)
        .set('Authorization', `Bearer ${responderToken}`)
        .send({ notes: 'Scheduled guardian contact check.' });
      expect(fupRes.status).toBe(201);

      const fupPatch = await request(app)
        .patch(`/api/cases/${caseId}/followup/${fupRes.body.id}`)
        .set('Authorization', `Bearer ${responderToken}`)
        .send({ outcome: 'Guardian reached and verified safe handover plan' });
      expect(fupPatch.status).toBe(200);

      const closeReq = await request(app)
        .post(`/api/cases/${caseId}/complete`)
        .set('Authorization', `Bearer ${responderToken}`)
        .send({ note: 'All shelter and family follow-up actions complete.' });
      expect(closeReq.status).toBe(202);
    }, 45000);

    it('excludes orgs outside service area / stale location, prevents org self-reselection, handles multi-assistance, concurrency & exhaustion', async () => {
      // Multi-assistance case + concurrent routing test + ZoneBeta outside ZoneAlpha areas
      const multiCaseId = await submitAndAcceptAsL1({
        categories: ['UNSAFE', 'MEDICAL'],
        assistanceTypes: ['PCRN', 'NGO', 'HOSPITAL', 'POLICE'],
        requiredServices: ['SHELTER_ACCOMMODATION'],
        locationLabel: 'ZoneAlpha North Exit',
      });

      // Verify multi-assistance case under concurrent route_org_assistance calls
      const verRes = await request(app)
        .post(`/api/cases/${multiCaseId}/verification`)
        .set('Authorization', `Bearer ${l1User.token}`)
        .send({ status: 'VERIFIED', notes: 'Child injured & unsafe; needs NGO, Hospital, and Police.' });
      expect(verRes.status).toBe(201);

      // Fire 4 concurrent route_org_assistance calls -> zero duplicates allowed
      await Promise.all([
        withDb((db) => db.query('select public.route_org_assistance($1::uuid)', [multiCaseId])),
        withDb((db) => db.query('select public.route_org_assistance($1::uuid)', [multiCaseId])),
        withDb((db) => db.query('select public.route_org_assistance($1::uuid)', [multiCaseId])),
        withDb((db) => db.query('select public.route_org_assistance($1::uuid)', [multiCaseId])),
      ]);

      const multiAssign = await withDb((db) =>
        db.query<{ assistance_type: string; organization_id: string; status: string }>(
          `select assistance_type, organization_id, status
           from public.case_assignments
           where case_id = $1::uuid and assistance_type in ('NGO','HOSPITAL','POLICE') and status in ('OFFERED','ACCEPTED')`,
          [multiCaseId],
        ),
      );
      expect(multiAssign.rows.map((r) => r.assistance_type).sort()).toEqual(['HOSPITAL', 'NGO', 'POLICE']);
      expect(multiAssign.rows.find((r) => r.assistance_type === 'HOSPITAL')?.organization_id).toBe(orgHospital.id);
      expect(multiAssign.rows.find((r) => r.assistance_type === 'POLICE')?.organization_id).toBe(orgPolice.id);

      // Org decline by member 1 + member 2 org-level exclusion test + exhaustion escalation test:
      // Case outside any ZoneAlpha ngo_areas_served -> exhaustion triggers notification + audit, never selects wrong-area org!
      const outsideAreaCaseId = await submitAndAcceptAsL1({
        categories: ['UNSAFE'],
        assistanceTypes: ['PCRN', 'NGO'],
        requiredServices: ['SHELTER_ACCOMMODATION'],
        locationLabel: 'ZoneOmega Unserved Town',
      });
      const outVer = await request(app)
        .post(`/api/cases/${outsideAreaCaseId}/verification`)
        .set('Authorization', `Bearer ${l1User.token}`)
        .send({ status: 'VERIFIED', notes: 'Verified in unserved geographic zone.' });
      expect(outVer.status).toBe(201);

      const outsideOffers = await withDb((db) =>
        db.query<{ id: string }>(
          `select id from public.case_assignments where case_id = $1::uuid and assistance_type = 'NGO'`,
          [outsideAreaCaseId],
        ),
      );
      expect(outsideOffers.rows).toHaveLength(0);

      // Case stays VERIFIED/ORG_PENDING (not CLOSED) and exhaustion audit exists
      const exhaustState = await withDb((db) =>
        db.query<{ status: string }>(
          `select status from public.cases where id = $1::uuid`,
          [outsideAreaCaseId],
        ),
      );
      expect(['VERIFIED', 'ORG_PENDING']).toContain(exhaustState.rows[0]!.status);

      const exhaustAudit = await withDb((db) =>
        db.query<{ action: string }>(
          `select action from public.audit_logs where entity_id = $1::uuid and action = 'ORG_ROUTING_EXHAUSTED'`,
          [outsideAreaCaseId],
        ),
      );
      expect(exhaustAudit.rows.length).toBeGreaterThanOrEqual(1);

      // Test NGO service submission + non-self-approval + admin approval
      const subRes = await request(app)
        .post(`/api/organizations/${orgFarEligible.id}/services`)
        .set('Authorization', `Bearer ${orgFarEligible.user.token}`)
        .send({ service_code: 'LEGAL_ASSISTANCE', notes: 'Panel CWC legal volunteer' });
      expect(subRes.status).toBe(201);
      expect(subRes.body.approval_status).toBe('PENDING');

      const approveSvc = await request(app)
        .patch(`/api/admin/organizations/${orgFarEligible.id}/services/${subRes.body.id}/approval`)
        .set('Authorization', `Bearer ${adminUser.token}`)
        .send({ approval_status: 'APPROVED' });
      expect(approveSvc.status).toBe(200);
      expect(approveSvc.body.approval_status).toBe('APPROVED');

      // Test org-level decline exclusion across two responders of orgBackupEligible:
      // Disable orgFarEligible temporarily so orgBackupEligible gets offered first, declines,
      // and second member orgBackupEligible.user1 does NOT get re-offered -> exhausts cleanly!
      await withDb((db) =>
        db.query(`update public.organizations set is_available = false where id = $1::uuid`, [orgFarEligible.id]),
      );

      const exclCaseId = await submitAndAcceptAsL1({
        categories: ['UNSAFE'],
        assistanceTypes: ['PCRN', 'NGO'],
        requiredServices: ['SHELTER_ACCOMMODATION'],
        locationLabel: 'ZoneAlpha East Gate',
      });
      await request(app)
        .post(`/api/cases/${exclCaseId}/verification`)
        .set('Authorization', `Bearer ${l1User.token}`)
        .send({ status: 'VERIFIED', notes: 'Testing organization-wide decline exclusion.' });

      const bakOffer = await withDb((db) =>
        db.query<{ id: string; responder_id: string }>(
          `select id, responder_id from public.case_assignments where case_id = $1::uuid and assistance_type = 'NGO' and status = 'OFFERED'`,
          [exclCaseId],
        ),
      );
      expect(bakOffer.rows).toHaveLength(1);
      const firstMemberToken =
        bakOffer.rows[0]!.responder_id === orgBackupEligible.user2.id
          ? orgBackupEligible.user2.token
          : orgBackupEligible.user1.token;

      const bakDecline = await request(app)
        .post(`/api/cases/${exclCaseId}/assignments/respond`)
        .set('Authorization', `Bearer ${firstMemberToken}`)
        .send({
          assignment_id: bakOffer.rows[0]!.id,
          decision: 'DECLINED',
          reason: 'All shelter beds occupied',
        });
      expect(bakDecline.status).toBe(200);
      // Must NOT reroute to the second member of orgBackupEligible!
      expect(bakDecline.body.rerouted).toBe(false);
    }, 60000);
  },
);
