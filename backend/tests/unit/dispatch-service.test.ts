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

import {
  acceptDispatchOffer,
  declineDispatchOffer,
  deliverNotificationWithOutbox,
  DispatchServiceError,
  processNotificationOutbox,
  setNotificationDelivererForTest,
  startProgressiveDispatch,
} from '../../src/services/dispatch.service.js';

describe('Progressive dispatch service unit suite', () => {
  const caseId = '10101010-1010-4010-8010-101010101010';
  const dispatchId = '20202020-2020-4020-8020-202020202020';
  const offerId = '30303030-3030-4030-8030-303030303030';
  const l1Id = '40404040-4040-4040-8040-404040404040';
  const assignedL1Id = '50505050-5050-4050-8050-505050505050';

  beforeEach(() => {
    supabaseStub.reset();
    setNotificationDelivererForTest(null);
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  it('excludes responders already assigned to the case even if RPC returns them', async () => {
    supabaseStub.onTable('cases', (ctx) => {
      if (ctx.op === 'select') {
        return {
          data: {
            id: caseId,
            case_code: 'NR-UNIT-1',
            status: 'PENDING_ROUTING',
            emergency_level: 'STANDARD',
            latitude: 19.076,
            longitude: 72.8777,
            location_label: 'Mumbai Central',
            reported_by: 'citizen-1',
          },
          error: null,
        };
      }
      return { data: { id: caseId }, error: null };
    });

    supabaseStub.onTable('case_assistance', () => ({
      data: [{ assistance_type: 'PCRN' }],
      error: null,
    }));

    supabaseStub.onTable('case_assignments', (ctx) => {
      if (ctx.filters.some((f) => f.kind === 'in' && f.col === 'status')) {
        return { data: [{ responder_id: assignedL1Id, status: 'OFFERED' }], error: null };
      }
      return { data: null, error: null };
    });

    supabaseStub.onTable('dispatch_configs', () => ({
      data: {
        id: 'pcrn_l1_default',
        radii_meters: [1000, 2000, 5000, 10000],
        stage_timeouts_seconds: [60, 90, 120, 180],
        location_freshness_seconds: 900,
        max_offers_per_stage: 10,
        is_active: true,
      },
      error: null,
    }));

    supabaseStub.onTable('dispatch_requests', (ctx) => {
      if (ctx.op === 'select') return { data: null, error: null };
      return {
        data: {
          id: dispatchId,
          case_id: caseId,
          config_id: 'pcrn_l1_default',
          target_role: 'pcrn_l1',
          status: 'SEARCHING',
          current_stage: 0,
          current_radius_m: 1000,
          max_radius_m: 10000,
          radii_meters: [1000, 2000, 5000, 10000],
          stage_timeouts_seconds: [60, 90, 120, 180],
          location_freshness_seconds: 900,
          case_latitude: 19.076,
          case_longitude: 72.8777,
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
      };
    });

    supabaseStub.onRpc('find_eligible_pcrn_l1_responders', () => ({
      data: [
        {
          responder_id: assignedL1Id,
          distance_m: 200,
          latitude: 19.0765,
          longitude: 72.8778,
          recorded_at: new Date().toISOString(),
          accuracy_m: 10,
          location_source: 'GPS',
        },
        {
          responder_id: l1Id,
          distance_m: 450,
          latitude: 19.079,
          longitude: 72.878,
          recorded_at: new Date().toISOString(),
          accuracy_m: 12,
          location_source: 'GPS',
        },
      ],
      error: null,
    }));

    supabaseStub.onTable('dispatch_offers', (ctx) => {
      const p = ctx.payload as { responder_id: string };
      return {
        data: {
          id: offerId,
          dispatch_id: dispatchId,
          case_id: caseId,
          responder_id: p.responder_id,
          expansion_stage: 0,
          radius_m: 1000,
          distance_m: 450,
          responder_latitude: 19.079,
          responder_longitude: 72.878,
          location_recorded_at: new Date().toISOString(),
          status: 'OFFERED',
          notified_at: new Date().toISOString(),
          expires_at: new Date(Date.now() + 60_000).toISOString(),
          responded_at: null,
          decline_reason: null,
          created_at: new Date().toISOString(),
        },
        error: null,
      };
    });

    const out = await startProgressiveDispatch(caseId, { actorId: 'citizen-1' });
    expect(out.error).toBeNull();
    expect(out.created).toBe(true);
    expect(out.offeredCount).toBe(1);

    const offerInserts = supabaseStub.calls.from.filter(
      (c) => c.table === 'dispatch_offers' && c.op === 'insert',
    );
    expect(offerInserts).toHaveLength(1);
    expect((offerInserts[0]!.payload as { responder_id: string }).responder_id).toBe(l1Id);
  });

  it('queues failed notifications in outbox_events and completes on retry without duplicating assignment', async () => {
    setNotificationDelivererForTest(async () => {
      throw new Error('simulated notification transport outage');
    });

    const outboxRows: Array<{
      id: string;
      event_id: string;
      attempts: number;
      status: string;
      payload: Record<string, unknown>;
    }> = [];

    supabaseStub.onTable('outbox_events', (ctx) => {
      if (ctx.op === 'upsert') {
        const p = ctx.payload as Record<string, unknown>;
        const row = {
          id: 'outbox-1',
          event_id: String(p.event_id),
          attempts: 0,
          status: 'PENDING',
          payload: p.payload as Record<string, unknown>,
        };
        outboxRows.push(row);
        return { data: row, error: null };
      }
      if (ctx.op === 'update') {
        const p = ctx.payload as { status: string };
        outboxRows[0]!.status = p.status;
        return { data: outboxRows[0], error: null };
      }
      return { data: outboxRows, error: null };
    });

    const firstAttempt = await deliverNotificationWithOutbox(
      l1Id,
      {
        case_id: caseId,
        title: 'Verification offer',
        body: 'Safe summary',
        type: 'CASE_ASSIGNMENT',
      },
      'dedupe-unit-1',
    );
    expect(firstAttempt).toEqual({ delivered: false, queuedOutbox: true });
    expect(outboxRows).toHaveLength(1);

    // Recover notification transport & process outbox
    const delivered: string[] = [];
    setNotificationDelivererForTest(async (uid) => {
      delivered.push(uid);
    });
    supabaseStub.onRpc('claim_due_outbox_events', () => {
      outboxRows[0]!.attempts += 1;
      outboxRows[0]!.status = 'PROCESSING';
      return { data: [outboxRows[0]], error: null };
    });

    const stats = await processNotificationOutbox(10);
    expect(stats).toEqual({ claimed: 1, completed: 1, rescheduled: 0, deadLettered: 0 });
    expect(delivered).toEqual([l1Id]);
    expect(outboxRows[0]!.status).toBe('COMPLETED');
  });

  it('escalates IMMEDIATE emergency reports to L2 immediately without waiting for radius timeouts', async () => {
    supabaseStub.onTable('cases', (ctx) => {
      if (ctx.op === 'select') {
        return {
          data: {
            id: caseId,
            case_code: 'NR-IMM-1',
            status: 'PENDING_ROUTING',
            emergency_level: 'IMMEDIATE',
            latitude: 19.076,
            longitude: 72.8777,
            location_label: 'Dadar Station',
            reported_by: 'citizen-1',
          },
          error: null,
        };
      }
      return { data: { id: caseId }, error: null };
    });
    supabaseStub.onTable('case_assistance', () => ({
      data: [{ assistance_type: 'PCRN' }],
      error: null,
    }));
    supabaseStub.onTable('case_assignments', () => ({ data: null, error: null }));
    supabaseStub.onTable('dispatch_configs', () => ({
      data: {
        id: 'pcrn_l1_emergency',
        radii_meters: [1000, 2000, 5000, 10000],
        stage_timeouts_seconds: [45, 60, 90, 120],
        location_freshness_seconds: 900,
        max_offers_per_stage: 15,
        is_active: true,
      },
      error: null,
    }));

    let currentDispatch = {
      id: dispatchId,
      case_id: caseId,
      config_id: 'pcrn_l1_emergency',
      target_role: 'pcrn_l1',
      status: 'SEARCHING',
      current_stage: 0,
      current_radius_m: 1000,
      max_radius_m: 10000,
      radii_meters: [1000, 2000, 5000, 10000],
      stage_timeouts_seconds: [45, 60, 90, 120],
      location_freshness_seconds: 900,
      case_latitude: 19.076,
      case_longitude: 72.8777,
      next_expansion_at: new Date(Date.now() + 45_000).toISOString(),
      assigned_responder_id: null,
      assignment_id: null,
      escalation_status: 'NONE',
      escalation_id: null,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
      assigned_at: null,
      completed_at: null,
      cancelled_at: null,
    };

    supabaseStub.onTable('dispatch_requests', (ctx) => {
      if (ctx.op === 'select') return { data: null, error: null };
      if (ctx.op === 'update') {
        currentDispatch = { ...currentDispatch, ...(ctx.payload as Record<string, unknown>) };
      }
      return { data: currentDispatch, error: null };
    });

    supabaseStub.onRpc('find_eligible_pcrn_l1_responders', () => ({ data: [], error: null }));
    supabaseStub.onTable('case_escalations', (ctx) => {
      if (ctx.op === 'select') return { data: null, error: null };
      return {
        data: { id: 'esc-imm-1', status: 'OPEN', dispatch_request_id: dispatchId },
        error: null,
      };
    });
    supabaseStub.onTable('user_roles', () => ({
      data: [{ user_id: 'l2-coord-1' }],
      error: null,
    }));

    const out = await startProgressiveDispatch(caseId, { actorId: 'citizen-1' });
    expect(out.error).toBeNull();
    expect(out.dispatch?.escalation_status).toBe('ESCALATED_L2');
    expect(out.dispatch?.escalation_id).toBe('esc-imm-1');

    const escInsert = supabaseStub.calls.from.find(
      (c) => c.table === 'case_escalations' && c.op === 'insert',
    );
    expect(escInsert).toBeDefined();
    expect((escInsert!.payload as { dispatch_request_id: string }).dispatch_request_id).toBe(
      dispatchId,
    );
  });

  it('maps acceptDispatchOffer conflict/eligibility errors and keeps case_status ACCEPTED (never VERIFIED)', async () => {
    supabaseStub.onRpc('accept_dispatch_offer_atomic', () => ({
      data: null,
      error: { code: '23514', message: 'Expired dispatch offer cannot be accepted' },
    }));

    await expect(acceptDispatchOffer(offerId, l1Id)).rejects.toMatchObject({
      name: 'DispatchServiceError',
      statusCode: 409,
    } satisfies Partial<DispatchServiceError>);

    supabaseStub.reset();
    supabaseStub.onRpc('accept_dispatch_offer_atomic', () => ({
      data: [
        {
          dispatch_id: dispatchId,
          offer_id: offerId,
          case_id: caseId,
          assignment_id: 'assign-atomic-1',
          assigned_responder_id: l1Id,
          assigned_at: new Date().toISOString(),
        },
      ],
      error: null,
    }));
    supabaseStub.onTable('cases', () => ({
      data: { reported_by: 'citizen-1', case_code: 'NR-ACC-1' },
      error: null,
    }));

    const accepted = await acceptDispatchOffer(offerId, l1Id);
    expect(accepted.case_status).toBe('ACCEPTED');
    expect(accepted.human_verification_required).toBe(true);
    expect(accepted.assignment_id).toBe('assign-atomic-1');
  });

  it('nudges next_expansion_at when responder declines the only open stage offer', async () => {
    supabaseStub.onTable('dispatch_offers', (ctx) => {
      if (ctx.op === 'select' && ctx.singleMode === 'maybeSingle') {
        return {
          data: {
            id: offerId,
            dispatch_id: dispatchId,
            case_id: caseId,
            responder_id: l1Id,
            expansion_stage: 0,
            radius_m: 1000,
            status: 'OFFERED',
            expires_at: new Date(Date.now() + 30_000).toISOString(),
          },
          error: null,
        };
      }
      if (ctx.op === 'update') {
        return {
          data: {
            id: offerId,
            dispatch_id: dispatchId,
            case_id: caseId,
            status: 'DECLINED',
            responded_at: new Date().toISOString(),
          },
          error: null,
        };
      }
      // Check remaining open offers -> none
      return { data: [], error: null };
    });

    supabaseStub.onTable('dispatch_requests', (ctx) => {
      if (ctx.op === 'update') return { data: { id: dispatchId }, error: null };
      return { data: null, error: null };
    });

    supabaseStub.onRpc('nudge_dispatch_due', () => ({ data: true, error: null }));

    const res = await declineDispatchOffer(offerId, l1Id, 'Too far right now');
    expect(res.status).toBe('DECLINED');
    expect(res.stage_exhausted_early).toBe(true);
  });
});
