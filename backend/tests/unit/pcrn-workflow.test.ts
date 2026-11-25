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
import { canTransition } from '../../src/services/case-workflow.service.js';

describe('PCRN verification workflow and L1 -> L2 NEEDS_SUPPORT escalation', () => {
  const app = createApp();
  const caseId = '11111111-1111-4111-8111-111111111111';

  beforeEach(() => {
    supabaseStub.reset();
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  function asRole(role: string, userId = 'user-1') {
    supabaseStub.setAuthUserResolver(async () => ({
      data: { user: { id: userId, email: `${role}@example.com` } },
      error: null,
    }));
    supabaseStub.onTable('user_roles', (ctx) => {
      const roleFilter = ctx.filters.find((f) => f.kind === 'eq' && f.col === 'role');
      if (roleFilter?.val === 'pcrn_l2') {
        return { data: [{ user_id: 'l2-coord-1' }, { user_id: 'l2-coord-2' }], error: null };
      }
      return { data: [{ role }], error: null };
    });
  }

  it('enforces valid case state machine transitions', () => {
    expect(canTransition('ACCEPTED', 'VERIFIED')).toBe(true);
    expect(canTransition('VERIFICATION', 'NEEDS_SUPPORT')).toBe(true);
    expect(canTransition('SUBMITTED', 'VERIFIED')).toBe(false);
    expect(canTransition('CLOSED', 'VERIFIED')).toBe(false);
    expect(canTransition('NOT_VERIFIED', 'ORG_PENDING')).toBe(false);
  });

  it('prevents non-L1 roles (citizen/ngo) from submitting verification outcomes', async () => {
    asRole('ngo', 'ngo-1');
    const res = await request(app)
      .post(`/api/cases/${caseId}/verification`)
      .set('Authorization', 'Bearer jwt')
      .send({ status: 'VERIFIED', notes: 'Attempting bypass from NGO account' });

    expect(res.status).toBe(403);
  });

  it('creates an OPEN case_escalations row and notifies L2 when L1 marks NEEDS_SUPPORT', async () => {
    asRole('pcrn_l1', 'l1-1');

    supabaseStub.onTable('case_assignments', () => ({
      data: { id: 'assign-1', status: 'ACCEPTED', assistance_type: 'PCRN' },
      error: null,
    }));
    supabaseStub.queueTable('cases', () => ({
      data: { id: caseId, status: 'ACCEPTED', reported_by: 'citizen-1' },
      error: null,
    }));
    supabaseStub.queueTable('cases', () => ({
      data: { id: caseId },
      error: null,
    }));
    supabaseStub.onTable('case_verifications', () => ({
      data: { id: 'ver-1', status: 'NEEDS_SUPPORT', created_at: new Date().toISOString() },
      error: null,
    }));
    supabaseStub.onTable('case_escalations', (ctx) => {
      if (ctx.op === 'select') return { data: null, error: null };
      return { data: { id: 'esc-1', status: 'OPEN' }, error: null };
    });

    const res = await request(app)
      .post(`/api/cases/${caseId}/verification`)
      .set('Authorization', 'Bearer jwt')
      .send({
        status: 'NEEDS_SUPPORT',
        notes: 'Unable to reach guardian alone; requesting Level 2 coordinator guidance.',
      });

    expect(res.status).toBe(201);
    expect(res.body.status).toBe('NEEDS_SUPPORT');

    const escInsert = supabaseStub.calls.from.find(
      (c) => c.table === 'case_escalations' && c.op === 'insert',
    );
    expect(escInsert).toBeDefined();
    expect(escInsert!.payload).toMatchObject({
      case_id: caseId,
      requested_by: 'l1-1',
      status: 'OPEN',
    });

    const l2Notifications = supabaseStub.calls.from.filter(
      (c) => c.table === 'notifications' && c.op === 'insert',
    );
    expect(l2Notifications.length).toBeGreaterThan(0);
  });

  it('triggers route_org_assistance strictly after VERIFIED is recorded', async () => {
    asRole('pcrn_l1', 'l1-1');

    supabaseStub.onTable('case_assignments', () => ({
      data: { id: 'assign-1', status: 'ACCEPTED', assistance_type: 'PCRN' },
      error: null,
    }));
    supabaseStub.queueTable('cases', () => ({
      data: { id: caseId, status: 'VERIFICATION', reported_by: 'citizen-1' },
      error: null,
    }));
    supabaseStub.queueTable('cases', () => ({
      data: { id: caseId },
      error: null,
    }));
    supabaseStub.queueTable('case_verifications', () => ({
      data: { id: 'ver-2', status: 'VERIFIED', created_at: new Date().toISOString() },
      error: null,
    }));
    supabaseStub.queueTable('case_verifications', () => ({
      data: { status: 'VERIFIED' },
      error: null,
    }));
    supabaseStub.onTable('case_assistance', () => ({
      data: [{ assistance_type: 'NGO' }],
      error: null,
    }));
    supabaseStub.onRpc('route_org_assistance', () => ({ data: 1, error: null }));

    const res = await request(app)
      .post(`/api/cases/${caseId}/verification`)
      .set('Authorization', 'Bearer jwt')
      .send({
        status: 'VERIFIED',
        notes: 'Spoke with bystander and confirmed minor needs shelter assistance.',
      });

    expect(res.status).toBe(201);
    expect(supabaseStub.calls.rpcs).toEqual([
      { fn: 'route_org_assistance', args: { p_case_id: caseId } },
    ]);
  });

  it('performs compensating rollback if cases status update hits a race conflict', async () => {
    asRole('pcrn_l1', 'l1-1');

    supabaseStub.onTable('case_assignments', () => ({
      data: { id: 'assign-1', status: 'ACCEPTED', assistance_type: 'PCRN' },
      error: null,
    }));
    supabaseStub.queueTable('cases', () => ({
      data: { id: caseId, status: 'ACCEPTED', reported_by: 'citizen-1' },
      error: null,
    }));
    // Optimistic guarded update returns null (someone else changed the case first)
    supabaseStub.queueTable('cases', () => ({
      data: null,
      error: null,
    }));
    supabaseStub.onTable('case_verifications', (ctx) => {
      if (ctx.op === 'insert') {
        return {
          data: { id: 'ver-rollback-1', status: 'VERIFIED', created_at: new Date().toISOString() },
          error: null,
        };
      }
      return { data: null, error: null };
    });

    const res = await request(app)
      .post(`/api/cases/${caseId}/verification`)
      .set('Authorization', 'Bearer jwt')
      .send({ status: 'VERIFIED', notes: 'Detailed verification observation notes.' });

    expect(res.status).toBe(409);
    const deleteCall = supabaseStub.calls.from.find(
      (c) => c.table === 'case_verifications' && c.op === 'delete',
    );
    expect(deleteCall).toBeDefined();
    expect(supabaseStub.calls.rpcs).toHaveLength(0);
  });

  it('surfaces 502 error instead of silent success when post-verification routing RPC fails', async () => {
    asRole('pcrn_l1', 'l1-1');

    supabaseStub.onTable('case_assignments', () => ({
      data: { id: 'assign-1', status: 'ACCEPTED', assistance_type: 'PCRN' },
      error: null,
    }));
    supabaseStub.queueTable('cases', () => ({
      data: { id: caseId, status: 'ACCEPTED', reported_by: 'citizen-1' },
      error: null,
    }));
    supabaseStub.queueTable('cases', () => ({
      data: { id: caseId },
      error: null,
    }));
    supabaseStub.queueTable('case_verifications', () => ({
      data: { id: 'ver-3', status: 'VERIFIED', created_at: new Date().toISOString() },
      error: null,
    }));
    supabaseStub.queueTable('case_verifications', () => ({
      data: { status: 'VERIFIED' },
      error: null,
    }));
    supabaseStub.onTable('case_assistance', () => ({
      data: [{ assistance_type: 'HOSPITAL' }],
      error: null,
    }));
    supabaseStub.onRpc('route_org_assistance', () => ({
      data: null,
      error: { message: 'rpc failed' },
    }));

    const res = await request(app)
      .post(`/api/cases/${caseId}/verification`)
      .set('Authorization', 'Bearer jwt')
      .send({ status: 'VERIFIED', notes: 'Confirmed child requires hospital intake.' });

    expect(res.status).toBe(502);
    expect(res.body.error).toContain('organization routing failed');
  });

  it('excludes actor from L2 self-notification, includes case metadata, notifies citizen, and marks L1 CASE_ASSIGNMENT read on escalation', async () => {
    supabaseStub.setAuthUserResolver(async () => ({
      data: { user: { id: 'l1-dual-1', email: 'l1@example.com' } },
      error: null,
    }));
    supabaseStub.onTable('user_roles', (ctx) => {
      const roleFilter = ctx.filters.find((f) => f.kind === 'eq' && f.col === 'role');
      if (roleFilter?.val === 'pcrn_l2') {
        return {
          data: [{ user_id: 'l1-dual-1' }, { user_id: 'l2-coord-2' }],
          error: null,
        };
      }
      return { data: [{ role: 'pcrn_l1' }, { role: 'pcrn_l2' }], error: null };
    });
    supabaseStub.onTable('case_assignments', () => ({
      data: { id: 'assign-1', status: 'ACCEPTED' },
      error: null,
    }));
    supabaseStub.queueTable('cases', () => ({
      data: {
        id: caseId,
        status: 'ACCEPTED',
        case_code: 'NR-ESCALATE-01',
        location_label: 'Titwala',
        reported_by: 'citizen-1',
      },
      error: null,
    }));
    supabaseStub.queueTable('cases', () => ({
      data: { id: caseId },
      error: null,
    }));
    supabaseStub.onTable('case_escalations', (ctx) => {
      if (ctx.op === 'select') return { data: null, error: null };
      return {
        data: { id: 'esc-10', status: 'OPEN', created_at: new Date().toISOString() },
        error: null,
      };
    });

    const res = await request(app)
      .post(`/api/cases/${caseId}/escalations`)
      .set('Authorization', 'Bearer jwt')
      .send({ reason: 'Level 1 responder requested Level 2 coordinator support at scene.' });

    expect(res.status).toBe(201);

    const notifInserts = supabaseStub.calls.from.filter(
      (c) => c.table === 'notifications' && c.op === 'insert',
    );
    const allInsertedNotifs = notifInserts.flatMap((c) =>
      Array.isArray(c.payload) ? c.payload : [c.payload],
    ) as Array<{ user_id: string; type: string; title: string; body: string }>;

    const l2Notifs = allInsertedNotifs.filter((n) => n.type === 'ESCALATION');
    expect(l2Notifs.map((n) => n.user_id)).toEqual(['l2-coord-2']);
    expect(l2Notifs[0]!.title).toContain('NR-ESCALATE-01');
    expect(l2Notifs[0]!.body).toContain('NR-ESCALATE-01 (Titwala)');

    const citizenNotifs = allInsertedNotifs.filter((n) => n.user_id === 'citizen-1');
    expect(citizenNotifs).toHaveLength(1);
    expect(citizenNotifs[0]!.type).toBe('CASE_STATUS_UPDATED');
    expect(citizenNotifs[0]!.body).toContain('NR-ESCALATE-01');

    const notifUpdate = supabaseStub.calls.from.find(
      (c) =>
        c.table === 'notifications' &&
        c.op === 'update' &&
        c.filters.some((f) => f.col === 'user_id' && f.val === 'l1-dual-1') &&
        c.filters.some((f) => f.col === 'type' && f.val === 'CASE_ASSIGNMENT'),
    );
    expect(notifUpdate).toBeDefined();
  });

  it('orders GET /api/escalations/queue by created_at descending (newest first)', async () => {
    asRole('pcrn_l2', 'l2-coord-1');
    supabaseStub.onTable('case_escalations', () => ({ data: [], error: null }));
    supabaseStub.onTable('audit_logs', () => ({ data: [], error: null }));

    const res = await request(app)
      .get('/api/escalations/queue')
      .set('Authorization', 'Bearer jwt');

    expect(res.status).toBe(200);
    const escSelect = supabaseStub.calls.from.find(
      (c) => c.table === 'case_escalations' && c.op === 'select',
    );
    expect(escSelect?.orderArgs).toContainEqual({
      col: 'created_at',
      opts: { ascending: false },
    });
  });

  it('notifies requesting L1 and marks L2 unread escalation notifications read on claim', async () => {
    asRole('pcrn_l2', 'l2-coord-2');
    supabaseStub.onTable('case_escalations', () => ({
      data: {
        id: 'esc-claim-1',
        case_id: caseId,
        requested_by: 'l1-responder-1',
        status: 'IN_PROGRESS',
        handled_by: 'l2-coord-2',
      },
      error: null,
    }));
    supabaseStub.onTable('cases', () => ({
      data: { case_code: 'NR-CLAIM-01', status: 'NEEDS_SUPPORT', latitude: 19.3, longitude: 73.2 },
      error: null,
    }));
    supabaseStub.onTable('case_assignments', () => ({
      data: { id: 'assign-l2-1', status: 'OFFERED' },
      error: null,
    }));

    const res = await request(app)
      .post('/api/escalations/esc-claim-1/claim')
      .set('Authorization', 'Bearer jwt')
      .send({});

    expect(res.status).toBe(200);

    const notifUpdate = supabaseStub.calls.from.find(
      (c) =>
        c.table === 'notifications' &&
        c.op === 'update' &&
        c.filters.some((f) => f.col === 'user_id' && f.val === 'l2-coord-2') &&
        c.filters.some((f) => f.col === 'case_id' && f.val === caseId),
    );
    expect(notifUpdate).toBeDefined();

    const notifInsert = supabaseStub.calls.from.find(
      (c) => c.table === 'notifications' && c.op === 'insert',
    );
    const inserted = Array.isArray(notifInsert?.payload)
      ? notifInsert?.payload
      : notifInsert?.payload
        ? [notifInsert.payload]
        : [];
    expect(inserted).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          user_id: 'l1-responder-1',
          case_id: caseId,
          type: 'ESCALATION',
          title: 'Level 2 accepted escalation (NR-CLAIM-01)',
        }),
      ]),
    );
  });
});
