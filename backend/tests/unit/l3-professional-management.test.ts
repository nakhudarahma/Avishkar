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
  evaluateInvitationState,
  generateInvitationToken,
  hashInvitationToken,
  isAuthorizedActiveMember,
  maskEmail,
  timingSafeTokenHashEquals,
  validateAuthorizationTransition,
} from '../../src/services/professional-management.service.js';

describe('L3 Professional Management: token security, NGO isolation, invitation lifecycle & strict case scope', () => {
  const app = createApp();
  const orgAId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const orgBId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  const caseId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
  const invId = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
  const l3UserId = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
  const otherL3UserId = 'ffffffff-ffff-4fff-8fff-ffffffffffff';

  beforeEach(() => {
    supabaseStub.reset();
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  function asActor(roles: string[], userId: string, email: string) {
    supabaseStub.setAuthUserResolver(async () => ({
      data: { user: { id: userId, email } },
      error: null,
    }));
    supabaseStub.onTable('user_roles', () => ({
      data: roles.map((role) => ({ role, user_id: userId, is_active: true, approval_status: 'APPROVED' })),
      error: null,
    }));
  }

  it('generates opaque tokens with one-way SHA-256 hashes, masks email, and enforces expiry/reuse state rules', () => {
    const { rawToken, tokenHash } = generateInvitationToken();
    expect(rawToken.length).toBeGreaterThanOrEqual(32);
    expect(tokenHash).toMatch(/^[a-f0-9]{64}$/);
    expect(tokenHash).not.toBe(rawToken);
    expect(timingSafeTokenHashEquals(hashInvitationToken(rawToken), tokenHash)).toBe(true);
    expect(timingSafeTokenHashEquals(hashInvitationToken('wrong-token-value-1234'), tokenHash)).toBe(false);

    expect(maskEmail('dr.aparna@ngo.org')).toBe('dr***@ngo.org');
    expect(maskEmail('a@ngo.org')).toBe('a***@ngo.org');

    const future = new Date(Date.now() + 60_000).toISOString();
    const past = new Date(Date.now() - 60_000).toISOString();
    expect(evaluateInvitationState({ status: 'PENDING', expires_at: future })).toBe('VALID');
    expect(evaluateInvitationState({ status: 'PENDING', expires_at: past })).toBe('EXPIRED');
    expect(evaluateInvitationState({ status: 'REVOKED', expires_at: future })).toBe('REVOKED');
    expect(evaluateInvitationState({ status: 'ACCEPTED', expires_at: future })).toBe('ACCEPTED');
    expect(evaluateInvitationState({ status: 'DECLINED', expires_at: future })).toBe('DECLINED');

    expect(validateAuthorizationTransition('PENDING_AUTHORIZATION', 'AUTHORIZE').ok).toBe(true);
    expect(validateAuthorizationTransition('PENDING_AUTHORIZATION', 'SET_ACTIVE').ok).toBe(false);
    expect(validateAuthorizationTransition('APPROVED', 'REVOKE').ok).toBe(true);
    expect(validateAuthorizationTransition('APPROVED', 'REJECT').ok).toBe(false);
    expect(validateAuthorizationTransition('REVOKED', 'REVOKE').ok).toBe(false);

    expect(isAuthorizedActiveMember({ approved: true, authorization_status: 'APPROVED', is_active: true })).toBe(true);
    expect(isAuthorizedActiveMember({ approved: true, authorization_status: 'REVOKED', is_active: false })).toBe(false);
    expect(isAuthorizedActiveMember({ approved: false, authorization_status: 'PENDING_AUTHORIZATION', is_active: false })).toBe(false);
  });

  it('blocks unauthorized users and cross-NGO officers from registering or authorizing L3 professionals', async () => {
    // Citizen attempt
    asActor(['citizen'], 'citizen-1', 'citizen@example.com');
    const rCitizen = await request(app)
      .post(`/api/organizations/${orgAId}/professionals`)
      .set('Authorization', 'Bearer jwt')
      .send({ full_name: 'Self', email: 'citizen@example.com' });
    expect(rCitizen.status).toBe(403);

    // L3 self-authorization attempt
    supabaseStub.reset();
    asActor(['pcrn_l3'], l3UserId, 'l3@example.com');
    const rSelfAuth = await request(app)
      .patch(`/api/organizations/${orgAId}/professionals/${l3UserId}`)
      .set('Authorization', 'Bearer jwt')
      .send({ decision: 'AUTHORIZE' });
    expect(rSelfAuth.status).toBe(403);

    // NGO A officer trying to manage NGO B
    supabaseStub.reset();
    asActor(['ngo'], 'ngo-a-officer', 'ngoa@example.com');
    supabaseStub.onTable('organizations', () => ({
      data: { id: orgBId, name: 'NGO B', organization_type: 'NGO', approval_status: 'APPROVED', is_active: true },
      error: null,
    }));
    supabaseStub.onTable('organization_members', () => ({ data: null, error: null }));

    const rCrossNgoInvite = await request(app)
      .post(`/api/organizations/${orgBId}/professionals`)
      .set('Authorization', 'Bearer jwt')
      .send({ full_name: 'Target Prof', email: 'target@example.com' });
    expect(rCrossNgoInvite.status).toBe(403);

    const rCrossNgoAuth = await request(app)
      .patch(`/api/organizations/${orgBId}/professionals/${l3UserId}`)
      .set('Authorization', 'Bearer jwt')
      .send({ decision: 'AUTHORIZE' });
    expect(rCrossNgoAuth.status).toBe(403);
  });

  it('rejects expired, revoked, already-accepted, and wrong-account invitation acceptance without granting L3 access', async () => {
    const { rawToken, tokenHash } = generateInvitationToken();

    // 1. Expired invitation
    asActor(['citizen'], 'invitee-1', 'invitee@example.com');
    supabaseStub.onTable('ngo_professional_invitations', () => ({
      data: {
        id: invId,
        organization_id: orgAId,
        invited_email: 'invitee@example.com',
        invited_name: 'Dr. Invitee',
        member_title: 'Psychologist',
        status: 'PENDING',
        expires_at: new Date(Date.now() - 60_000).toISOString(),
        token_hash: tokenHash,
        organizations: { id: orgAId, name: 'NGO A', organization_type: 'NGO', approval_status: 'APPROVED', is_active: true },
      },
      error: null,
    }));
    const rExp = await request(app)
      .post('/api/l3/invitations/accept')
      .set('Authorization', 'Bearer jwt')
      .send({ token: rawToken });
    expect(rExp.status).toBe(410);

    // 2. Revoked invitation
    supabaseStub.onTable('ngo_professional_invitations', () => ({
      data: {
        id: invId,
        organization_id: orgAId,
        invited_email: 'invitee@example.com',
        status: 'REVOKED',
        expires_at: new Date(Date.now() + 60_000).toISOString(),
        organizations: { id: orgAId, name: 'NGO A', organization_type: 'NGO', approval_status: 'APPROVED', is_active: true },
      },
      error: null,
    }));
    const rRevoked = await request(app)
      .post('/api/l3/invitations/accept')
      .set('Authorization', 'Bearer jwt')
      .send({ token: rawToken });
    expect(rRevoked.status).toBe(410);

    // 3. Reused / already-accepted invitation
    supabaseStub.onTable('ngo_professional_invitations', () => ({
      data: {
        id: invId,
        organization_id: orgAId,
        invited_email: 'invitee@example.com',
        status: 'ACCEPTED',
        expires_at: new Date(Date.now() + 60_000).toISOString(),
        organizations: { id: orgAId, name: 'NGO A', organization_type: 'NGO', approval_status: 'APPROVED', is_active: true },
      },
      error: null,
    }));
    const rReused = await request(app)
      .post('/api/l3/invitations/accept')
      .set('Authorization', 'Bearer jwt')
      .send({ token: rawToken });
    expect(rReused.status).toBe(409);

    // 4. Wrong-account email mismatch
    supabaseStub.reset();
    asActor(['citizen'], 'intruder-1', 'intruder@example.com');
    supabaseStub.onTable('ngo_professional_invitations', () => ({
      data: {
        id: invId,
        organization_id: orgAId,
        invited_email: 'invitee@example.com',
        invited_user_id: null,
        status: 'PENDING',
        expires_at: new Date(Date.now() + 60_000).toISOString(),
        organizations: { id: orgAId, name: 'NGO A', organization_type: 'NGO', approval_status: 'APPROVED', is_active: true },
      },
      error: null,
    }));
    const rWrongUser = await request(app)
      .post('/api/l3/invitations/accept')
      .set('Authorization', 'Bearer jwt')
      .send({ token: rawToken });
    expect(rWrongUser.status).toBe(403);
  });

  it('prevents duplicate pending invitations in the same NGO', async () => {
    asActor(['ngo'], 'ngo-officer-a', 'ngoa@example.com');
    supabaseStub.onTable('organizations', () => ({
      data: { id: orgAId, name: 'NGO A', organization_type: 'NGO', approval_status: 'APPROVED', is_active: true },
      error: null,
    }));
    supabaseStub.onTable('organization_members', () => ({
      data: { user_id: 'ngo-officer-a', member_role: 'ngo_admin', approved: true, authorization_status: 'APPROVED', is_active: true },
      error: null,
    }));
    supabaseStub.onTable('ngo_professional_invitations', (ctx) => {
      if (ctx.op === 'update') return { data: null, error: null };
      return {
        data: { id: invId, status: 'PENDING', expires_at: new Date(Date.now() + 3600_000).toISOString() },
        error: null,
      };
    });

    const dupRes = await request(app)
      .post(`/api/organizations/${orgAId}/professionals`)
      .set('Authorization', 'Bearer jwt')
      .send({ full_name: 'Dr. Duplicate', email: 'dr.dup@example.com' });
    expect(dupRes.status).toBe(409);
  });

  it('restricts verified case access so unassigned or other-NGO L3 cannot view or mutate cases, and blocks L3 from report verification', async () => {
    // Unassigned L3 attempts to view/update/reveal verified case assigned to someone else
    asActor(['pcrn_l3'], otherL3UserId, 'other-l3@example.com');
    supabaseStub.onTable('cases', () => ({
      data: { id: caseId, status: 'ORG_PENDING', reported_by: 'citizen-reporter' },
      error: null,
    }));
    supabaseStub.onTable('case_verifications', () => ({
      data: { status: 'VERIFIED' },
      error: null,
    }));
    supabaseStub.onTable('ngo_professional_assignments', () => ({ data: [], error: null }));
    supabaseStub.onTable('case_assignments', () => ({ data: [], error: null }));
    supabaseStub.onTable('case_escalations', () => ({ data: [], error: null }));

    const rGet = await request(app)
      .get(`/api/cases/${caseId}`)
      .set('Authorization', 'Bearer jwt');
    expect(rGet.status).toBe(404);

    const rEv = await request(app)
      .get(`/api/cases/${caseId}/evidence`)
      .set('Authorization', 'Bearer jwt');
    expect(rEv.status).toBe(403);

    const rUpd = await request(app)
      .post(`/api/cases/${caseId}/professional-update`)
      .set('Authorization', 'Bearer jwt')
      .send({ action: 'REVIEWED', notes: 'Unauthorized L3 attempt' });
    expect(rUpd.status).toBe(403);

    // L3 cannot bypass PCRN human verification
    const rVerify = await request(app)
      .post(`/api/cases/${caseId}/verification`)
      .set('Authorization', 'Bearer jwt')
      .send({ status: 'VERIFIED', notes: 'Attempting L1 verification bypass as L3' });
    expect(rVerify.status).toBe(403);
  });
});
