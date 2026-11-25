import { Router } from 'express';
import { z } from 'zod';
import { requireRole } from '../middleware/auth.js';
import { hasCurrentHumanVerification } from '../services/case-access.service.js';
import {
  assertAuthorizedNgoManager,
  evaluateInvitationState,
  findExistingUserIdByEmail,
  generateInvitationToken,
  getUserProfessionalAffiliations,
  hashInvitationToken,
  isAuthorizedActiveMember,
  maskEmail,
  normalizeEmail,
  resolveActorEmail,
  syncUserL3GlobalRoleFromAffiliations,
  validateAuthorizationTransition,
  verifyAssignableL3Professional,
} from '../services/professional-management.service.js';
import { audit } from '../utils/audit.js';
import { notifyMany, notifyOne } from '../utils/notify.js';
import { sanitizeError } from '../utils/sanitize-error.js';
import { admin } from '../utils/supabase.js';

export const professionalsPublicRouter = Router();
export const professionalsRouter = Router();

const uuidParam = z.string().uuid();

const SAFE_INVITATION_COLS =
  'id,organization_id,invited_by,invited_email,invited_name,invited_user_id,member_title,specialization,credentials_summary,status,expires_at,accepted_at,accepted_by,declined_at,revoked_at,revoked_by,revocation_reason,delivery_channel,delivery_status,created_at,updated_at';

// Public read-only invitation preview (returns masked email & NGO details only; never raw secrets)
professionalsPublicRouter.get('/l3/invitations/preview', async (req, res) => {
  const rawToken = typeof req.query.token === 'string' ? req.query.token.trim() : '';
  if (rawToken.length < 16 || rawToken.length > 256) {
    return res.status(400).json({ error: 'Valid invitation token is required' });
  }

  const tokenHash = hashInvitationToken(rawToken);
  const { data: inv, error } = await admin
    .from('ngo_professional_invitations')
    .select(
      'id,organization_id,invited_email,invited_name,member_title,specialization,status,expires_at,delivery_channel,delivery_status,organizations(id,name,state_district,approval_status,is_active)',
    )
    .eq('token_hash', tokenHash)
    .maybeSingle();

  if (error) return res.status(400).json({ error: sanitizeError(error) });
  if (!inv) return res.status(404).json({ error: 'Invitation link is invalid or not found' });

  const evaluated = evaluateInvitationState(inv);
  let effectiveStatus = inv.status;
  if (inv.status === 'PENDING' && evaluated === 'EXPIRED') {
    await admin
      .from('ngo_professional_invitations')
      .update({ status: 'EXPIRED' })
      .eq('id', inv.id)
      .eq('status', 'PENDING');
    effectiveStatus = 'EXPIRED';
  }

  const rawOrg = Array.isArray(inv.organizations) ? inv.organizations[0] : inv.organizations;
  const org = rawOrg as
    | { id?: string; name?: string; state_district?: string; approval_status?: string; is_active?: boolean | null }
    | null
    | undefined;

  return res.json({
    invitation_id: inv.id,
    organization_id: inv.organization_id,
    organization_name: org?.name ?? 'Partner NGO',
    organization_location: org?.state_district ?? null,
    organization_approved: org?.approval_status === 'APPROVED' && org?.is_active !== false,
    invited_name: inv.invited_name,
    invited_email_masked: maskEmail(inv.invited_email),
    member_title: inv.member_title,
    specialization: inv.specialization ?? null,
    status: effectiveStatus,
    expires_at: inv.expires_at,
    delivery_channel: inv.delivery_channel,
    delivery_status: inv.delivery_status,
    identity_verification_mode: 'SIMULATED_DIGILOCKER',
  });
});

// List team members / L3 professionals for caller's NGO (supports ?include_all=true)
professionalsRouter.get(
  '/organizations/:orgId/professionals',
  requireRole('ngo', 'admin'),
  async (req, res) => {
    const orgId = String(req.params.orgId);
    if (!uuidParam.safeParse(orgId).success) {
      return res.status(400).json({ error: 'Invalid organization ID' });
    }

    const guard = await assertAuthorizedNgoManager(orgId, req.actor!);
    if (!guard.allowed) {
      return res.status(guard.status).json({ error: guard.error });
    }

    const includeAll = req.query.include_all === 'true';

    let memQuery = admin
      .from('organization_members')
      .select(
        'user_id,member_title,member_role,approved,authorization_status,is_active,identity_verification_status,specialization,credentials_summary,authorized_by,authorized_at,revoked_by,revoked_at,revocation_reason,created_at,updated_at,profiles(full_name,mobile_number,city_district,state)',
      )
      .eq('organization_id', orgId);

    if (!includeAll) {
      memQuery = memQuery.eq('approved', true);
    }

    const { data, error } = await memQuery.order('created_at', { ascending: false });
    if (error) return res.status(400).json({ error: sanitizeError(error) });

    const memberRows = data ?? [];
    const userIds = memberRows.map((row) => row.user_id);

    const [{ data: roleRows }, { data: activeAssignments }] =
      userIds.length > 0
        ? await Promise.all([
            admin
              .from('user_roles')
              .select('user_id,role,is_active,approval_status')
              .in('user_id', userIds)
              .eq('role', 'pcrn_l3'),
            admin
              .from('ngo_professional_assignments')
              .select('professional_user_id')
              .eq('organization_id', orgId)
              .eq('status', 'ACTIVE'),
          ])
        : [{ data: [] }, { data: [] }];

    const activeL3UserIds = new Set(
      (roleRows ?? [])
        .filter((r) => r.is_active === true && r.approval_status === 'APPROVED')
        .map((r) => r.user_id),
    );

    const activeCaseCountByUser = new Map<string, number>();
    for (const a of activeAssignments ?? []) {
      activeCaseCountByUser.set(
        a.professional_user_id,
        (activeCaseCountByUser.get(a.professional_user_id) ?? 0) + 1,
      );
    }

    const enriched = await Promise.all(
      memberRows.map(async (row) => {
        let email = '';
        try {
          const { data: authUser } = await admin.auth.admin.getUserById(row.user_id);
          email = authUser?.user?.email ?? '';
        } catch {
          email = '';
        }

        const profileObj = Array.isArray(row.profiles) ? row.profiles[0] : row.profiles;
        const prof = profileObj as
          | {
              full_name?: string | null;
              mobile_number?: string | null;
              city_district?: string | null;
              state?: string | null;
            }
          | null
          | undefined;

        const authStatus =
          row.authorization_status ?? (row.approved ? 'APPROVED' : 'PENDING_AUTHORIZATION');
        const isActive = row.is_active !== false;
        const isL3Authorized =
          Boolean(row.approved) &&
          authStatus === 'APPROVED' &&
          isActive &&
          activeL3UserIds.has(row.user_id);

        return {
          ...row,
          organization_id: orgId,
          organization_name: guard.organization.name,
          email,
          full_name: prof?.full_name ?? null,
          mobile_number: prof?.mobile_number ?? null,
          city_district: prof?.city_district ?? null,
          state: prof?.state ?? null,
          member_role: row.member_role ?? 'pcrn_l3',
          authorization_status: authStatus,
          is_active: isActive,
          is_l3_authorized: isL3Authorized,
          identity_verification_status: row.identity_verification_status ?? 'UNVERIFIED',
          active_cases_count: activeCaseCountByUser.get(row.user_id) ?? 0,
        };
      }),
    );

    return res.json(enriched);
  },
);

// Register / Invite a Level 3 professional into caller's Partner NGO
professionalsRouter.post(
  '/organizations/:orgId/professionals',
  requireRole('ngo', 'admin'),
  async (req, res) => {
    const orgId = String(req.params.orgId);
    if (!uuidParam.safeParse(orgId).success) {
      return res.status(400).json({ error: 'Invalid organization ID' });
    }

    const guard = await assertAuthorizedNgoManager(orgId, req.actor!);
    if (!guard.allowed) {
      return res.status(guard.status).json({ error: guard.error });
    }

    const input = z
      .object({
        full_name: z.string().trim().min(2).max(200),
        email: z.string().trim().email().max(254),
        member_title: z.string().trim().min(2).max(120).optional().default('Child-Welfare Professional'),
        specialization: z.string().trim().max(200).optional(),
        credentials_summary: z.string().trim().max(1000).optional(),
        expires_in_hours: z.number().int().min(1).max(336).optional().default(72),
      })
      .strict()
      .safeParse(req.body);

    if (!input.success) {
      return res.status(400).json({
        error: 'Valid professional registration details are required',
        details: input.error.flatten(),
      });
    }

    const invitedEmail = normalizeEmail(input.data.email);
    const nowIso = new Date().toISOString();

    // Auto-expire past-due pending invites for this email before duplicate check
    await admin
      .from('ngo_professional_invitations')
      .update({ status: 'EXPIRED' })
      .eq('organization_id', orgId)
      .eq('invited_email', invitedEmail)
      .eq('status', 'PENDING')
      .lte('expires_at', nowIso);

    const { data: existingPending, error: dupErr } = await admin
      .from('ngo_professional_invitations')
      .select('id,status,expires_at')
      .eq('organization_id', orgId)
      .eq('invited_email', invitedEmail)
      .eq('status', 'PENDING')
      .maybeSingle();

    if (dupErr) return res.status(400).json({ error: sanitizeError(dupErr) });
    if (existingPending) {
      return res.status(409).json({
        error: 'An active pending invitation already exists for this email address in your NGO',
      });
    }

    const existingUserId = await findExistingUserIdByEmail(invitedEmail);
    if (existingUserId) {
      const { data: existingMember, error: existingMemberErr } = await admin
        .from('organization_members')
        .select('user_id,approved,authorization_status,is_active')
        .eq('organization_id', orgId)
        .eq('user_id', existingUserId)
        .maybeSingle();
      if (existingMemberErr) return res.status(400).json({ error: sanitizeError(existingMemberErr) });

      if (existingMember) {
        const status = existingMember.authorization_status ?? (existingMember.approved ? 'APPROVED' : 'PENDING_AUTHORIZATION');
        if (status === 'APPROVED' && existingMember.approved) {
          return res.status(409).json({
            error: 'This user is already an authorized member of your NGO',
          });
        }
        if (status === 'PENDING_AUTHORIZATION') {
          return res.status(409).json({
            error: 'This user already has a pending authorization request awaiting NGO review',
          });
        }
      }
    }

    const { rawToken, tokenHash } = generateInvitationToken();
    const expiresAt = new Date(
      Date.now() + input.data.expires_in_hours * 60 * 60 * 1000,
    ).toISOString();
    const deliveryChannel = existingUserId ? 'IN_APP_NOTIFICATION_AND_LINK' : 'MANUAL_LINK_ONLY';
    const deliveryStatus = existingUserId ? 'IN_APP_NOTIFIED' : 'LINK_GENERATED';

    const { data: created, error: createErr } = await admin
      .from('ngo_professional_invitations')
      .insert({
        organization_id: orgId,
        invited_by: req.actor!.id,
        invited_email: invitedEmail,
        invited_name: input.data.full_name,
        invited_user_id: existingUserId,
        member_title: input.data.member_title,
        specialization: input.data.specialization ?? null,
        credentials_summary: input.data.credentials_summary ?? null,
        token_hash: tokenHash,
        status: 'PENDING',
        expires_at: expiresAt,
        delivery_channel: deliveryChannel,
        delivery_status: deliveryStatus,
      })
      .select(SAFE_INVITATION_COLS)
      .single();

    if (createErr) {
      if ((createErr as { code?: string }).code === '23505') {
        return res.status(409).json({
          error: 'An active pending invitation already exists for this email address in your NGO',
        });
      }
      return res.status(400).json({ error: sanitizeError(createErr) });
    }

    if (existingUserId) {
      await notifyOne(existingUserId, {
        title: 'Partner NGO Level 3 Invitation',
        body: `${guard.organization.name} invited you to join as ${input.data.member_title}. Sign in and open your Level 3 invitation portal to respond.`,
        type: 'L3_INVITATION_RECEIVED',
      });
    }

    await audit(req.actor!.id, 'L3_INVITATION_CREATED', 'organization', orgId, {
      invitation_id: created.id,
      invited_email_masked: maskEmail(invitedEmail),
      existing_user_found: Boolean(existingUserId),
      delivery_status: deliveryStatus,
    });

    return res.status(201).json({
      invitation: created,
      invite_token: rawToken,
      invite_path: `/l3/invite?token=${encodeURIComponent(rawToken)}`,
      delivery_channel: deliveryChannel,
      delivery_status: deliveryStatus,
      delivery_notice:
        'External email/SMS delivery is not configured in this environment. Share this one-time link directly with the invited professional. In-app notification was sent if a matching NIRIKSHAN account already exists.',
    });
  },
);

// List invitations for caller's Partner NGO (token_hash is NEVER returned)
professionalsRouter.get(
  '/organizations/:orgId/invitations',
  requireRole('ngo', 'admin'),
  async (req, res) => {
    const orgId = String(req.params.orgId);
    if (!uuidParam.safeParse(orgId).success) {
      return res.status(400).json({ error: 'Invalid organization ID' });
    }

    const guard = await assertAuthorizedNgoManager(orgId, req.actor!);
    if (!guard.allowed) {
      return res.status(guard.status).json({ error: guard.error });
    }

    const nowIso = new Date().toISOString();
    await admin
      .from('ngo_professional_invitations')
      .update({ status: 'EXPIRED' })
      .eq('organization_id', orgId)
      .eq('status', 'PENDING')
      .lte('expires_at', nowIso);

    const { data, error } = await admin
      .from('ngo_professional_invitations')
      .select(SAFE_INVITATION_COLS)
      .eq('organization_id', orgId)
      .order('created_at', { ascending: false })
      .limit(200);

    if (error) return res.status(400).json({ error: sanitizeError(error) });
    return res.json(data ?? []);
  },
);

// Revoke a pending invitation inside caller's Partner NGO
professionalsRouter.post(
  '/organizations/:orgId/invitations/:invitationId/revoke',
  requireRole('ngo', 'admin'),
  async (req, res) => {
    const orgId = String(req.params.orgId);
    const invitationId = String(req.params.invitationId);
    if (!uuidParam.safeParse(orgId).success || !uuidParam.safeParse(invitationId).success) {
      return res.status(400).json({ error: 'Invalid organization or invitation ID' });
    }

    const guard = await assertAuthorizedNgoManager(orgId, req.actor!);
    if (!guard.allowed) {
      return res.status(guard.status).json({ error: guard.error });
    }

    const input = z
      .object({ reason: z.string().trim().max(500).optional() })
      .strict()
      .safeParse(req.body ?? {});
    if (!input.success) {
      return res.status(400).json({ error: 'Invalid revocation payload' });
    }

    const { data: existing, error: fetchErr } = await admin
      .from('ngo_professional_invitations')
      .select(SAFE_INVITATION_COLS)
      .eq('id', invitationId)
      .eq('organization_id', orgId)
      .maybeSingle();

    if (fetchErr) return res.status(400).json({ error: sanitizeError(fetchErr) });
    if (!existing) return res.status(404).json({ error: 'Invitation not found for this organization' });
    if (existing.status !== 'PENDING') {
      return res.status(409).json({
        error: `Only pending invitations can be revoked (current status: ${existing.status})`,
      });
    }

    const reason = input.data.reason || 'Revoked by Partner NGO representative';
    const { data: updated, error: updErr } = await admin
      .from('ngo_professional_invitations')
      .update({
        status: 'REVOKED',
        revoked_by: req.actor!.id,
        revoked_at: new Date().toISOString(),
        revocation_reason: reason,
      })
      .eq('id', invitationId)
      .eq('organization_id', orgId)
      .eq('status', 'PENDING')
      .select(SAFE_INVITATION_COLS)
      .maybeSingle();

    if (updErr) return res.status(400).json({ error: sanitizeError(updErr) });
    if (!updated) return res.status(409).json({ error: 'Invitation status changed concurrently' });

    if (updated.invited_user_id) {
      await notifyOne(updated.invited_user_id, {
        title: 'Invitation withdrawn',
        body: `${guard.organization.name} withdrew your Level 3 professional invitation.`,
        type: 'L3_INVITATION_REVOKED',
      });
    }

    await audit(req.actor!.id, 'L3_INVITATION_REVOKED', 'organization', orgId, {
      invitation_id: invitationId,
      reason,
    });
    return res.json(updated);
  },
);

// Partner NGO authorizes, rejects, deactivates, or revokes a team professional
professionalsRouter.patch(
  '/organizations/:orgId/professionals/:userId',
  requireRole('ngo', 'admin'),
  async (req, res) => {
    const orgId = String(req.params.orgId);
    const targetUserId = String(req.params.userId);
    if (!uuidParam.safeParse(orgId).success || !uuidParam.safeParse(targetUserId).success) {
      return res.status(400).json({ error: 'Invalid organization or user ID' });
    }

    const guard = await assertAuthorizedNgoManager(orgId, req.actor!);
    if (!guard.allowed) {
      return res.status(guard.status).json({ error: guard.error });
    }

    const input = z
      .object({
        decision: z.enum(['AUTHORIZE', 'REJECT', 'REVOKE', 'SET_ACTIVE']),
        is_active: z.boolean().optional(),
        member_title: z.string().trim().min(2).max(120).optional(),
        specialization: z.string().trim().max(200).optional(),
        reason: z.string().trim().max(500).optional(),
      })
      .strict()
      .safeParse(req.body);
    if (!input.success) {
      return res.status(400).json({ error: 'Invalid professional authorization request', details: input.error.flatten() });
    }

    const { data: existingMember, error: memErr } = await admin
      .from('organization_members')
      .select(
        'organization_id,user_id,member_title,member_role,approved,authorization_status,is_active,identity_verification_status,specialization',
      )
      .eq('organization_id', orgId)
      .eq('user_id', targetUserId)
      .maybeSingle();

    if (memErr) return res.status(400).json({ error: sanitizeError(memErr) });
    if (!existingMember) {
      return res.status(404).json({
        error: 'Professional membership record was not found for this organization',
      });
    }

    if (
      targetUserId === req.actor!.id &&
      existingMember.member_role === 'ngo_admin' &&
      ['REVOKE', 'REJECT'].includes(input.data.decision)
    ) {
      return res.status(409).json({
        error: 'Cannot revoke primary NGO representative membership from professional team controls',
      });
    }

    const transition = validateAuthorizationTransition(
      existingMember.authorization_status ?? (existingMember.approved ? 'APPROVED' : 'PENDING_AUTHORIZATION'),
      input.data.decision,
    );
    if (!transition.ok) {
      return res.status(transition.status).json({ error: transition.error });
    }

    const nowIso = new Date().toISOString();

    if (input.data.decision === 'AUTHORIZE') {
      const { data: updatedMember, error: updErr } = await admin
        .from('organization_members')
        .update({
          approved: true,
          authorization_status: 'APPROVED',
          is_active: true,
          member_role: 'pcrn_l3',
          member_title: input.data.member_title ?? existingMember.member_title ?? 'Child-Welfare Professional',
          specialization: input.data.specialization ?? existingMember.specialization ?? null,
          authorized_by: req.actor!.id,
          authorized_at: nowIso,
          revoked_by: null,
          revoked_at: null,
          revocation_reason: null,
        })
        .eq('organization_id', orgId)
        .eq('user_id', targetUserId)
        .select(
          'organization_id,user_id,member_title,member_role,approved,authorization_status,is_active,identity_verification_status,specialization,authorized_at',
        )
        .single();
      if (updErr) return res.status(400).json({ error: sanitizeError(updErr) });

      const { error: roleErr } = await admin.from('user_roles').upsert(
        {
          user_id: targetUserId,
          role: 'pcrn_l3',
          is_active: true,
          approval_status: 'APPROVED',
          approved_by: req.actor!.id,
          approved_at: nowIso,
        },
        { onConflict: 'user_id,role' },
      );
      if (roleErr) return res.status(500).json({ error: 'Unable to activate Level 3 role' });

      const { data: existingRp } = await admin
        .from('responder_profiles')
        .select('user_id,organization_id')
        .eq('user_id', targetUserId)
        .maybeSingle();
      if (existingRp) {
        await admin
          .from('responder_profiles')
          .update({
            approved: true,
            active: true,
            ...(existingRp.organization_id ? {} : { organization_id: orgId }),
          })
          .eq('user_id', targetUserId);
      } else {
        await admin.from('responder_profiles').insert({
          user_id: targetUserId,
          organization_id: orgId,
          approved: true,
          active: true,
          response_radius_km: 15,
        });
      }

      await notifyOne(targetUserId, {
        title: 'Level 3 Authorization Approved',
        body: `${guard.organization.name} has authorized your Level 3 professional account. You can now receive direct case assignments from this NGO.`,
        type: 'L3_AUTHORIZED',
      });
      await audit(req.actor!.id, 'L3_PROFESSIONAL_AUTHORIZED', 'organization', orgId, {
        professional_user_id: targetUserId,
      });
      return res.json(updatedMember);
    }

    if (input.data.decision === 'REJECT') {
      const reason = input.data.reason || 'Application declined by Partner NGO';
      const { data: updatedMember, error: updErr } = await admin
        .from('organization_members')
        .update({
          approved: false,
          authorization_status: 'REJECTED',
          is_active: false,
          revoked_by: req.actor!.id,
          revoked_at: nowIso,
          revocation_reason: reason,
        })
        .eq('organization_id', orgId)
        .eq('user_id', targetUserId)
        .select(
          'organization_id,user_id,member_title,member_role,approved,authorization_status,is_active,revoked_at,revocation_reason',
        )
        .single();
      if (updErr) return res.status(400).json({ error: sanitizeError(updErr) });

      await syncUserL3GlobalRoleFromAffiliations(targetUserId);
      await notifyOne(targetUserId, {
        title: 'Level 3 Authorization Not Approved',
        body: `${guard.organization.name} did not approve your Level 3 professional application.`,
        type: 'L3_REJECTED',
      });
      await audit(req.actor!.id, 'L3_PROFESSIONAL_REJECTED', 'organization', orgId, {
        professional_user_id: targetUserId,
        reason,
      });
      return res.json(updatedMember);
    }

    if (input.data.decision === 'REVOKE') {
      const reason = input.data.reason || 'Authorization revoked by Partner NGO';
      const { data: updatedMember, error: updErr } = await admin
        .from('organization_members')
        .update({
          approved: false,
          authorization_status: 'REVOKED',
          is_active: false,
          revoked_by: req.actor!.id,
          revoked_at: nowIso,
          revocation_reason: reason,
        })
        .eq('organization_id', orgId)
        .eq('user_id', targetUserId)
        .select(
          'organization_id,user_id,member_title,member_role,approved,authorization_status,is_active,revoked_at,revocation_reason',
        )
        .single();
      if (updErr) return res.status(400).json({ error: sanitizeError(updErr) });

      // Revoke active case assignments for this professional under this NGO and preserve history
      const { data: revokedAssignments } = await admin
        .from('ngo_professional_assignments')
        .update({
          status: 'REVOKED',
          reassignment_reason: reason,
        })
        .eq('organization_id', orgId)
        .eq('professional_user_id', targetUserId)
        .eq('status', 'ACTIVE')
        .select('id,case_id');

      if (revokedAssignments && revokedAssignments.length > 0) {
        await admin.from('ngo_professional_assignment_history').insert(
          revokedAssignments.map((a) => ({
            assignment_id: a.id,
            case_id: a.case_id,
            organization_id: orgId,
            previous_professional_user_id: targetUserId,
            new_professional_user_id: null,
            changed_by: req.actor!.id,
            action: 'REVOKED',
            reason,
          })),
        );
      }

      await syncUserL3GlobalRoleFromAffiliations(targetUserId);
      await notifyOne(targetUserId, {
        title: 'Level 3 Authorization Revoked',
        body: `Your Level 3 professional authorization under ${guard.organization.name} has been revoked.`,
        type: 'L3_REVOKED',
      });
      await audit(req.actor!.id, 'L3_PROFESSIONAL_REVOKED', 'organization', orgId, {
        professional_user_id: targetUserId,
        revoked_assignments: (revokedAssignments ?? []).length,
        reason,
      });
      return res.json({
        ...updatedMember,
        revoked_assignments_count: (revokedAssignments ?? []).length,
      });
    }

    // SET_ACTIVE
    if (typeof input.data.is_active !== 'boolean') {
      return res.status(400).json({ error: 'is_active boolean is required when decision is SET_ACTIVE' });
    }

    const { data: updatedMember, error: updErr } = await admin
      .from('organization_members')
      .update({
        is_active: input.data.is_active,
        ...(input.data.member_title ? { member_title: input.data.member_title } : {}),
        ...(input.data.specialization !== undefined ? { specialization: input.data.specialization } : {}),
      })
      .eq('organization_id', orgId)
      .eq('user_id', targetUserId)
      .select(
        'organization_id,user_id,member_title,member_role,approved,authorization_status,is_active,specialization',
      )
      .single();
    if (updErr) return res.status(400).json({ error: sanitizeError(updErr) });

    if (input.data.is_active) {
      await admin.from('user_roles').upsert(
        {
          user_id: targetUserId,
          role: 'pcrn_l3',
          is_active: true,
          approval_status: 'APPROVED',
          approved_by: req.actor!.id,
          approved_at: nowIso,
        },
        { onConflict: 'user_id,role' },
      );
      await admin.from('responder_profiles').update({ active: true }).eq('user_id', targetUserId);
    } else {
      await syncUserL3GlobalRoleFromAffiliations(targetUserId);
    }

    await notifyOne(targetUserId, {
      title: input.data.is_active ? 'Professional status activated' : 'Professional status paused',
      body: input.data.is_active
        ? `${guard.organization.name} marked your Level 3 status as active.`
        : `${guard.organization.name} paused your active duty status.`,
      type: 'L3_STATUS_UPDATED',
    });
    await audit(req.actor!.id, 'L3_PROFESSIONAL_STATUS_UPDATED', 'organization', orgId, {
      professional_user_id: targetUserId,
      is_active: input.data.is_active,
    });
    return res.json(updatedMember);
  },
);

// Authenticated user self-service: view own pending/past invitations + NGO affiliations
professionalsRouter.get('/l3/invitations/mine', async (req, res) => {
  const userId = req.actor!.id;
  const email = await resolveActorEmail(req.actor!);
  const nowIso = new Date().toISOString();

  if (email) {
    const safeEmail = email.replace(/[,()]/g, '');
    await admin
      .from('ngo_professional_invitations')
      .update({ status: 'EXPIRED' })
      .eq('status', 'PENDING')
      .lte('expires_at', nowIso)
      .or(`invited_user_id.eq.${userId},invited_email.eq.${safeEmail}`);
  } else {
    await admin
      .from('ngo_professional_invitations')
      .update({ status: 'EXPIRED' })
      .eq('status', 'PENDING')
      .lte('expires_at', nowIso)
      .eq('invited_user_id', userId);
  }

  let query = admin
    .from('ngo_professional_invitations')
    .select(
      `${SAFE_INVITATION_COLS},organizations(id,name,state_district,approval_status,is_active)`,
    )
    .order('created_at', { ascending: false })
    .limit(50);

  if (email) {
    const safeEmail = email.replace(/[,()]/g, '');
    query = query.or(`invited_user_id.eq.${userId},invited_email.eq.${safeEmail}`);
  } else {
    query = query.eq('invited_user_id', userId);
  }

  const [{ data: invitations, error }, affiliations] = await Promise.all([
    query,
    getUserProfessionalAffiliations(userId),
  ]);
  if (error) return res.status(400).json({ error: sanitizeError(error) });

  return res.json({
    invitations: (invitations ?? []).map((inv) => {
      const rawOrg = Array.isArray(inv.organizations) ? inv.organizations[0] : inv.organizations;
      const org = rawOrg as { name?: string; state_district?: string } | null | undefined;
      return {
        ...inv,
        organization_name: org?.name ?? 'Partner NGO',
        organization_location: org?.state_district ?? null,
      };
    }),
    affiliations,
  });
});

// Authenticated user accepts a valid Partner NGO invitation -> PENDING_AUTHORIZATION (never auto-activates!)
professionalsRouter.post('/l3/invitations/accept', async (req, res) => {
  const input = z
    .object({
      token: z.string().trim().min(16).max(256),
      full_name: z.string().trim().min(2).max(200).optional(),
      specialization: z.string().trim().max(200).optional(),
      credentials_summary: z.string().trim().max(1000).optional(),
      simulated_digilocker_ack: z.boolean().optional().default(false),
    })
    .strict()
    .safeParse(req.body);
  if (!input.success) {
    return res.status(400).json({ error: 'Valid invitation acceptance details are required' });
  }

  const tokenHash = hashInvitationToken(input.data.token);
  const { data: inv, error: invErr } = await admin
    .from('ngo_professional_invitations')
    .select(
      `${SAFE_INVITATION_COLS},organizations(id,name,organization_type,approval_status,is_active)`,
    )
    .eq('token_hash', tokenHash)
    .maybeSingle();

  if (invErr) return res.status(400).json({ error: sanitizeError(invErr) });
  if (!inv) return res.status(404).json({ error: 'Invitation token is invalid or not found' });

  const state = evaluateInvitationState(inv);
  if (state === 'REVOKED') {
    return res.status(410).json({ error: 'This invitation has been revoked by the Partner NGO' });
  }
  if (state === 'ACCEPTED') {
    return res.status(409).json({
      error: 'This invitation has already been accepted and cannot be reused',
    });
  }
  if (state === 'DECLINED') {
    return res.status(409).json({ error: 'This invitation was already declined' });
  }
  if (state === 'EXPIRED') {
    if (inv.status === 'PENDING') {
      await admin
        .from('ngo_professional_invitations')
        .update({ status: 'EXPIRED' })
        .eq('id', inv.id)
        .eq('status', 'PENDING');
    }
    return res.status(410).json({ error: 'This invitation has expired. Ask your Partner NGO to issue a new one.' });
  }

  const actorEmail = await resolveActorEmail(req.actor!);
  if (
    !actorEmail ||
    actorEmail !== normalizeEmail(inv.invited_email) ||
    (inv.invited_user_id && inv.invited_user_id !== req.actor!.id)
  ) {
    return res.status(403).json({
      error: 'This invitation is bound to a different account email and cannot be accepted here',
    });
  }

  const rawOrg = Array.isArray(inv.organizations) ? inv.organizations[0] : inv.organizations;
  const org = rawOrg as
    | { id?: string; name?: string; organization_type?: string; approval_status?: string; is_active?: boolean | null }
    | null
    | undefined;
  if (!org || org.organization_type !== 'NGO' || org.approval_status !== 'APPROVED' || org.is_active === false) {
    return res.status(409).json({ error: 'The inviting Partner NGO is not currently active or approved' });
  }

  const nowIso = new Date().toISOString();
  const { data: claimedInv, error: claimErr } = await admin
    .from('ngo_professional_invitations')
    .update({
      status: 'ACCEPTED',
      accepted_at: nowIso,
      accepted_by: req.actor!.id,
      invited_user_id: req.actor!.id,
    })
    .eq('id', inv.id)
    .eq('status', 'PENDING')
    .select('id')
    .maybeSingle();

  if (claimErr) return res.status(400).json({ error: sanitizeError(claimErr) });
  if (!claimedInv) {
    return res.status(409).json({ error: 'This invitation has already been processed and cannot be reused' });
  }

  if (input.data.full_name) {
    await admin.from('profiles').update({ full_name: input.data.full_name }).eq('id', req.actor!.id);
  }

  // Strictly distinguish simulated DigiLocker identity acknowledgement from live verification AND NGO authorization
  const identityStatus = input.data.simulated_digilocker_ack ? 'SIMULATED_DIGILOCKER' : 'UNVERIFIED';

  const { data: existingMember } = await admin
    .from('organization_members')
    .select('user_id')
    .eq('organization_id', inv.organization_id)
    .eq('user_id', req.actor!.id)
    .maybeSingle();

  const memberPayload = {
    member_title: inv.member_title,
    member_role: 'pcrn_l3' as const,
    approved: false,
    authorization_status: 'PENDING_AUTHORIZATION' as const,
    is_active: false,
    identity_verification_status: identityStatus,
    specialization: input.data.specialization ?? inv.specialization ?? null,
    credentials_summary: input.data.credentials_summary ?? inv.credentials_summary ?? null,
    authorized_by: null,
    authorized_at: null,
    revoked_by: null,
    revoked_at: null,
    revocation_reason: null,
  };

  const memberMutation = existingMember
    ? await admin
        .from('organization_members')
        .update(memberPayload)
        .eq('organization_id', inv.organization_id)
        .eq('user_id', req.actor!.id)
    : await admin.from('organization_members').insert({
        organization_id: inv.organization_id,
        user_id: req.actor!.id,
        ...memberPayload,
      });

  if (memberMutation.error) {
    return res.status(400).json({ error: sanitizeError(memberMutation.error) });
  }

  // Record PENDING pcrn_l3 application only if the user does not already hold an active approved L3 role elsewhere
  const { data: existingL3Role } = await admin
    .from('user_roles')
    .select('is_active,approval_status')
    .eq('user_id', req.actor!.id)
    .eq('role', 'pcrn_l3')
    .maybeSingle();

  const alreadyActiveL3 = Boolean(
    existingL3Role && existingL3Role.is_active === true && existingL3Role.approval_status === 'APPROVED',
  );
  if (!alreadyActiveL3) {
    await admin.from('user_roles').upsert(
      {
        user_id: req.actor!.id,
        role: 'pcrn_l3',
        is_active: false,
        approval_status: 'PENDING',
      },
      { onConflict: 'user_id,role' },
    );
  }

  // Notify approved NGO representatives of inv.organization_id to review and authorize
  const { data: orgOfficers } = await admin
    .from('organization_members')
    .select('user_id,member_role,is_active,authorization_status')
    .eq('organization_id', inv.organization_id)
    .eq('approved', true);

  const officerIds = (orgOfficers ?? [])
    .filter((o) => o.member_role !== 'pcrn_l3' && isAuthorizedActiveMember(o))
    .map((o) => o.user_id);

  if (officerIds.length > 0) {
    await notifyMany(officerIds, {
      title: 'Level 3 Authorization Required',
      body: `${input.data.full_name ?? inv.invited_name} accepted the Level 3 invitation for ${org.name ?? 'your NGO'} and awaits explicit NGO authorization.`,
      type: 'L3_AUTHORIZATION_REQUIRED',
    });
  }

  await audit(req.actor!.id, 'L3_INVITATION_ACCEPTED', 'organization', inv.organization_id, {
    invitation_id: inv.id,
    identity_verification_status: identityStatus,
  });

  return res.json({
    invitation_id: inv.id,
    organization_id: inv.organization_id,
    organization_name: org.name ?? 'Partner NGO',
    authorization_status: 'PENDING_AUTHORIZATION',
    authorization_required: true,
    identity_verification_status: identityStatus,
    message:
      'Invitation accepted. Partner NGO authorization is still required before Level 3 case access is activated.',
  });
});

// Authenticated intended recipient declines an invitation
professionalsRouter.post('/l3/invitations/decline', async (req, res) => {
  const input = z
    .object({
      token: z.string().trim().min(16).max(256).optional(),
      invitation_id: z.string().uuid().optional(),
    })
    .strict()
    .refine((v) => Boolean(v.token || v.invitation_id), {
      message: 'Provide an invitation token or invitation_id',
    })
    .safeParse(req.body);
  if (!input.success) {
    return res.status(400).json({ error: 'Invitation token or ID is required' });
  }

  let query = admin.from('ngo_professional_invitations').select(SAFE_INVITATION_COLS);
  if (input.data.token) {
    query = query.eq('token_hash', hashInvitationToken(input.data.token));
  } else {
    query = query.eq('id', input.data.invitation_id!);
  }

  const { data: inv, error: invErr } = await query.maybeSingle();
  if (invErr) return res.status(400).json({ error: sanitizeError(invErr) });
  if (!inv) return res.status(404).json({ error: 'Invitation not found' });

  const actorEmail = await resolveActorEmail(req.actor!);
  if (
    !actorEmail ||
    actorEmail !== normalizeEmail(inv.invited_email) ||
    (inv.invited_user_id && inv.invited_user_id !== req.actor!.id)
  ) {
    return res.status(403).json({ error: 'You cannot decline an invitation meant for another account' });
  }

  if (inv.status !== 'PENDING') {
    return res.status(409).json({ error: `Invitation cannot be declined from status ${inv.status}` });
  }

  const { data: declined, error: decErr } = await admin
    .from('ngo_professional_invitations')
    .update({ status: 'DECLINED', declined_at: new Date().toISOString() })
    .eq('id', inv.id)
    .eq('status', 'PENDING')
    .select(SAFE_INVITATION_COLS)
    .maybeSingle();

  if (decErr) return res.status(400).json({ error: sanitizeError(decErr) });
  if (!declined) return res.status(409).json({ error: 'Invitation already processed' });

  await audit(req.actor!.id, 'L3_INVITATION_DECLINED', 'organization', inv.organization_id, {
    invitation_id: inv.id,
  });
  return res.json(declined);
});

// List active + historical L3 case assignments & history for caller's NGO
professionalsRouter.get(
  '/organizations/:orgId/case-assignments',
  requireRole('ngo', 'admin'),
  async (req, res) => {
    const orgId = String(req.params.orgId);
    if (!uuidParam.safeParse(orgId).success) {
      return res.status(400).json({ error: 'Invalid organization ID' });
    }

    const guard = await assertAuthorizedNgoManager(orgId, req.actor!);
    if (!guard.allowed) {
      return res.status(guard.status).json({ error: guard.error });
    }

    const [{ data: assignments, error: aErr }, { data: history, error: hErr }] = await Promise.all([
      admin
        .from('ngo_professional_assignments')
        .select(
          'id,case_id,organization_id,professional_user_id,assigned_by,notes,status,reassigned_from_user_id,reassignment_reason,created_at,updated_at',
        )
        .eq('organization_id', orgId)
        .order('created_at', { ascending: false })
        .limit(200),
      admin
        .from('ngo_professional_assignment_history')
        .select(
          'id,assignment_id,case_id,organization_id,previous_professional_user_id,new_professional_user_id,changed_by,action,reason,created_at',
        )
        .eq('organization_id', orgId)
        .order('created_at', { ascending: false })
        .limit(300),
    ]);

    if (aErr || hErr) {
      return res.status(400).json({ error: sanitizeError(aErr ?? hErr) });
    }

    const userIds = [
      ...new Set([
        ...(assignments ?? []).map((a) => a.professional_user_id),
        ...(history ?? []).flatMap((h) => [
          h.previous_professional_user_id,
          h.new_professional_user_id,
          h.changed_by,
        ]),
      ].filter((id): id is string => Boolean(id))),
    ];

    const [{ data: profileRows }, { data: memberRows }] =
      userIds.length > 0
        ? await Promise.all([
            admin.from('profiles').select('id,full_name').in('id', userIds),
            admin
              .from('organization_members')
              .select('user_id,member_title')
              .eq('organization_id', orgId)
              .in('user_id', userIds),
          ])
        : [{ data: [] }, { data: [] }];

    const nameById = new Map((profileRows ?? []).map((p) => [p.id, p.full_name]));
    const titleById = new Map((memberRows ?? []).map((m) => [m.user_id, m.member_title]));

    return res.json({
      assignments: (assignments ?? []).map((a) => ({
        ...a,
        professional_name: nameById.get(a.professional_user_id) ?? 'Level 3 Professional',
        professional_title: titleById.get(a.professional_user_id) ?? 'Child-Welfare Professional',
      })),
      history: (history ?? []).map((h) => ({
        ...h,
        previous_professional_name: h.previous_professional_user_id
          ? (nameById.get(h.previous_professional_user_id) ?? 'Professional')
          : null,
        new_professional_name: h.new_professional_user_id
          ? (nameById.get(h.new_professional_user_id) ?? 'Professional')
          : null,
        changed_by_name: nameById.get(h.changed_by) ?? 'NGO Officer',
      })),
    });
  },
);

// Partner NGO directly assigns one of its own authorized active L3 professionals to an accepted verified case
professionalsRouter.post('/cases/:id/assign-professional', requireRole('ngo'), async (req, res) => {
  const caseId = String(req.params.id);
  const input = z
    .object({
      organization_id: z.string().uuid(),
      professional_user_id: z.string().uuid(),
      notes: z.string().trim().max(2000).optional(),
    })
    .safeParse(req.body);
  if (!input.success) return res.status(400).json({ error: 'Invalid assignment data' });

  const guard = await assertAuthorizedNgoManager(input.data.organization_id, req.actor!);
  if (!guard.allowed) {
    return res.status(guard.status).json({ error: guard.error });
  }

  // Verify the caller holds an ACCEPTED NGO assignment on this case
  const { data: acceptedCaseAssignment } = await admin
    .from('case_assignments')
    .select('id,organization_id')
    .eq('case_id', caseId)
    .eq('responder_id', req.actor!.id)
    .eq('assistance_type', 'NGO')
    .eq('status', 'ACCEPTED')
    .maybeSingle();

  const acceptedOrgId = (acceptedCaseAssignment as { organization_id?: string | null } | null)?.organization_id;
  if (
    !acceptedCaseAssignment ||
    (acceptedOrgId && acceptedOrgId !== input.data.organization_id)
  ) {
    return res
      .status(403)
      .json({ error: 'Your organization does not hold an accepted assignment on this case' });
  }

  const profCheck = await verifyAssignableL3Professional(
    input.data.organization_id,
    input.data.professional_user_id,
  );
  if (!profCheck.ok) {
    return res.status(profCheck.status).json({ error: profCheck.error });
  }

  const { data: assist } = await admin
    .from('case_assistance')
    .select('case_id')
    .eq('case_id', caseId)
    .eq('assistance_type', 'NGO')
    .maybeSingle();
  if (!assist) {
    return res.status(403).json({ error: 'This case does not have an NGO assistance request' });
  }

  const { data: caseRow } = await admin.from('cases').select('status').eq('id', caseId).maybeSingle();
  if (
    !caseRow ||
    !['VERIFIED', 'ORG_PENDING', 'INTERVENTION', 'FOLLOW_UP'].includes(caseRow.status)
  ) {
    return res.status(409).json({ error: 'Case is not ready for professional assignment' });
  }
  if (!(await hasCurrentHumanVerification(caseId))) {
    return res
      .status(409)
      .json({ error: 'A current PCRN verification is required before professional assignment' });
  }

  const { data: existingActive } = await admin
    .from('ngo_professional_assignments')
    .select('id,status,professional_user_id')
    .eq('case_id', caseId)
    .eq('organization_id', input.data.organization_id)
    .eq('status', 'ACTIVE')
    .maybeSingle();
  if (existingActive) {
    return res.status(409).json({
      error: 'An active professional is already assigned to this case. Use reassignment to change the assigned professional.',
    });
  }

  const { data, error } = await admin
    .from('ngo_professional_assignments')
    .insert({
      case_id: caseId,
      organization_id: input.data.organization_id,
      professional_user_id: input.data.professional_user_id,
      assigned_by: req.actor!.id,
      notes: input.data.notes ?? null,
      status: 'ACTIVE',
    })
    .select('id,case_id,organization_id,professional_user_id,status,notes,created_at')
    .single();
  if (error) return res.status(400).json({ error: sanitizeError(error) });

  await admin.from('ngo_professional_assignment_history').insert({
    assignment_id: data.id,
    case_id: caseId,
    organization_id: input.data.organization_id,
    previous_professional_user_id: null,
    new_professional_user_id: input.data.professional_user_id,
    changed_by: req.actor!.id,
    action: 'ASSIGNED',
    reason: input.data.notes ?? 'Assigned directly by Partner NGO',
  });

  await admin.from('case_status_history').insert({
    case_id: caseId,
    status: caseRow.status,
    changed_by: req.actor!.id,
    note: `Partner NGO (${guard.organization.name}) assigned an authorized Level 3 professional`,
  });

  await notifyOne(input.data.professional_user_id, {
    case_id: caseId,
    title: 'New Level 3 Case Assignment',
    body: `${guard.organization.name} assigned you to a verified child-welfare case.`,
    type: 'PROFESSIONAL_ASSIGNMENT',
  });

  await audit(req.actor!.id, 'PROFESSIONAL_ASSIGNED', 'case', caseId, {
    assignment_id: data.id,
    organization_id: input.data.organization_id,
    professional_user_id: input.data.professional_user_id,
  });
  return res.status(201).json(data);
});

// Partner NGO audited reassignment / note update for an existing professional assignment
professionalsRouter.patch(
  '/cases/:id/assign-professional/:assignmentId',
  requireRole('ngo'),
  async (req, res) => {
    const caseId = String(req.params.id);
    const assignmentId = String(req.params.assignmentId);
    if (!uuidParam.safeParse(assignmentId).success) {
      return res.status(400).json({ error: 'Invalid assignment ID' });
    }

    const input = z
      .object({
        professional_user_id: z.string().uuid().optional(),
        notes: z.string().trim().max(2000).optional(),
        reason: z.string().trim().max(500).optional(),
      })
      .strict()
      .safeParse(req.body);
    if (!input.success) return res.status(400).json({ error: 'Invalid update data' });

    const { data: existing, error: fetchErr } = await admin
      .from('ngo_professional_assignments')
      .select('id,case_id,organization_id,professional_user_id,status,notes')
      .eq('id', assignmentId)
      .eq('case_id', caseId)
      .maybeSingle();
    if (fetchErr) return res.status(400).json({ error: sanitizeError(fetchErr) });
    if (!existing) return res.status(404).json({ error: 'Assignment not found' });

    const guard = await assertAuthorizedNgoManager(existing.organization_id, req.actor!);
    if (!guard.allowed) {
      return res.status(guard.status).json({ error: guard.error });
    }

    // Must still hold ACCEPTED NGO assignment
    const { data: acceptedCaseAssignment } = await admin
      .from('case_assignments')
      .select('id,organization_id')
      .eq('case_id', caseId)
      .eq('responder_id', req.actor!.id)
      .eq('assistance_type', 'NGO')
      .eq('status', 'ACCEPTED')
      .maybeSingle();
    const acceptedOrgId = (acceptedCaseAssignment as { organization_id?: string | null } | null)?.organization_id;
    if (
      !acceptedCaseAssignment ||
      (acceptedOrgId && acceptedOrgId !== existing.organization_id)
    ) {
      return res
        .status(403)
        .json({ error: 'Your organization does not hold an accepted assignment on this case' });
    }

    const { data: caseRow } = await admin.from('cases').select('status').eq('id', caseId).maybeSingle();
    if (!caseRow || !['VERIFIED', 'ORG_PENDING', 'INTERVENTION', 'FOLLOW_UP'].includes(caseRow.status)) {
      return res.status(409).json({ error: 'Closed or unverified cases cannot be reassigned' });
    }

    const isReassigning =
      Boolean(input.data.professional_user_id) &&
      input.data.professional_user_id !== existing.professional_user_id;

    if (isReassigning) {
      if (!input.data.reason || input.data.reason.length < 3) {
        return res.status(400).json({
          error: 'A reassignment reason (at least 3 characters) is required for audited reassignment',
        });
      }
      const profCheck = await verifyAssignableL3Professional(
        existing.organization_id,
        input.data.professional_user_id!,
      );
      if (!profCheck.ok) {
        return res.status(profCheck.status).json({ error: profCheck.error });
      }
    }

    const updateData: Record<string, unknown> = {
      assigned_by: req.actor!.id,
      status: 'ACTIVE',
    };
    if (isReassigning) {
      updateData.professional_user_id = input.data.professional_user_id;
      updateData.reassigned_from_user_id = existing.professional_user_id;
      updateData.reassignment_reason = input.data.reason;
    }
    if (input.data.notes !== undefined) updateData.notes = input.data.notes;

    const { data, error } = await admin
      .from('ngo_professional_assignments')
      .update(updateData)
      .eq('id', assignmentId)
      .select(
        'id,case_id,organization_id,professional_user_id,reassigned_from_user_id,reassignment_reason,status,notes,updated_at',
      )
      .single();
    if (error) return res.status(400).json({ error: sanitizeError(error) });

    if (isReassigning) {
      await admin.from('ngo_professional_assignment_history').insert({
        assignment_id: assignmentId,
        case_id: caseId,
        organization_id: existing.organization_id,
        previous_professional_user_id: existing.professional_user_id,
        new_professional_user_id: input.data.professional_user_id!,
        changed_by: req.actor!.id,
        action: 'REASSIGNED',
        reason: input.data.reason ?? null,
      });

      await admin.from('case_status_history').insert({
        case_id: caseId,
        status: caseRow.status,
        changed_by: req.actor!.id,
        note: `Partner NGO (${guard.organization.name}) reassigned Level 3 professional (${input.data.reason})`,
      });

      await Promise.all([
        notifyOne(input.data.professional_user_id!, {
          case_id: caseId,
          title: 'New Level 3 Case Assignment',
          body: `${guard.organization.name} assigned you to this child-welfare case.`,
          type: 'PROFESSIONAL_ASSIGNMENT',
        }),
        notifyOne(existing.professional_user_id, {
          case_id: caseId,
          title: 'Case Assignment Reassigned',
          body: `${guard.organization.name} reassigned this case to another authorized Level 3 professional.`,
          type: 'PROFESSIONAL_REASSIGNED',
        }),
      ]);
    }

    await audit(
      req.actor!.id,
      isReassigning ? 'PROFESSIONAL_REASSIGNED' : 'PROFESSIONAL_ASSIGNMENT_UPDATED',
      'case',
      caseId,
      {
        assignment_id: assignmentId,
        organization_id: existing.organization_id,
        ...(isReassigning
          ? {
              previous_professional_user_id: existing.professional_user_id,
              new_professional_user_id: input.data.professional_user_id,
              reason: input.data.reason,
            }
          : {}),
      },
    );
    return res.json(data);
  },
);
