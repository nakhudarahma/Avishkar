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
import {
  rerouteAfterDecline,
  routeOrganizationsAfterVerification,
} from '../../src/services/routing.service.js';

describe('Organization routing gate, exhaustion alerts, and NGO professional assignment guard', () => {
  const app = createApp();
  const caseId = '22222222-2222-4222-8222-222222222222';
  const orgId = '33333333-3333-4333-8333-333333333333';
  const profId = '44444444-4444-4444-8444-444444444444';

  beforeEach(() => {
    supabaseStub.reset();
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  it('refuses organization routing RPC if case has not passed current human verification', async () => {
    supabaseStub.onTable('case_verifications', () => ({
      data: { status: 'NEEDS_SUPPORT' },
      error: null,
    }));

    const out = await routeOrganizationsAfterVerification(caseId, 'l1-1', ['NGO']);
    expect(out.offeredCount).toBe(0);
    expect(out.error).toBeInstanceOf(Error);
    expect(supabaseStub.calls.rpcs).toHaveLength(0);
  });

  it('alerts admins and PCRN L2 when route_org_assistance returns 0 eligible organizations', async () => {
    supabaseStub.onTable('case_verifications', () => ({
      data: { status: 'VERIFIED' },
      error: null,
    }));
    supabaseStub.onTable('user_roles', () => ({
      data: [{ user_id: 'admin-1' }, { user_id: 'l2-1' }],
      error: null,
    }));
    supabaseStub.onRpc('route_org_assistance', () => ({ data: 0, error: null }));

    const out = await routeOrganizationsAfterVerification(caseId, 'l1-1', ['NGO', 'POLICE']);
    expect(out).toEqual({ offeredCount: 0, error: null });

    const auditInsert = supabaseStub.calls.from.find(
      (c) => c.table === 'audit_logs' && c.op === 'insert',
    );
    expect(auditInsert?.payload).toMatchObject({ action: 'ORG_ROUTING_EXHAUSTED' });
  });

  it('preserves ORG_PENDING status in history and audits exhaustion during org reroute after decline', async () => {
    supabaseStub.onTable('case_verifications', () => ({
      data: { status: 'VERIFIED' },
      error: null,
    }));
    supabaseStub.onTable('user_roles', () => ({
      data: [{ user_id: 'admin-1' }],
      error: null,
    }));
    supabaseStub.onRpc('reroute_assistance', () => ({ data: null, error: null }));

    const result = await rerouteAfterDecline(caseId, 'NGO', 'ngo-1', 'ORG_PENDING');
    expect(result).toEqual({ nextResponderId: null, error: null });

    const historyInsert = supabaseStub.calls.from.find(
      (c) => c.table === 'case_status_history' && c.op === 'insert',
    );
    expect(historyInsert?.payload).toMatchObject({
      case_id: caseId,
      status: 'ORG_PENDING',
    });

    const exhaustedAudit = supabaseStub.calls.from.find(
      (c) =>
        c.table === 'audit_logs' &&
        c.op === 'insert' &&
        (c.payload as { action?: string }).action === 'ROUTING_EXHAUSTED',
    );
    expect(exhaustedAudit).toBeDefined();
  });

  it('blocks NGO member from assigning a professional to a case they have not accepted', async () => {
    supabaseStub.setAuthUserResolver(async () => ({
      data: { user: { id: 'ngo-1', email: 'ngo@example.com' } },
      error: null,
    }));
    supabaseStub.onTable('user_roles', () => ({ data: [{ role: 'ngo' }], error: null }));
    supabaseStub.onTable('organization_members', () => ({ data: { user_id: 'ngo-1' }, error: null }));
    supabaseStub.onTable('organizations', () => ({
      data: { organization_type: 'NGO', approval_status: 'APPROVED' },
      error: null,
    }));
    supabaseStub.onTable('case_assignments', () => ({ data: null, error: null }));

    const res = await request(app)
      .post(`/api/cases/${caseId}/assign-professional`)
      .set('Authorization', 'Bearer jwt')
      .send({ organization_id: orgId, professional_user_id: profId });

    expect(res.status).toBe(403);
    expect(res.body.error).toContain('accepted assignment');
  });

  it('allows NGO holding ACCEPTED case assignment to assign an approved professional', async () => {
    supabaseStub.setAuthUserResolver(async () => ({
      data: { user: { id: 'ngo-1', email: 'ngo@example.com' } },
      error: null,
    }));
    supabaseStub.onTable('user_roles', (ctx) => {
      const uid = ctx.filters.find((f) => f.kind === 'eq' && f.col === 'user_id')?.val;
      if (uid === profId) {
        return {
          data: ctx.singleMode
            ? { user_id: profId, role: 'pcrn_l3', is_active: true, approval_status: 'APPROVED' }
            : [{ role: 'pcrn_l3', is_active: true, approval_status: 'APPROVED' }],
          error: null,
        };
      }
      return { data: [{ role: 'ngo' }], error: null };
    });
    supabaseStub.onTable('organization_members', (ctx) => {
      const uid = ctx.filters.find((f) => f.kind === 'eq' && f.col === 'user_id')?.val;
      if (uid === profId) {
        return {
          data: {
            user_id: profId,
            member_role: 'pcrn_l3',
            member_title: 'Child-Welfare Professional',
            approved: true,
            authorization_status: 'APPROVED',
            is_active: true,
          },
          error: null,
        };
      }
      return {
        data: {
          user_id: uid,
          member_role: 'ngo_admin',
          approved: true,
          authorization_status: 'APPROVED',
          is_active: true,
        },
        error: null,
      };
    });
    supabaseStub.onTable('organizations', () => ({
      data: { organization_type: 'NGO', approval_status: 'APPROVED' },
      error: null,
    }));
    supabaseStub.onTable('case_assignments', () => ({ data: { id: 'assign-ngo' }, error: null }));
    supabaseStub.onTable('case_assistance', () => ({ data: { case_id: caseId }, error: null }));
    supabaseStub.onTable('cases', () => ({ data: { status: 'ORG_PENDING' }, error: null }));
    supabaseStub.onTable('case_verifications', () => ({
      data: { status: 'VERIFIED' },
      error: null,
    }));
    supabaseStub.onTable('ngo_professional_assignments', (ctx) => {
      if (ctx.op === 'select') return { data: null, error: null };
      return {
        data: {
          id: 'npa-1',
          case_id: caseId,
          organization_id: orgId,
          professional_user_id: profId,
          status: 'ASSIGNED',
        },
        error: null,
      };
    });

    const res = await request(app)
      .post(`/api/cases/${caseId}/assign-professional`)
      .set('Authorization', 'Bearer jwt')
      .send({ organization_id: orgId, professional_user_id: profId, notes: 'Lead caseworker' });

    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ id: 'npa-1', professional_user_id: profId });
  });
});
