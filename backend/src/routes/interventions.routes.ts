import { Router } from 'express';
import { z } from 'zod';
import { ROLE_TO_ASSISTANCE, VERIFIED_ORG_VISIBLE_STATUSES } from '../config/constants.js';
import { requireRole } from '../middleware/auth.js';
import {
  approvedOrganizationForResponder,
  hasCurrentHumanVerification,
} from '../services/case-access.service.js';
import { hasAuthorizedL3CaseAccess } from '../services/professional-management.service.js';
import { audit } from '../utils/audit.js';
import { notifyMany, notifyOne } from '../utils/notify.js';
import { sanitizeError } from '../utils/sanitize-error.js';
import { admin } from '../utils/supabase.js';

export const interventionsRouter = Router();

// Level 3 professional workflow updates (strictly verified post-verification cases only)
interventionsRouter.post('/cases/:id/professional-update', requireRole('pcrn_l3'), async (req, res) => {
  const caseId = String(req.params.id);
  const input = z
    .object({
      action: z.enum(['REVIEWED', 'INTERVENTION_STARTED', 'SITUATION_UPDATE']),
      notes: z.string().min(1).max(4000),
    })
    .safeParse(req.body);
  if (!input.success) {
    return res.status(400).json({ error: 'A valid professional update is required' });
  }

  const { data: caseRow, error } = await admin
    .from('cases')
    .select('id,status,reported_by')
    .eq('id', caseId)
    .maybeSingle();
  if (error) return res.status(400).json({ error: sanitizeError(error) });
  if (!caseRow) return res.status(404).json({ error: 'Case not found' });

  const allowedStatuses = ['VERIFIED', 'ORG_PENDING', 'INTERVENTION', 'FOLLOW_UP'];
  if (!allowedStatuses.includes(caseRow.status) || !(await hasCurrentHumanVerification(caseId))) {
    return res
      .status(409)
      .json({ error: 'A current PCRN human verification is required before professional review' });
  }

  if (!req.actor!.roles.includes('admin')) {
    const l3Access = await hasAuthorizedL3CaseAccess(caseId, req.actor!.id, 'write');
    if (!l3Access.allowed) {
      return res.status(403).json({
        error:
          l3Access.reason ??
          'You are not actively assigned to this case as an authorized Level 3 professional',
      });
    }
  }

  const nextStatus = input.data.action === 'INTERVENTION_STARTED' ? 'INTERVENTION' : caseRow.status;
  if (nextStatus !== caseRow.status) {
    const { error: updateError } = await admin
      .from('cases')
      .update({ status: nextStatus })
      .eq('id', caseId)
      .in('status', allowedStatuses);
    if (updateError) return res.status(400).json({ error: sanitizeError(updateError) });
  }

  const { error: historyError } = await admin.from('case_status_history').insert({
    case_id: caseId,
    status: nextStatus,
    changed_by: req.actor!.id,
    note: `[L3 ${input.data.action}] ${input.data.notes}`,
  });
  if (historyError) return res.status(400).json({ error: sanitizeError(historyError) });

  // Notify citizen reporter and overseeing Partner NGO officers without exposing child identity
  const notifyTasks: Array<Promise<unknown>> = [];
  if (caseRow.reported_by) {
    notifyTasks.push(
      notifyOne(caseRow.reported_by, {
        case_id: caseId,
        title: 'Case Support Update',
        body: `An authorized child-protection professional logged a progress update (${input.data.action}).`,
        type: 'INTERVENTION_UPDATE',
      }),
    );
  }
  const { data: activeAssignments } = await admin
    .from('ngo_professional_assignments')
    .select('organization_id')
    .eq('case_id', caseId)
    .eq('status', 'ACTIVE');
  const orgIds = [...new Set((activeAssignments ?? []).map((a) => a.organization_id).filter(Boolean))];
  if (orgIds.length > 0) {
    const { data: officers } = await admin
      .from('organization_members')
      .select('user_id')
      .in('organization_id', orgIds)
      .eq('approved', true)
      .eq('is_active', true)
      .eq('authorization_status', 'APPROVED')
      .in('member_role', ['ngo_admin', 'ngo_staff']);
    if (officers && officers.length > 0) {
      notifyTasks.push(
        notifyMany(
          officers.map((o) => o.user_id),
          {
            case_id: caseId,
            title: 'L3 Professional Progress Update',
            body: `Assigned professional recorded ${input.data.action} on case ${caseId}.`,
            type: 'INTERVENTION_UPDATE',
          },
        ),
      );
    }
  }
  await Promise.allSettled(notifyTasks);

  await audit(req.actor!.id, `L3_${input.data.action}`, 'case', caseId);
  return res.status(201).json({ case_id: caseId, status: nextStatus, action: input.data.action });
});

interventionsRouter.post('/cases/:id/professional-complete', requireRole('pcrn_l3'), async (req, res) => {
  const caseId = String(req.params.id);
  const input = z
    .object({ verdict: z.string().min(1).max(200), note: z.string().min(1).max(4000) })
    .safeParse(req.body);
  if (!input.success) return res.status(400).json({ error: 'Outcome and note are required' });

  const { data: caseRow, error } = await admin
    .from('cases')
    .select('id,status,reported_by')
    .eq('id', caseId)
    .maybeSingle();
  if (error) return res.status(400).json({ error: sanitizeError(error) });
  if (!caseRow) return res.status(404).json({ error: 'Case not found' });

  if (!['VERIFIED', 'ORG_PENDING', 'INTERVENTION', 'FOLLOW_UP'].includes(caseRow.status)) {
    return res.status(409).json({ error: 'Case is not ready for a professional outcome' });
  }
  if (!(await hasCurrentHumanVerification(caseId))) {
    return res.status(409).json({ error: 'A current PCRN verification is required before closure' });
  }

  let l3AssignmentId: string | null = null;
  let l3OrganizationId: string | null = null;
  if (!req.actor!.roles.includes('admin')) {
    const l3Access = await hasAuthorizedL3CaseAccess(caseId, req.actor!.id, 'write');
    if (!l3Access.allowed || !l3Access.assignment) {
      return res.status(403).json({
        error:
          l3Access.reason ??
          'You are not actively assigned to this case as an authorized Level 3 professional',
      });
    }
    l3AssignmentId = l3Access.assignment.assignment_id;
    l3OrganizationId = l3Access.assignment.organization_id;
  }

  const { data: pendingFollowups, error: followupError } = await admin
    .from('case_followups')
    .select('id')
    .eq('case_id', caseId)
    .is('outcome', null)
    .limit(1);
  if (followupError) return res.status(400).json({ error: sanitizeError(followupError) });
  if ((pendingFollowups ?? []).length) {
    return res.status(409).json({ error: 'All follow-ups need an outcome before closure' });
  }

  const { data: intervention, error: interventionError } = await admin
    .from('case_interventions')
    .insert({
      case_id: caseId,
      updated_by: req.actor!.id,
      notes: input.data.note,
      outcome: input.data.verdict,
      ...(l3OrganizationId ? { organization_id: l3OrganizationId } : {}),
    })
    .select('id')
    .single();
  if (interventionError) return res.status(400).json({ error: sanitizeError(interventionError) });

  const { data: closed, error: closeError } = await admin
    .from('cases')
    .update({ status: 'CLOSED' })
    .eq('id', caseId)
    .in('status', ['VERIFIED', 'ORG_PENDING', 'INTERVENTION', 'FOLLOW_UP'])
    .select('id')
    .maybeSingle();
  if (closeError || !closed) {
    await admin.from('case_interventions').delete().eq('id', intervention.id);
    return res.status(409).json({ error: 'Case changed before the outcome could be recorded' });
  }

  if (l3AssignmentId && l3OrganizationId) {
    await admin
      .from('ngo_professional_assignments')
      .update({ status: 'COMPLETED' })
      .eq('id', l3AssignmentId)
      .eq('status', 'ACTIVE');
    await admin.from('ngo_professional_assignment_history').insert({
      assignment_id: l3AssignmentId,
      case_id: caseId,
      organization_id: l3OrganizationId,
      previous_professional_user_id: req.actor!.id,
      new_professional_user_id: req.actor!.id,
      changed_by: req.actor!.id,
      action: 'COMPLETED',
      reason: `${input.data.verdict}: ${input.data.note}`,
    });
  }

  const { error: historyError } = await admin.from('case_status_history').insert({
    case_id: caseId,
    status: 'CLOSED',
    changed_by: req.actor!.id,
    note: `L3 outcome (${input.data.verdict}): ${input.data.note}`,
  });
  if (historyError) return res.status(400).json({ error: sanitizeError(historyError) });

  await notifyOne(caseRow.reported_by, {
    case_id: caseId,
    title: 'Case outcome recorded',
    body: 'A professional has recorded an outcome for your case.',
    type: 'CASE_CLOSED',
  });
  await audit(req.actor!.id, 'L3_CASE_CLOSED', 'case', caseId, { verdict: input.data.verdict });
  return res.json({ case_id: caseId, status: 'CLOSED', verdict: input.data.verdict });
});

// NGO / Hospital / Police Intervention
interventionsRouter.post(
  '/cases/:id/intervention',
  requireRole('ngo', 'hospital', 'police'),
  async (req, res) => {
    const caseId = String(req.params.id);
    const actorAssistanceTypes = [
      ...new Set(req.actor!.roles.map((role) => ROLE_TO_ASSISTANCE[role]).filter(Boolean)),
    ];
    if (actorAssistanceTypes.length === 0) {
      return res.status(403).json({ error: 'Organization role required' });
    }

    const input = z
      .object({
        notes: z.string().min(1).max(4000),
        outcome: z.string().max(1000).optional(),
        organization_id: z.string().uuid().optional(),
      })
      .safeParse(req.body);
    if (!input.success) return res.status(400).json({ error: 'Intervention notes are required' });

    const { data: assign } = await admin
      .from('case_assignments')
      .select('id,assistance_type')
      .eq('case_id', caseId)
      .eq('responder_id', req.actor!.id)
      .eq('status', 'ACCEPTED')
      .in('assistance_type', actorAssistanceTypes)
      .maybeSingle();
    if (!assign) {
      return res.status(403).json({
        error: 'You need an accepted assignment on this case before recording an intervention',
      });
    }
    const type = assign.assistance_type;

    const { data: caseRow, error: caseError } = await admin
      .from('cases')
      .select('id,status,reported_by')
      .eq('id', caseId)
      .maybeSingle();
    if (caseError) return res.status(400).json({ error: sanitizeError(caseError) });
    if (!caseRow) return res.status(404).json({ error: 'Case not found' });
    if (!['VERIFIED', 'ORG_PENDING', 'INTERVENTION', 'FOLLOW_UP'].includes(caseRow.status)) {
      return res.status(409).json({ error: 'Case is not ready for intervention' });
    }
    if (!(await hasCurrentHumanVerification(caseId))) {
      return res.status(409).json({ error: 'Organizations may only intervene on human-verified cases' });
    }

    const organizationId = await approvedOrganizationForResponder(req.actor!.id, type);
    if (!organizationId || (input.data.organization_id && input.data.organization_id !== organizationId)) {
      return res
        .status(403)
        .json({ error: 'An approved membership in the assigned organization is required' });
    }

    const { data, error } = await admin
      .from('case_interventions')
      .insert({
        case_id: caseId,
        updated_by: req.actor!.id,
        notes: input.data.notes,
        outcome: input.data.outcome,
        organization_id: organizationId,
      })
      .select('id,case_id,notes,outcome,created_at')
      .single();
    if (error) return res.status(400).json({ error: sanitizeError(error) });

    const { data: statusChange, error: statusError } = await admin
      .from('cases')
      .update({ status: 'INTERVENTION' })
      .eq('id', caseId)
      .in('status', ['VERIFIED', 'ORG_PENDING', 'INTERVENTION', 'FOLLOW_UP'])
      .select('id')
      .maybeSingle();
    if (statusError || !statusChange) {
      await admin.from('case_interventions').delete().eq('id', data.id);
      return res.status(409).json({ error: 'Case changed before the intervention was recorded' });
    }

    const { error: historyError } = await admin.from('case_status_history').insert({
      case_id: caseId,
      status: 'INTERVENTION',
      changed_by: req.actor!.id,
      note: `Intervention update (${type})`,
    });
    if (historyError) {
      return res
        .status(500)
        .json({ error: 'Intervention recorded but case history could not be recorded' });
    }

    await notifyOne(caseRow.reported_by, {
      case_id: caseId,
      title: 'Case status updated',
      body: 'An assigned organization recorded an intervention update for your case.',
      type: 'CASE_STATUS_UPDATED',
    });
    await audit(req.actor!.id, 'INTERVENTION_UPDATED', 'case', caseId, { assistance_type: type });
    return res.status(201).json(data);
  },
);

// List follow-ups for an involved case
interventionsRouter.get('/cases/:id/followups', async (req, res) => {
  const caseId = String(req.params.id);
  const { data: caseRow, error: caseError } = await admin
    .from('cases')
    .select('id,status,reported_by')
    .eq('id', caseId)
    .maybeSingle();
  if (caseError) return res.status(400).json({ error: sanitizeError(caseError) });
  if (!caseRow) return res.status(404).json({ error: 'Case not found' });

  const roles = req.actor!.roles;
  const userId = req.actor!.id;
  let authorized = roles.includes('admin') || caseRow.reported_by === userId;

  if (!authorized && roles.includes('pcrn_l3')) {
    const isVerified =
      (VERIFIED_ORG_VISIBLE_STATUSES as readonly string[]).includes(caseRow.status) &&
      (await hasCurrentHumanVerification(caseId));
    if (isVerified) {
      authorized = (await hasAuthorizedL3CaseAccess(caseId, userId, 'read')).allowed;
    }
  }
  if (!authorized) {
    const [{ data: assign }, { data: esc }] = await Promise.all([
      admin
        .from('case_assignments')
        .select('id,assistance_type')
        .eq('case_id', caseId)
        .eq('responder_id', userId)
        .eq('status', 'ACCEPTED'),
      admin
        .from('case_escalations')
        .select('id')
        .eq('case_id', caseId)
        .eq('handled_by', userId)
        .limit(1),
    ]);
    const hasPcrn = (assign ?? []).some(
      (a) => a.assistance_type === 'PCRN' && roles.some((r) => ['pcrn_l1', 'pcrn_l2'].includes(r)),
    );
    const hasOrg =
      (assign ?? []).some((a) => roles.some((r) => ROLE_TO_ASSISTANCE[r] === a.assistance_type)) &&
      (await hasCurrentHumanVerification(caseId));
    authorized = hasPcrn || hasOrg || (esc ?? []).length > 0;
  }

  if (!authorized) return res.status(404).json({ error: 'Case not found' });

  const { data, error } = await admin
    .from('case_followups')
    .select('id,case_id,scheduled_for,notes,outcome,created_at')
    .eq('case_id', caseId)
    .order('created_at', { ascending: false });
  if (error) return res.status(400).json({ error: sanitizeError(error) });
  return res.json(data);
});

// Schedule/record NGO or authorized L3 follow-up
interventionsRouter.post('/cases/:id/followup', requireRole('ngo', 'pcrn_l3'), async (req, res) => {
  const caseId = String(req.params.id);
  const input = z
    .object({
      scheduled_for: z.string().datetime().optional(),
      notes: z.string().min(1).max(4000),
      outcome: z.string().max(1000).optional(),
    })
    .safeParse(req.body);
  if (!input.success) return res.status(400).json({ error: 'Follow-up notes are required' });

  const isNgo = req.actor!.roles.includes('ngo');
  const isL3 = req.actor!.roles.includes('pcrn_l3');

  let hasAcceptedNgoAssign = false;
  if (isNgo) {
    const { data: assign } = await admin
      .from('case_assignments')
      .select('id')
      .eq('case_id', caseId)
      .eq('responder_id', req.actor!.id)
      .eq('status', 'ACCEPTED')
      .eq('assistance_type', 'NGO')
      .maybeSingle();
    hasAcceptedNgoAssign = Boolean(assign);
  }

  if (!hasAcceptedNgoAssign && !isL3) {
    return res
      .status(403)
      .json({ error: 'You need an accepted NGO assignment on this case to record a follow-up' });
  }

  const { data: caseRow, error: caseError } = await admin
    .from('cases')
    .select('id,status,reported_by')
    .eq('id', caseId)
    .maybeSingle();
  if (caseError) return res.status(400).json({ error: sanitizeError(caseError) });
  if (!caseRow) return res.status(404).json({ error: 'Case not found' });

  const allowedStatuses = hasAcceptedNgoAssign
    ? ['INTERVENTION', 'FOLLOW_UP']
    : ['VERIFIED', 'ORG_PENDING', 'INTERVENTION', 'FOLLOW_UP'];
  if (!allowedStatuses.includes(caseRow.status)) {
    return res.status(409).json({ error: 'Case is not in an intervention phase' });
  }
  if (!(await hasCurrentHumanVerification(caseId))) {
    return res
      .status(409)
      .json({ error: 'A current PCRN verification is required before follow-up' });
  }

  if (hasAcceptedNgoAssign) {
    if (!(await approvedOrganizationForResponder(req.actor!.id, 'NGO'))) {
      return res.status(403).json({ error: 'An approved NGO membership is required' });
    }
  } else {
    const l3Access = await hasAuthorizedL3CaseAccess(caseId, req.actor!.id, 'write');
    if (!l3Access.allowed) {
      return res.status(403).json({
        error:
          l3Access.reason ??
          'You are not actively assigned to this case as an authorized Level 3 professional',
      });
    }
  }

  const { data, error } = await admin
    .from('case_followups')
    .insert({ case_id: caseId, created_by: req.actor!.id, ...input.data })
    .select('id,case_id,scheduled_for,notes,outcome,created_at')
    .single();
  if (error) return res.status(400).json({ error: sanitizeError(error) });

  const { data: statusChange, error: statusError } = await admin
    .from('cases')
    .update({ status: 'FOLLOW_UP' })
    .eq('id', caseId)
    .in('status', allowedStatuses)
    .select('id')
    .maybeSingle();
  if (statusError || !statusChange) {
    await admin.from('case_followups').delete().eq('id', data.id);
    return res.status(409).json({ error: 'Case changed before the follow-up was recorded' });
  }

  const { error: historyError } = await admin.from('case_status_history').insert({
    case_id: caseId,
    status: 'FOLLOW_UP',
    changed_by: req.actor!.id,
    note: 'Follow-up scheduled',
  });
  if (historyError) {
    return res
      .status(500)
      .json({ error: 'Follow-up recorded but case history could not be recorded' });
  }

  await notifyOne(caseRow.reported_by, {
    case_id: caseId,
    title: 'Case follow-up scheduled',
    body: 'An assigned organization scheduled a follow-up for your case.',
    type: 'CASE_STATUS_UPDATED',
  });
  await audit(req.actor!.id, 'FOLLOWUP_ADDED', 'case', caseId);
  return res.status(201).json(data);
});

interventionsRouter.patch('/cases/:id/followup/:followupId', requireRole('ngo', 'pcrn_l3'), async (req, res) => {
  const caseId = String(req.params.id);
  const followupId = String(req.params.followupId);
  const input = z
    .object({
      outcome: z.string().trim().min(1).max(1000),
      notes: z.string().trim().min(1).max(4000).optional(),
    })
    .strict()
    .safeParse(req.body);
  if (!input.success) return res.status(400).json({ error: 'A follow-up outcome is required' });

  const isNgo = req.actor!.roles.includes('ngo');
  const isL3 = req.actor!.roles.includes('pcrn_l3');

  let hasAcceptedNgoAssign = false;
  if (isNgo) {
    const { data: assignment, error: assignmentError } = await admin
      .from('case_assignments')
      .select('id')
      .eq('case_id', caseId)
      .eq('responder_id', req.actor!.id)
      .eq('assistance_type', 'NGO')
      .eq('status', 'ACCEPTED')
      .maybeSingle();
    if (assignmentError) return res.status(400).json({ error: sanitizeError(assignmentError) });
    hasAcceptedNgoAssign = Boolean(assignment);
  }

  if (!hasAcceptedNgoAssign && !isL3) {
    return res.status(403).json({ error: 'An accepted assignment from an approved NGO is required' });
  }

  if (hasAcceptedNgoAssign) {
    if (!(await approvedOrganizationForResponder(req.actor!.id, 'NGO'))) {
      return res.status(403).json({ error: 'An accepted assignment from an approved NGO is required' });
    }
  } else {
    const l3Access = await hasAuthorizedL3CaseAccess(caseId, req.actor!.id, 'write');
    if (!l3Access.allowed) {
      return res.status(403).json({
        error:
          l3Access.reason ??
          'You are not actively assigned to this case as an authorized Level 3 professional',
      });
    }
  }

  if (!(await hasCurrentHumanVerification(caseId))) {
    return res
      .status(409)
      .json({ error: 'A current PCRN verification is required before follow-up' });
  }

  const { data: caseRow, error: caseError } = await admin
    .from('cases')
    .select('id,status,reported_by')
    .eq('id', caseId)
    .maybeSingle();
  if (caseError) return res.status(400).json({ error: sanitizeError(caseError) });
  if (!caseRow) return res.status(404).json({ error: 'Case not found' });
  if (caseRow.status !== 'FOLLOW_UP') {
    return res.status(409).json({ error: 'Case is not in a follow-up phase' });
  }

  const update: Record<string, string> = { outcome: input.data.outcome };
  if (input.data.notes !== undefined) update.notes = input.data.notes;
  const { data, error } = await admin
    .from('case_followups')
    .update(update)
    .eq('id', followupId)
    .eq('case_id', caseId)
    .is('outcome', null)
    .select('id,case_id,scheduled_for,outcome,created_at')
    .maybeSingle();
  if (error) return res.status(400).json({ error: sanitizeError(error) });
  if (!data) {
    return res.status(409).json({ error: 'Follow-up is missing or already has an outcome' });
  }

  const { error: historyError } = await admin.from('case_status_history').insert({
    case_id: caseId,
    status: 'FOLLOW_UP',
    changed_by: req.actor!.id,
    note: 'Follow-up outcome recorded',
  });
  if (historyError) {
    return res.status(500).json({ error: 'Outcome saved but case history could not be recorded' });
  }

  await notifyOne(caseRow.reported_by, {
    case_id: caseId,
    title: 'Case follow-up updated',
    body: 'An assigned organization recorded a follow-up outcome for your case.',
    type: 'CASE_STATUS_UPDATED',
  });
  await audit(req.actor!.id, 'FOLLOWUP_OUTCOME_RECORDED', 'case', caseId, {
    followup_id: followupId,
  });
  return res.json(data);
});

// Request Case Closure -> Human-reviewed via case_closure_requests
interventionsRouter.post(
  '/cases/:id/complete',
  requireRole('ngo', 'hospital', 'police'),
  async (req, res) => {
    const caseId = String(req.params.id);
    const actorAssistanceTypes = [
      ...new Set(req.actor!.roles.map((role) => ROLE_TO_ASSISTANCE[role]).filter(Boolean)),
    ];
    if (actorAssistanceTypes.length === 0) {
      return res.status(403).json({ error: 'Organization role required' });
    }

    const input = z
      .object({ note: z.string().trim().min(5).max(2000) })
      .strict()
      .safeParse(req.body);
    if (!input.success) return res.status(400).json({ error: 'Completion note is required' });

    const { data: assign } = await admin
      .from('case_assignments')
      .select('id,assistance_type')
      .eq('case_id', caseId)
      .eq('responder_id', req.actor!.id)
      .eq('status', 'ACCEPTED')
      .in('assistance_type', actorAssistanceTypes)
      .maybeSingle();
    if (!assign) {
      return res
        .status(403)
        .json({ error: 'You need an accepted assignment on this case to close it' });
    }

    const organizationId = await approvedOrganizationForResponder(
      req.actor!.id,
      assign.assistance_type,
    );
    if (!organizationId) {
      return res
        .status(403)
        .json({ error: 'An approved membership in the assigned organization is required' });
    }

    const { data: caseRow, error: caseError } = await admin
      .from('cases')
      .select('id,status,reported_by')
      .eq('id', caseId)
      .maybeSingle();
    if (caseError) return res.status(400).json({ error: sanitizeError(caseError) });
    if (!caseRow) return res.status(404).json({ error: 'Case not found' });
    if (!['INTERVENTION', 'FOLLOW_UP'].includes(caseRow.status)) {
      return res.status(409).json({ error: 'Case is not ready to close' });
    }
    if (!(await hasCurrentHumanVerification(caseId))) {
      return res.status(409).json({ error: 'A current PCRN verification is required before closure' });
    }

    const { data: existingRequest, error: existingError } = await admin
      .from('case_closure_requests')
      .select('id,status,created_at')
      .eq('assignment_id', assign.id)
      .eq('status', 'OPEN')
      .maybeSingle();
    if (existingError) return res.status(400).json({ error: sanitizeError(existingError) });
    if (existingRequest) return res.status(200).json({ case_id: caseId, ...existingRequest });

    const { data: request, error } = await admin
      .from('case_closure_requests')
      .insert({
        case_id: caseId,
        assignment_id: assign.id,
        organization_id: organizationId,
        requested_by: req.actor!.id,
        request_note: input.data.note,
      })
      .select('id,status,created_at')
      .single();
    if (error) return res.status(400).json({ error: sanitizeError(error) });

    const [{ data: adminReviewers }, { data: activeAssignedL3 }] = await Promise.all([
      admin
        .from('user_roles')
        .select('user_id')
        .eq('role', 'admin')
        .eq('is_active', true)
        .eq('approval_status', 'APPROVED'),
      admin
        .from('ngo_professional_assignments')
        .select('professional_user_id')
        .eq('case_id', caseId)
        .eq('organization_id', organizationId)
        .eq('status', 'ACTIVE'),
    ]);

    const assignedL3Ids = [...new Set((activeAssignedL3 ?? []).map((r) => r.professional_user_id))];
    let eligibleAssignedL3Ids: string[] = [];
    if (assignedL3Ids.length > 0) {
      const [{ data: activeMembers }, { data: activeL3Roles }] = await Promise.all([
        admin
          .from('organization_members')
          .select('user_id')
          .eq('organization_id', organizationId)
          .eq('approved', true)
          .eq('authorization_status', 'APPROVED')
          .eq('is_active', true)
          .in('user_id', assignedL3Ids),
        admin
          .from('user_roles')
          .select('user_id')
          .eq('role', 'pcrn_l3')
          .eq('is_active', true)
          .eq('approval_status', 'APPROVED')
          .in('user_id', assignedL3Ids),
      ]);
      const memberSet = new Set((activeMembers ?? []).map((m) => m.user_id));
      eligibleAssignedL3Ids = (activeL3Roles ?? [])
        .map((r) => r.user_id)
        .filter((uid) => memberSet.has(uid));
    }

    const reviewerIds = [
      ...new Set([
        ...(adminReviewers ?? []).map((row) => row.user_id),
        ...eligibleAssignedL3Ids,
      ]),
    ];
    await notifyMany(reviewerIds, {
      case_id: caseId,
      title: 'Case closure review required',
      body: 'An assigned organization requested review to close a verified case.',
      type: 'CASE_CLOSURE_REVIEW',
    });
    await audit(req.actor!.id, 'CASE_CLOSURE_REQUESTED', 'case', caseId, {
      request_id: request.id,
    });
    return res.status(202).json({ case_id: caseId, ...request });
  },
);

interventionsRouter.get('/cases/:id/closure-requests', async (req, res) => {
  const caseId = String(req.params.id);
  const { data: caseRow, error: caseError } = await admin
    .from('cases')
    .select('id,reported_by')
    .eq('id', caseId)
    .maybeSingle();
  if (caseError) return res.status(400).json({ error: sanitizeError(caseError) });
  if (!caseRow) return res.status(404).json({ error: 'Case not found' });

  const elevated = req.actor!.roles.some((role) => ['admin', 'pcrn_l3'].includes(role));
  if (elevated) {
    if (!req.actor!.roles.includes('admin')) {
      if (!(await hasCurrentHumanVerification(caseId))) {
        return res.status(404).json({ error: 'Case not found' });
      }
      const l3Access = await hasAuthorizedL3CaseAccess(caseId, req.actor!.id, 'read');
      if (!l3Access.allowed) {
        return res.status(404).json({ error: 'Case not found' });
      }
    }
    const { data, error } = await admin
      .from('case_closure_requests')
      .select(
        'id,case_id,assignment_id,organization_id,requested_by,request_note,status,reviewed_by,reviewed_at,review_note,created_at',
      )
      .eq('case_id', caseId)
      .order('created_at', { ascending: false });
    if (error) return res.status(400).json({ error: sanitizeError(error) });
    return res.json(data);
  }

  if (caseRow.reported_by === req.actor!.id) {
    const { data, error } = await admin
      .from('case_closure_requests')
      .select('id,status,created_at,reviewed_at')
      .eq('case_id', caseId)
      .order('created_at', { ascending: false });
    if (error) return res.status(400).json({ error: sanitizeError(error) });
    return res.json(data);
  }

  const { data: assignments, error: assignmentError } = await admin
    .from('case_assignments')
    .select('id,assistance_type')
    .eq('case_id', caseId)
    .eq('responder_id', req.actor!.id)
    .eq('status', 'ACCEPTED');
  if (assignmentError) return res.status(400).json({ error: sanitizeError(assignmentError) });
  const types = (assignments ?? []).map((assignment) => assignment.assistance_type);
  const organizationId = await approvedOrganizationForResponder(req.actor!.id, types);
  if (!organizationId || !(await hasCurrentHumanVerification(caseId))) {
    return res.status(404).json({ error: 'Case not found' });
  }

  const { data, error } = await admin
    .from('case_closure_requests')
    .select('id,status,request_note,review_note,created_at,reviewed_at')
    .eq('case_id', caseId)
    .eq('organization_id', organizationId)
    .order('created_at', { ascending: false });
  if (error) return res.status(400).json({ error: sanitizeError(error) });
  return res.json(data);
});

interventionsRouter.post(
  '/cases/:id/closure-requests/:requestId/decision',
  requireRole('pcrn_l3', 'admin'),
  async (req, res) => {
    const caseId = String(req.params.id);
    const requestId = z.string().uuid().safeParse(req.params.requestId);
    if (!requestId.success) return res.status(400).json({ error: 'Invalid closure request ID' });
    const input = z
      .object({
        decision: z.enum(['APPROVED', 'REJECTED']),
        note: z.string().trim().min(5).max(2000),
      })
      .strict()
      .safeParse(req.body);
    if (!input.success) {
      return res.status(400).json({ error: 'A closure decision and review note are required' });
    }

    const { data: matchingRequest, error: requestError } = await admin
      .from('case_closure_requests')
      .select('id')
      .eq('id', requestId.data)
      .eq('case_id', caseId)
      .maybeSingle();
    if (requestError) return res.status(400).json({ error: sanitizeError(requestError) });
    if (!matchingRequest) {
      return res.status(404).json({ error: 'Closure request not found for this case' });
    }

    if (!req.actor!.roles.includes('admin')) {
      const l3Access = await hasAuthorizedL3CaseAccess(caseId, req.actor!.id, 'write');
      if (!l3Access.allowed) {
        return res.status(403).json({
          error:
            l3Access.reason ??
            'You are not actively assigned to this case as an authorized Level 3 professional',
        });
      }
    }

    const { data, error } = await admin.rpc('review_case_closure_request', {
      p_request_id: requestId.data,
      p_reviewer_id: req.actor!.id,
      p_decision: input.data.decision,
      p_review_note: input.data.note,
    });
    if (error) {
      const status =
        error.code === '42501'
          ? 403
          : error.code === 'P0002'
            ? 404
            : ['40001', '23514'].includes(error.code ?? '')
              ? 409
              : 500;
      return res
        .status(status)
        .json({ error: status === 500 ? 'Unable to record closure decision' : sanitizeError(error) });
    }

    const result = Array.isArray(data) ? data[0] : data;
    if (!result || result.case_id !== caseId) {
      return res.status(404).json({ error: 'Closure request not found for this case' });
    }

    if (result.case_status === 'CLOSED') {
      const { data: completedAssignments } = await admin
        .from('ngo_professional_assignments')
        .update({ status: 'COMPLETED' })
        .eq('case_id', caseId)
        .eq('status', 'ACTIVE')
        .select('id,organization_id,professional_user_id');

      if (completedAssignments && completedAssignments.length > 0) {
        await admin.from('ngo_professional_assignment_history').insert(
          completedAssignments.map((row) => ({
            assignment_id: row.id,
            case_id: caseId,
            organization_id: row.organization_id,
            previous_professional_user_id: row.professional_user_id,
            new_professional_user_id: row.professional_user_id,
            changed_by: req.actor!.id,
            action: 'COMPLETED',
            reason: input.data.note,
          })),
        );
      }
    }

    const { data: caseRow } = await admin
      .from('cases')
      .select('reported_by')
      .eq('id', caseId)
      .maybeSingle();
    if (caseRow?.reported_by) {
      await notifyOne(caseRow.reported_by, {
        case_id: caseId,
        title: 'Case closure review completed',
        body:
          input.data.decision === 'APPROVED'
            ? 'The closure request was approved by a PCRN reviewer.'
            : 'The closure request was not approved. Case follow-up may continue.',
        type: 'CASE_STATUS_UPDATED',
      });
    }
    return res.json({
      case_id: caseId,
      request_status: result.request_status,
      case_status: result.case_status,
    });
  },
);

interventionsRouter.get('/cases/:id/ngo-pipeline', requireRole('ngo'), async (req, res) => {
  const caseId = String(req.params.id);

  const allowedTypes = req.actor!.roles
    .map((role) => ROLE_TO_ASSISTANCE[role])
    .filter((t): t is 'NGO' | 'HOSPITAL' | 'POLICE' => Boolean(t));
  if (!allowedTypes.length) return res.status(403).json({ error: 'Organization role required' });

  const [{ data: caseRow, error: caseError }, { data: assignments, error: assignmentError }] =
    await Promise.all([
      admin.from('cases').select('id,status').eq('id', caseId).maybeSingle(),
      admin
        .from('case_assignments')
        .select('id,assistance_type')
        .eq('case_id', caseId)
        .eq('responder_id', req.actor!.id)
        .eq('status', 'ACCEPTED')
        .in('assistance_type', allowedTypes),
    ]);
  if (caseError || assignmentError) {
    return res.status(400).json({ error: sanitizeError(caseError ?? assignmentError) });
  }
  if (!caseRow) return res.status(404).json({ error: 'Case not found' });
  if (
    !(assignments ?? []).length ||
    !(VERIFIED_ORG_VISIBLE_STATUSES as readonly string[]).includes(caseRow.status)
  ) {
    return res.status(404).json({ error: 'Case not found' });
  }
  if (!(await hasCurrentHumanVerification(caseId))) {
    return res.status(404).json({ error: 'Case not found' });
  }

  const organizationId = await approvedOrganizationForResponder(req.actor!.id, allowedTypes);
  if (!organizationId) {
    return res.status(403).json({ error: 'Approved organization membership is required' });
  }

  const { data: history, error } = await admin
    .from('case_status_history')
    .select('status,note,created_at')
    .eq('case_id', caseId)
    .order('created_at', { ascending: true });
  if (error) return res.status(400).json({ error: sanitizeError(error) });

  const pipeline = [
    { key: 'referred', label: 'Referred', at: null as string | null, state: 'pending' as string },
    { key: 'accepted', label: 'Accepted', at: null as string | null, state: 'pending' as string },
    { key: 'assigned', label: 'Assigned', at: null as string | null, state: 'pending' as string },
    { key: 'intervention', label: 'Intervention', at: null as string | null, state: 'pending' as string },
    { key: 'follow_up', label: 'Follow-up', at: null as string | null, state: 'pending' as string },
    { key: 'completed', label: 'Completed', at: null as string | null, state: 'pending' as string },
  ];

  const statusMap: Record<string, string> = {
    ORG_PENDING: 'referred',
    ACCEPTED: 'accepted',
    INTERVENTION: 'intervention',
    FOLLOW_UP: 'follow_up',
    CLOSED: 'completed',
  };

  let current = '';
  for (const h of history ?? []) {
    const stageKey = statusMap[h.status];
    if (stageKey) {
      const stage = pipeline.find((p) => p.key === stageKey);
      if (stage) {
        stage.at = h.created_at;
        stage.state = 'complete';
      }
    }
  }

  for (let i = pipeline.length - 1; i >= 0; i--) {
    if (pipeline[i]?.state === 'complete') {
      current = pipeline[i]!.key;
      break;
    }
  }

  for (const p of pipeline) {
    if (p.key === current) {
      p.state = 'current';
      break;
    }
  }

  return res.json({ pipeline, current });
});
