import { randomUUID } from 'node:crypto';
import path from 'node:path';
import dotenv from 'dotenv';
import pg from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

dotenv.config({ path: path.resolve(process.cwd(), '.env') });

import { createApp } from '../../src/app.js';
import { hashInvitationToken } from '../../src/services/professional-management.service.js';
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
  'Phase 1 Task 4: Partner NGO-Controlled L3 Professional Management (22-Scenario Live E2E)',
  () => {
    const app = createApp();
    const poolConfig = { connectionString: connStr, connectionTimeoutMillis: 15000 };
    const runTag = `TEST_L3MGT_${Date.now()}_${randomUUID().slice(0, 6)}`;
    const testPassword = `NirikshanL3!${randomUUID().slice(0, 8)}`;

    // Isolated geographic coordinates far from seeded Maharashtra/Thane data
    const BASE_LAT = -31.25;
    const BASE_LON = 19.75;

    const createdUserIds: string[] = [];
    const createdOrgIds: string[] = [];
    const createdCaseIds: string[] = [];

    let citizenReporter!: TestActor;
    let l1Responder!: TestActor;
    let ngoAOfficer!: TestActor;
    let ngoBOfficer!: TestActor;

    let profA1Candidate!: TestActor; // Invited to NGO A, simulated DigiLocker, authorized by NGO A
    let profA2Candidate!: TestActor; // Second authorized L3 in NGO A for reassignment & isolation tests
    let profInactiveCandidate!: TestActor; // Pending/rejected/deactivated test candidate in NGO A
    let profBCandidate!: TestActor; // Authorized L3 in NGO B (cross-NGO isolation test)
    let intruderCitizen!: TestActor; // Wrong account attempting invite hijack

    let orgAId!: string;
    let orgBId!: string;

    let verifiedCaseId!: string;
    let unverifiedCaseId!: string;

    let baselineCases = 0;
    let baselineUsers = 0;
    let baselineOrgs = 0;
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
      role: 'citizen' | 'pcrn_l1' | 'ngo',
      opts: { organizationId?: string; lat?: number; lon?: number } = {},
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
           values ($1, $2, $3, 'L3TestDistrict', 'L3TestState')
           on conflict (id) do update set full_name = excluded.full_name`,
          [userId, `${runTag} ${label}`, `+9198000${Math.floor(10000 + Math.random() * 89999)}`],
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
              `insert into public.responder_locations (responder_id, latitude, longitude, location_source, recorded_at)
               values ($1, $2, $3, 'MANUAL', now())
               on conflict (responder_id) do update
               set latitude = excluded.latitude, longitude = excluded.longitude, location_source = 'MANUAL', recorded_at = now()`,
              [userId, opts.lat, opts.lon],
            );
          }
          await db.query(
            `insert into public.availability (responder_id, starts_at, ends_at, available)
             values ($1, now() - interval '1 hour', now() + interval '6 hours', true)`,
            [userId],
          );
        }
        if (opts.organizationId && role === 'ngo') {
          await db.query(
            `insert into public.organization_members (
               organization_id, user_id, member_title, member_role, approved, authorization_status, is_active
             )
             values ($1, $2, 'Partner NGO Officer', 'ngo_admin', true, 'APPROVED', true)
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

    async function signInUser(email: string): Promise<string> {
      const authClient = createAuthClient();
      const signed = await authClient.auth.signInWithPassword({ email, password: testPassword });
      if (signed.error || !signed.data.session?.access_token) {
        throw new Error(`Sign-in failed for ${email}: ${signed.error?.message}`);
      }
      return signed.data.session.access_token;
    }

    async function createNgo(suffix: string, areaName: string): Promise<string> {
      const id = await withDb(async (db) => {
        const res = await db.query<{ id: string }>(
          `insert into public.organizations (
             name, organization_type, approval_status, is_active, is_available,
             max_response_radius, official_email, official_contact, state_district
           )
           values ($1, 'NGO', 'APPROVED', true, true, '25 km', $2, '+919822200111', 'L3TestDistrict')
           returning id`,
          [`${runTag} ${suffix}`, `${runTag.toLowerCase()}.${suffix.toLowerCase().replace(/\s+/g, '')}@ngo.example.com`],
        );
        const orgId = res.rows[0]!.id;
        await db.query(
          `insert into public.organization_services (
             organization_id, service_type, service_code, approval_status, is_active, is_available
           ) values ($1, 'NGO', 'SHELTER_ACCOMMODATION', 'APPROVED', true, true)`,
          [orgId],
        );
        await db.query(
          `insert into public.ngo_areas_served (organization_id, area_name) values ($1, $2)`,
          [orgId, areaName],
        );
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
           union all select 'npa', count(*)::int from public.ngo_professional_assignments
           union all select 'npi', count(*)::int from public.ngo_professional_invitations
           union all select 'npah', count(*)::int from public.ngo_professional_assignment_history`,
        );
        const byT = new Map(counts.rows.map((r) => [r.t, r.n]));
        baselineCases = byT.get('cases') ?? 0;
        baselineUsers = byT.get('users') ?? 0;
        baselineOrgs = byT.get('orgs') ?? 0;
        baselineNpa = byT.get('npa') ?? 0;
        baselineNpi = byT.get('npi') ?? 0;
        baselineNpah = byT.get('npah') ?? 0;
      });

      orgAId = await createNgo('NGO Alpha', 'ZoneL3Alpha');
      orgBId = await createNgo('NGO Beta', 'ZoneL3Beta');

      citizenReporter = await createTestUser('reporter', 'citizen');
      l1Responder = await createTestUser('l1', 'pcrn_l1', { lat: BASE_LAT, lon: BASE_LON });
      ngoAOfficer = await createTestUser('ngoa', 'ngo', {
        organizationId: orgAId,
        lat: BASE_LAT + 0.005,
        lon: BASE_LON,
      });
      ngoBOfficer = await createTestUser('ngob', 'ngo', {
        organizationId: orgBId,
        lat: BASE_LAT + 0.008,
        lon: BASE_LON,
      });

      profA1Candidate = await createTestUser('profa1', 'citizen');
      profA2Candidate = await createTestUser('profa2', 'citizen');
      profInactiveCandidate = await createTestUser('profinactive', 'citizen');
      profBCandidate = await createTestUser('profb', 'citizen');
      intruderCitizen = await createTestUser('intruder', 'citizen');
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
           union all select 'npa', count(*)::int from public.ngo_professional_assignments
           union all select 'npi', count(*)::int from public.ngo_professional_invitations
           union all select 'npah', count(*)::int from public.ngo_professional_assignment_history`,
        );
        const after = new Map(counts.rows.map((r) => [r.t, r.n]));
        expect(after.get('cases')).toBe(baselineCases);
        expect(after.get('users')).toBe(baselineUsers);
        expect(after.get('orgs')).toBe(baselineOrgs);
        expect(after.get('npa')).toBe(baselineNpa);
        expect(after.get('npi')).toBe(baselineNpi);
        expect(after.get('npah')).toBe(baselineNpah);
      });
    }, 60000);

    it('verifies complete Partner NGO invitation, authorization, assignment, reassignment, revocation, and case-isolation guarantees (all 22 scenarios)', async () => {
      // =========================================================================
      // SCENARIO 1, 2, 3, 8: Invitation creation, unauthorized/cross-NGO blocks, hashed token, duplicates
      // =========================================================================
      // Unauthorized user (citizen / L1) cannot invite/register a professional
      const unauthInvite = await request(app)
        .post(`/api/organizations/${orgAId}/professionals`)
        .set('Authorization', `Bearer ${citizenReporter.token}`)
        .send({ full_name: 'Bad Actor', email: 'bad@example.com' });
      expect(unauthInvite.status).toBe(403);

      // NGO A cannot invite/manage NGO B's team
      const crossNgoInvite = await request(app)
        .post(`/api/organizations/${orgBId}/professionals`)
        .set('Authorization', `Bearer ${ngoAOfficer.token}`)
        .send({ full_name: 'Cross NGO', email: profA1Candidate.email });
      expect(crossNgoInvite.status).toBe(403);

      // Authorized NGO A registers/invites Prof A1 -> receives one-time token & IN_APP_NOTIFIED
      const invA1Res = await request(app)
        .post(`/api/organizations/${orgAId}/professionals`)
        .set('Authorization', `Bearer ${ngoAOfficer.token}`)
        .send({
          full_name: 'Dr. Test Alpha One',
          email: profA1Candidate.email,
          member_title: 'Child Psychologist',
          specialization: 'Trauma Counselling',
        });
      expect(invA1Res.status).toBe(201);
      expect(invA1Res.body.invite_token).toBeTypeOf('string');
      expect(invA1Res.body.delivery_status).toBe('IN_APP_NOTIFIED');
      expect(invA1Res.body.delivery_notice).toContain('External email/SMS delivery is not configured');

      const rawTokenA1 = invA1Res.body.invite_token as string;
      const invA1Id = invA1Res.body.invitation.id as string;

      // Verify raw token is NOT stored in DB (only SHA-256 token_hash is stored)
      await withDb(async (db) => {
        const dbRow = await db.query<{ token_hash: string }>(
          `select token_hash from public.ngo_professional_invitations where id = $1::uuid`,
          [invA1Id],
        );
        expect(dbRow.rows[0]!.token_hash).toBe(hashInvitationToken(rawTokenA1));
        expect(dbRow.rows[0]!.token_hash).not.toBe(rawTokenA1);
      });

      // Scenario 8: Duplicate active pending invitation prevented (409)
      const dupInvRes = await request(app)
        .post(`/api/organizations/${orgAId}/professionals`)
        .set('Authorization', `Bearer ${ngoAOfficer.token}`)
        .send({ full_name: 'Duplicate Invite', email: profA1Candidate.email });
      expect(dupInvRes.status).toBe(409);

      // =========================================================================
      // SCENARIO 5 & 6: Expired and Revoked invitations cannot be accepted
      // =========================================================================
      const invExpRes = await request(app)
        .post(`/api/organizations/${orgAId}/professionals`)
        .set('Authorization', `Bearer ${ngoAOfficer.token}`)
        .send({ full_name: 'Expired Candidate', email: intruderCitizen.email, expires_in_hours: 1 });
      expect(invExpRes.status).toBe(201);
      const rawExpToken = invExpRes.body.invite_token as string;
      const expInvId = invExpRes.body.invitation.id as string;
      await withDb((db) =>
        db.query(`update public.ngo_professional_invitations set expires_at = now() - interval '10 minutes' where id = $1::uuid`, [expInvId]),
      );
      const acceptExpRes = await request(app)
        .post('/api/l3/invitations/accept')
        .set('Authorization', `Bearer ${intruderCitizen.token}`)
        .send({ token: rawExpToken });
      expect(acceptExpRes.status).toBe(410);

      // Create another invitation and revoke it cleanly
      const invRevRes = await request(app)
        .post(`/api/organizations/${orgAId}/professionals`)
        .set('Authorization', `Bearer ${ngoAOfficer.token}`)
        .send({ full_name: 'Revoked Candidate', email: intruderCitizen.email });
      expect(invRevRes.status).toBe(201);
      const rawRevToken = invRevRes.body.invite_token as string;
      const revInvId = invRevRes.body.invitation.id as string;

      // Cross-NGO cannot revoke NGO A's invitation
      const crossRevoke = await request(app)
        .post(`/api/organizations/${orgAId}/invitations/${revInvId}/revoke`)
        .set('Authorization', `Bearer ${ngoBOfficer.token}`)
        .send({ reason: 'Cross NGO tamper' });
      expect(crossRevoke.status).toBe(403);

      const revokeRes = await request(app)
        .post(`/api/organizations/${orgAId}/invitations/${revInvId}/revoke`)
        .set('Authorization', `Bearer ${ngoAOfficer.token}`)
        .send({ reason: 'Role filled' });
      expect(revokeRes.status).toBe(200);
      expect(revokeRes.body.status).toBe('REVOKED');

      const acceptRevokedRes = await request(app)
        .post('/api/l3/invitations/accept')
        .set('Authorization', `Bearer ${intruderCitizen.token}`)
        .send({ token: rawRevToken });
      expect(acceptRevokedRes.status).toBe(410);

      // =========================================================================
      // SCENARIO 4, 7, 9, 10, 22: Preview, wrong-account block, accept -> PENDING_AUTHORIZATION, replay block, simulated DigiLocker, self-auth block
      // =========================================================================
      const previewRes = await request(app).get(`/api/l3/invitations/preview?token=${encodeURIComponent(rawTokenA1)}`);
      expect(previewRes.status).toBe(200);
      expect(previewRes.body.organization_id).toBe(orgAId);
      expect(previewRes.body.identity_verification_mode).toBe('SIMULATED_DIGILOCKER');
      expect(previewRes.body.invited_email_masked).not.toBe(profA1Candidate.email);

      // Unrelated account cannot accept profA1's invitation
      const hijackRes = await request(app)
        .post('/api/l3/invitations/accept')
        .set('Authorization', `Bearer ${intruderCitizen.token}`)
        .send({ token: rawTokenA1 });
      expect(hijackRes.status).toBe(403);

      // Intended account accepts with simulated DigiLocker ack
      const acceptA1Res = await request(app)
        .post('/api/l3/invitations/accept')
        .set('Authorization', `Bearer ${profA1Candidate.token}`)
        .send({
          token: rawTokenA1,
          specialization: 'Clinical Child Protection',
          credentials_summary: 'MSW + CWC Panel Experience',
          simulated_digilocker_ack: true,
        });
      expect(acceptA1Res.status).toBe(200);
      expect(acceptA1Res.body.authorization_status).toBe('PENDING_AUTHORIZATION');
      expect(acceptA1Res.body.authorization_required).toBe(true);
      // Scenario 22: DigiLocker MUST persist explicitly as SIMULATED_DIGILOCKER (never VERIFIED!)
      expect(acceptA1Res.body.identity_verification_status).toBe('SIMULATED_DIGILOCKER');

      // Scenario 7: Token reuse / replay MUST fail with 409
      const replayRes = await request(app)
        .post('/api/l3/invitations/accept')
        .set('Authorization', `Bearer ${profA1Candidate.token}`)
        .send({ token: rawTokenA1 });
      expect(replayRes.status).toBe(409);

      // Scenario 9 & 10: Professional CANNOT self-authorize & unapproved L3 CANNOT access L3 workflows!
      const selfAuthAttempt = await request(app)
        .patch(`/api/organizations/${orgAId}/professionals/${profA1Candidate.id}`)
        .set('Authorization', `Bearer ${profA1Candidate.token}`)
        .send({ decision: 'AUTHORIZE' });
      expect(selfAuthAttempt.status).toBe(403);

      const unapprovedL3Dash = await request(app)
        .get('/api/dashboard/l3')
        .set('Authorization', `Bearer ${profA1Candidate.token}`);
      expect(unapprovedL3Dash.status).toBe(403);

      // Create & accept cases to test verified vs unverified gates (Scenarios 12, 20, 21)
      const submitAndL1Accept = async (verified: boolean) => {
        const sub = await request(app)
          .post('/api/cases')
          .set('Authorization', `Bearer ${citizenReporter.token}`)
          .send({
            child_description: `${runTag}: Child needing protection and professional support near sector market.`,
            latitude: BASE_LAT,
            longitude: BASE_LON,
            location_label: 'ZoneL3Alpha Central Gate',
            emergency_level: 'URGENT',
            assistance_types: ['PCRN', 'NGO'],
            report_categories: ['UNSAFE'],
            assistance_notes: 'Temporary shelter accommodation required',
            required_services: ['SHELTER_ACCOMMODATION'],
          });
        if (sub.body?.id) createdCaseIds.push(sub.body.id as string);
        expect(sub.status).toBe(201);
        const cid = sub.body.id as string;

        const qRes = await request(app)
          .get('/api/responders/queue')
          .set('Authorization', `Bearer ${l1Responder.token}`);
        const offer = (qRes.body as Array<{ id: string; case_id: string; status: string }>).find(
          (x) => x.case_id === cid && x.status === 'OFFERED',
        );
        expect(offer).toBeDefined();
        await request(app)
          .post(`/api/cases/${cid}/assignments/respond`)
          .set('Authorization', `Bearer ${l1Responder.token}`)
          .send({ assignment_id: offer!.id, decision: 'ACCEPTED' });

        if (verified) {
          const verRes = await request(app)
            .post(`/api/cases/${cid}/verification`)
            .set('Authorization', `Bearer ${l1Responder.token}`)
            .send({ status: 'VERIFIED', notes: 'Verified on scene with child present; NGO shelter needed.' });
          expect(verRes.status).toBe(201);
        }
        return cid;
      };

      unverifiedCaseId = await submitAndL1Accept(false);
      verifiedCaseId = await submitAndL1Accept(true);

      // Verify NGO routing offered verifiedCaseId to NGO A ONLY and did NOT auto-assign any L3!
      const autoNpa = await withDb((db) =>
        db.query(`select id from public.ngo_professional_assignments where case_id = $1::uuid`, [verifiedCaseId]),
      );
      expect(autoNpa.rows).toHaveLength(0);

      const ngoQueueRes = await request(app)
        .get('/api/responders/queue')
        .set('Authorization', `Bearer ${ngoAOfficer.token}`);
      expect(ngoQueueRes.status).toBe(200);
      const ngoOffer = (ngoQueueRes.body as Array<{ id: string; case_id: string; status: string }>).find(
        (x) => x.case_id === verifiedCaseId && x.status === 'OFFERED',
      );
      expect(ngoOffer).toBeDefined();

      // NGO A accepts referral (Scenario 20)
      const ngoAcceptRes = await request(app)
        .post(`/api/cases/${verifiedCaseId}/assignments/respond`)
        .set('Authorization', `Bearer ${ngoAOfficer.token}`)
        .send({ assignment_id: ngoOffer!.id, decision: 'ACCEPTED' });
      expect(ngoAcceptRes.status).toBe(200);

      // Scenario 14: NGO A cannot assign profA1Candidate BEFORE authorization (403)
      const assignPendingAttempt = await request(app)
        .post(`/api/cases/${verifiedCaseId}/assign-professional`)
        .set('Authorization', `Bearer ${ngoAOfficer.token}`)
        .send({ organization_id: orgAId, professional_user_id: profA1Candidate.id });
      expect(assignPendingAttempt.status).toBe(403);

      // =========================================================================
      // SCENARIO 11 & 19: NGO B cannot authorize NGO A's pending L3; NGO A authorizes Prof A1 & Prof A2; NGO B authorizes Prof B
      // =========================================================================
      const crossAuthorizeAttempt = await request(app)
        .patch(`/api/organizations/${orgAId}/professionals/${profA1Candidate.id}`)
        .set('Authorization', `Bearer ${ngoBOfficer.token}`)
        .send({ decision: 'AUTHORIZE' });
      expect(crossAuthorizeAttempt.status).toBe(403);

      // Invite & accept profA2, profInactive, and profB cleanly
      const inviteAcceptAndGet = async (
        orgId: string,
        officer: TestActor,
        candidate: TestActor,
        name: string,
      ) => {
        const inv = await request(app)
          .post(`/api/organizations/${orgId}/professionals`)
          .set('Authorization', `Bearer ${officer.token}`)
          .send({ full_name: name, email: candidate.email, member_title: 'Social Worker' });
        expect(inv.status).toBe(201);
        const acc = await request(app)
          .post('/api/l3/invitations/accept')
          .set('Authorization', `Bearer ${candidate.token}`)
          .send({ token: inv.body.invite_token, simulated_digilocker_ack: true });
        expect(acc.status).toBe(200);
      };

      await inviteAcceptAndGet(orgAId, ngoAOfficer, profA2Candidate, 'Dr. Test Alpha Two');
      await inviteAcceptAndGet(orgAId, ngoAOfficer, profInactiveCandidate, 'Dr. Test Inactive');
      await inviteAcceptAndGet(orgBId, ngoBOfficer, profBCandidate, 'Dr. Test Beta');

      // Authorize A1, A2 in NGO A; Authorize Inactive then pause (SET_ACTIVE: false); Authorize B in NGO B
      const authA1 = await request(app)
        .patch(`/api/organizations/${orgAId}/professionals/${profA1Candidate.id}`)
        .set('Authorization', `Bearer ${ngoAOfficer.token}`)
        .send({ decision: 'AUTHORIZE' });
      expect(authA1.status).toBe(200);
      expect(authA1.body.authorization_status).toBe('APPROVED');
      expect(authA1.body.is_active).toBe(true);
      expect(authA1.body.identity_verification_status).toBe('SIMULATED_DIGILOCKER');

      await request(app)
        .patch(`/api/organizations/${orgAId}/professionals/${profA2Candidate.id}`)
        .set('Authorization', `Bearer ${ngoAOfficer.token}`)
        .send({ decision: 'AUTHORIZE' })
        .expect(200);

      await request(app)
        .patch(`/api/organizations/${orgAId}/professionals/${profInactiveCandidate.id}`)
        .set('Authorization', `Bearer ${ngoAOfficer.token}`)
        .send({ decision: 'AUTHORIZE' })
        .expect(200);
      await request(app)
        .patch(`/api/organizations/${orgAId}/professionals/${profInactiveCandidate.id}`)
        .set('Authorization', `Bearer ${ngoAOfficer.token}`)
        .send({ decision: 'SET_ACTIVE', is_active: false })
        .expect(200);

      await request(app)
        .patch(`/api/organizations/${orgBId}/professionals/${profBCandidate.id}`)
        .set('Authorization', `Bearer ${ngoBOfficer.token}`)
        .send({ decision: 'AUTHORIZE' })
        .expect(200);

      // Refresh JWTs so actor roles include pcrn_l3 where authorized
      profA1Candidate.token = await signInUser(profA1Candidate.email);
      profA2Candidate.token = await signInUser(profA2Candidate.email);
      profBCandidate.token = await signInUser(profBCandidate.email);

      // Scenario 21: Existing PCRN gate unchanged — authorized L3 CANNOT verify pending report (403)
      const l3VerifyAttempt = await request(app)
        .post(`/api/cases/${unverifiedCaseId}/verification`)
        .set('Authorization', `Bearer ${profA1Candidate.token}`)
        .send({ status: 'VERIFIED', notes: 'L3 attempting L1 verification bypass' });
      expect(l3VerifyAttempt.status).toBe(403);

      // Scenario 21: Unverified case still hidden from L3 (404 on GET, 409 on professional-update)
      const unverifiedGet = await request(app)
        .get(`/api/cases/${unverifiedCaseId}`)
        .set('Authorization', `Bearer ${profA1Candidate.token}`);
      expect(unverifiedGet.status).toBe(404);
      const unverifiedUpd = await request(app)
        .post(`/api/cases/${unverifiedCaseId}/professional-update`)
        .set('Authorization', `Bearer ${profA1Candidate.token}`)
        .send({ action: 'REVIEWED', notes: 'Should be blocked as unverified' });
      expect(unverifiedUpd.status).toBe(409);

      // Scenario 13 & 14: NGO A CANNOT assign NGO B's L3 or an inactive L3!
      const assignCrossNgo = await request(app)
        .post(`/api/cases/${verifiedCaseId}/assign-professional`)
        .set('Authorization', `Bearer ${ngoAOfficer.token}`)
        .send({ organization_id: orgAId, professional_user_id: profBCandidate.id });
      expect(assignCrossNgo.status).toBe(403);

      const assignInactive = await request(app)
        .post(`/api/cases/${verifiedCaseId}/assign-professional`)
        .set('Authorization', `Bearer ${ngoAOfficer.token}`)
        .send({ organization_id: orgAId, professional_user_id: profInactiveCandidate.id });
      expect(assignInactive.status).toBe(403);

      // =========================================================================
      // SCENARIO 12, 15, 16, 20: Direct NGO-to-L3 assignment, assigned L3 full workflow, unassigned L3 strictly blocked
      // =========================================================================
      const assignA1Res = await request(app)
        .post(`/api/cases/${verifiedCaseId}/assign-professional`)
        .set('Authorization', `Bearer ${ngoAOfficer.token}`)
        .send({
          organization_id: orgAId,
          professional_user_id: profA1Candidate.id,
          notes: 'Primary trauma & shelter assessment lead',
        });
      expect(assignA1Res.status).toBe(201);
      const npaId = assignA1Res.body.id as string;

      // Scenario 15: Assigned L3_A1 sees ONLY assigned case in /cases, /dashboard/l3, can inspect, chat, update, follow-up
      const l3A1List = await request(app)
        .get('/api/cases')
        .set('Authorization', `Bearer ${profA1Candidate.token}`);
      expect(l3A1List.status).toBe(200);
      expect((l3A1List.body as Array<{ id: string }>).map((c) => c.id)).toEqual([verifiedCaseId]);
      expect(l3A1List.body[0].professional_assignment.organization_id).toBe(orgAId);

      const l3A1Detail = await request(app)
        .get(`/api/cases/${verifiedCaseId}`)
        .set('Authorization', `Bearer ${profA1Candidate.token}`);
      expect(l3A1Detail.status).toBe(200);
      expect(l3A1Detail.body.professional_assignment.assignment_id).toBe(npaId);

      const l3A1Review = await request(app)
        .post(`/api/cases/${verifiedCaseId}/professional-update`)
        .set('Authorization', `Bearer ${profA1Candidate.token}`)
        .send({ action: 'REVIEWED', notes: 'Case file reviewed by NGO-assigned L3.' });
      expect(l3A1Review.status).toBe(201);

      const l3A1Intervene = await request(app)
        .post(`/api/cases/${verifiedCaseId}/professional-update`)
        .set('Authorization', `Bearer ${profA1Candidate.token}`)
        .send({ action: 'INTERVENTION_STARTED', notes: 'Safe shelter coordination active.' });
      expect(l3A1Intervene.status).toBe(201);

      const l3A1Followup = await request(app)
        .post(`/api/cases/${verifiedCaseId}/followup`)
        .set('Authorization', `Bearer ${profA1Candidate.token}`)
        .send({ notes: 'Scheduled CWC review meeting.', outcome: 'Scheduled' });
      expect(l3A1Followup.status).toBe(201);

      const l3A1Ev = await request(app)
        .get(`/api/cases/${verifiedCaseId}/evidence`)
        .set('Authorization', `Bearer ${profA1Candidate.token}`);
      expect(l3A1Ev.status).toBe(200);

      const l3A1FollowupsGet = await request(app)
        .get(`/api/cases/${verifiedCaseId}/followups`)
        .set('Authorization', `Bearer ${profA1Candidate.token}`);
      expect(l3A1FollowupsGet.status).toBe(200);
      expect(l3A1FollowupsGet.body.length).toBeGreaterThanOrEqual(1);

      const l3A1Dash = await request(app)
        .get('/api/dashboard/l3')
        .set('Authorization', `Bearer ${profA1Candidate.token}`);
      expect(l3A1Dash.status).toBe(200);
      expect(l3A1Dash.body.assigned_total).toBe(1);

      const l3A1Chat = await request(app)
        .post(`/api/cases/${verifiedCaseId}/chat`)
        .set('Authorization', `Bearer ${profA1Candidate.token}`)
        .send({ text: 'Coordinating with Partner NGO shelter team.' });
      expect(l3A1Chat.status).toBe(201);

      // Scenario 16: Unassigned L3 (A2 in same NGO, B in other NGO) CANNOT view or mutate verifiedCaseId!
      const l3BList = await request(app)
        .get('/api/cases')
        .set('Authorization', `Bearer ${profBCandidate.token}`);
      expect(l3BList.status).toBe(200);
      expect(l3BList.body).toEqual([]);

      const l3BDetail = await request(app)
        .get(`/api/cases/${verifiedCaseId}`)
        .set('Authorization', `Bearer ${profBCandidate.token}`);
      expect(l3BDetail.status).toBe(404);

      const l3A2Detail = await request(app)
        .get(`/api/cases/${verifiedCaseId}`)
        .set('Authorization', `Bearer ${profA2Candidate.token}`);
      expect(l3A2Detail.status).toBe(404);

      const l3BUpdate = await request(app)
        .post(`/api/cases/${verifiedCaseId}/professional-update`)
        .set('Authorization', `Bearer ${profBCandidate.token}`)
        .send({ action: 'REVIEWED', notes: 'Other NGO intrusion' });
      expect(l3BUpdate.status).toBe(403);

      const l3A2Chat = await request(app)
        .get(`/api/cases/${verifiedCaseId}/chat`)
        .set('Authorization', `Bearer ${profA2Candidate.token}`);
      expect(l3A2Chat.status).toBe(403);

      // =========================================================================
      // SCENARIO 17: Audited reassignment + unauthorized reassignment block + history check
      // =========================================================================
      // Unauthorized NGO B cannot reassign NGO A's assignment
      const unauthReassign = await request(app)
        .patch(`/api/cases/${verifiedCaseId}/assign-professional/${npaId}`)
        .set('Authorization', `Bearer ${ngoBOfficer.token}`)
        .send({ professional_user_id: profA2Candidate.id, reason: 'Cross-NGO tamper' });
      expect(unauthReassign.status).toBe(403);

      // Reassignment without reason fails 400
      const noReasonReassign = await request(app)
        .patch(`/api/cases/${verifiedCaseId}/assign-professional/${npaId}`)
        .set('Authorization', `Bearer ${ngoAOfficer.token}`)
        .send({ professional_user_id: profA2Candidate.id });
      expect(noReasonReassign.status).toBe(400);

      // Valid audited reassignment from L3_A1 -> L3_A2
      const reassignRes = await request(app)
        .patch(`/api/cases/${verifiedCaseId}/assign-professional/${npaId}`)
        .set('Authorization', `Bearer ${ngoAOfficer.token}`)
        .send({
          professional_user_id: profA2Candidate.id,
          reason: 'Lead specialist handoff for CWC hearing',
        });
      expect(reassignRes.status).toBe(200);
      expect(reassignRes.body.professional_user_id).toBe(profA2Candidate.id);
      expect(reassignRes.body.reassigned_from_user_id).toBe(profA1Candidate.id);

      // Check history recorded ASSIGNED + REASSIGNED via GET /organizations/:orgId/case-assignments
      const orgAssignHistoryRes = await request(app)
        .get(`/api/organizations/${orgAId}/case-assignments`)
        .set('Authorization', `Bearer ${ngoAOfficer.token}`);
      expect(orgAssignHistoryRes.status).toBe(200);
      const caseHist = (orgAssignHistoryRes.body.history as Array<{ case_id: string; action: string }>).filter(
        (h) => h.case_id === verifiedCaseId,
      );
      expect(caseHist.map((h) => h.action).sort()).toEqual(['ASSIGNED', 'REASSIGNED']);

      // Previous L3_A1 lost access immediately; new L3_A2 now has access
      const l3A1AfterReassign = await request(app)
        .get(`/api/cases/${verifiedCaseId}`)
        .set('Authorization', `Bearer ${profA1Candidate.token}`);
      expect(l3A1AfterReassign.status).toBe(404);

      const l3A2AfterReassign = await request(app)
        .get(`/api/cases/${verifiedCaseId}`)
        .set('Authorization', `Bearer ${profA2Candidate.token}`);
      expect(l3A2AfterReassign.status).toBe(200);

      // =========================================================================
      // SCENARIO 18 & 19: Revoking L3_A2 immediately revokes pcrn_l3 role, assignment, & future case access + notification consistency
      // =========================================================================
      const revokeA2Res = await request(app)
        .patch(`/api/organizations/${orgAId}/professionals/${profA2Candidate.id}`)
        .set('Authorization', `Bearer ${ngoAOfficer.token}`)
        .send({ decision: 'REVOKE', reason: 'Contract ended cleanly' });
      expect(revokeA2Res.status).toBe(200);
      expect(revokeA2Res.body.authorization_status).toBe('REVOKED');
      expect(revokeA2Res.body.revoked_assignments_count).toBe(1);

      // Revoked L3_A2 immediately loses L3 role & assigned case access (citizen role only remains active)
      const [
        l3A2DashAfterRevoke,
        l3A2UpdateAfterRevoke,
        l3A2DetailAfterRevoke,
        l3A2ListAfterRevoke,
      ] = await Promise.all([
        request(app).get('/api/dashboard/l3').set('Authorization', `Bearer ${profA2Candidate.token}`),
        request(app)
          .post(`/api/cases/${verifiedCaseId}/professional-update`)
          .set('Authorization', `Bearer ${profA2Candidate.token}`)
          .send({ action: 'REVIEWED', notes: 'Post-revocation attempt' }),
        request(app).get(`/api/cases/${verifiedCaseId}`).set('Authorization', `Bearer ${profA2Candidate.token}`),
        request(app).get('/api/cases').set('Authorization', `Bearer ${profA2Candidate.token}`),
      ]);
      expect(l3A2DashAfterRevoke.status).toBe(403);
      expect(l3A2UpdateAfterRevoke.status).toBe(403);
      expect(l3A2DetailAfterRevoke.status).toBe(404);
      expect(l3A2ListAfterRevoke.status).toBe(200);
      expect(l3A2ListAfterRevoke.body).toEqual([]);

      // Scenario 19: Verify notifications were persisted accurately for L3_AUTHORIZED, L3_AUTHORIZATION_REQUIRED, PROFESSIONAL_ASSIGNMENT, PROFESSIONAL_REASSIGNED, L3_REVOKED
      await withDb(async (db) => {
        const notifRes = await db.query<{ user_id: string; type: string }>(
          `select user_id, type from public.notifications where user_id = any($1::uuid[])`,
          [[ngoAOfficer.id, profA1Candidate.id, profA2Candidate.id]],
        );
        const typesByUser = new Map<string, string[]>();
        for (const row of notifRes.rows) {
          const list = typesByUser.get(row.user_id) ?? [];
          list.push(row.type);
          typesByUser.set(row.user_id, list);
        }
        expect(typesByUser.get(ngoAOfficer.id)).toContain('L3_AUTHORIZATION_REQUIRED');
        expect(typesByUser.get(profA1Candidate.id)).toEqual(
          expect.arrayContaining(['L3_AUTHORIZED', 'PROFESSIONAL_ASSIGNMENT', 'PROFESSIONAL_REASSIGNED']),
        );
        expect(typesByUser.get(profA2Candidate.id)).toEqual(
          expect.arrayContaining(['L3_AUTHORIZED', 'PROFESSIONAL_ASSIGNMENT', 'L3_REVOKED']),
        );
      });
    }, 90000);
  },
);
