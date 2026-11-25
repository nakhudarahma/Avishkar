import { admin } from '../utils/supabase.js';
import { audit } from '../utils/audit.js';
import { notifyMany } from '../utils/notify.js';
import { logger } from '../utils/logger.js';
import { hasCurrentHumanVerification } from './case-access.service.js';
import {
  offerActiveDispatchesToResponder,
  startProgressiveDispatch,
} from './dispatch.service.js';
import type { AssistanceType } from '../types/index.js';

export async function routeInitialPcrn(caseId: string, actorId?: string) {
  const out = await startProgressiveDispatch(caseId, { actorId });
  return { data: out.dispatch, error: out.error };
}

export async function notifyAdminsAndL2RoutingAttention(
  caseId: string,
  title: string,
  body: string,
  auditAction: string,
  actorId: string,
  metadata: Record<string, unknown> = {},
): Promise<void> {
  const { data: roles } = await admin
    .from('user_roles')
    .select('user_id')
    .in('role', ['admin', 'pcrn_l2'])
    .eq('is_active', true)
    .eq('approval_status', 'APPROVED');

  await notifyMany((roles ?? []).map((r) => r.user_id), {
    case_id: caseId,
    title,
    body,
    type: 'CASE_ROUTING_REQUIRED',
  });
  await audit(actorId, auditAction, 'case', caseId, metadata);
}

/**
 * Triggers organization routing strictly after verifying human verification is VERIFIED.
 * Notifies admins & L2 responders if no eligible organization could be matched.
 */
export async function routeOrganizationsAfterVerification(
  caseId: string,
  actorId: string,
  pendingOrgTypes: string[],
): Promise<{ offeredCount: number; error: unknown | null }> {
  if (!(await hasCurrentHumanVerification(caseId))) {
    return {
      offeredCount: 0,
      error: new Error('Human verification is required before organization routing'),
    };
  }

  const orgRouted = await admin.rpc('route_org_assistance', { p_case_id: caseId });
  if (orgRouted.error) {
    return { offeredCount: 0, error: orgRouted.error };
  }

  const offeredCount = Number(orgRouted.data ?? 0);
  if (offeredCount === 0 && pendingOrgTypes.length > 0) {
    await notifyAdminsAndL2RoutingAttention(
      caseId,
      'Verified case needs organization assignment',
      `No eligible available organization matched required services, service area, or availability for: ${pendingOrgTypes.join(', ')}. Manual coordination may be required.`,
      'ORG_ROUTING_EXHAUSTED',
      actorId,
      { assistance_types: pendingOrgTypes },
    );
  } else if (offeredCount > 0) {
    await audit(actorId, 'ORG_ROUTING_EVALUATED', 'case', caseId, {
      offered_count: offeredCount,
      assistance_types: pendingOrgTypes,
    });

    if (offeredCount < pendingOrgTypes.length) {
      const { data: activeAssignments } = await admin
        .from('case_assignments')
        .select('assistance_type')
        .eq('case_id', caseId)
        .in('status', ['OFFERED', 'ACCEPTED'])
        .in('assistance_type', pendingOrgTypes);
      const matchedTypes = new Set((activeAssignments ?? []).map((a) => a.assistance_type as string));
      const unmatched = pendingOrgTypes.filter((t) => !matchedTypes.has(t));
      if (unmatched.length > 0) {
        await notifyAdminsAndL2RoutingAttention(
          caseId,
          'Partial organization routing — unmatched assistance types',
          `Eligible organizations matched some requirements, but no eligible organization matched: ${unmatched.join(', ')}.`,
          'ORG_ROUTING_EXHAUSTED',
          actorId,
          { assistance_types: unmatched, offered_count: offeredCount },
        );
      }
    }
  }

  return { offeredCount, error: null };
}

/**
 * Reroutes an assignment after a responder declines, preserves accurate status history,
 * and escalates to admins/L2 when no alternative responder/organization is eligible.
 */
export async function rerouteAfterDecline(
  caseId: string,
  assistanceType: AssistanceType,
  actorId: string,
  currentCaseStatus: string,
  declineReason?: string,
): Promise<{ nextResponderId: string | null; error: unknown | null }> {
  if (assistanceType !== 'PCRN' && !(await hasCurrentHumanVerification(caseId))) {
    return {
      nextResponderId: null,
      error: new Error('Verified case status required before organization rerouting'),
    };
  }

  const { data: next, error } = await admin.rpc('reroute_assistance', {
    p_case_id: caseId,
    p_assistance: assistanceType,
  });
  if (error) {
    return { nextResponderId: null, error };
  }

  const nextResponderId = typeof next === 'string' && next ? next : null;
  const historyStatus = assistanceType === 'PCRN' ? 'ROUTING' : currentCaseStatus;
  const reasonSuffix = declineReason ? ` [Reason: ${declineReason}]` : '';

  const { error: historyError } = await admin.from('case_status_history').insert({
    case_id: caseId,
    status: historyStatus,
    changed_by: actorId,
    note: `Declined (${assistanceType})${reasonSuffix}; next responder: ${nextResponderId ?? 'none available'}`,
  });
  if (historyError) {
    logger.warn('Failed to write decline reroute status history', {
      caseId,
      assistanceType,
      reason: historyError.message,
    });
  }

  if (nextResponderId) {
    await audit(actorId, 'ORG_REROUTED', 'case', caseId, {
      assistance_type: assistanceType,
      next_responder_id: nextResponderId,
      ...(declineReason ? { reason: declineReason } : {}),
    });
  } else {
    await notifyAdminsAndL2RoutingAttention(
      caseId,
      'Routing exhausted — manual attention needed',
      `All eligible ${assistanceType} candidates declined or were unavailable for this case.`,
      'ROUTING_EXHAUSTED',
      actorId,
      { assistance_type: assistanceType, ...(declineReason ? { reason: declineReason } : {}) },
    );
  }

  return { nextResponderId, error: null };
}

/**
 * Re-attempts routing for cases waiting on an offer when responders update
 * availability or location.
 */
export async function rerouteStuck(
  assistanceType: AssistanceType,
  responderId?: string,
): Promise<void> {
  try {
    if (assistanceType === 'PCRN') {
      if (responderId) {
        await offerActiveDispatchesToResponder(responderId);
      }
      return;
    }

    const { data: stuck } = await admin
      .from('cases')
      .select('id')
      .in('status', ['VERIFIED', 'ORG_PENDING'])
      .order('created_at', { ascending: false })
      .limit(25);

    for (const row of stuck ?? []) {
      await admin.rpc('route_org_assistance', { p_case_id: row.id });
    }
  } catch (err) {
    logger.error('Stuck-case reroute sweep failed', {
      assistanceType,
      reason: err instanceof Error ? err.message : String(err),
    });
  }
}
