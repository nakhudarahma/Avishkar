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

interface MemIdemRow {
  id: string;
  scope: string;
  key: string;
  status_code: number | null;
  response_body: unknown;
  expires_at: string;
}

describe('Citizen report validation, idempotency_keys replay/conflict, URGENT/IMMEDIATE handling, and evidence authorization', () => {
  const app = createApp();
  const validJpeg = Buffer.from([
    0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0xff, 0xd9,
  ]);

  let memIdem: MemIdemRow[] = [];
  let createdCaseCounter = 0;

  beforeEach(() => {
    supabaseStub.reset();
    memIdem = [];
    createdCaseCounter = 0;
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  function asUser(role: string, userId: string) {
    supabaseStub.setAuthUserResolver(async () => ({
      data: { user: { id: userId, email: `${userId}@example.com` } },
      error: null,
    }));
    supabaseStub.onTable('user_roles', (ctx) => {
      const roleFilter = ctx.filters.find((f) => f.kind === 'in' && f.col === 'role');
      const eqRole = ctx.filters.find((f) => f.kind === 'eq' && f.col === 'role');
      if (roleFilter || eqRole) {
        return { data: [], error: null };
      }
      return { data: [{ role }], error: null };
    });
  }

  function wireCaseAndIdempotencyTables() {
    supabaseStub.onTable('idempotency_keys', (ctx) => {
      const eqScope = ctx.filters.find((f) => f.kind === 'eq' && f.col === 'scope')?.val as
        | string
        | undefined;
      const eqKey = ctx.filters.find((f) => f.kind === 'eq' && f.col === 'key')?.val as
        | string
        | undefined;
      const eqId = ctx.filters.find((f) => f.kind === 'eq' && f.col === 'id')?.val as
        | string
        | undefined;
      const lteExp = ctx.filters.find((f) => f.kind === 'lte' && f.col === 'expires_at')?.val as
        | string
        | undefined;

      if (ctx.op === 'delete') {
        memIdem = memIdem.filter((r) => {
          if (eqId && r.id !== eqId) return true;
          if (eqScope && r.scope !== eqScope) return true;
          if (eqKey && r.key !== eqKey) return true;
          if (lteExp && new Date(r.expires_at).getTime() > new Date(lteExp).getTime()) return true;
          return false;
        });
        return { data: null, error: null };
      }

      if (ctx.op === 'insert') {
        const p = ctx.payload as Omit<MemIdemRow, 'id'>;
        const dup = memIdem.find((r) => r.scope === p.scope && r.key === p.key);
        if (dup) {
          return {
            data: null,
            error: { code: '23505', message: 'duplicate key value violates unique constraint' },
          };
        }
        const row: MemIdemRow = { id: `idem-${memIdem.length + 1}`, ...p };
        memIdem.push(row);
        return { data: row, error: null };
      }

      if (ctx.op === 'select') {
        const found = memIdem.find((r) => r.scope === eqScope && r.key === eqKey) ?? null;
        return { data: found, error: null };
      }

      if (ctx.op === 'update') {
        const target = memIdem.find((r) => r.id === eqId);
        if (target) {
          const patch = ctx.payload as Partial<MemIdemRow>;
          Object.assign(target, patch);
        }
        return { data: target ?? null, error: null };
      }

      return { data: null, error: null };
    });

    const casesStore = new Map<string, Record<string, unknown>>();
    supabaseStub.onTable('cases', (ctx) => {
      if (ctx.op === 'insert') {
        createdCaseCounter += 1;
        const p = ctx.payload as Record<string, unknown>;
        const id = `99999999-9999-4999-8999-00000000000${createdCaseCounter}`;
        const row = {
          id,
          case_code: `NR-IDEM-${createdCaseCounter}`,
          status: 'PENDING_ROUTING',
          created_at: new Date().toISOString(),
          report_categories: p.report_categories ?? ['OTHER'],
          reported_by: p.reported_by,
          emergency_level: p.emergency_level,
          latitude: p.latitude,
          longitude: p.longitude,
        };
        casesStore.set(id, row);
        return { data: row, error: null };
      }
      if (ctx.op === 'select') {
        const eqId = ctx.filters.find((f) => f.kind === 'eq' && f.col === 'id')?.val as string;
        const row = casesStore.get(eqId) ?? null;
        return { data: row, error: null };
      }
      if (ctx.op === 'update') {
        const eqId = ctx.filters.find((f) => f.kind === 'eq' && f.col === 'id')?.val as string;
        const row = casesStore.get(eqId);
        if (row) {
          Object.assign(row, ctx.payload as Record<string, unknown>);
          return { data: { id: eqId }, error: null };
        }
        return { data: null, error: null };
      }
      return { data: null, error: null };
    });

    supabaseStub.onTable('case_assistance', (ctx) => {
      if (ctx.op === 'select') return { data: [{ assistance_type: 'PCRN' }], error: null };
      return { data: [], error: null };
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

    let drSeq = 0;
    supabaseStub.onTable('dispatch_requests', (ctx) => {
      if (ctx.op === 'select') return { data: null, error: null };
      if (ctx.op === 'insert') {
        drSeq += 1;
        const p = ctx.payload as Record<string, unknown>;
        return {
          data: {
            id: `dddddddd-dddd-4ddd-8ddd-00000000000${drSeq}`,
            ...p,
            assigned_responder_id: null,
            assignment_id: null,
            escalation_id: null,
            created_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
            assigned_at: null,
            completed_at: null,
            cancelled_at: null,
          },
          error: null,
        };
      }
      return {
        data: {
          id: `dddddddd-dddd-4ddd-8ddd-00000000000${drSeq}`,
          status: 'SEARCHING',
          current_stage: 0,
          current_radius_m: 1000,
          escalation_status: 'ESCALATED_L2',
          escalation_id: 'esc-imm-1',
        },
        error: null,
      };
    });

    supabaseStub.onRpc('find_eligible_pcrn_l1_responders', () => ({ data: [], error: null }));
    supabaseStub.onTable('case_escalations', (ctx) => {
      if (ctx.op === 'select') return { data: null, error: null };
      return {
        data: { id: 'esc-imm-1', status: 'OPEN', dispatch_request_id: 'd-1' },
        error: null,
      };
    });
  }

  it('rejects out-of-range coordinates and malformed Idempotency-Key with 400', async () => {
    asUser('citizen', 'cit-1');
    wireCaseAndIdempotencyTables();

    const badCoordRes = await request(app)
      .post('/api/cases')
      .set('Authorization', 'Bearer jwt')
      .set('Idempotency-Key', 'rep-valid-key-1234')
      .send({
        child_description: 'Child near station requiring support',
        latitude: 95,
        longitude: 72.87,
        emergency_level: 'URGENT',
        assistance_types: ['PCRN'],
      });
    expect(badCoordRes.status).toBe(400);

    const badKeyRes = await request(app)
      .post('/api/cases')
      .set('Authorization', 'Bearer jwt')
      .set('Idempotency-Key', 'bad key with spaces')
      .send({
        child_description: 'Child near station requiring support',
        latitude: 19.076,
        longitude: 72.877,
        emergency_level: 'URGENT',
        assistance_types: ['PCRN'],
      });
    expect(badKeyRes.status).toBe(400);
    expect(badKeyRes.body.error).toMatch(/Idempotency-Key/i);
    expect(createdCaseCounter).toBe(0);
  });

  it('supports URGENT level, replays identical Idempotency-Key without creating a second case, rejects conflicts with 409, and creates a new case on a new key', async () => {
    asUser('citizen', 'cit-1');
    wireCaseAndIdempotencyTables();

    const bodyPayload = {
      child_description: 'Unaccompanied child reported near west entrance gate',
      latitude: 19.123456,
      longitude: 72.987654,
      location_label: 'Andheri West Gate',
      emergency_level: 'URGENT',
      assistance_types: ['PCRN', 'NGO'],
    };

    const first = await request(app)
      .post('/api/cases')
      .set('Authorization', 'Bearer jwt')
      .set('Idempotency-Key', 'rep-urgent-key-0001')
      .send(bodyPayload);
    expect(first.status).toBe(201);
    expect(first.headers['idempotency-replayed']).toBeUndefined();
    expect(first.body.case_code).toBe('NR-IDEM-1');
    expect(createdCaseCounter).toBe(1);

    // Genuine retry with same key & same payload -> exact replay, zero new case created
    const replay = await request(app)
      .post('/api/cases')
      .set('Authorization', 'Bearer jwt')
      .set('Idempotency-Key', 'rep-urgent-key-0001')
      .send(bodyPayload);
    expect(replay.status).toBe(201);
    expect(replay.headers['idempotency-replayed']).toBe('true');
    expect(replay.body.id).toBe(first.body.id);
    expect(replay.body.case_code).toBe(first.body.case_code);
    expect(createdCaseCounter).toBe(1);

    // Reusing key with DIFFERENT payload -> 409 conflict
    const conflict = await request(app)
      .post('/api/cases')
      .set('Authorization', 'Bearer jwt')
      .set('Idempotency-Key', 'rep-urgent-key-0001')
      .send({ ...bodyPayload, child_description: 'Modified completely different observation!' });
    expect(conflict.status).toBe(409);
    expect(createdCaseCounter).toBe(1);

    // A genuinely new key creates a second distinct report
    const second = await request(app)
      .post('/api/cases')
      .set('Authorization', 'Bearer jwt')
      .set('Idempotency-Key', 'rep-urgent-key-0002')
      .send(bodyPayload);
    expect(second.status).toBe(201);
    expect(second.body.id).not.toBe(first.body.id);
    expect(createdCaseCounter).toBe(2);

    // Different user reusing key string does not collide due to user-scoped idempotency
    asUser('citizen', 'cit-2');
    const otherUser = await request(app)
      .post('/api/cases')
      .set('Authorization', 'Bearer jwt')
      .set('Idempotency-Key', 'rep-urgent-key-0001')
      .send(bodyPayload);
    expect(otherUser.status).toBe(201);
    expect(createdCaseCounter).toBe(3);

    // Expired key entry is reclaimed safely for cit-1
    memIdem[0]!.expires_at = new Date(Date.now() - 10_000).toISOString();
    asUser('citizen', 'cit-1');
    const afterExpiry = await request(app)
      .post('/api/cases')
      .set('Authorization', 'Bearer jwt')
      .set('Idempotency-Key', 'rep-urgent-key-0001')
      .send(bodyPayload);
    expect(afterExpiry.status).toBe(201);
    expect(createdCaseCounter).toBe(4);
  });

  it('replays POST /cases/:id/evidence idempotently without duplicate upload and returns expiry metadata without storage_path on GET', async () => {
    asUser('citizen', 'cit-ev-1');
    wireCaseAndIdempotencyTables();

    const caseUuid = '88888888-8888-4888-8888-888888888888';
    supabaseStub.onTable('cases', () => ({
      data: { id: caseUuid, status: 'ROUTING', reported_by: 'cit-ev-1' },
      error: null,
    }));

    let evidenceInserts = 0;
    supabaseStub.onTable('case_evidence', (ctx) => {
      if (ctx.op === 'insert') {
        evidenceInserts += 1;
        return {
          data: { id: `ev-row-${evidenceInserts}`, created_at: new Date().toISOString() },
          error: null,
        };
      }
      return {
        data: [
          {
            id: 'ev-row-1',
            case_id: caseUuid,
            storage_path: `cit-ev-1/${caseUuid}/secret-object-path`,
            original_name: 'photo.jpg',
            mime_type: 'image/jpeg',
            size_bytes: validJpeg.length,
            created_at: new Date().toISOString(),
          },
        ],
        error: null,
      };
    });

    const firstUp = await request(app)
      .post(`/api/cases/${caseUuid}/evidence`)
      .set('Authorization', 'Bearer jwt')
      .set('Idempotency-Key', 'rep-ev-key-0001')
      .attach('file', validJpeg, { filename: 'photo.jpg', contentType: 'image/jpeg' });
    expect(firstUp.status).toBe(201);
    expect(evidenceInserts).toBe(1);

    const retryUp = await request(app)
      .post(`/api/cases/${caseUuid}/evidence`)
      .set('Authorization', 'Bearer jwt')
      .set('Idempotency-Key', 'rep-ev-key-0001')
      .attach('file', validJpeg, { filename: 'photo.jpg', contentType: 'image/jpeg' });
    expect(retryUp.status).toBe(201);
    expect(retryUp.headers['idempotency-replayed']).toBe('true');
    expect(retryUp.body.id).toBe(firstUp.body.id);
    expect(evidenceInserts).toBe(1);
    expect(supabaseStub.calls.uploads).toHaveLength(1);

    const getEv = await request(app)
      .get(`/api/cases/${caseUuid}/evidence`)
      .set('Authorization', 'Bearer jwt');
    expect(getEv.status).toBe(200);
    expect(getEv.body).toHaveLength(1);
    expect(getEv.body[0]).toMatchObject({
      id: 'ev-row-1',
      original_name: 'photo.jpg',
      mime_type: 'image/jpeg',
      unavailable: false,
    });
    expect(getEv.body[0].expires_in_seconds).toBeGreaterThan(0);
    expect(typeof getEv.body[0].expires_at).toBe('string');
    expect(getEv.body[0]).not.toHaveProperty('storage_path');
  });
});
