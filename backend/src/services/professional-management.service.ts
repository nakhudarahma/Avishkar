import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { Actor } from '../types/index.js';
import { sanitizeError } from '../utils/sanitize-error.js';
import { admin } from '../utils/supabase.js';

export type MemberRole = 'ngo_admin' | 'ngo_staff' | 'pcrn_l3';
export type AuthorizationStatus = 'PENDING_AUTHORIZATION' | 'APPROVED' | 'REJECTED' | 'REVOKED';
export type IdentityVerificationStatus = 'UNVERIFIED' | 'SIMULATED_DIGILOCKER' | 'VERIFIED';
export type InvitationStatus = 'PENDING' | 'ACCEPTED' | 'DECLINED' | 'REVOKED' | 'EXPIRED';
export type ProfessionalDecision = 'AUTHORIZE' | 'REJECT' | 'REVOKE' | 'SET_ACTIVE';

export interface L3AssignmentMeta {
  assignment_id: string;
  case_id: string;
  organization_id: string;
  organization_name: string;
  organization_phone: string | null;
  organization_email: string | null;
  assignment_status: 'ACTIVE' | 'COMPLETED';
  notes: string | null;
  assigned_at: string;
  updated_at: string;
}

export interface ProfessionalAffiliation {
  organization_id: string;
  organization_name: string;
  organization_type: string;
  organization_approval_status: string;
  organization_is_active: boolean;
  organization_location: string | null;
  member_title: string | null;
  member_role: string;
  approved: boolean;
  authorization_status: AuthorizationStatus;
  is_active: boolean;
  is_l3_authorized: boolean;
  identity_verification_status: IdentityVerificationStatus;
  specialization: string | null;
  credentials_summary: string | null;
  authorized_at: string | null;
  revoked_at: string | null;
  revocation_reason: string | null;
  created_at: string;
}

export type NgoManagerGuardResult =
  | {
      allowed: true;
      organization: {
        id: string;
        name: string;
        organization_type: string;
        approval_status: string;
        is_active: boolean | null;
      };
    }
  | { allowed: false; status: number; error: string };

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

export function maskEmail(email: string): string {
  const normalized = normalizeEmail(email);
  const atIdx = normalized.indexOf('@');
  if (atIdx <= 0) return '***';
  const local = normalized.slice(0, atIdx);
  const domain = normalized.slice(atIdx + 1);
  const visible = local.length <= 2 ? local.slice(0, 1) : local.slice(0, 2);
  return `${visible}***@${domain}`;
}

export function hashInvitationToken(rawToken: string): string {
  return createHash('sha256').update(rawToken.trim(), 'utf8').digest('hex');
}

export function generateInvitationToken(): { rawToken: string; tokenHash: string } {
  const rawToken = randomBytes(32).toString('base64url');
  return { rawToken, tokenHash: hashInvitationToken(rawToken) };
}

export function timingSafeTokenHashEquals(hashA: string, hashB: string): boolean {
  const bufA = Buffer.from(hashA, 'utf8');
  const bufB = Buffer.from(hashB, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

export function evaluateInvitationState(
  invitation: { status: string; expires_at: string },
  nowMs = Date.now(),
): 'VALID' | 'EXPIRED' | 'REVOKED' | 'ACCEPTED' | 'DECLINED' {
  if (invitation.status === 'REVOKED') return 'REVOKED';
  if (invitation.status === 'ACCEPTED') return 'ACCEPTED';
  if (invitation.status === 'DECLINED') return 'DECLINED';
  if (invitation.status === 'EXPIRED') return 'EXPIRED';
  const expiresMs = new Date(invitation.expires_at).getTime();
  if (!Number.isFinite(expiresMs) || expiresMs <= nowMs) return 'EXPIRED';
  return 'VALID';
}

export function validateAuthorizationTransition(
  currentStatus: string | null | undefined,
  decision: ProfessionalDecision,
): { ok: true } | { ok: false; status: number; error: string } {
  const status = (currentStatus ?? 'APPROVED') as AuthorizationStatus;

  if (decision === 'AUTHORIZE') {
    if (status === 'APPROVED') return { ok: true };
    if (['PENDING_AUTHORIZATION', 'REVOKED', 'REJECTED'].includes(status)) return { ok: true };
  }
  if (decision === 'REJECT') {
    if (status !== 'PENDING_AUTHORIZATION') {
      return {
        ok: false,
        status: 409,
        error: 'Only pending authorization requests can be rejected. Use REVOKE for authorized professionals.',
      };
    }
    return { ok: true };
  }
  if (decision === 'REVOKE') {
    if (status === 'REVOKED') {
      return { ok: false, status: 409, error: 'Professional authorization is already revoked' };
    }
    return { ok: true };
  }
  if (decision === 'SET_ACTIVE') {
    if (status !== 'APPROVED') {
      return {
        ok: false,
        status: 409,
        error: 'Professional must be authorized by the Partner NGO before changing active duty status',
      };
    }
    return { ok: true };
  }
  return { ok: false, status: 400, error: 'Unsupported authorization decision' };
}

export function isAuthorizedActiveMember(row: {
  approved?: boolean | null;
  authorization_status?: string | null;
  is_active?: boolean | null;
}): boolean {
  if (!row) return false;
  if (row.approved === false) return false;
  if (row.is_active === false) return false;
  const authStatus = row.authorization_status ?? 'APPROVED';
  return authStatus === 'APPROVED';
}

export async function findExistingUserIdByEmail(email: string): Promise<string | null> {
  const normalized = normalizeEmail(email);
  if (!normalized) return null;
  try {
    const { data, error } = await admin.rpc('find_user_id_by_email', { p_email: normalized });
    if (error || typeof data !== 'string' || !data) return null;
    return data;
  } catch {
    return null;
  }
}

export async function resolveActorEmail(actor: Actor): Promise<string | null> {
  if (actor.email) return normalizeEmail(actor.email);
  try {
    const { data, error } = await admin.auth.admin.getUserById(actor.id);
    if (error || !data?.user?.email) return null;
    return normalizeEmail(data.user.email);
  } catch {
    return null;
  }
}

/**
 * Verifies the caller is an authorized representative of `orgId` (Partner NGO)
 * and blocks unaffiliated users, L3 professionals trying to self-manage, and cross-NGO access.
 */
export async function assertAuthorizedNgoManager(
  orgId: string,
  actor: Actor,
): Promise<NgoManagerGuardResult> {
  const isAdmin = actor.roles.includes('admin');
  if (!isAdmin && !actor.roles.includes('ngo')) {
    return {
      allowed: false,
      status: 403,
      error: 'Only authorized Partner NGO representatives can manage team professionals',
    };
  }

  const { data: org, error: orgErr } = await admin
    .from('organizations')
    .select('id,name,organization_type,approval_status,is_active')
    .eq('id', orgId)
    .maybeSingle();
  if (orgErr) return { allowed: false, status: 400, error: sanitizeError(orgErr) };
  if (!org) return { allowed: false, status: 404, error: 'Organization not found' };

  const typedOrg = org as {
    id: string;
    name: string;
    organization_type: string;
    approval_status: string;
    is_active: boolean | null;
  };

  if (isAdmin) {
    return { allowed: true, organization: typedOrg };
  }

  if (
    typedOrg.organization_type !== 'NGO' ||
    typedOrg.approval_status !== 'APPROVED' ||
    typedOrg.is_active === false
  ) {
    return { allowed: false, status: 403, error: 'Approved active NGO organization access is required' };
  }

  const { data: membership, error: memErr } = await admin
    .from('organization_members')
    .select('user_id,member_role,approved,authorization_status,is_active')
    .eq('organization_id', orgId)
    .eq('user_id', actor.id)
    .eq('approved', true)
    .maybeSingle();
  if (memErr) return { allowed: false, status: 400, error: sanitizeError(memErr) };

  if (
    !membership ||
    !isAuthorizedActiveMember(membership) ||
    membership.member_role === 'pcrn_l3'
  ) {
    return {
      allowed: false,
      status: 403,
      error: 'You are not an authorized NGO representative for this organization',
    };
  }

  return { allowed: true, organization: typedOrg };
}

/**
 * Ensures the target user is an active, NGO-authorized `pcrn_l3` belonging to `orgId`.
 */
export async function verifyAssignableL3Professional(
  orgId: string,
  professionalUserId: string,
): Promise<{ ok: true; memberTitle: string | null } | { ok: false; status: number; error: string }> {
  const [{ data: membership, error: memErr }, { data: roleRow, error: roleErr }] = await Promise.all([
    admin
      .from('organization_members')
      .select('user_id,member_title,member_role,approved,authorization_status,is_active')
      .eq('organization_id', orgId)
      .eq('user_id', professionalUserId)
      .eq('approved', true)
      .maybeSingle(),
    admin
      .from('user_roles')
      .select('user_id,role,is_active,approval_status')
      .eq('user_id', professionalUserId)
      .eq('role', 'pcrn_l3')
      .eq('is_active', true)
      .eq('approval_status', 'APPROVED')
      .maybeSingle(),
  ]);

  if (memErr || roleErr) {
    return { ok: false, status: 400, error: sanitizeError(memErr ?? roleErr) };
  }

  if (!membership || !isAuthorizedActiveMember(membership)) {
    return {
      ok: false,
      status: 403,
      error: 'The specified professional does not hold an active authorization in your NGO',
    };
  }

  if (membership.member_role && membership.member_role !== 'pcrn_l3') {
    return {
      ok: false,
      status: 403,
      error: 'The specified user is not registered as a Level 3 professional for this NGO',
    };
  }

  if (!roleRow || roleRow.is_active !== true || roleRow.approval_status !== 'APPROVED') {
    return {
      ok: false,
      status: 403,
      error: 'The specified member does not have an active NGO-authorized Level 3 role',
    };
  }

  return { ok: true, memberTitle: membership.member_title ?? null };
}

export async function countPendingInvitationsForUser(
  userId: string,
  email?: string | null,
): Promise<number> {
  const nowIso = new Date().toISOString();
  const normalized = email ? normalizeEmail(email) : null;
  let query = admin
    .from('ngo_professional_invitations')
    .select('id,invited_user_id,invited_email')
    .eq('status', 'PENDING')
    .gt('expires_at', nowIso)
    .limit(100);

  if (normalized) {
    const safeEmail = normalized.replace(/[,()]/g, '');
    query = query.or(`invited_user_id.eq.${userId},invited_email.eq.${safeEmail}`);
  } else {
    query = query.eq('invited_user_id', userId);
  }

  const { data, error } = await query;
  if (error || !data) return 0;
  return data.length;
}

/**
 * Lists all case IDs legitimately assigned to `userId` as an authorized, active Level 3 professional
 * under an approved, active Partner NGO.
 */
export async function listAuthorizedL3AssignedCaseIds(userId: string): Promise<{
  activeCaseIds: string[];
  completedCaseIds: string[];
  allAssignedCaseIds: string[];
  assignmentsByCase: Map<string, L3AssignmentMeta>;
}> {
  const empty = {
    activeCaseIds: [],
    completedCaseIds: [],
    allAssignedCaseIds: [],
    assignmentsByCase: new Map<string, L3AssignmentMeta>(),
  };

  const { data: l3Role, error: roleErr } = await admin
    .from('user_roles')
    .select('user_id,is_active,approval_status')
    .eq('user_id', userId)
    .eq('role', 'pcrn_l3')
    .eq('is_active', true)
    .eq('approval_status', 'APPROVED')
    .maybeSingle();
  if (roleErr || !l3Role) return empty;

  const { data: rawAssignments, error: assignErr } = await admin
    .from('ngo_professional_assignments')
    .select('id,case_id,organization_id,professional_user_id,status,notes,created_at,updated_at')
    .eq('professional_user_id', userId)
    .in('status', ['ACTIVE', 'COMPLETED'])
    .order('created_at', { ascending: false })
    .limit(500);
  if (assignErr || !rawAssignments || rawAssignments.length === 0) return empty;

  const orgIds = [...new Set(rawAssignments.map((r) => r.organization_id))];
  const [{ data: memberships }, { data: orgs }] = await Promise.all([
    admin
      .from('organization_members')
      .select('organization_id,approved,authorization_status,is_active')
      .eq('user_id', userId)
      .in('organization_id', orgIds)
      .eq('approved', true),
    admin
      .from('organizations')
      .select('id,name,approval_status,is_active,official_contact,official_email,authorized_rep_phone')
      .in('id', orgIds),
  ]);

  const validOrgIds = new Set(
    (memberships ?? [])
      .filter((m) => isAuthorizedActiveMember(m))
      .map((m) => m.organization_id),
  );

  const orgById = new Map(
    (orgs ?? [])
      .filter((o) => o.approval_status === 'APPROVED' && o.is_active !== false)
      .map((o) => [o.id, o]),
  );

  const activeCaseIds: string[] = [];
  const completedCaseIds: string[] = [];
  const assignmentsByCase = new Map<string, L3AssignmentMeta>();

  for (const row of rawAssignments) {
    if (!validOrgIds.has(row.organization_id)) continue;
    const org = orgById.get(row.organization_id);
    if (!org) continue;

    const assignmentStatus = (row.status ?? 'ACTIVE') as 'ACTIVE' | 'COMPLETED';
    const meta: L3AssignmentMeta = {
      assignment_id: row.id,
      case_id: row.case_id,
      organization_id: row.organization_id,
      organization_name: org.name,
      organization_phone: org.official_contact ?? org.authorized_rep_phone ?? null,
      organization_email: org.official_email ?? null,
      assignment_status: assignmentStatus,
      notes: row.notes ?? null,
      assigned_at: row.created_at,
      updated_at: row.updated_at,
    };

    if (!assignmentsByCase.has(row.case_id)) {
      assignmentsByCase.set(row.case_id, meta);
      if (assignmentStatus === 'ACTIVE') activeCaseIds.push(row.case_id);
      else completedCaseIds.push(row.case_id);
    }
  }

  return {
    activeCaseIds,
    completedCaseIds,
    allAssignedCaseIds: [...assignmentsByCase.keys()],
    assignmentsByCase,
  };
}

export async function hasAuthorizedL3CaseAccess(
  caseId: string,
  userId: string,
  mode: 'read' | 'write',
): Promise<{ allowed: boolean; assignment?: L3AssignmentMeta; reason?: string }> {
  const { assignmentsByCase } = await listAuthorizedL3AssignedCaseIds(userId);
  const assignment = assignmentsByCase.get(caseId);
  if (!assignment) {
    return { allowed: false, reason: 'No authorized NGO professional assignment for this case' };
  }
  if (mode === 'write' && assignment.assignment_status !== 'ACTIVE') {
    return { allowed: false, reason: 'Professional assignment is no longer active' };
  }
  return { allowed: true, assignment };
}

export async function getUserProfessionalAffiliations(
  userId: string,
): Promise<ProfessionalAffiliation[]> {
  const { data: rows, error } = await admin
    .from('organization_members')
    .select(
      'organization_id,member_title,member_role,approved,authorization_status,is_active,identity_verification_status,specialization,credentials_summary,authorized_at,revoked_at,revocation_reason,created_at,organizations(id,name,organization_type,approval_status,is_active,state_district)',
    )
    .eq('user_id', userId)
    .order('created_at', { ascending: false });
  if (error || !rows) return [];

  const { data: roleRow } = await admin
    .from('user_roles')
    .select('is_active,approval_status')
    .eq('user_id', userId)
    .eq('role', 'pcrn_l3')
    .maybeSingle();

  const hasActiveL3Role = Boolean(
    roleRow && roleRow.is_active === true && roleRow.approval_status === 'APPROVED',
  );

  return rows.map((row) => {
    const rawOrg = Array.isArray(row.organizations) ? row.organizations[0] : row.organizations;
    const org = rawOrg as
      | {
          id?: string;
          name?: string;
          organization_type?: string;
          approval_status?: string;
          is_active?: boolean | null;
          state_district?: string | null;
        }
      | null
      | undefined;

    const authStatus = (row.authorization_status ??
      (row.approved ? 'APPROVED' : 'PENDING_AUTHORIZATION')) as AuthorizationStatus;
    const isActive = row.is_active !== false;
    const approved = Boolean(row.approved);

    return {
      organization_id: row.organization_id,
      organization_name: org?.name ?? 'Partner Organization',
      organization_type: org?.organization_type ?? 'NGO',
      organization_approval_status: org?.approval_status ?? 'APPROVED',
      organization_is_active: org?.is_active !== false,
      organization_location: org?.state_district ?? null,
      member_title: row.member_title ?? null,
      member_role: row.member_role ?? 'pcrn_l3',
      approved,
      authorization_status: authStatus,
      is_active: isActive,
      is_l3_authorized: approved && authStatus === 'APPROVED' && isActive && hasActiveL3Role,
      identity_verification_status: (row.identity_verification_status ??
        'UNVERIFIED') as IdentityVerificationStatus,
      specialization: row.specialization ?? null,
      credentials_summary: row.credentials_summary ?? null,
      authorized_at: row.authorized_at ?? null,
      revoked_at: row.revoked_at ?? null,
      revocation_reason: row.revocation_reason ?? null,
      created_at: row.created_at,
    };
  });
}

export async function syncUserL3GlobalRoleFromAffiliations(userId: string): Promise<boolean> {
  const { data: activeMemberships } = await admin
    .from('organization_members')
    .select('organization_id,approved,authorization_status,is_active,member_role')
    .eq('user_id', userId)
    .eq('approved', true)
    .eq('member_role', 'pcrn_l3');

  const stillHasActiveL3 = (activeMemberships ?? []).some((m) => isAuthorizedActiveMember(m));
  if (stillHasActiveL3) {
    return true;
  }

  await admin
    .from('user_roles')
    .update({ is_active: false, approval_status: 'SUSPENDED' })
    .eq('user_id', userId)
    .eq('role', 'pcrn_l3');

  await admin
    .from('responder_profiles')
    .update({ active: false })
    .eq('user_id', userId);

  return false;
}
