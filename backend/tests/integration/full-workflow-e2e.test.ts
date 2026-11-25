import { createHash, randomUUID } from 'node:crypto';
import path from 'node:path';
import dotenv from 'dotenv';
import pg from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

dotenv.config({ path: path.resolve(process.cwd(), '.env') });

import { createApp } from '../../src/app.js';
import { env } from '../../src/config/env.js';
import { processDueDispatches } from '../../src/services/dispatch.service.js';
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
  'Phase 1 Task 5: Unified End-to-End Workflow Validation (Tasks 1–4 Integrated)',
  () => {
    const app = createApp();
    const poolConfig = { connectionString: connStr, connectionTimeoutMillis: 15000 };
    const runTag = `TEST_PHASE1_E2E_${Date.now()}_${randomUUID().slice(0, 6)}`;
    const testPassword = `NirikshanE2E!${randomUUID().slice(0, 8)}`;

    // Isolated geographic region far from seeded data and other E2E test regions
    const BASE_LAT = -35.5;
    const BASE_LON = 22.5;
    const ZONE_AREA = `Zone_${runTag}`;

    const createdUserIds: string[] = [];
    const createdOrgIds: string[] = [];
    const createdCaseIds: string[] = [];
    const createdStoragePaths: string[] = [];

    let citizenA!: TestActor;
    let citizenB!: TestActor;
    let l1Near!: TestActor;
    let l1MidA!: TestActor;
    let l1MidB!: TestActor;
    let l2Coord!: TestActor;

    let ngo0IneligibleId!: string;
    let ngo1PrimaryId!: string;
    let ngo2BackupId!: string;
    let ngo0Officer!: TestActor;
    let ngo1Officer!: TestActor;
    let ngo2Officer!: TestActor;

    let prof1!: TestActor;
    let prof2!: TestActor;

    let baselineCases = 0;
    let baselineUsers = 0;
    let baselineOrgs = 0;
    let baselineOrgMembers = 0;
    let baselineNpa = 0;
    let baselineNpi = 0;
    let baselineNpah = 0;

    async function withDb<T>(fn: (c: pg.Client) => Promise<T>): Promise<T> {
      const db = new pg.Client(poolConfig);
      await db.connect();
      try {
        return await fn(db);
      } finally {
        await db.end();
      }
    }

    async function createTestUser(
      label: string,
      role: 'citizen' | 'pcrn_l1' | 'pcrn_l2' | 'ngo',
      opts: { organizationId?: string; lat?: number; lon?: number; available?: boolean } = {},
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
           values ($1, $2, $3, 'Phase1E2EDistrict', 'Phase1E2EState')
           on conflict (id) do update set full_name = excluded.full_name`,
          [userId, `${runTag} ${label}`, `+9197000${Math.floor(10000 + Math.random() * 89999)}`],
        );
        await db.query(
          `insert into public.user_roles (user_id, role, is_active, approval_status)
           values ($1, $2::public.app_role, true, 'APPROVED')
           on conflict (user_id, role) do update set is_active = true, approval_status = 'APPROVED'`,
          [userId, role],
        );

        if (role !== 'citizen') {
          await db.query(
            `insert into public.responder_profiles (user_id, organization_id, response_radius_km, active, approved)
             values ($1, $2, 25, true, true)
             on conflict (user_id) do update
             set organization_id = excluded.organization_id, response_radius_km = 25, active = true, approved = true`,
            [userId, opts.organizationId ?? null],
          );
          if (opts.lat !== undefined && opts.lon !== undefined) {
            await db.query(
              `insert into public.responder_locations (responder_id, latitude, longitude, accuracy_m, location_source, recorded_at, updated_at)
               values ($1, $2, $3, 10.0, 'GPS', now(), now())
               on conflict (responder_id) do update
               set latitude = excluded.latitude, longitude = excluded.longitude, location_source = 'GPS', recorded_at = now(), updated_at = now()`,
              [userId, opts.lat, opts.lon],
            );
          }
          await db.query(
            `insert into public.availability (responder_id, starts_at, ends_at, available)
             values ($1, now() - interval '1 hour', now() + interval '6 hours', $2)`,
            [userId, opts.available ?? true],
          );
        }

        if (opts.organizationId && role === 'ngo') {
          await db.query(
            `insert into public.organization_members (
               organization_id, user_id, member_title, member_role, approved, authorization_status, is_active
             )
             values ($1, $2, 'Partner NGO Representative', 'ngo_admin', true, 'APPROVED', true)
             on conflict (organization_id, user_id) do update
             set approved = true, member_role = 'ngo_admin', authorization_status = 'APPROVED', is_active = true`,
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

    async function createNgoOrg(params: {
      suffix: string;
      serviceCodes: string[];
      areas: string[];
      approvalStatus?: 'APPROVED' | 'PENDING';
    }): Promise<string> {
      const id = await withDb(async (db) => {
        const res = await db.query<{ id: string }>(
          `insert into public.organizations (
             name, organization_type, approval_status, is_active, is_available,
             max_response_radius, official_email, official_contact, state_district
           )
           values ($1, 'NGO', $2::public.approval_state, true, true, '25 km', $3, '+919822200222', 'Phase1E2EDistrict')
           returning id`,
          [
            `${runTag} ${params.suffix}`,
            params.approvalStatus ?? 'APPROVED',
            `${runTag.toLowerCase()}.${params.suffix.toLowerCase().replace(/\s+/g, '')}@ngo.example.com`,
          ],
        );
        const orgId = res.rows[0]!.id;
        for (const code of params.serviceCodes) {
          await db.query(
            `insert into public.organization_services (
               organization_id, service_type, service_code, approval_status, is_active, is_available
             ) values ($1, 'NGO', $2, 'APPROVED', true, true)`,
            [orgId, code],
          );
        }
        for (const area of params.areas) {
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

    beforeAll(async () => {
      await withDb(async (db) => {
        const counts = await db.query<{ t: string; n: number }>(
          `select 'cases' t, count(*)::int n from public.cases
           union all select 'users', count(*)::int from auth.users
           union all select 'orgs', count(*)::int from public.organizations
           union all select 'org_members', count(*)::int from public.organization_members
           union all select 'npa', count(*)::int from public.ngo_professional_assignments
           union all select 'npi', count(*)::int from public.ngo_professional_invitations
           union all select 'npah', count(*)::int from public.ngo_professional_assignment_history`,
        );
        const byT = new Map(counts.rows.map((r) => [r.t, r.n]));
        baselineCases = byT.get('cases') ?? 0;
        baselineUsers = byT.get('users') ?? 0;
        baselineOrgs = byT.get('orgs') ?? 0;
        baselineOrgMembers = byT.get('org_members') ?? 0;
        baselineNpa = byT.get('npa') ?? 0;
        baselineNpi = byT.get('npi') ?? 0;
        baselineNpah = byT.get('npah') ?? 0;
      });

      ngo0IneligibleId = await createNgoOrg({
        suffix: 'NGO0 Wrong Service',
        serviceCodes: ['FOOD_SUPPLIES'],
        areas: [ZONE_AREA],
      });
      ngo1PrimaryId = await createNgoOrg({
        suffix: 'NGO1 Primary Match',
        serviceCodes: ['SHELTER_ACCOMMODATION', 'COUNSELLING_PSYCHOSOCIAL'],
        areas: [ZONE_AREA],
      });
      ngo2BackupId = await createNgoOrg({
        suffix: 'NGO2 Backup Match',
        serviceCodes: ['SHELTER_ACCOMMODATION', 'COUNSELLING_PSYCHOSOCIAL'],
        areas: [ZONE_AREA],
      });

      citizenA = await createTestUser('citA', 'citizen');
      citizenB = await createTestUser('citB', 'citizen');

      // 0.30 km inside 1km ring
      l1Near = await createTestUser('l1Near', 'pcrn_l1', {
        lat: BASE_LAT + 0.0027,
        lon: BASE_LON,
      });
      // 1.60 km inside 2km ring (both compete in wave 2)
      l1MidA = await createTestUser('l1MidA', 'pcrn_l1', {
        lat: BASE_LAT + 0.0144,
        lon: BASE_LON,
      });
      l1MidB = await createTestUser('l1MidB', 'pcrn_l1', {
        lat: BASE_LAT - 0.0144,
        lon: BASE_LON,
      });
      l2Coord = await createTestUser('l2Coord', 'pcrn_l2', {
        lat: BASE_LAT + 0.01,
        lon: BASE_LON,
      });

      ngo0Officer = await createTestUser('ngo0', 'ngo', {
        organizationId: ngo0IneligibleId,
        lat: BASE_LAT + 0.0018, // 0.2 km (closest, wrong service)
        lon: BASE_LON,
      });
      ngo1Officer = await createTestUser('ngo1', 'ngo', {
        organizationId: ngo1PrimaryId,
        lat: BASE_LAT + 0.0045, // 0.5 km (nearest matching)
        lon: BASE_LON,
      });
      ngo2Officer = await createTestUser('ngo2', 'ngo', {
        organizationId: ngo2BackupId,
        lat: BASE_LAT + 0.009, // 1.0 km (second matching)
        lon: BASE_LON,
      });

      prof1 = await createTestUser('prof1', 'citizen');
      prof2 = await createTestUser('prof2', 'citizen');
    }, 60000);

    afterAll(async () => {
      if (createdStoragePaths.length > 0) {
        await admin.storage.from(env.STORAGE_BUCKET).remove(createdStoragePaths).catch(() => {});
      }

      await withDb(async (db) => {
        if (createdUserIds.length > 0) {
          const extra = await db.query<{ id: string }>(
            `select id from public.cases where reported_by = any($1::uuid[])`,
            [createdUserIds],
          );
          for (const row of extra.rows) {
            if (!createdCaseIds.includes(row.id)) createdCaseIds.push(row.id);
          }
          for (const uid of createdUserIds) {
            await db.query(`delete from public.idempotency_keys where scope like $1`, [`%:${uid}`]);
          }
        }
        if (createdCaseIds.length > 0) {
          const idTexts = createdCaseIds.map(String);
          await db.query(
            `delete from public.outbox_events where (payload->'notification'->>'case_id') = any($1::text[])`,
            [idTexts],
          );
          await db.query(`delete from public.chat_messages where case_id = any($1::uuid[])`, [createdCaseIds]);
          await db.query(`delete from public.access_logs where resource_id = any($1::text[])`, [idTexts]);
          await db.query(`delete from public.dispatch_offers where case_id = any($1::uuid[])`, [createdCaseIds]);
          await db.query(`delete from public.dispatch_events where case_id = any($1::uuid[])`, [createdCaseIds]);
          await db.query(`update public.dispatch_requests set escalation_id = null where case_id = any($1::uuid[])`, [createdCaseIds]);
          await db.query(`delete from public.case_escalations where case_id = any($1::uuid[])`, [createdCaseIds]);
          await db.query(`delete from public.dispatch_requests where case_id = any($1::uuid[])`, [createdCaseIds]);
          await db.query(`delete from public.case_closure_requests where case_id = any($1::uuid[])`, [createdCaseIds]);
          await db.query(`delete from public.ngo_professional_assignment_history where case_id = any($1::uuid[])`, [createdCaseIds]);
          await db.query(`delete from public.ngo_professional_assignments where case_id = any($1::uuid[])`, [createdCaseIds]);
          await db.query(`delete from public.case_interventions where case_id = any($1::uuid[])`, [createdCaseIds]);
          await db.query(`delete from public.case_followups where case_id = any($1::uuid[])`, [createdCaseIds]);
          await db.query(`delete from public.case_verifications where case_id = any($1::uuid[])`, [createdCaseIds]);
          await db.query(`delete from public.case_evidence where case_id = any($1::uuid[])`, [createdCaseIds]);
          await db.query(`delete from public.case_status_history where case_id = any($1::uuid[])`, [createdCaseIds]);
          await db.query(`delete from public.case_assignments where case_id = any($1::uuid[])`, [createdCaseIds]);
          await db.query(`delete from public.case_assistance where case_id = any($1::uuid[])`, [createdCaseIds]);
          await db.query(`delete from public.notifications where case_id = any($1::uuid[])`, [createdCaseIds]);
          await db.query(`delete from public.audit_logs where entity_id = any($1::uuid[])`, [createdCaseIds]);
          await db.query(`delete from public.cases where id = any($1::uuid[])`, [createdCaseIds]);
        }
        if (createdUserIds.length > 0) {
          await db.query(`delete from public.ngo_professional_invitations where invited_by = any($1::uuid[]) or invited_user_id = any($1::uuid[])`, [createdUserIds]);
          await db.query(`delete from public.access_logs where actor_id = any($1::uuid[])`, [createdUserIds]);
          await db.query(`delete from public.audit_logs where actor_id = any($1::uuid[])`, [createdUserIds]);
          await db.query(`delete from public.notifications where user_id = any($1::uuid[])`, [createdUserIds]);
          await db.query(`delete from public.organization_members where user_id = any($1::uuid[])`, [createdUserIds]);
          await db.query(`delete from public.responder_locations where responder_id = any($1::uuid[])`, [createdUserIds]);
          await db.query(`delete from public.availability where responder_id = any($1::uuid[])`, [createdUserIds]);
          await db.query(`delete from public.responder_profiles where user_id = any($1::uuid[])`, [createdUserIds]);
        }
        if (createdOrgIds.length > 0) {
          await db.query(`delete from public.responder_profiles where organization_id = any($1::uuid[])`, [createdOrgIds]);
          await db.query(`delete from public.ngo_professional_assignment_history where organization_id = any($1::uuid[])`, [createdOrgIds]);
          await db.query(`delete from public.ngo_professional_assignments where organization_id = any($1::uuid[])`, [createdOrgIds]);
          await db.query(`delete from public.ngo_professional_invitations where organization_id = any($1::uuid[])`, [createdOrgIds]);
          await db.query(`delete from public.audit_logs where entity_id = any($1::uuid[])`, [createdOrgIds]);
          await db.query(`delete from public.organization_members where organization_id = any($1::uuid[])`, [createdOrgIds]);
          await db.query(`delete from public.organization_services where organization_id = any($1::uuid[])`, [createdOrgIds]);
          await db.query(`delete from public.ngo_areas_served where organization_id = any($1::uuid[])`, [createdOrgIds]);
          await db.query(`delete from public.organizations where id = any($1::uuid[])`, [createdOrgIds]);
        }
        if (createdUserIds.length > 0) {
          await db.query(`delete from public.user_roles where user_id = any($1::uuid[])`, [createdUserIds]);
          await db.query(`delete from public.profiles where id = any($1::uuid[])`, [createdUserIds]);
        }
      });

      for (const uid of createdUserIds) {
        await admin.auth.admin.deleteUser(uid).catch(() => {});
      }

      await withDb(async (db) => {
        const counts = await db.query<{ t: string; n: number }>(
          `select 'cases' t, count(*)::int n from public.cases
           union all select 'users', count(*)::int from auth.users
           union all select 'orgs', count(*)::int from public.organizations
           union all select 'org_members', count(*)::int from public.organization_members
           union all select 'npa', count(*)::int from public.ngo_professional_assignments
           union all select 'npi', count(*)::int from public.ngo_professional_invitations
           union all select 'npah', count(*)::int from public.ngo_professional_assignment_history`,
        );
        const after = new Map(counts.rows.map((r) => [r.t, r.n]));
        expect(after.get('cases')).toBe(baselineCases);
        expect(after.get('users')).toBe(baselineUsers);
        expect(after.get('orgs')).toBe(baselineOrgs);
        expect(after.get('org_members')).toBe(baselineOrgMembers);
        expect(after.get('npa')).toBe(baselineNpa);
        expect(after.get('npi')).toBe(baselineNpi);
        expect(after.get('npah')).toBe(baselineNpah);
      });
    }, 60000);

    it('validates the full 10-stage workflow end-to-end across all four Phase 1 modules', async () => {
      // =========================================================================
      // STAGE 1 (Task 2): Citizen Reporting (coords, URGENT, idempotency, private evidence)
      // =========================================================================
      const badCoordsRes = await request(app)
        .post('/api/cases')
        .set('Authorization', `Bearer ${citizenA.token}`)
        .send({
          child_description: 'Invalid coordinate check report description text',
          latitude: 120,
          longitude: BASE_LON,
          assistance_types: ['PCRN'],
        });
      expect(badCoordsRes.status).toBe(400);

      const reportPayload = {
        child_description: `${runTag}: Child reported needing emergency shelter and counselling support near station.`,
        latitude: BASE_LAT,
        longitude: BASE_LON,
        location_label: `${ZONE_AREA} Central`,
        emergency_level: 'URGENT',
        assistance_types: ['PCRN', 'NGO'],
        report_categories: ['UNSAFE'],
        required_services: ['SHELTER_ACCOMMODATION', 'COUNSELLING_PSYCHOSOCIAL'],
        assistance_notes: 'Immediate shelter and psychosocial trauma support needed.',
      };
      const reportIdemKey = `phase1-case-${runTag}`;

      const createRes = await request(app)
        .post('/api/cases')
        .set('Authorization', `Bearer ${citizenA.token}`)
        .set('Idempotency-Key', reportIdemKey)
        .send(reportPayload);
      expect(createRes.status).toBe(201);
      const caseId = createRes.body.id as string;
      const caseCode = createRes.body.case_code as string;
      createdCaseIds.push(caseId);

      // Duplicate submission replay returns identical case ID + replay header
      const replayRes = await request(app)
        .post('/api/cases')
        .set('Authorization', `Bearer ${citizenA.token}`)
        .set('Idempotency-Key', reportIdemKey)
        .send(reportPayload);
      expect(replayRes.status).toBe(201);
      expect(replayRes.headers['idempotency-replayed']).toBe('true');
      expect(replayRes.body.id).toBe(caseId);

      // Evidence upload + idempotency + signed URL authorization check
      const validJpeg = Buffer.from([
        0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00,
        0x01, 0x00, 0x01, 0x00, 0x00, 0xff, 0xd9,
      ]);
      const evKey = `phase1-ev-${runTag}`;
      const evUp = await request(app)
        .post(`/api/cases/${caseId}/evidence`)
        .set('Authorization', `Bearer ${citizenA.token}`)
        .set('Idempotency-Key', evKey)
        .attach('file', validJpeg, { filename: 'e2e-photo.jpg', contentType: 'image/jpeg' });
      expect(evUp.status).toBe(201);

      const evReplay = await request(app)
        .post(`/api/cases/${caseId}/evidence`)
        .set('Authorization', `Bearer ${citizenA.token}`)
        .set('Idempotency-Key', evKey)
        .attach('file', validJpeg, { filename: 'e2e-photo.jpg', contentType: 'image/jpeg' });
      expect(evReplay.status).toBe(201);
      expect(evReplay.headers['idempotency-replayed']).toBe('true');
      expect(evReplay.body.id).toBe(evUp.body.id);

      await withDb(async (db) => {
        const evDb = await db.query<{ storage_path: string }>(
          `select storage_path from public.case_evidence where case_id = $1`,
          [caseId],
        );
        expect(evDb.rows).toHaveLength(1);
        createdStoragePaths.push(evDb.rows[0]!.storage_path);
      });

      const unauthEv = await request(app)
        .get(`/api/cases/${caseId}/evidence`)
        .set('Authorization', `Bearer ${citizenB.token}`);
      expect(unauthEv.status).toBe(403);

      const ownerEv = await request(app)
        .get(`/api/cases/${caseCode}/evidence`)
        .set('Authorization', `Bearer ${citizenA.token}`);
      expect(ownerEv.status).toBe(200);
      expect(ownerEv.body).toHaveLength(1);
      expect(ownerEv.body[0].signed_url).toContain('token=');
      expect(ownerEv.body[0]).not.toHaveProperty('storage_path');
      const mediaCheck = await fetch(ownerEv.body[0].signed_url as string);
      expect(mediaCheck.status).toBe(200);

      // =========================================================================
      // STAGE 2 (Task 1): Progressive PCRN L1 Dispatch (1km -> decline -> 2km -> concurrent race)
      // =========================================================================
      const dispatchId = createRes.body.dispatch.id as string;
      expect(createRes.body.dispatch.current_radius_m).toBe(1000);

      // Unverified case MUST be hidden from NGOs
      const ngoPreQueue = await request(app)
        .get('/api/responders/queue')
        .set('Authorization', `Bearer ${ngo1Officer.token}`);
      expect(ngoPreQueue.status).toBe(200);
      expect(ngoPreQueue.body.some((r: { case_id: string }) => r.case_id === caseId)).toBe(false);

      const ngoPreCase = await request(app)
        .get(`/api/cases/${caseId}`)
        .set('Authorization', `Bearer ${ngo1Officer.token}`);
      expect(ngoPreCase.status).toBe(404);

      const nearOffers = await request(app)
        .get('/api/dispatch/offers')
        .set('Authorization', `Bearer ${l1Near.token}`);
      expect(nearOffers.status).toBe(200);
      const nearOffer = nearOffers.body.find((o: { case_id: string }) => o.case_id === caseId);
      expect(nearOffer).toBeDefined();

      // 2km responders must NOT have offers in Stage 0
      const midPreOffers = await request(app)
        .get('/api/dispatch/offers')
        .set('Authorization', `Bearer ${l1MidA.token}`);
      expect(midPreOffers.body.some((o: { case_id: string }) => o.case_id === caseId)).toBe(false);

      // Near L1 declines -> expand 1km -> 2km cleanly without duplicate offer
      const nearDec = await request(app)
        .post(`/api/dispatch/offers/${nearOffer.offer_id}/decline`)
        .set('Authorization', `Bearer ${l1Near.token}`)
        .send({ reason: 'Busy on another call' });
      expect(nearDec.status).toBe(200);

      await withDb(async (db) => {
        await db.query(
          `update public.dispatch_requests set next_expansion_at = now() - interval '2 seconds' where id = $1`,
          [dispatchId],
        );
      });
      await processDueDispatches(`e2e-${runTag}`, { limit: 20 });

      const [midAOffers, midBOffers] = await Promise.all([
        request(app).get('/api/dispatch/offers').set('Authorization', `Bearer ${l1MidA.token}`),
        request(app).get('/api/dispatch/offers').set('Authorization', `Bearer ${l1MidB.token}`),
      ]);
      const midAOffer = midAOffers.body.find((o: { case_id: string }) => o.case_id === caseId);
      const midBOffer = midBOffers.body.find((o: { case_id: string }) => o.case_id === caseId);
      expect(midAOffer).toBeDefined();
      expect(midBOffer).toBeDefined();
      expect(midAOffer.current_radius_m).toBe(2000);

      // Confirm l1Near did NOT receive a duplicate offer
      await withDb(async (db) => {
        const nearDup = await db.query(
          `select id from public.dispatch_offers where dispatch_id = $1 and responder_id = $2`,
          [dispatchId, l1Near.id],
        );
        expect(nearDup.rows).toHaveLength(1);
      });

      // Simultaneous acceptance race -> strictly ONE winner, expansion stops
      const [raceA, raceB] = await Promise.all([
        request(app)
          .post(`/api/dispatch/offers/${midAOffer.offer_id}/accept`)
          .set('Authorization', `Bearer ${l1MidA.token}`)
          .send({}),
        request(app)
          .post(`/api/dispatch/offers/${midBOffer.offer_id}/accept`)
          .set('Authorization', `Bearer ${l1MidB.token}`)
          .send({}),
      ]);
      expect([raceA.status, raceB.status].sort((x, y) => x - y)).toEqual([200, 409]);
      const winner = raceA.status === 200 ? l1MidA : l1MidB;
      const loser = raceA.status === 200 ? l1MidB : l1MidA;

      await withDb(async (db) => {
        const drState = await db.query<{ status: string; assigned_responder_id: string }>(
          `select status, assigned_responder_id from public.dispatch_requests where id = $1`,
          [dispatchId],
        );
        expect(drState.rows[0]).toEqual({ status: 'ASSIGNED', assigned_responder_id: winner.id });
      });

      // =========================================================================
      // STAGE 3 & 4 (Task 3): Human Verification -> Intelligent NGO Routing -> Decline Reroute -> Accept
      // =========================================================================
      const verRes = await request(app)
        .post(`/api/cases/${caseId}/verification`)
        .set('Authorization', `Bearer ${winner.token}`)
        .send({
          status: 'VERIFIED',
          notes: 'Met child at sector transit hub; verified unsafe conditions and trauma care need.',
        });
      expect(verRes.status).toBe(201);

      // Closer wrong-service NGO0 must NOT be offered; NGO1 (nearest matching) gets offer; 0 auto L3 assignments
      const [q0, q1, q2] = await Promise.all([
        request(app).get('/api/responders/queue').set('Authorization', `Bearer ${ngo0Officer.token}`),
        request(app).get('/api/responders/queue').set('Authorization', `Bearer ${ngo1Officer.token}`),
        request(app).get('/api/responders/queue').set('Authorization', `Bearer ${ngo2Officer.token}`),
      ]);
      expect(q0.body.some((r: { case_id: string }) => r.case_id === caseId)).toBe(false);
      const ngo1Offer = q1.body.find(
        (r: { case_id: string; status: string }) => r.case_id === caseId && r.status === 'OFFERED',
      );
      expect(ngo1Offer).toBeDefined();
      expect(ngo1Offer.organization_id).toBe(ngo1PrimaryId);
      expect(q2.body.some((r: { case_id: string }) => r.case_id === caseId)).toBe(false);

      await withDb(async (db) => {
        const autoL3 = await db.query(
          `select id from public.ngo_professional_assignments where case_id = $1`,
          [caseId],
        );
        expect(autoL3.rows).toHaveLength(0);
      });

      // Short decline reason rejected, valid decline reason reroutes to NGO2 & excludes NGO1
      const shortDec = await request(app)
        .post(`/api/cases/${caseId}/assignments/respond`)
        .set('Authorization', `Bearer ${ngo1Officer.token}`)
        .send({ assignment_id: ngo1Offer.id, decision: 'DECLINED', reason: 'no' });
      expect(shortDec.status).toBe(400);

      const ngo1Dec = await request(app)
        .post(`/api/cases/${caseId}/assignments/respond`)
        .set('Authorization', `Bearer ${ngo1Officer.token}`)
        .send({
          assignment_id: ngo1Offer.id,
          decision: 'DECLINED',
          reason: 'Shelter wing at capacity tonight; rerouting to partner.',
        });
      expect(ngo1Dec.status).toBe(200);
      expect(ngo1Dec.body.rerouted).toBe(true);

      const q2After = await request(app)
        .get('/api/responders/queue')
        .set('Authorization', `Bearer ${ngo2Officer.token}`);
      const ngo2Offer = q2After.body.find(
        (r: { case_id: string; status: string }) => r.case_id === caseId && r.status === 'OFFERED',
      );
      expect(ngo2Offer).toBeDefined();
      expect(ngo2Offer.organization_id).toBe(ngo2BackupId);

      const ngo2Acc = await request(app)
        .post(`/api/cases/${caseId}/assignments/respond`)
        .set('Authorization', `Bearer ${ngo2Officer.token}`)
        .send({ assignment_id: ngo2Offer.id, decision: 'ACCEPTED' });
      expect(ngo2Acc.status).toBe(200);

      // =========================================================================
      // STAGE 5 (Task 4): NGO Invites L3s -> Simulated DigiLocker Accept -> NGO Authorizes -> Direct Assignment
      // =========================================================================
      const inv1Res = await request(app)
        .post(`/api/organizations/${ngo2BackupId}/professionals`)
        .set('Authorization', `Bearer ${ngo2Officer.token}`)
        .send({
          full_name: 'Dr. Kavita Rao',
          email: prof1.email,
          member_title: 'Lead Child Psychologist',
          specialization: 'Trauma Recovery',
        });
      expect(inv1Res.status).toBe(201);
      expect(inv1Res.body.delivery_status).toBe('IN_APP_NOTIFIED');
      expect(inv1Res.body.delivery_notice).toContain('External email/SMS delivery is not configured');
      const rawToken1 = inv1Res.body.invite_token as string;
      const expectedHash1 = createHash('sha256').update(rawToken1).digest('hex');

      await withDb(async (db) => {
        const dbInv = await db.query<{ token_hash: string }>(
          `select token_hash from public.ngo_professional_invitations where id = $1`,
          [inv1Res.body.invitation.id],
        );
        expect(dbInv.rows[0]!.token_hash).toBe(expectedHash1);
        expect(dbInv.rows[0]!.token_hash).not.toBe(rawToken1);
      });

      const inv2Res = await request(app)
        .post(`/api/organizations/${ngo2BackupId}/professionals`)
        .set('Authorization', `Bearer ${ngo2Officer.token}`)
        .send({
          full_name: 'Adv. Rohan Verma',
          email: prof2.email,
          member_title: 'CWC Legal Liaison',
        });
      expect(inv2Res.status).toBe(201);
      const rawToken2 = inv2Res.body.invite_token as string;

      // Preview & accept invitations (PENDING_AUTHORIZATION, still blocked 403)
      const prev1 = await request(app).get(
        `/api/l3/invitations/preview?token=${encodeURIComponent(rawToken1)}`,
      );
      expect(prev1.status).toBe(200);
      expect(prev1.body.identity_verification_mode).toBe('SIMULATED_DIGILOCKER');

      const acc1 = await request(app)
        .post('/api/l3/invitations/accept')
        .set('Authorization', `Bearer ${prof1.token}`)
        .send({ token: rawToken1, simulated_digilocker_ack: true });
      expect(acc1.status).toBe(200);
      expect(acc1.body.authorization_status).toBe('PENDING_AUTHORIZATION');
      expect(acc1.body.identity_verification_status).toBe('SIMULATED_DIGILOCKER');

      const acc2 = await request(app)
        .post('/api/l3/invitations/accept')
        .set('Authorization', `Bearer ${prof2.token}`)
        .send({ token: rawToken2, simulated_digilocker_ack: true });
      expect(acc2.status).toBe(200);

      // Before NGO authorization, L3 routes MUST block prof1 with 403
      const preAuthDash = await request(app)
        .get('/api/dashboard/l3')
        .set('Authorization', `Bearer ${prof1.token}`);
      expect(preAuthDash.status).toBe(403);

      // Partner NGO explicitly authorizes both prof1 & prof2
      const [auth1, auth2] = await Promise.all([
        request(app)
          .patch(`/api/organizations/${ngo2BackupId}/professionals/${prof1.id}`)
          .set('Authorization', `Bearer ${ngo2Officer.token}`)
          .send({ decision: 'AUTHORIZE' }),
        request(app)
          .patch(`/api/organizations/${ngo2BackupId}/professionals/${prof2.id}`)
          .set('Authorization', `Bearer ${ngo2Officer.token}`)
          .send({ decision: 'AUTHORIZE' }),
      ]);
      expect(auth1.status).toBe(200);
      expect(auth2.status).toBe(200);

      // Partner NGO directly assigns prof1 to the accepted verified case
      const assignProf1 = await request(app)
        .post(`/api/cases/${caseId}/assign-professional`)
        .set('Authorization', `Bearer ${ngo2Officer.token}`)
        .send({
          organization_id: ngo2BackupId,
          professional_user_id: prof1.id,
          notes: 'Primary trauma psychologist assigned',
        });
      expect(assignProf1.status).toBe(201);
      expect(assignProf1.body.status).toBe('ACTIVE');

      // =========================================================================
      // STAGE 6–10: Strict Isolation, Intervention, Chat (pcrn_l3!), Follow-up + Outcome, Closure & Dashboards
      // =========================================================================
      const [p1List, p2List, p1Get, p2Get, p1Ev, p2Ev, p2Upd, p2Chat] = await Promise.all([
        request(app).get('/api/cases').set('Authorization', `Bearer ${prof1.token}`),
        request(app).get('/api/cases').set('Authorization', `Bearer ${prof2.token}`),
        request(app).get(`/api/cases/${caseId}`).set('Authorization', `Bearer ${prof1.token}`),
        request(app).get(`/api/cases/${caseId}`).set('Authorization', `Bearer ${prof2.token}`),
        request(app).get(`/api/cases/${caseId}/evidence`).set('Authorization', `Bearer ${prof1.token}`),
        request(app).get(`/api/cases/${caseId}/evidence`).set('Authorization', `Bearer ${prof2.token}`),
        request(app)
          .post(`/api/cases/${caseId}/professional-update`)
          .set('Authorization', `Bearer ${prof2.token}`)
          .send({ action: 'REVIEWED', notes: 'Should fail for unassigned prof2' }),
        request(app)
          .post(`/api/cases/${caseId}/chat`)
          .set('Authorization', `Bearer ${prof2.token}`)
          .send({ text: 'Unauthorized note by prof2' }),
      ]);
      expect(p1List.body.some((c: { id: string }) => c.id === caseId)).toBe(true);
      expect(p2List.body.some((c: { id: string }) => c.id === caseId)).toBe(false);
      expect(p1Get.status).toBe(200);
      expect(p2Get.status).toBe(404);
      expect(p1Ev.status).toBe(200);
      expect(p1Ev.body[0].signed_url).toContain('token=');
      expect(p2Ev.status).toBe(403);
      expect(p2Upd.status).toBe(403);
      expect(p2Chat.status).toBe(403);

      // Losing L1 also does NOT hold access
      const loserCase = await request(app)
        .get(`/api/cases/${caseId}`)
        .set('Authorization', `Bearer ${loser.token}`);
      expect(loserCase.status).toBe(404);

      // L3 prof1 reviews + starts intervention
      const revStep = await request(app)
        .post(`/api/cases/${caseId}/professional-update`)
        .set('Authorization', `Bearer ${prof1.token}`)
        .send({ action: 'REVIEWED', notes: 'Case file & intake assessment reviewed.' });
      expect(revStep.status).toBe(201);

      const intStep = await request(app)
        .post(`/api/cases/${caseId}/professional-update`)
        .set('Authorization', `Bearer ${prof1.token}`)
        .send({ action: 'INTERVENTION_STARTED', notes: 'Child admitted to partner shelter wing.' });
      expect(intStep.status).toBe(201);
      expect(intStep.body.status).toBe('INTERVENTION');

      // Defect #1 fix check: L3 coordination note uses valid chat_messages_role_check ('pcrn_l3')
      const chatRes = await request(app)
        .post(`/api/cases/${caseId}/chat`)
        .set('Authorization', `Bearer ${prof1.token}`)
        .send({ text: 'Child stabilized in safe wing; follow-up session scheduled.' });
      expect(chatRes.status).toBe(201);
      expect(chatRes.body.role).toBe('pcrn_l3');

      // Follow-up without outcome -> moves to FOLLOW_UP -> blocks completion until outcome recorded -> PATCH outcome succeeds (Defect #2b)
      const fupCreate = await request(app)
        .post(`/api/cases/${caseId}/followup`)
        .set('Authorization', `Bearer ${prof1.token}`)
        .send({ notes: '24-hour welfare check & family tracing interview' });
      expect(fupCreate.status).toBe(201);
      const followupId = fupCreate.body.id as string;

      const blockedComplete = await request(app)
        .post(`/api/cases/${caseId}/professional-complete`)
        .set('Authorization', `Bearer ${prof1.token}`)
        .send({ verdict: 'Child safe and supported', note: 'Trying closure before outcome' });
      expect(blockedComplete.status).toBe(409);

      const fupOutcome = await request(app)
        .patch(`/api/cases/${caseId}/followup/${followupId}`)
        .set('Authorization', `Bearer ${prof1.token}`)
        .send({ outcome: 'Guardian verified; counseling plan underway.' });
      expect(fupOutcome.status).toBe(200);
      expect(fupOutcome.body.outcome).toBe('Guardian verified; counseling plan underway.');

      // L3 closes case
      const completeRes = await request(app)
        .post(`/api/cases/${caseId}/professional-complete`)
        .set('Authorization', `Bearer ${prof1.token}`)
        .send({
          verdict: 'Child safe and supported',
          note: 'Shelter placement and psychosocial care completed safely.',
        });
      expect(completeRes.status).toBe(200);
      expect(completeRes.body.status).toBe('CLOSED');

      // Verify Defect #2a & completion history & citizen notification in live DB
      await withDb(async (db) => {
        const cRow = await db.query<{ status: string }>(`select status from public.cases where id = $1`, [caseId]);
        expect(cRow.rows[0]!.status).toBe('CLOSED');

        const npaRow = await db.query<{ status: string }>(
          `select status from public.ngo_professional_assignments where id = $1`,
          [assignProf1.body.id],
        );
        expect(npaRow.rows[0]!.status).toBe('COMPLETED');

        const npaHist = await db.query<{ action: string }>(
          `select action from public.ngo_professional_assignment_history where assignment_id = $1 order by created_at asc`,
          [assignProf1.body.id],
        );
        expect(npaHist.rows.map((r) => r.action)).toEqual(['ASSIGNED', 'COMPLETED']);

        const intRow = await db.query<{ organization_id: string | null }>(
          `select organization_id from public.case_interventions where case_id = $1`,
          [caseId],
        );
        expect(intRow.rows[0]!.organization_id).toBe(ngo2BackupId);

        const citNotif = await db.query<{ type: string }>(
          `select type from public.notifications where user_id = $1 and case_id = $2 and type = 'CASE_CLOSED'`,
          [citizenA.id, caseId],
        );
        expect(citNotif.rows.length).toBeGreaterThanOrEqual(1);
      });

      // Verify Citizen, NGO, and L3 Dashboards reflect real persisted state
      const [citDash, ngoDash, l3Dash] = await Promise.all([
        request(app).get('/api/dashboard/citizen').set('Authorization', `Bearer ${citizenA.token}`),
        request(app).get('/api/dashboard/ngo').set('Authorization', `Bearer ${ngo2Officer.token}`),
        request(app).get('/api/dashboard/l3').set('Authorization', `Bearer ${prof1.token}`),
      ]);
      expect(citDash.body).toMatchObject({ submitted: 1, verified: 1, closed: 1 });
      expect(ngoDash.body.completedAllTime).toBeGreaterThanOrEqual(1);
      expect(l3Dash.body).toMatchObject({ completed: 1, active: 0, assigned_total: 0 });
    }, 90000);

    it('validates 10km exhaustion -> L2 escalation -> NGO closure request scoping -> audited L3 reassignment -> revocation & IMMEDIATE emergency', async () => {
      // Make all 3 L1 responders unavailable so Stage 0->1->2->3 exhausts at 10km cleanly
      await withDb(async (db) => {
        await db.query(
          `update public.availability set available = false where responder_id = any($1::uuid[])`,
          [[l1Near.id, l1MidA.id, l1MidB.id]],
        );
      });

      const escCaseRes = await request(app)
        .post('/api/cases')
        .set('Authorization', `Bearer ${citizenA.token}`)
        .send({
          child_description: `${runTag}: Child report with zero nearby L1 responders exhausting to Level 2.`,
          latitude: BASE_LAT,
          longitude: BASE_LON,
          location_label: `${ZONE_AREA} West`,
          emergency_level: 'STANDARD',
          assistance_types: ['PCRN', 'NGO'],
          required_services: ['SHELTER_ACCOMMODATION'],
        });
      expect(escCaseRes.status).toBe(201);
      const case2Id = escCaseRes.body.id as string;
      const dispatch2Id = escCaseRes.body.dispatch.id as string;
      createdCaseIds.push(case2Id);

      // Progress 1km -> 2km -> 5km -> 10km -> ESCALATED_L2
      for (const expectedStage of [1, 2, 3]) {
        await withDb(async (db) => {
          await db.query(
            `update public.dispatch_requests set next_expansion_at = now() - interval '2 seconds' where id = $1`,
            [dispatch2Id],
          );
        });
        await processDueDispatches(`e2e-exh-${runTag}`, { limit: 20 });
        await withDb(async (db) => {
          const dr = await db.query<{ current_stage: number }>(
            `select current_stage from public.dispatch_requests where id = $1`,
            [dispatch2Id],
          );
          expect(dr.rows[0]!.current_stage).toBe(expectedStage);
        });
      }

      // Final timeout at 10km triggers ESCALATED_L2
      await withDb(async (db) => {
        await db.query(
          `update public.dispatch_requests set next_expansion_at = now() - interval '2 seconds' where id = $1`,
          [dispatch2Id],
        );
      });
      await processDueDispatches(`e2e-exh-final-${runTag}`, { limit: 20 });

      let escalationId = '';
      await withDb(async (db) => {
        const dr = await db.query<{ status: string; escalation_status: string; escalation_id: string | null }>(
          `select status, escalation_status, escalation_id from public.dispatch_requests where id = $1`,
          [dispatch2Id],
        );
        expect(dr.rows[0]?.status).toBe('ESCALATED_L2');
        expect(dr.rows[0]?.escalation_status).toBe('ESCALATED_L2');
        expect(dr.rows[0]?.escalation_id).toBeTruthy();

        const escs = await db.query<{ id: string; status: string }>(
          `select id, status from public.case_escalations where case_id = $1`,
          [case2Id],
        );
        expect(escs.rows).toHaveLength(1);
        expect(escs.rows[0]!.status).toBe('OPEN');
        escalationId = escs.rows[0]!.id;
      });

      // L2 claims and resolves VERIFIED -> triggers Intelligent NGO Routing -> NGO2 accepts
      const l2Queue = await request(app)
        .get('/api/escalations/queue')
        .set('Authorization', `Bearer ${l2Coord.token}`);
      expect(l2Queue.status).toBe(200);
      expect(l2Queue.body.some((e: { id: string }) => e.id === escalationId)).toBe(true);

      const claimRes = await request(app)
        .post(`/api/escalations/${escalationId}/claim`)
        .set('Authorization', `Bearer ${l2Coord.token}`)
        .send({});
      expect(claimRes.status).toBe(200);

      const resolveEsc = await request(app)
        .post(`/api/escalations/${escalationId}/resolve`)
        .set('Authorization', `Bearer ${l2Coord.token}`)
        .send({
          resolution: 'VERIFIED',
          notes: 'Level 2 confirmed shelter requirement and verified child report.',
        });
      expect(resolveEsc.status).toBe(200);

      // NGO1 accepts referral? Let's accept via NGO2 (or check who got offered: NGO1 is nearest at 0.5km -> declines -> NGO2 accepts)
      const q1Case2 = await request(app)
        .get('/api/responders/queue')
        .set('Authorization', `Bearer ${ngo1Officer.token}`);
      const ngo1Offer2 = q1Case2.body.find(
        (r: { case_id: string; status: string }) => r.case_id === case2Id && r.status === 'OFFERED',
      );
      expect(ngo1Offer2).toBeDefined();

      await request(app)
        .post(`/api/cases/${case2Id}/assignments/respond`)
        .set('Authorization', `Bearer ${ngo1Officer.token}`)
        .send({ assignment_id: ngo1Offer2.id, decision: 'DECLINED', reason: 'Routing to NGO2 L3 team' });

      const q2Case2 = await request(app)
        .get('/api/responders/queue')
        .set('Authorization', `Bearer ${ngo2Officer.token}`);
      const ngo2Offer2 = q2Case2.body.find(
        (r: { case_id: string; status: string }) => r.case_id === case2Id && r.status === 'OFFERED',
      );
      expect(ngo2Offer2).toBeDefined();

      const ngo2Acc2 = await request(app)
        .post(`/api/cases/${case2Id}/assignments/respond`)
        .set('Authorization', `Bearer ${ngo2Officer.token}`)
        .send({ assignment_id: ngo2Offer2.id, decision: 'ACCEPTED' });
      expect(ngo2Acc2.status).toBe(200);

      // NGO2 assigns prof1 + records intervention + requests closure (Defect #2c: only prof1 notified, NOT unassigned prof2)
      const assign2 = await request(app)
        .post(`/api/cases/${case2Id}/assign-professional`)
        .set('Authorization', `Bearer ${ngo2Officer.token}`)
        .send({
          organization_id: ngo2BackupId,
          professional_user_id: prof1.id,
          notes: 'Assigned L3 #1 to escalated case',
        });
      expect(assign2.status).toBe(201);

      const ngoInt = await request(app)
        .post(`/api/cases/${case2Id}/intervention`)
        .set('Authorization', `Bearer ${ngo2Officer.token}`)
        .send({ notes: 'NGO emergency accommodation provided on site.' });
      expect(ngoInt.status).toBe(201);

      const reqClosure = await request(app)
        .post(`/api/cases/${case2Id}/complete`)
        .set('Authorization', `Bearer ${ngo2Officer.token}`)
        .send({ note: 'All immediate relief measures delivered; requesting L3 closure signoff.' });
      expect(reqClosure.status).toBe(202);
      const closureRequestId = reqClosure.body.id as string;

      await withDb(async (db) => {
        const p1Notif = await db.query(
          `select id from public.notifications where user_id = $1 and case_id = $2 and type = 'CASE_CLOSURE_REVIEW'`,
          [prof1.id, case2Id],
        );
        const p2Notif = await db.query(
          `select id from public.notifications where user_id = $1 and case_id = $2 and type = 'CASE_CLOSURE_REVIEW'`,
          [prof2.id, case2Id],
        );
        expect(p1Notif.rows).toHaveLength(1);
        expect(p2Notif.rows).toHaveLength(0);
      });

      // Audited reassignment from prof1 -> prof2 transfers exclusive access
      const reassignRes = await request(app)
        .patch(`/api/cases/${case2Id}/assign-professional/${assign2.body.id}`)
        .set('Authorization', `Bearer ${ngo2Officer.token}`)
        .send({
          professional_user_id: prof2.id,
          reason: 'Reassigning closure signoff to legal liaison on duty',
        });
      expect(reassignRes.status).toBe(200);
      expect(reassignRes.body.professional_user_id).toBe(prof2.id);

      const [p1Lost, p2Gained] = await Promise.all([
        request(app).get(`/api/cases/${case2Id}`).set('Authorization', `Bearer ${prof1.token}`),
        request(app).get(`/api/cases/${case2Id}`).set('Authorization', `Bearer ${prof2.token}`),
      ]);
      expect(p1Lost.status).toBe(404);
      expect(p2Gained.status).toBe(200);

      // Reassigned L3 prof2 approves closure request (Defect #2d: completes ngo_professional_assignments!)
      const approveClosure = await request(app)
        .post(`/api/cases/${case2Id}/closure-requests/${closureRequestId}/decision`)
        .set('Authorization', `Bearer ${prof2.token}`)
        .send({
          decision: 'APPROVED',
          note: 'Verified safe placement and approved NGO closure request.',
        });
      expect(approveClosure.status).toBe(200);
      expect(approveClosure.body.case_status).toBe('CLOSED');

      await withDb(async (db) => {
        const npaAfter = await db.query<{ status: string }>(
          `select status from public.ngo_professional_assignments where id = $1`,
          [assign2.body.id],
        );
        expect(npaAfter.rows[0]!.status).toBe('COMPLETED');

        const npahRows = await db.query<{ action: string }>(
          `select action from public.ngo_professional_assignment_history where assignment_id = $1 order by created_at asc`,
          [assign2.body.id],
        );
        expect(npahRows.rows.map((r) => r.action)).toEqual(['ASSIGNED', 'REASSIGNED', 'COMPLETED']);
      });

      // NGO2 revokes prof2 -> immediately loses L3 access
      const revokeProf2 = await request(app)
        .patch(`/api/organizations/${ngo2BackupId}/professionals/${prof2.id}`)
        .set('Authorization', `Bearer ${ngo2Officer.token}`)
        .send({ decision: 'REVOKE', reason: 'Tenure completed cleanly' });
      expect(revokeProf2.status).toBe(200);

      const prof2Blocked = await request(app)
        .get('/api/dashboard/l3')
        .set('Authorization', `Bearer ${prof2.token}`);
      expect(prof2Blocked.status).toBe(403);

      // IMMEDIATE emergency override check (escalates straight to L2 without timeouts + emergency contacts)
      const immRes = await request(app)
        .post('/api/cases')
        .set('Authorization', `Bearer ${citizenA.token}`)
        .send({
          child_description: `${runTag}: IMMEDIATE danger emergency report check.`,
          latitude: BASE_LAT,
          longitude: BASE_LON,
          location_label: `${ZONE_AREA} Immediate Point`,
          emergency_level: 'IMMEDIATE',
          assistance_types: ['PCRN', 'POLICE'],
        });
      expect(immRes.status).toBe(201);
      createdCaseIds.push(immRes.body.id as string);
      expect(immRes.body.dispatch.escalation_status).toBe('ESCALATED_L2');
      expect(immRes.body.dispatch.escalation_id).toBeTruthy();
      expect(Array.isArray(immRes.body.emergency_contacts)).toBe(true);
      expect(immRes.body.emergency_contacts.length).toBeGreaterThanOrEqual(1);
    }, 90000);
  },
);
