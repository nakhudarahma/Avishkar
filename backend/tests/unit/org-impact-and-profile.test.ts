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

const ORG_A_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

describe('Profile persistence & organization-scoped NGO impact', () => {
  const app = createApp();

  beforeEach(() => {
    supabaseStub.reset();
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  function asUser(role: string, userId = `u-${role}`, email = `${role}@example.com`) {
    supabaseStub.setAuthUserResolver(async () => ({
      data: { user: { id: userId, email } },
      error: null,
    }));
    supabaseStub.onTable('user_roles', () => ({
      data: [{ role, is_active: true, approval_status: 'APPROVED', approved_at: '2026-09-01T00:00:00Z', created_at: '2026-09-01T00:00:00Z' }],
      error: null,
    }));
  }

  it('returns real profile, role_statuses, and non-sensitive responder fields without id_number', async () => {
    asUser('pcrn_l2', 'u-l2-1', 'coord@example.com');

    supabaseStub.onTable('profiles', () => ({
      data: {
        id: 'u-l2-1',
        full_name: 'Dr. Kavita Rao',
        mobile_number: '+91 98111 22334',
        dob: '1992-05-14',
        city_district: 'Pune',
        state: 'Maharashtra',
        avatar_url: null,
        created_at: '2026-08-01T00:00:00Z',
      },
      error: null,
    }));
    supabaseStub.onTable('responder_profiles', () => ({
      data: {
        organization_id: null,
        response_radius_km: 12,
        active: true,
        approved: true,
        id_type: 'Aadhaar',
        certification_name: 'Community Safeguarding Cert',
        certification_org: 'NIRIKSHAN Academy',
        assessment_score: 92,
      },
      error: null,
    }));

    const res = await request(app).get('/api/profile').set('Authorization', 'Bearer jwt');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      id: 'u-l2-1',
      name: 'Dr. Kavita Rao',
      email: 'coord@example.com',
      city: 'Pune',
      state: 'Maharashtra',
      role: 'pcrn_l2',
    });
    expect(res.body.role_statuses).toHaveLength(1);
    expect(res.body.responder).toMatchObject({
      response_radius_km: 12,
      certification_name: 'Community Safeguarding Cert',
      assessment_score: 92,
    });
    expect(JSON.stringify(res.body)).not.toContain('id_number');
  });

  it('persists profile fields and response_radius_km via PATCH /api/profile', async () => {
    asUser('pcrn_l1', 'u-l1-1', 'l1@example.com');
    let updatedProfilePayload: unknown = null;
    let updatedRadiusPayload: unknown = null;

    supabaseStub.onTable('profiles', (ctx) => {
      if (ctx.op === 'update') {
        updatedProfilePayload = ctx.payload;
        return { data: null, error: null };
      }
      return { data: null, error: null };
    });
    supabaseStub.onTable('responder_profiles', (ctx) => {
      if (ctx.op === 'select') return { data: { user_id: 'u-l1-1' }, error: null };
      if (ctx.op === 'update') {
        updatedRadiusPayload = ctx.payload;
        return { data: null, error: null };
      }
      return { data: null, error: null };
    });

    const res = await request(app)
      .patch('/api/profile')
      .set('Authorization', 'Bearer jwt')
      .send({ full_name: 'Asha Menon', city_district: 'Thane', response_radius_km: 15 });

    expect(res.status).toBe(200);
    expect(updatedProfilePayload).toMatchObject({ full_name: 'Asha Menon', city_district: 'Thane' });
    expect(updatedRadiusPayload).toMatchObject({ response_radius_km: 15 });
  });

  it('blocks non-NGO roles and cross-NGO users from GET /api/organizations/:orgId/impact', async () => {
    for (const role of ['citizen', 'pcrn_l1', 'pcrn_l2', 'pcrn_l3']) {
      asUser(role);
      const res = await request(app)
        .get(`/api/organizations/${ORG_A_ID}/impact`)
        .set('Authorization', 'Bearer jwt');
      expect(res.status, `${role} must receive 403`).toBe(403);
    }

    // Authenticated NGO belonging to a DIFFERENT organization (membership returns null for ORG_A_ID)
    asUser('ngo', 'u-ngo-other', 'other-ngo@example.com');
    supabaseStub.onTable('organizations', () => ({
      data: {
        id: ORG_A_ID,
        name: 'Child Care Org A',
        organization_type: 'NGO',
        approval_status: 'APPROVED',
        is_active: true,
      },
      error: null,
    }));
    supabaseStub.onTable('organization_members', () => ({ data: null, error: null }));

    const crossNgo = await request(app)
      .get(`/api/organizations/${ORG_A_ID}/impact`)
      .set('Authorization', 'Bearer jwt');
    expect(crossNgo.status).toBe(403);
  });

  it('computes honest org-scoped NGOImpact with k>=5 area suppression, Pending followup exclusion, and DEMO/LIVE separation', async () => {
    asUser('ngo', 'u-ngo-a', 'ngoa@example.com');

    const now = new Date();
    const offerTime = new Date(now.getTime() - 60 * 60000).toISOString();
    const acceptTime = new Date(now.getTime() - 30 * 60000).toISOString();

    supabaseStub.onTable('organizations', () => ({
      data: {
        id: ORG_A_ID,
        name: 'Safe Childhood NGO',
        organization_type: 'NGO',
        approval_status: 'APPROVED',
        is_active: true,
      },
      error: null,
    }));
    supabaseStub.onTable('organization_members', (ctx) => {
      if (ctx.singleMode === 'maybeSingle') {
        return { data: { user_id: 'u-ngo-a', member_title: 'Admin' }, error: null };
      }
      return {
        data: [
          { user_id: 'u-ngo-a', member_role: 'ngo_admin', authorization_status: 'APPROVED', is_active: true, approved: true },
          { user_id: 'u-l3-1', member_role: 'pcrn_l3', authorization_status: 'APPROVED', is_active: true, approved: true },
        ],
        error: null,
      };
    });
    supabaseStub.onTable('case_assignments', () => ({
      data: [
        {
          id: 'asg-1',
          case_id: 'c-1',
          responder_id: 'u-ngo-a',
          assistance_type: 'NGO',
          status: 'ACCEPTED',
          offered_at: offerTime,
          responded_at: acceptTime,
          organization_id: ORG_A_ID,
        },
        {
          id: 'asg-2',
          case_id: 'c-2',
          responder_id: 'u-ngo-a',
          assistance_type: 'NGO',
          status: 'DECLINED',
          offered_at: offerTime,
          responded_at: null,
          organization_id: ORG_A_ID,
        },
      ],
      error: null,
    }));
    supabaseStub.onTable('case_interventions', () => ({
      data: [
        { id: 'inv-1', case_id: 'c-1', organization_id: ORG_A_ID, outcome: 'Pending', created_at: acceptTime },
        { id: 'inv-2', case_id: 'c-2', organization_id: ORG_A_ID, outcome: null, created_at: acceptTime },
      ],
      error: null,
    }));
    supabaseStub.onTable('ngo_professional_assignments', () => ({
      data: [{ id: 'npa-1', case_id: 'c-1', status: 'ACTIVE', created_at: acceptTime }],
      error: null,
    }));
    supabaseStub.onTable('ngo_areas_served', () => ({
      data: [{ id: 'area-1', area_name: 'Dadar West', radius_km: 10 }],
      error: null,
    }));
    supabaseStub.onTable('cases', () => ({
      data: [
        { id: 'c-1', case_code: 'NR-DEMO-1', status: 'CLOSED', location_label: 'Dadar West', created_at: offerTime },
        { id: 'c-2', case_code: 'NR-DEMO-2', status: 'INTERVENTION', location_label: 'Dadar West', created_at: offerTime },
      ],
      error: null,
    }));
    supabaseStub.onTable('case_followups', () => ({
      data: [
        { id: 'fu-1', case_id: 'c-1', outcome: 'Pending', created_at: acceptTime },
      ],
      error: null,
    }));

    const demoRes = await request(app)
      .get(`/api/organizations/${ORG_A_ID}/impact`)
      .set('Authorization', 'Bearer jwt');
    expect(demoRes.status).toBe(200);
    expect(demoRes.body.data_origin).toBe('SYNTHETIC_DEMO');
    expect(demoRes.body.referrals).toMatchObject({
      received: 2,
      accepted: 1,
      declined: 1,
      avg_response_minutes: 30,
    });
    expect(demoRes.body.team).toMatchObject({
      total_members: 2,
      authorized_l3_active: 1,
      assigned_cases_to_l3: 1,
    });
    // Closed case c-1 has ONLY "Pending" outcomes -> MUST NOT count as partner-confirmed!
    expect(demoRes.body.outcomes).toMatchObject({
      interventions_recorded: 2,
      followups_total: 1,
      followups_completed: 0,
      followups_pending: 1,
      partner_confirmed_outcomes: 0,
      closed_cases: 1,
      closed_without_confirmed_outcome: 1,
      confirmed_outcome_rate_pct: 0,
    });
    // 2 cases in Dadar West < 5 -> count MUST be suppressed!
    expect(demoRes.body.area_distribution[0]).toEqual({
      area: 'Dadar West',
      count: null,
      suppressed: true,
    });

    const liveRes = await request(app)
      .get(`/api/organizations/${ORG_A_ID}/impact?data_source=LIVE`)
      .set('Authorization', 'Bearer jwt');
    expect(liveRes.status).toBe(200);
    expect(liveRes.body.data_origin).toBe('NO_LIVE_DATA');
    expect(liveRes.body.referrals.received).toBe(0);
    expect(liveRes.body.referrals.avg_response_minutes).toBeNull();
    expect(liveRes.body.outcomes.confirmed_outcome_rate_pct).toBeNull();
  });
});
