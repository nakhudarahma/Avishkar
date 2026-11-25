import { admin } from '../utils/supabase.js';
import {
  ROLE_TO_ASSISTANCE,
  VERIFIED_ORG_VISIBLE_STATUSES,
} from '../config/constants.js';
import type { Actor, CaseStatus } from '../types/index.js';
import { hasAuthorizedL3CaseAccess } from './professional-management.service.js';

export { ROLE_TO_ASSISTANCE as roleToAssistance };

/** Latest verification state for each case, with a stable tie-break. */
export async function latestVerificationStatuses(caseIds: string[]): Promise<Map<string, string>> {
  const ids = [...new Set(caseIds)];
  if (!ids.length) return new Map();

  const { data, error } = await admin
    .from('case_verifications')
    .select('case_id,status,created_at,id')
    .in('case_id', ids)
    .order('created_at', { ascending: false })
    .order('id', { ascending: false });
  if (error) throw error;

  const latest = new Map<string, string>();
  for (const row of data ?? []) {
    if (!latest.has(row.case_id)) latest.set(row.case_id, row.status);
  }
  return latest;
}

export async function hasCurrentHumanVerification(caseId: string): Promise<boolean> {
  const { data, error } = await admin
    .from('case_verifications')
    .select('status')
    .eq('case_id', caseId)
    .order('created_at', { ascending: false })
    .order('id', { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw error;
  return data?.status === 'VERIFIED';
}

export async function isResponderEligible(userId: string): Promise<boolean> {
  const { data: profile, error } = await admin
    .from('responder_profiles')
    .select('approved,active')
    .eq('user_id', userId)
    .maybeSingle();
  if (error) throw error;
  return Boolean(profile?.approved && profile?.active);
}

export async function approvedOrganizationForResponder(
  userId: string,
  assistanceTypes: string | string[],
): Promise<string | null> {
  const allowedTypes = Array.isArray(assistanceTypes) ? assistanceTypes : [assistanceTypes];
  if (allowedTypes.length === 0) return null;

  const { data: profile, error: profileError } = await admin
    .from('responder_profiles')
    .select('organization_id')
    .eq('user_id', userId)
    .maybeSingle();
  if (profileError) throw profileError;
  if (!profile?.organization_id) return null;

  const [{ data: membership, error: membershipError }, { data: organization, error: orgError }] =
    await Promise.all([
      admin
        .from('organization_members')
        .select('organization_id')
        .eq('organization_id', profile.organization_id)
        .eq('user_id', userId)
        .eq('approved', true)
        .maybeSingle(),
      admin
        .from('organizations')
        .select('organization_type,approval_status,is_active')
        .eq('id', profile.organization_id)
        .maybeSingle(),
    ]);
  if (membershipError) throw membershipError;
  if (orgError) throw orgError;
  if (
    !membership ||
    organization?.approval_status !== 'APPROVED' ||
    organization?.is_active === false ||
    !allowedTypes.includes(organization.organization_type)
  ) {
    return null;
  }
  return profile.organization_id;
}

export interface ChatAccessResult {
  allowed: boolean;
  notFound?: boolean;
  chatRole?: string;
}

/**
 * Enforces strict case-participant chat authorization:
 * - Citizens only for their own cases.
 * - Responders only with ACCEPTED status matching their approved role.
 * - Escalation handlers only with IN_PROGRESS (or RESOLVED for read) escalations.
 * - Organization responders additionally require VERIFIED status + approved org membership.
 */
export async function assertCaseParticipantForChat(
  caseId: string,
  actor: Actor,
  mode: 'read' | 'write',
): Promise<ChatAccessResult> {
  const [{ data: caseRow, error: caseErr }, { data: assignments, error: assignErr }, { data: escalations, error: escErr }] =
    await Promise.all([
      admin.from('cases').select('id,reported_by,status').eq('id', caseId).maybeSingle(),
      admin
        .from('case_assignments')
        .select('id,assistance_type,status')
        .eq('case_id', caseId)
        .eq('responder_id', actor.id)
        .eq('status', 'ACCEPTED'),
      admin
        .from('case_escalations')
        .select('id,status')
        .eq('case_id', caseId)
        .eq('handled_by', actor.id)
        .in('status', mode === 'read' ? ['IN_PROGRESS', 'RESOLVED'] : ['IN_PROGRESS']),
    ]);

  if (caseErr || assignErr || escErr) {
    throw caseErr ?? assignErr ?? escErr;
  }

  if (!caseRow) {
    return { allowed: false, notFound: true };
  }

  if (caseRow.reported_by === actor.id) {
    return { allowed: true, chatRole: 'citizen' };
  }

  const hasPcrnRole = actor.roles.some((r) => ['pcrn_l1', 'pcrn_l2'].includes(r));
  const acceptedPcrn = (assignments ?? []).find((a) => a.assistance_type === 'PCRN' && hasPcrnRole);
  if (acceptedPcrn) {
    return { allowed: true, chatRole: 'coordinator' };
  }

  if ((escalations ?? []).length > 0 && actor.roles.includes('pcrn_l2')) {
    return { allowed: true, chatRole: 'pcrn_l2' };
  }

  // Organization responders must hold an ACCEPTED org assignment + approved org + VERIFIED case
  const actorOrgTypes = new Set(
    actor.roles.map((r) => ROLE_TO_ASSISTANCE[r]).filter((t): t is 'NGO' | 'HOSPITAL' | 'POLICE' => Boolean(t)),
  );
  const acceptedOrg = (assignments ?? []).find((a) => actorOrgTypes.has(a.assistance_type as 'NGO' | 'HOSPITAL' | 'POLICE'));

  if (acceptedOrg) {
    const isVisibleStatus = (VERIFIED_ORG_VISIBLE_STATUSES as readonly string[]).includes(caseRow.status);
    if (isVisibleStatus && (await hasCurrentHumanVerification(caseId))) {
      const orgId = await approvedOrganizationForResponder(actor.id, acceptedOrg.assistance_type);
      if (orgId) {
        return {
          allowed: true,
          chatRole: acceptedOrg.assistance_type === 'NGO' ? 'ngo' : 'coordinator',
        };
      }
    }
  }

  if (actor.roles.includes('pcrn_l3')) {
    const isVisibleStatus = (VERIFIED_ORG_VISIBLE_STATUSES as readonly string[]).includes(caseRow.status);
    if (isVisibleStatus && (await hasCurrentHumanVerification(caseId))) {
      const l3Access = await hasAuthorizedL3CaseAccess(caseId, actor.id, mode);
      if (l3Access.allowed) {
        return { allowed: true, chatRole: 'pcrn_l3' };
      }
    }
  }

  if (mode === 'read' && actor.roles.includes('admin')) {
    return { allowed: true, chatRole: 'coordinator' };
  }

  return { allowed: false };
}
