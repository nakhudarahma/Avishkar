import { VERIFICATION_ELIGIBLE_STATUSES } from '../config/constants.js';
import type { Actor, CaseStatus } from '../types/index.js';
import { audit } from '../utils/audit.js';
import { AppError, conflict, forbidden, internal, notFound } from '../utils/errors.js';
import { notifyMany, notifyOne } from '../utils/notify.js';
import { sanitizeError } from '../utils/sanitize-error.js';
import { admin } from '../utils/supabase.js';
import { routeOrganizationsAfterVerification } from './routing.service.js';

export const ALLOWED_TRANSITIONS: Record<CaseStatus, readonly CaseStatus[]> = {
  SUBMITTED: ['PENDING_ROUTING', 'ROUTING', 'CANCELLED'],
  PENDING_ROUTING: ['ROUTING', 'ASSIGNED', 'ACCEPTED', 'CANCELLED'],
  ROUTING: ['ASSIGNED', 'ACCEPTED', 'VERIFICATION', 'CANCELLED'],
  ASSIGNED: ['ACCEPTED', 'VERIFICATION', 'NEEDS_SUPPORT', 'CANCELLED'],
  ACCEPTED: ['VERIFICATION', 'VERIFIED', 'NOT_VERIFIED', 'NEEDS_SUPPORT'],
  VERIFICATION: ['VERIFIED', 'NOT_VERIFIED', 'NEEDS_SUPPORT'],
  NEEDS_SUPPORT: ['VERIFICATION', 'VERIFIED', 'NOT_VERIFIED', 'NEEDS_SUPPORT'],
  VERIFIED: ['ORG_PENDING', 'INTERVENTION', 'CLOSED'],
  ORG_PENDING: ['ORG_PENDING', 'INTERVENTION', 'CLOSED'],
  INTERVENTION: ['INTERVENTION', 'FOLLOW_UP', 'CLOSED'],
  FOLLOW_UP: ['INTERVENTION', 'FOLLOW_UP', 'CLOSED'],
  CLOSED: [],
  NOT_VERIFIED: [],
  CANCELLED: [],
};

export function canTransition(from: CaseStatus, to: CaseStatus): boolean {
  return (ALLOWED_TRANSITIONS[from] ?? []).includes(to);
}

export interface VerificationDecisionInput {
  caseId: string;
  actor: Actor;
  status: 'VERIFIED' | 'NOT_VERIFIED' | 'NEEDS_SUPPORT';
  notes: string;
}

/**
 * Executes PCRN L1 human verification with compensating rollback, atomic L2
 * escalation creation when `NEEDS_SUPPORT` is selected, and gated post-verification
 * organization routing when `VERIFIED` is selected.
 */
export async function recordVerificationDecision({
  caseId,
  actor,
  status,
  notes,
}: VerificationDecisionInput) {
  const { data: assign, error: assignErr } = await admin
    .from('case_assignments')
    .select('id,status,assistance_type')
    .eq('case_id', caseId)
    .eq('responder_id', actor.id)
    .eq('status', 'ACCEPTED')
    .in('assistance_type', ['PCRN'])
    .maybeSingle();

  if (assignErr) throw internal(sanitizeError(assignErr));
  if (!assign) {
    throw forbidden('You do not have an accepted PCRN assignment on this case');
  }

  const { data: caseBefore, error: caseBeforeError } = await admin
    .from('cases')
    .select('id,status,case_code,location_label,reported_by')
    .eq('id', caseId)
    .maybeSingle();
  if (caseBeforeError) throw internal(sanitizeError(caseBeforeError));
  if (!caseBefore) throw notFound('Case not found');

  if (!(VERIFICATION_ELIGIBLE_STATUSES as readonly string[]).includes(caseBefore.status)) {
    throw conflict('Case is no longer awaiting PCRN verification');
  }
  if (!canTransition(caseBefore.status as CaseStatus, status)) {
    throw conflict(`Cannot transition case from ${caseBefore.status} to ${status}`);
  }

  // Insert verification record first (required so DB gate trigger sees VERIFIED row on update)
  const { data: verificationRow, error: verErr } = await admin
    .from('case_verifications')
    .insert({
      case_id: caseId,
      verifier_id: actor.id,
      status,
      notes,
    })
    .select('id,status,created_at')
    .single();
  if (verErr || !verificationRow) {
    throw internal(sanitizeError(verErr));
  }

  // Optimistic guarded case status update
  const { data: statusChange, error: statusErr } = await admin
    .from('cases')
    .update({ status })
    .eq('id', caseId)
    .in('status', [...VERIFICATION_ELIGIBLE_STATUSES])
    .select('id')
    .maybeSingle();

  if (statusErr || !statusChange) {
    // Compensating rollback of the verification row so partial state cannot persist
    await admin.from('case_verifications').delete().eq('id', verificationRow.id);
    if (statusErr) throw internal('Failed to update case status');
    throw conflict('Case changed before verification was recorded');
  }

  const { error: historyError } = await admin.from('case_status_history').insert({
    case_id: caseId,
    status,
    changed_by: actor.id,
    note: `Verification: ${status}`,
  });
  if (historyError) {
    throw internal('Verification was saved, but its history entry could not be recorded');
  }

  // Critical fix: NEEDS_SUPPORT via /verification MUST create an OPEN escalation
  // so the case appears in GET /escalations/queue for PCRN Level 2 review.
  if (status === 'NEEDS_SUPPORT') {
    const { data: existingEscalation } = await admin
      .from('case_escalations')
      .select('id')
      .eq('case_id', caseId)
      .in('status', ['OPEN', 'IN_PROGRESS'])
      .limit(1)
      .maybeSingle();

    if (!existingEscalation) {
      const { error: escErr } = await admin.from('case_escalations').insert({
        case_id: caseId,
        requested_by: actor.id,
        reason: notes,
        status: 'OPEN',
      });
      if (escErr) {
        throw internal('Verification was saved, but the Level 2 escalation could not be created');
      }

      const { data: l2Users } = await admin
        .from('user_roles')
        .select('user_id')
        .eq('role', 'pcrn_l2')
        .eq('is_active', true)
        .eq('approval_status', 'APPROVED');

      const caseLabel = (caseBefore as { case_code?: string | null }).case_code || caseId;
      const areaLabel = (caseBefore as { location_label?: string | null }).location_label
        ? ` (${(caseBefore as { location_label?: string | null }).location_label})`
        : '';
      const allL2Ids = (l2Users ?? []).map((u) => u.user_id).filter(Boolean);
      const otherL2Ids = allL2Ids.filter((uid) => uid !== actor.id);
      const l2Recipients = otherL2Ids.length > 0 ? otherL2Ids : allL2Ids;

      if (l2Recipients.length > 0) {
        await notifyMany(l2Recipients, {
          case_id: caseId,
          title: `Escalation: Level 2 support needed (${caseLabel})`,
          body: `${caseLabel}${areaLabel} was marked as needing Level 2 support. ${notes.slice(0, 200)}`,
          type: 'ESCALATION',
        });
      }
    }
  }

  // Trigger organization routing strictly after VERIFIED
  if (status === 'VERIFIED') {
    const { data: pendingOrgs, error: pendingError } = await admin
      .from('case_assistance')
      .select('assistance_type')
      .eq('case_id', caseId)
      .eq('status', 'PENDING')
      .in('assistance_type', ['NGO', 'HOSPITAL', 'POLICE']);
    if (pendingError) {
      throw new AppError(502, 'Verification saved; organization routing is pending retry');
    }

    if (pendingOrgs && pendingOrgs.length > 0) {
      const pendingTypes = pendingOrgs.map((o) => o.assistance_type as string);
      const { error: routingError } = await routeOrganizationsAfterVerification(
        caseId,
        actor.id,
        pendingTypes,
      );
      if (routingError) {
        throw new AppError(502, 'Verification saved, but organization routing failed');
      }

      const { error: routedHistoryError } = await admin.from('case_status_history').insert({
        case_id: caseId,
        status: 'ORG_PENDING',
        changed_by: actor.id,
        note: `Verified. Organization routing initiated for: ${pendingTypes.join(', ')}`,
      });
      if (routedHistoryError) {
        throw internal('Verification saved, but routing history could not be recorded');
      }

      if (caseBefore.reported_by) {
        await notifyOne(caseBefore.reported_by, {
          case_id: caseId,
          title: 'Case verified',
          body: 'Your case has been verified by a community responder. Appropriate organizations are being notified.',
          type: 'CASE_VERIFIED',
        });
      }
    }
  }

  if (caseBefore.reported_by) {
    const message =
      status === 'VERIFIED'
        ? 'Your report passed PCRN verification.'
        : status === 'NOT_VERIFIED'
          ? 'PCRN review is complete. Please contact support if you need clarification.'
          : 'Your report needs additional review by the PCRN Level 2 team.';
    await notifyOne(caseBefore.reported_by, {
      case_id: caseId,
      title: 'PCRN review updated',
      body: message,
      type: 'CASE_STATUS_UPDATED',
    });
  }

  await audit(actor.id, 'CASE_VERIFIED', 'case', caseId, { status });
  return verificationRow;
}
