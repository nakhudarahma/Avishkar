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

const ALL_DEEP_ENDPOINTS = [
  '/api/analytics/vulnerability-baseline',
  '/api/analytics/spatiotemporal-patterns',
  '/api/analytics/corroboration',
  '/api/analytics/vulnerability-map',
  '/api/analytics/blind-spots',
  '/api/analytics/response-times',
  '/api/analytics/intervention-effectiveness',
  '/api/analytics/intervention-displacement',
];

describe('Analytics k-anonymity privacy, pagination, honest nulls, and deep-analytics RBAC', () => {
  const app = createApp();

  beforeEach(() => {
    supabaseStub.reset();
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  function asUser(role: string) {
    supabaseStub.setAuthUserResolver(async () => ({
      data: { user: { id: `u-${role}`, email: `${role}@example.com` } },
      error: null,
    }));
    supabaseStub.onTable('user_roles', () => ({ data: [{ role }], error: null }));
  }

  it('suppresses small cells (< 5), omits coordinates, returns null responseTimeMinutes when unverified, and paginates > 1000 rows', async () => {
    asUser('citizen');

    // Generate 1005 rows: 1002 in "Dadar" (>= 5) and 3 in "Small Lane" (< 5)
    const nowIso = new Date().toISOString();
    const dadarRows = Array.from({ length: 1002 }, (_, i) => ({
      id: `c-${i}`,
      status: 'SUBMITTED',
      created_at: nowIso,
      location_label: 'Dadar',
      emergency_level: i < 2 ? 'IMMEDIATE' : 'STANDARD',
      reported_by: `rep-${i % 4}`,
      case_status_history: [{ status: 'SUBMITTED', created_at: nowIso }],
    }));
    const smallRows = Array.from({ length: 3 }, (_, i) => ({
      id: `s-${i}`,
      status: 'SUBMITTED',
      created_at: nowIso,
      location_label: 'Small Lane',
      emergency_level: 'STANDARD',
      reported_by: `small-rep-${i}`,
      case_status_history: [{ status: 'SUBMITTED', created_at: nowIso }],
    }));
    const allRows = [...dadarRows, ...smallRows];

    supabaseStub.onTable('cases', (ctx) => {
      const [from, to] = ctx.rangeArgs ?? [0, 999];
      return { data: allRows.slice(from, to + 1), error: null };
    });
    supabaseStub.onTable('case_verifications', () => ({ data: [], error: null }));
    supabaseStub.onTable('case_interventions', () => ({ data: [], error: null }));

    const res = await request(app)
      .get('/api/analytics/summary')
      .set('Authorization', 'Bearer jwt');

    expect(res.status).toBe(200);
    expect(res.body.sampleSize).toBe(1005);
    expect(res.body.responseTimeMinutes).toBeNull();

    const smallZone = res.body.mapZones.find((z: { area: string }) => z.area === 'Small Lane');
    const dadarZone = res.body.mapZones.find((z: { area: string }) => z.area === 'Dadar');
    expect(smallZone).toMatchObject({
      band: 'Insufficient Evidence',
      suppressed: true,
      observations: null,
      confidence: 0,
    });
    expect(dadarZone).toMatchObject({
      band: 'High',
      suppressed: false,
      observations: 1002,
    });
    expect(JSON.stringify(res.body)).not.toContain('latitude');
    expect(JSON.stringify(res.body)).not.toContain('longitude');
  });

  it('blocks non-privileged roles (citizen, pcrn_l1, pcrn_l2, ngo) from ALL 8 deep analytics endpoints', async () => {
    for (const role of ['citizen', 'pcrn_l1', 'pcrn_l2', 'ngo']) {
      asUser(role);
      for (const endpoint of ALL_DEEP_ENDPOINTS) {
        const res = await request(app)
          .get(endpoint)
          .set('Authorization', 'Bearer jwt');
        expect(res.status, `${role} should be blocked from ${endpoint}`).toBe(403);
      }
    }
  });

  it('allows pcrn_l3 access to real outcome-based intervention effectiveness metrics and separates Pending vs confirmed outcomes', async () => {
    asUser('pcrn_l3');

    supabaseStub.onTable('case_interventions', () => ({
      data: [
        {
          case_id: 'case-closed-1',
          created_at: new Date().toISOString(),
          outcome: 'Reunified with guardian',
          cases: { status: 'CLOSED', emergency_level: 'STANDARD', location_label: 'Dadar' },
        },
        {
          case_id: 'case-pending-2',
          created_at: new Date().toISOString(),
          outcome: null,
          cases: { status: 'CLOSED', emergency_level: 'IMMEDIATE', location_label: 'Andheri' },
        },
      ],
      error: null,
    }));
    supabaseStub.onTable('case_followups', () => ({
      data: [
        { case_id: 'case-closed-1', outcome: 'Safe after 14 days' },
        { case_id: 'case-pending-2', outcome: 'Pending' },
      ],
      error: null,
    }));

    const res = await request(app)
      .get('/api/analytics/intervention-effectiveness')
      .set('Authorization', 'Bearer jwt');

    expect(res.status).toBe(200);
    expect(res.body).toHaveLength(2);
    expect(res.body[0]).toMatchObject({
      intervention_case_id: 'case-closed-1',
      case_status: 'CLOSED',
      intervention_outcome: 'Reunified with guardian',
      followup_count: 1,
      recorded_followup_outcomes: 1,
      confirmed_followup_outcomes: 1,
      partner_outcome_confirmed: true,
      outcome_status: 'CONFIRMED_OUTCOME',
      closed_successfully: true,
    });
    expect(res.body[1]).toMatchObject({
      intervention_case_id: 'case-pending-2',
      case_status: 'CLOSED',
      partner_outcome_confirmed: false,
      confirmed_followup_outcomes: 0,
      pending_followup_count: 1,
      outcome_status: 'CLOSED_WITHOUT_CONFIRMED_OUTCOME',
    });
  });

  it('rejects cell_size below 0.02 and enforces k >= 5 suppression on deep map, corroboration, baseline, and patterns', async () => {
    asUser('pcrn_l3');

    const tooSmall = await request(app)
      .get('/api/analytics/vulnerability-map?cell_size=0.001')
      .set('Authorization', 'Bearer jwt');
    expect(tooSmall.status).toBe(400);

    const nowIso = new Date().toISOString();
    const cases = [
      // Small cell: 2 observations -> MUST be suppressed
      {
        id: 'sm-1',
        case_code: 'NR-DEMO-SM1',
        status: 'VERIFIED',
        created_at: nowIso,
        latitude: 19.01,
        longitude: 72.81,
        location_label: 'Quiet Pocket',
        reported_by: 'r1',
        case_evidence: [{ id: 'ev1' }],
        case_assistance: [{ assistance_type: 'NGO' }],
      },
      {
        id: 'sm-2',
        case_code: 'NR-DEMO-SM2',
        status: 'SUBMITTED',
        created_at: nowIso,
        latitude: 19.012,
        longitude: 72.812,
        location_label: 'Quiet Pocket',
        reported_by: 'r2',
        case_evidence: [],
        case_assistance: [{ assistance_type: 'NGO' }],
      },
      // Large cell: 6 observations -> visible
      ...Array.from({ length: 6 }, (_, i) => ({
        id: `lg-${i}`,
        case_code: `NR-DEMO-LG${i}`,
        status: i < 2 ? 'VERIFIED' : 'SUBMITTED',
        created_at: nowIso,
        latitude: 19.21,
        longitude: 72.91,
        location_label: 'Dense Hub',
        reported_by: `rep-${i % 4}`,
        case_evidence: [{ id: `ev-lg-${i}` }],
        case_assistance: [{ assistance_type: 'PCRN' }],
      })),
    ];
    supabaseStub.onTable('cases', () => ({ data: cases, error: null }));

    const mapRes = await request(app)
      .get('/api/analytics/vulnerability-map')
      .set('Authorization', 'Bearer jwt');
    expect(mapRes.status).toBe(200);
    expect(mapRes.headers['x-data-origin']).toBe('SYNTHETIC_DEMO');
    expect(mapRes.headers['x-suppression-k']).toBe('5');

    const smallCell = mapRes.body.find((c: { area_label: string }) => c.area_label === 'Quiet Pocket');
    const largeCell = mapRes.body.find((c: { area_label: string }) => c.area_label === 'Dense Hub');
    expect(smallCell).toMatchObject({
      suppressed: true,
      observation_count: null,
      verified_count: null,
      vulnerability_indicator: 'INSUFFICIENT_EVIDENCE',
    });
    expect(largeCell).toMatchObject({
      suppressed: false,
      observation_count: 6,
      verified_count: 2,
      vulnerability_indicator: 'HIGH',
    });

    const corrRes = await request(app)
      .get('/api/analytics/corroboration')
      .set('Authorization', 'Bearer jwt');
    expect(corrRes.status).toBe(200);
    const smallCorr = corrRes.body.find((c: { area_label: string }) => c.area_label === 'Quiet Pocket');
    expect(smallCorr).toMatchObject({
      suppressed: true,
      total_observations: null,
      unique_reporters: null,
      requires_human_review: true,
    });

    const patRes = await request(app)
      .get('/api/analytics/spatiotemporal-patterns')
      .set('Authorization', 'Bearer jwt');
    expect(patRes.status).toBe(200);
    expect(patRes.body).toHaveLength(1);
    expect(patRes.body[0].area_label).toBe('Dense Hub');
    expect(patRes.body[0].total_recurrence).toBe(6);
  });

  it('separates DEMO vs LIVE data sources cleanly and avoids false zeros in response-times', async () => {
    asUser('pcrn_l3');

    const t0 = new Date(Date.now() - 120 * 60000); // 120m ago
    const tAck = new Date(t0.getTime() + 10 * 60000); // +10m
    const tVer = new Date(tAck.getTime() + 20 * 60000); // +20m
    const tOrgOffer = new Date(tVer.getTime() + 5 * 60000); // +5m
    const tOrgAcc = new Date(tOrgOffer.getTime() + 15 * 60000); // +15m
    const tL3 = new Date(tOrgAcc.getTime() + 25 * 60000); // +25m
    const tInt = new Date(tOrgAcc.getTime() + 40 * 60000); // +40m from org accept
    const tFu = new Date(tInt.getTime() + 30 * 60000); // +30m from intervention

    supabaseStub.onTable('cases', () => ({
      data: [
        {
          id: 'demo-rt-1',
          case_code: 'NR-DEMO-RT1',
          status: 'FOLLOW_UP',
          created_at: t0.toISOString(),
          case_assignments: [
            {
              assistance_type: 'PCRN',
              status: 'ACCEPTED',
              offered_at: t0.toISOString(),
              responded_at: tAck.toISOString(),
            },
            {
              assistance_type: 'NGO',
              organization_id: 'org-1',
              status: 'ACCEPTED',
              offered_at: tOrgOffer.toISOString(),
              responded_at: tOrgAcc.toISOString(),
            },
          ],
          case_status_history: [
            { status: 'SUBMITTED', created_at: t0.toISOString() },
            { status: 'VERIFIED', created_at: tVer.toISOString() },
          ],
          case_interventions: [{ created_at: tInt.toISOString() }],
        },
        {
          id: 'demo-rt-open',
          case_code: 'NR-DEMO-RT2',
          status: 'SUBMITTED',
          created_at: t0.toISOString(),
          case_assignments: [],
          case_status_history: [{ status: 'SUBMITTED', created_at: t0.toISOString() }],
          case_interventions: [],
        },
      ],
      error: null,
    }));
    supabaseStub.onTable('ngo_professional_assignments', () => ({
      data: [{ case_id: 'demo-rt-1', organization_id: 'org-1', created_at: tL3.toISOString() }],
      error: null,
    }));
    supabaseStub.onTable('case_followups', () => ({
      data: [{ case_id: 'demo-rt-1', created_at: tFu.toISOString(), outcome: 'Pending' }],
      error: null,
    }));

    const liveRes = await request(app)
      .get('/api/analytics/response-times?data_source=LIVE')
      .set('Authorization', 'Bearer jwt');
    expect(liveRes.status).toBe(200);
    expect(liveRes.headers['x-data-origin']).toBe('NO_LIVE_DATA');
    expect(liveRes.body.sample_size).toBe(0);
    expect(liveRes.body.avg_org_assignment_to_l3_minutes).toBeNull();
    expect(liveRes.body.avg_total_response_time_minutes).toBeNull();

    const demoRes = await request(app)
      .get('/api/analytics/response-times?data_source=DEMO')
      .set('Authorization', 'Bearer jwt');
    expect(demoRes.status).toBe(200);
    expect(demoRes.headers['x-data-origin']).toBe('SYNTHETIC_DEMO');
    expect(demoRes.body).toMatchObject({
      sample_size: 2,
      avg_report_to_acknowledgement_minutes: 10,
      avg_acknowledgement_to_verification_minutes: 20,
      avg_verification_to_assignment_minutes: 5,
      avg_org_acceptance_time_minutes: 15,
      avg_org_assignment_to_l3_minutes: 25,
      avg_assignment_to_intervention_minutes: 40,
      avg_intervention_to_followup_minutes: 30,
      avg_total_response_time_minutes: null, // open case not closed -> honest null!
    });
    expect(demoRes.body.pending_counts.awaiting_pcrn_ack).toBe(1);
    expect(demoRes.body.stage_breakdown).toHaveLength(8);
  });

  it('supports pagination headers on baseline endpoint', async () => {
    asUser('pcrn_l3');
    const nowIso = new Date().toISOString();
    const cases = [
      ...Array.from({ length: 6 }, (_, i) => ({
        case_code: `NR-DEMO-A${i}`,
        latitude: 19.01,
        longitude: 72.81,
        location_label: 'Zone A',
        created_at: nowIso,
      })),
      ...Array.from({ length: 5 }, (_, i) => ({
        case_code: `NR-DEMO-B${i}`,
        latitude: 19.31,
        longitude: 72.99,
        location_label: 'Zone B',
        created_at: nowIso,
      })),
    ];
    supabaseStub.onTable('cases', () => ({ data: cases, error: null }));

    const p1 = await request(app)
      .get('/api/analytics/vulnerability-baseline?limit=1&offset=0')
      .set('Authorization', 'Bearer jwt');
    expect(p1.status).toBe(200);
    expect(p1.body).toHaveLength(1);
    expect(p1.headers['x-total-count']).toBe('2');
    expect(p1.headers['x-has-more']).toBe('true');

    const p2 = await request(app)
      .get('/api/analytics/vulnerability-baseline?limit=1&offset=1')
      .set('Authorization', 'Bearer jwt');
    expect(p2.status).toBe(200);
    expect(p2.body).toHaveLength(1);
    expect(p2.headers['x-has-more']).toBe('false');
  });
});
