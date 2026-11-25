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

describe('Progressive dispatch REST APIs, RBAC, and pre-acceptance privacy gates', () => {
  const app = createApp();
  const caseId = 'aaaa1111-1111-4111-8111-111111111111';
  const dispatchId = 'bbbb2222-2222-4222-8222-222222222222';
  const offerA = 'cccc3333-3333-4333-8333-333333333333';
  const offerB = 'dddd4444-4444-4444-8444-444444444444';

  beforeEach(() => {
    supabaseStub.reset();
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  function asRole(role: string, userId: string) {
    supabaseStub.setAuthUserResolver(async () => ({
      data: { user: { id: userId, email: `${userId}@example.com` } },
      error: null,
    }));
    supabaseStub.onTable('user_roles', () => ({ data: [{ role }], error: null }));
  }

  it('rejects non-pcrn_l1 callers from GET /api/dispatch/offers and offer respond actions', async () => {
    asRole('citizen', 'citizen-1');
    const getOffers = await request(app)
      .get('/api/dispatch/offers')
      .set('Authorization', 'Bearer jwt');
    expect(getOffers.status).toBe(403);

    asRole('ngo', 'ngo-1');
    const acceptAttempt = await request(app)
      .post(`/api/dispatch/offers/${offerA}/accept`)
      .set('Authorization', 'Bearer jwt')
      .send({});
    expect(acceptAttempt.status).toBe(403);
  });

  it('redacts coordinates, child_description, and reporter info in GET /api/dispatch/offers', async () => {
    asRole('pcrn_l1', 'l1-alpha');

    supabaseStub.onTable('dispatch_offers', (ctx) => {
      if (ctx.op === 'update') return { data: [], error: null };
      return {
        data: [
          {
            id: offerA,
            dispatch_id: dispatchId,
            case_id: caseId,
            expansion_stage: 0,
            radius_m: 1000,
            distance_m: 640,
            status: 'OFFERED',
            notified_at: new Date().toISOString(),
            expires_at: new Date(Date.now() + 60_000).toISOString(),
            responded_at: null,
            decline_reason: null,
            dispatch_requests: {
              current_radius_m: 1000,
              radii_meters: [1000, 2000, 5000, 10000],
              status: 'SEARCHING',
            },
            cases: {
              id: caseId,
              case_code: 'NR-PRIV-01',
              status: 'ROUTING',
              emergency_level: 'URGENT',
              location_label: 'Andheri West Sector',
              created_at: new Date().toISOString(),
            },
          },
        ],
        error: null,
      };
    });

    const res = await request(app)
      .get('/api/dispatch/offers')
      .set('Authorization', 'Bearer jwt');

    expect(res.status).toBe(200);
    expect(res.body).toHaveLength(1);
    const offer = res.body[0];
    expect(offer.offer_id).toBe(offerA);
    expect(offer.case_code).toBe('NR-PRIV-01');
    expect(offer.distance_m).toBe(640);
    expect(offer.current_radius_m).toBe(1000);
    // Strict pre-acceptance redaction assertions
    expect(offer).not.toHaveProperty('latitude');
    expect(offer).not.toHaveProperty('longitude');
    expect(offer).not.toHaveProperty('case_latitude');
    expect(offer).not.toHaveProperty('case_longitude');
    expect(offer).not.toHaveProperty('child_description');
    expect(offer).not.toHaveProperty('reported_by');
  });

  it('blocks unauthorized L1 and non-escalated L2 on GET /api/dispatch/cases/:caseId and redacts peer offers', async () => {
    supabaseStub.onTable('cases', () => ({
      data: {
        id: caseId,
        case_code: 'NR-CASE-403',
        status: 'ROUTING',
        emergency_level: 'STANDARD',
        location_label: 'Andheri Zone',
      },
      error: null,
    }));
    supabaseStub.onTable('dispatch_requests', () => ({
      data: {
        id: dispatchId,
        case_id: caseId,
        config_id: 'pcrn_l1_default',
        status: 'SEARCHING',
        current_stage: 0,
        current_radius_m: 1000,
        max_radius_m: 10000,
        radii_meters: [1000, 2000, 5000, 10000],
        stage_timeouts_seconds: [60, 90, 120, 180],
        location_freshness_seconds: 900,
        next_expansion_at: new Date(Date.now() + 60_000).toISOString(),
        assigned_responder_id: null,
        assignment_id: null,
        escalation_status: 'NONE',
        escalation_id: null,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
        assigned_at: null,
        completed_at: null,
        cancelled_at: null,
      },
      error: null,
    }));
    supabaseStub.onTable('dispatch_offers', () => ({
      data: [
        {
          id: offerA,
          responder_id: 'l1-offered',
          expansion_stage: 0,
          radius_m: 1000,
          distance_m: 400,
          status: 'OFFERED',
          notified_at: new Date().toISOString(),
          expires_at: new Date(Date.now() + 60_000).toISOString(),
          responded_at: null,
          decline_reason: null,
        },
        {
          id: offerB,
          responder_id: 'l1-peer-secret',
          expansion_stage: 0,
          radius_m: 1000,
          distance_m: 850,
          status: 'OFFERED',
          notified_at: new Date().toISOString(),
          expires_at: new Date(Date.now() + 60_000).toISOString(),
          responded_at: null,
          decline_reason: null,
        },
      ],
      error: null,
    }));
    supabaseStub.onTable('dispatch_events', () => ({ data: [], error: null }));
    supabaseStub.onTable('case_escalations', () => ({ data: null, error: null }));

    // Unrelated L1 must be blocked (403)
    asRole('pcrn_l1', 'l1-stranger');
    const strangerRes = await request(app)
      .get(`/api/dispatch/cases/${caseId}`)
      .set('Authorization', 'Bearer jwt');
    expect(strangerRes.status).toBe(403);

    // Non-escalated L2 must be blocked (403) while dispatch is only SEARCHING (STANDARD)
    asRole('pcrn_l2', 'l2-1');
    const l2Res = await request(app)
      .get(`/api/dispatch/cases/${caseId}`)
      .set('Authorization', 'Bearer jwt');
    expect(l2Res.status).toBe(403);

    // Offered L1 sees ONLY their own offer (peer offer redacted)
    asRole('pcrn_l1', 'l1-offered');
    const offeredRes = await request(app)
      .get(`/api/dispatch/cases/${caseId}`)
      .set('Authorization', 'Bearer jwt');
    expect(offeredRes.status).toBe(200);
    expect(offeredRes.body.offers).toHaveLength(1);
    expect(offeredRes.body.offers[0].responder_id).toBe('l1-offered');
  });

  it('persists accuracy_m and location_source on PUT /api/responders/location', async () => {
    asRole('pcrn_l1', 'l1-alpha');
    supabaseStub.onTable('responder_locations', (ctx) => {
      const payload = ctx.payload as Record<string, unknown>;
      return { data: payload, error: null };
    });

    const res = await request(app)
      .put('/api/responders/location')
      .set('Authorization', 'Bearer jwt')
      .send({
        latitude: 19.076,
        longitude: 72.8777,
        accuracy_m: 14.5,
        location_source: 'GPS',
      });

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      responder_id: 'l1-alpha',
      latitude: 19.076,
      longitude: 72.8777,
      accuracy_m: 14.5,
      location_source: 'GPS',
    });
  });

  it('restricts POST /api/admin/dispatch/process-due to admins', async () => {
    asRole('pcrn_l1', 'l1-alpha');
    const forbidden = await request(app)
      .post('/api/admin/dispatch/process-due')
      .set('Authorization', 'Bearer jwt')
      .send({});
    expect(forbidden.status).toBe(403);

    asRole('admin', 'admin-1');
    supabaseStub.onRpc('claim_due_dispatch_requests', () => ({ data: [], error: null }));
    supabaseStub.onRpc('claim_due_outbox_events', () => ({ data: [], error: null }));
    const ok = await request(app)
      .post('/api/admin/dispatch/process-due')
      .set('Authorization', 'Bearer jwt')
      .send({ limit: 5 });
    expect(ok.status).toBe(200);
    expect(ok.body.claimedCount).toBe(0);
  });
});
