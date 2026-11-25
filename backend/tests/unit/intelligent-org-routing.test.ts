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
  deriveRequiredServicesForAssistance,
  normalizeOrganizationServiceCode,
  parseRadiusKm,
} from '../../src/config/organization-services.js';
import {
  evaluateCandidateOrganization,
  rankEligibleCandidates,
  type CandidateOrganizationInput,
  type RoutingCaseContext,
} from '../../src/services/organization-routing.service.js';

describe('Intelligent organization routing rules, ranking, and service governance APIs', () => {
  const app = createApp();
  const orgId = '33333333-3333-4333-8333-333333333333';
  const serviceId = '44444444-4444-4444-8444-444444444444';
  const caseId = '55555555-5555-4555-8555-555555555555';
  const assignmentId = '66666666-6666-4666-8666-666666666666';

  beforeEach(() => {
    supabaseStub.reset();
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  function asUser(role: string, userId = `u-${role}`) {
    supabaseStub.setAuthUserResolver(async () => ({
      data: { user: { id: userId, email: `${userId}@example.com` } },
      error: null,
    }));
    supabaseStub.onTable('user_roles', () => ({ data: [{ role }], error: null }));
  }

  function baseCase(overrides: Partial<RoutingCaseContext> = {}): RoutingCaseContext {
    return {
      id: caseId,
      status: 'VERIFIED',
      latest_verification_status: 'VERIFIED',
      latitude: 19.12,
      longitude: 72.85,
      location_label: 'Andheri West, Mumbai',
      assistance_type: 'NGO',
      report_categories: ['UNSAFE'],
      assistance_notes: 'Child needs temporary shelter placement',
      ...overrides,
    };
  }

  function baseCandidate(
    overrides: Partial<CandidateOrganizationInput> = {},
  ): CandidateOrganizationInput {
    return {
      organization_id: 'org-1',
      organization_name: 'Safe Shelter Trust',
      organization_type: 'NGO',
      approval_status: 'APPROVED',
      is_active: true,
      is_available: true,
      operating_hours: '24x7',
      max_response_radius: '25 km',
      max_active_cases: 10,
      case_capabilities: ['NGO'],
      responder_id: 'resp-1',
      responder_role_active: true,
      responder_role_approved: true,
      responder_profile_active: true,
      responder_profile_approved: true,
      responder_membership_approved: true,
      responder_radius_km: 15,
      responder_latitude: 19.125,
      responder_longitude: 72.855,
      responder_location_recorded_at: new Date().toISOString(),
      responder_location_source: 'GPS',
      has_active_availability_window: true,
      previously_assigned_to_case: false,
      active_workload_count: 1,
      services: [
        {
          organization_id: 'org-1',
          service_type: 'NGO',
          service_code: 'SHELTER_ACCOMMODATION',
          approval_status: 'APPROVED',
          is_active: true,
          is_available: true,
        },
        {
          organization_id: 'org-1',
          service_type: 'NGO',
          service_code: 'CHILD_PROTECTION_REHAB',
          approval_status: 'APPROVED',
          is_active: true,
          is_available: true,
        },
      ],
      areas_served: [{ organization_id: 'org-1', area_name: 'Andheri West' }],
      ...overrides,
    };
  }

  it('rejects generic wildcard tokens in service normalization and derives deterministic required services', () => {
    expect(normalizeOrganizationServiceCode('NGO')).toBeNull();
    expect(normalizeOrganizationServiceCode('PCRN')).toBeNull();
    expect(normalizeOrganizationServiceCode('OTHER')).toBeNull();
    expect(normalizeOrganizationServiceCode('shelter')).toBe('SHELTER_ACCOMMODATION');
    expect(normalizeOrganizationServiceCode('legal aid')).toBe('LEGAL_ASSISTANCE');

    expect(
      deriveRequiredServicesForAssistance({
        assistanceType: 'NGO',
        reportCategories: ['EXPLOITATION'],
        notes: 'Needs food supplies immediately',
      }),
    ).toEqual(
      expect.arrayContaining([
        'CHILD_PROTECTION_REHAB',
        'LEGAL_ASSISTANCE',
        'COUNSELLING_PSYCHOSOCIAL',
        'FOOD_SUPPLIES',
      ]),
    );
    expect(deriveRequiredServicesForAssistance({ assistanceType: 'HOSPITAL' })).toEqual([
      'EMERGENCY_HEALTHCARE',
      'MEDICAL_ASSISTANCE',
    ]);
    expect(deriveRequiredServicesForAssistance({ assistanceType: 'POLICE' })).toEqual([
      'POLICE_PROTECTION',
    ]);

    expect(parseRadiusKm('25 km')).toBe(25);
    expect(parseRadiusKm('12.5KM')).toBe(12.5);
    expect(parseRadiusKm('0 km')).toBeNull();
    expect(parseRadiusKm('invalid')).toBeNull();
  });

  it('enforces ELIGIBILITY FIRST -> SERVICE MATCH -> AREA -> AVAILABILITY -> PROXIMITY ranking', () => {
    const c = baseCase();

    // Nearby (~0 km) org WITHOUT matching specialized service (only generic ["NGO"] capability)
    const nearbyGeneric = evaluateCandidateOrganization(
      c,
      baseCandidate({
        organization_id: 'org-nearby-generic',
        responder_id: 'r-near',
        responder_latitude: 19.12,
        responder_longitude: 72.85,
        services: [],
        case_capabilities: ['NGO'],
      }),
    );
    expect(nearbyGeneric.eligible).toBe(false);
    expect(nearbyGeneric.exclusion_reasons.join(' ')).toContain('No matching approved service');

    // Nearby unapproved or inactive or unavailable orgs
    const unapproved = evaluateCandidateOrganization(
      c,
      baseCandidate({ organization_id: 'org-unapp', approval_status: 'PENDING' }),
    );
    expect(unapproved.eligible).toBe(false);

    const inactive = evaluateCandidateOrganization(
      c,
      baseCandidate({ organization_id: 'org-inactive', is_active: false }),
    );
    expect(inactive.eligible).toBe(false);

    const wrongArea = evaluateCandidateOrganization(
      c,
      baseCandidate({
        organization_id: 'org-wrong-area',
        areas_served: [{ organization_id: 'org-wrong-area', area_name: 'Kalyan East' }],
      }),
    );
    expect(wrongArea.eligible).toBe(false);

    const staleGps = evaluateCandidateOrganization(
      c,
      baseCandidate({
        organization_id: 'org-stale',
        responder_location_recorded_at: new Date(Date.now() - 200 * 3600 * 1000).toISOString(),
        responder_location_source: 'GPS',
      }),
    );
    expect(staleGps.eligible).toBe(false);

    const atCapacity = evaluateCandidateOrganization(
      c,
      baseCandidate({ organization_id: 'org-full', max_active_cases: 2, active_workload_count: 2 }),
    );
    expect(atCapacity.eligible).toBe(false);

    // Unverified case blocks all candidates
    const unverifiedEval = evaluateCandidateOrganization(
      baseCase({ latest_verification_status: 'NEEDS_SUPPORT', status: 'NEEDS_SUPPORT' }),
      baseCandidate(),
    );
    expect(unverifiedEval.eligible).toBe(false);

    // Farther full-match org beats closer partial-match org
    const partialClose = evaluateCandidateOrganization(
      c,
      baseCandidate({
        organization_id: 'org-partial-close',
        responder_id: 'r-p',
        responder_latitude: 19.121,
        responder_longitude: 72.851,
        services: [
          {
            organization_id: 'org-partial-close',
            service_type: 'NGO',
            service_code: 'SHELTER_ACCOMMODATION',
            approval_status: 'APPROVED',
            is_active: true,
            is_available: true,
          },
        ],
        areas_served: [{ organization_id: 'org-partial-close', area_name: 'Andheri West' }],
      }),
    );
    const fullFarther = evaluateCandidateOrganization(
      c,
      baseCandidate({
        organization_id: 'org-full-far',
        responder_id: 'r-f',
        responder_latitude: 19.15,
        responder_longitude: 72.88,
        services: [
          {
            organization_id: 'org-full-far',
            service_type: 'NGO',
            service_code: 'SHELTER_ACCOMMODATION',
            approval_status: 'APPROVED',
            is_active: true,
            is_available: true,
          },
          {
            organization_id: 'org-full-far',
            service_type: 'NGO',
            service_code: 'CHILD_PROTECTION_REHAB',
            approval_status: 'APPROVED',
            is_active: true,
            is_available: true,
          },
        ],
        areas_served: [{ organization_id: 'org-full-far', area_name: 'Andheri West' }],
      }),
    );

    const ranked = rankEligibleCandidates([
      nearbyGeneric,
      unapproved,
      inactive,
      wrongArea,
      staleGps,
      atCapacity,
      partialClose,
      fullFarther,
    ]);
    expect(ranked.map((r) => r.organization_id)).toEqual(['org-full-far', 'org-partial-close']);
  });

  it('prevents NGO self-approval via POST/PATCH services and enforces org membership on routing profile', async () => {
    asUser('ngo', 'ngo-user-1');

    supabaseStub.onTable('organizations', () => ({
      data: {
        id: orgId,
        name: 'Hope Care NGO',
        organization_type: 'NGO',
        approval_status: 'APPROVED',
        is_active: true,
      },
      error: null,
    }));
    supabaseStub.onTable('organization_members', () => ({
      data: { user_id: 'ngo-user-1', member_title: 'Coordinator' },
      error: null,
    }));

    // Attempt to sneak approval_status into strict POST payload -> 400
    const selfApprovePost = await request(app)
      .post(`/api/organizations/${orgId}/services`)
      .set('Authorization', 'Bearer jwt')
      .send({
        service_code: 'SHELTER_ACCOMMODATION',
        approval_status: 'APPROVED',
      });
    expect(selfApprovePost.status).toBe(400);

    // Valid service submission forces approval_status = 'PENDING'
    supabaseStub.onTable('organization_services', (ctx) => {
      if (ctx.op === 'select') return { data: null, error: null };
      if (ctx.op === 'insert') {
        expect(ctx.payload).toMatchObject({
          organization_id: orgId,
          service_code: 'SHELTER_ACCOMMODATION',
          approval_status: 'PENDING',
          approved_by: null,
          approved_at: null,
        });
        return {
          data: {
            id: serviceId,
            organization_id: orgId,
            service_type: 'NGO',
            service_code: 'SHELTER_ACCOMMODATION',
            approval_status: 'PENDING',
            is_active: true,
            is_available: true,
          },
          error: null,
        };
      }
      return { data: null, error: null };
    });

    const validSubmit = await request(app)
      .post(`/api/organizations/${orgId}/services`)
      .set('Authorization', 'Bearer jwt')
      .send({ service_code: 'SHELTER_ACCOMMODATION', notes: '10 shelter beds available' });
    expect(validSubmit.status).toBe(201);
    expect(validSubmit.body.approval_status).toBe('PENDING');

    // Toggling availability on PENDING service is rejected with 409
    supabaseStub.onTable('organization_services', () => ({
      data: {
        id: serviceId,
        service_type: 'NGO',
        service_code: 'SHELTER_ACCOMMODATION',
        approval_status: 'PENDING',
        is_active: true,
      },
      error: null,
    }));
    const togglePending = await request(app)
      .patch(`/api/organizations/${orgId}/services/${serviceId}`)
      .set('Authorization', 'Bearer jwt')
      .send({ is_available: false });
    expect(togglePending.status).toBe(409);

    // Non-member cannot read another org's routing profile
    supabaseStub.onTable('organization_members', () => ({ data: null, error: null }));
    const foreignProfile = await request(app)
      .get(`/api/organizations/${orgId}/routing-profile`)
      .set('Authorization', 'Bearer jwt');
    expect(foreignProfile.status).toBe(403);
  });

  it('requires a decline reason on NGO referrals and blocks cross-org assignment acceptance', async () => {
    asUser('ngo', 'ngo-user-2');

    supabaseStub.onTable('case_assignments', () => ({
      data: {
        id: assignmentId,
        case_id: caseId,
        responder_id: 'ngo-user-2',
        assistance_type: 'NGO',
        status: 'OFFERED',
        organization_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      },
      error: null,
    }));

    const blankDecline = await request(app)
      .post(`/api/cases/${caseId}/assignments/respond`)
      .set('Authorization', 'Bearer jwt')
      .send({ assignment_id: assignmentId, decision: 'DECLINED', reason: ' ' });
    expect(blankDecline.status).toBe(400);
    expect(blankDecline.body.error).toContain('decline reason');

    // Cross-organization acceptance is blocked even if responder was transferred
    supabaseStub.onTable('responder_profiles', () => ({
      data: { approved: true, active: true, organization_id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb' },
      error: null,
    }));
    supabaseStub.onTable('case_assignments', (ctx) => {
      const statusEq = ctx.filters.find((f) => f.kind === 'eq' && f.col === 'status')?.val;
      if (statusEq === 'ACCEPTED') return { data: null, error: null };
      return {
        data: {
          id: assignmentId,
          case_id: caseId,
          responder_id: 'ngo-user-2',
          assistance_type: 'NGO',
          status: 'OFFERED',
          organization_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
        },
        error: null,
      };
    });
    supabaseStub.onTable('case_verifications', () => ({ data: { status: 'VERIFIED' }, error: null }));
    supabaseStub.onTable('organization_members', () => ({
      data: { organization_id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb' },
      error: null,
    }));
    supabaseStub.onTable('organizations', () => ({
      data: { organization_type: 'NGO', approval_status: 'APPROVED', is_active: true },
      error: null,
    }));

    const wrongOrgAccept = await request(app)
      .post(`/api/cases/${caseId}/assignments/respond`)
      .set('Authorization', 'Bearer jwt')
      .send({ assignment_id: assignmentId, decision: 'ACCEPTED' });
    expect(wrongOrgAccept.status).toBe(403);
    expect(wrongOrgAccept.body.error).toContain('different organization');
  });
});
