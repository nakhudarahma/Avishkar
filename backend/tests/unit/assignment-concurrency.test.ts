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

describe('Assignment eligibility, race prevention, and competing-offer expiry', () => {
  const app = createApp();
  const caseId = '55555555-5555-4555-8555-555555555555';
  const assignmentA = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const assignmentB = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

  beforeEach(() => {
    supabaseStub.reset();
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  function setupTokenAuth(tokenMap: Record<string, { id: string; role: string }>) {
    supabaseStub.setAuthUserResolver(async (token) => {
      const u = tokenMap[token];
      if (!u) return { data: { user: null }, error: { message: 'bad token' } };
      return { data: { user: { id: u.id, email: `${u.id}@example.com` } }, error: null };
    });
    supabaseStub.onTable('user_roles', (ctx) => {
      const uid = String(ctx.filters.find((f) => f.kind === 'eq' && f.col === 'user_id')?.val);
      const found = Object.values(tokenMap).find((u) => u.id === uid);
      return { data: found ? [{ role: found.role }] : [], error: null };
    });
  }

  it('rejects acceptance when responder profile is inactive or unapproved', async () => {
    setupTokenAuth({ t1: { id: 'l1-inactive', role: 'pcrn_l1' } });
    supabaseStub.onTable('case_assignments', () => ({
      data: {
        id: assignmentA,
        case_id: caseId,
        responder_id: 'l1-inactive',
        assistance_type: 'PCRN',
        status: 'OFFERED',
      },
      error: null,
    }));
    supabaseStub.onTable('responder_profiles', () => ({
      data: { approved: true, active: false },
      error: null,
    }));

    const res = await request(app)
      .post(`/api/cases/${caseId}/assignments/respond`)
      .set('Authorization', 'Bearer t1')
      .send({ assignment_id: assignmentA, decision: 'ACCEPTED' });

    expect(res.status).toBe(403);
    expect(res.body.error).toContain('Active approved responder profile');
  });

  it('rejects organization acceptance on unverified case with 409', async () => {
    setupTokenAuth({ tngo: { id: 'ngo-1', role: 'ngo' } });
    supabaseStub.onTable('responder_profiles', () => ({
      data: { approved: true, active: true },
      error: null,
    }));
    supabaseStub.queueTable('case_assignments', () => ({
      data: {
        id: assignmentA,
        case_id: caseId,
        responder_id: 'ngo-1',
        assistance_type: 'NGO',
        status: 'OFFERED',
      },
      error: null,
    }));
    supabaseStub.queueTable('case_assignments', () => ({ data: null, error: null }));
    supabaseStub.onTable('case_verifications', () => ({
      data: { status: 'NEEDS_SUPPORT' },
      error: null,
    }));

    const res = await request(app)
      .post(`/api/cases/${caseId}/assignments/respond`)
      .set('Authorization', 'Bearer tngo')
      .send({ assignment_id: assignmentA, decision: 'ACCEPTED' });

    expect(res.status).toBe(409);
    expect(res.body.error).toContain('human-verified');
  });

  it('allows only one winner in simultaneous ACCEPTED race and expires competing offers', async () => {
    setupTokenAuth({
      tokA: { id: 'l1-a', role: 'pcrn_l1' },
      tokB: { id: 'l1-b', role: 'pcrn_l1' },
    });

    const assignments = new Map([
      [
        assignmentA,
        {
          id: assignmentA,
          case_id: caseId,
          responder_id: 'l1-a',
          assistance_type: 'PCRN',
          status: 'OFFERED',
        },
      ],
      [
        assignmentB,
        {
          id: assignmentB,
          case_id: caseId,
          responder_id: 'l1-b',
          assistance_type: 'PCRN',
          status: 'OFFERED',
        },
      ],
    ]);
    let caseStatus = 'ROUTING';

    supabaseStub.onTable('responder_profiles', () => ({
      data: { approved: true, active: true },
      error: null,
    }));

    supabaseStub.onTable('case_assignments', (ctx) => {
      if (ctx.op === 'select') {
        const eqId = ctx.filters.find((f) => f.kind === 'eq' && f.col === 'id')?.val as string | undefined;
        const eqStatus = ctx.filters.find((f) => f.kind === 'eq' && f.col === 'status')?.val as string | undefined;
        const neqId = ctx.filters.find((f) => f.kind === 'neq' && f.col === 'id')?.val as string | undefined;
        if (eqId) {
          return { data: assignments.get(eqId) ?? null, error: null };
        }
        if (eqStatus === 'ACCEPTED') {
          const accepted = [...assignments.values()].find(
            (a) => a.status === 'ACCEPTED' && a.id !== neqId,
          );
          return { data: accepted ? { id: accepted.id } : null, error: null };
        }
      }
      if (ctx.op === 'update') {
        const eqId = ctx.filters.find((f) => f.kind === 'eq' && f.col === 'id')?.val as string | undefined;
        const eqStatus = ctx.filters.find((f) => f.kind === 'eq' && f.col === 'status')?.val as string | undefined;
        const neqId = ctx.filters.find((f) => f.kind === 'neq' && f.col === 'id')?.val as string | undefined;
        if (eqId && assignments.has(eqId)) {
          const row = assignments.get(eqId)!;
          if (eqStatus && row.status !== eqStatus) {
            return { data: null, error: null };
          }
          const patch = ctx.payload as { status: string };
          row.status = patch.status;
          return {
            data: { case_id: row.case_id, assistance_type: row.assistance_type },
            error: null,
          };
        }
        if (neqId) {
          for (const row of assignments.values()) {
            if (row.id !== neqId && row.status === 'OFFERED') {
              row.status = 'EXPIRED';
            }
          }
          return { data: [], error: null };
        }
      }
      return { data: null, error: null };
    });

    supabaseStub.onTable('cases', (ctx) => {
      if (ctx.op === 'update') {
        const allowed = ctx.filters.find((f) => f.kind === 'in' && f.col === 'status')?.val as string[];
        if (allowed.includes(caseStatus)) {
          caseStatus = (ctx.payload as { status: string }).status;
          return { data: { id: caseId, reported_by: 'citizen-1' }, error: null };
        }
        return { data: null, error: null };
      }
      return { data: null, error: null };
    });

    const [resA, resB] = await Promise.all([
      request(app)
        .post(`/api/cases/${caseId}/assignments/respond`)
        .set('Authorization', 'Bearer tokA')
        .send({ assignment_id: assignmentA, decision: 'ACCEPTED' }),
      request(app)
        .post(`/api/cases/${caseId}/assignments/respond`)
        .set('Authorization', 'Bearer tokB')
        .send({ assignment_id: assignmentB, decision: 'ACCEPTED' }),
    ]);

    const statuses = [resA.status, resB.status].sort((x, y) => x - y);
    expect(statuses).toEqual([200, 409]);

    const acceptedRows = [...assignments.values()].filter((a) => a.status === 'ACCEPTED');
    const expiredRows = [...assignments.values()].filter((a) => a.status === 'EXPIRED');
    expect(acceptedRows).toHaveLength(1);
    expect(expiredRows).toHaveLength(1);
  });
});
