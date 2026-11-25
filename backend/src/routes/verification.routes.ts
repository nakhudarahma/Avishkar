import { randomUUID } from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import { env } from '../config/env.js';
import { requireRole } from '../middleware/auth.js';
import { recordVerificationDecision } from '../services/case-workflow.service.js';
import {
  cancelActiveDispatch,
  enrichEscalationsWithDispatchSummary,
} from '../services/dispatch.service.js';
import { routeOrganizationsAfterVerification } from '../services/routing.service.js';
import { audit } from '../utils/audit.js';
import { notifyMany, notifyOne } from '../utils/notify.js';
import { sanitizeError } from '../utils/sanitize-error.js';
import { admin } from '../utils/supabase.js';
import { evidenceUpload, hasValidMediaMagicBytes } from '../utils/upload.js';

export const verificationRouter = Router();

// PCRN L1 Human Verification (triggers org routing on VERIFIED, creates L2 escalation on NEEDS_SUPPORT)
verificationRouter.post(
  '/cases/:id/verification',
  requireRole('pcrn_l1'),
  async (req, res, next) => {
    try {
      const caseId = String(req.params.id);
      const input = z
        .object({
          status: z.enum(['VERIFIED', 'NOT_VERIFIED', 'NEEDS_SUPPORT']),
          notes: z.string().trim().min(10).max(4000),
        })
        .safeParse(req.body);
      if (!input.success) return res.status(400).json({ error: 'Invalid verification' });

      const record = await recordVerificationDecision({
        caseId,
        actor: req.actor!,
        status: input.data.status,
        notes: input.data.notes,
      });
      return res.status(201).json(record);
    } catch (err) {
      return next(err);
    }
  },
);

// PCRN L1 Explicit Escalation to Level 2
verificationRouter.post('/cases/:id/escalations', requireRole('pcrn_l1'), async (req, res) => {
  const caseId = String(req.params.id);
  const input = z.object({ reason: z.string().trim().min(10).max(2000) }).safeParse(req.body);
  if (!input.success) return res.status(400).json({ error: 'Reason required' });

  const { data: assign } = await admin
    .from('case_assignments')
    .select('id,status')
    .eq('case_id', caseId)
    .eq('responder_id', req.actor!.id)
    .eq('status', 'ACCEPTED')
    .eq('assistance_type', 'PCRN')
    .maybeSingle();
  if (!assign) {
    return res.status(403).json({ error: 'You do not have an accepted PCRN assignment on this case' });
  }

  const { data: current, error: currentError } = await admin
    .from('cases')
    .select('id,status,case_code,location_label,reported_by')
    .eq('id', caseId)
    .maybeSingle();
  if (currentError) return res.status(400).json({ error: sanitizeError(currentError) });
  if (!current) return res.status(404).json({ error: 'Case not found' });
  if (!['ACCEPTED', 'VERIFICATION', 'NEEDS_SUPPORT'].includes(current.status)) {
    return res.status(409).json({ error: 'Only a case awaiting PCRN review can be escalated' });
  }

  const { data: existingEscalation, error: existingEscalationError } = await admin
    .from('case_escalations')
    .select('id')
    .eq('case_id', caseId)
    .in('status', ['OPEN', 'IN_PROGRESS'])
    .limit(1)
    .maybeSingle();
  if (existingEscalationError) {
    return res.status(400).json({ error: sanitizeError(existingEscalationError) });
  }
  if (existingEscalation) {
    return res.status(409).json({ error: 'An active Level 2 escalation already exists' });
  }

  const { data, error } = await admin
    .from('case_escalations')
    .insert({
      case_id: caseId,
      requested_by: req.actor!.id,
      reason: input.data.reason,
      status: 'OPEN',
    })
    .select('id,status,created_at')
    .single();
  if (error || !data) return res.status(400).json({ error: sanitizeError(error) });

  const { data: changed, error: escalateErr } = await admin
    .from('cases')
    .update({ status: 'NEEDS_SUPPORT' })
    .eq('id', caseId)
    .in('status', ['ACCEPTED', 'VERIFICATION', 'NEEDS_SUPPORT'])
    .select('id')
    .maybeSingle();
  if (escalateErr || !changed) {
    await admin.from('case_escalations').delete().eq('id', data.id).eq('status', 'OPEN');
    return res.status(409).json({ error: 'Case changed before the escalation could be recorded' });
  }

  const { error: historyError } = await admin.from('case_status_history').insert({
    case_id: caseId,
    status: 'NEEDS_SUPPORT',
    changed_by: req.actor!.id,
    note: 'Escalated to Level 2',
  });
  if (historyError) {
    return res.status(500).json({ error: 'Escalation recorded but case history could not be recorded' });
  }

  const { data: l2Users } = await admin
    .from('user_roles')
    .select('user_id')
    .eq('role', 'pcrn_l2')
    .eq('is_active', true)
    .eq('approval_status', 'APPROVED');

  const caseLabel = current.case_code || caseId;
  const areaLabel = current.location_label ? ` (${current.location_label})` : '';
  const reasonSnippet = input.data.reason.slice(0, 200);

  const allL2Ids = (l2Users ?? []).map((u) => u.user_id).filter(Boolean);
  const otherL2Ids = allL2Ids.filter((uid) => uid !== req.actor!.id);
  const l2Recipients = otherL2Ids.length > 0 ? otherL2Ids : allL2Ids;

  if (l2Recipients.length > 0) {
    await notifyMany(l2Recipients, {
      case_id: caseId,
      title: `Escalation: Level 2 support needed (${caseLabel})`,
      body: `${caseLabel}${areaLabel} was escalated by Level 1. ${reasonSnippet}`,
      type: 'ESCALATION',
    });
  }

  if (current.reported_by && current.reported_by !== req.actor!.id) {
    await notifyOne(current.reported_by, {
      case_id: caseId,
      title: 'Escalated to Level 2',
      body: `Your report (${caseLabel}) has been escalated to a PCRN Level 2 coordinator for additional support.`,
      type: 'CASE_STATUS_UPDATED',
    });
  }

  await admin
    .from('notifications')
    .update({ read_at: new Date().toISOString() })
    .eq('user_id', req.actor!.id)
    .eq('case_id', caseId)
    .eq('type', 'CASE_ASSIGNMENT')
    .is('read_at', null);

  await audit(req.actor!.id, 'CASE_ESCALATED', 'case', caseId);
  return res.status(201).json(data);
});

// PCRN Level 2 Escalation Queue & Claim Workflows (static routes BEFORE :id where applicable)
verificationRouter.get('/escalations/queue', requireRole('pcrn_l2'), async (req, res) => {
  const [{ data, error }, { data: dismissed, error: dismissedError }] = await Promise.all([
    admin
      .from('case_escalations')
      .select(
        'id,case_id,dispatch_request_id,requested_by,reason,status,handled_by,handled_at,created_at,cases(case_code,status,emergency_level,child_description,latitude,longitude,location_label,created_at,case_status_history(status,note,created_at))',
      )
      .eq('status', 'OPEN')
      .order('created_at', { ascending: false }),
    admin
      .from('audit_logs')
      .select('entity_id')
      .eq('actor_id', req.actor!.id)
      .eq('entity_type', 'escalation')
      .eq('action', 'ESCALATION_DECLINED'),
  ]);
  if (error) return res.status(400).json({ error: sanitizeError(error) });
  if (dismissedError) return res.status(400).json({ error: sanitizeError(dismissedError) });
  const hiddenForThisResponder = new Set((dismissed ?? []).map((row) => row.entity_id));
  const visible = (data ?? []).filter((row) => !hiddenForThisResponder.has(row.id));
  const enriched = await enrichEscalationsWithDispatchSummary(visible);
  return res.json(enriched);
});

verificationRouter.get('/escalations/mine', requireRole('pcrn_l2'), async (req, res) => {
  const { data, error } = await admin
    .from('case_escalations')
    .select(
      'id,case_id,dispatch_request_id,requested_by,reason,status,handled_by,handled_at,created_at,cases(case_code,status,emergency_level,child_description,latitude,longitude,location_label,created_at,case_status_history(status,note,created_at))',
    )
    .eq('handled_by', req.actor!.id)
    .order('created_at', { ascending: false });
  if (error) return res.status(400).json({ error: sanitizeError(error) });
  const enriched = await enrichEscalationsWithDispatchSummary(data ?? []);
  return res.json(enriched);
});

verificationRouter.post('/escalations/:id/decline', requireRole('pcrn_l2'), async (req, res) => {
  const escalationId = String(req.params.id);
  const { data, error } = await admin
    .from('case_escalations')
    .select('id,status')
    .eq('id', escalationId)
    .eq('status', 'OPEN')
    .maybeSingle();
  if (error) return res.status(400).json({ error: sanitizeError(error) });
  if (!data) return res.status(409).json({ error: 'Escalation is no longer available' });
  await audit(req.actor!.id, 'ESCALATION_DECLINED', 'escalation', escalationId);
  return res.json({ escalation_id: escalationId, hidden_for_responder: true });
});

verificationRouter.post('/escalations/:id/claim', requireRole('pcrn_l2'), async (req, res) => {
  const escalationId = String(req.params.id);

  const { data, error } = await admin
    .from('case_escalations')
    .update({
      handled_by: req.actor!.id,
      status: 'IN_PROGRESS',
    })
    .eq('id', escalationId)
    .eq('status', 'OPEN')
    .select('id,case_id,requested_by,status,handled_by')
    .single();
  if (error || !data) {
    return res.status(409).json({ error: 'Escalation is no longer available or already claimed' });
  }

  const { data: caseRow } = await admin
    .from('cases')
    .select('case_code,status,latitude,longitude')
    .eq('id', data.case_id)
    .single();

  if (caseRow) {
    if (['SUBMITTED', 'PENDING_ROUTING', 'ROUTING', 'ACCEPTED'].includes(caseRow.status)) {
      await cancelActiveDispatch(
        data.case_id,
        req.actor!.id,
        'Escalation claimed directly by PCRN Level 2',
      );
      await admin
        .from('cases')
        .update({ status: 'NEEDS_SUPPORT' })
        .eq('id', data.case_id)
        .in('status', ['SUBMITTED', 'PENDING_ROUTING', 'ROUTING', 'ACCEPTED']);
    }
    const { data: existingAssign } = await admin
      .from('case_assignments')
      .select('id,status')
      .eq('case_id', data.case_id)
      .eq('responder_id', req.actor!.id)
      .eq('assistance_type', 'PCRN')
      .maybeSingle();

    if (existingAssign) {
      if (existingAssign.status !== 'ACCEPTED') {
        await admin
          .from('case_assignments')
          .update({ status: 'ACCEPTED', responded_at: new Date().toISOString() })
          .eq('id', existingAssign.id);
      }
    } else {
      const { data: respLoc } = await admin
        .from('responder_locations')
        .select('latitude,longitude')
        .eq('responder_id', req.actor!.id)
        .maybeSingle();

      let distance: number | null = null;
      if (respLoc) {
        const toRad = (d: number) => (d * Math.PI) / 180;
        const lat1 = Number(caseRow.latitude);
        const lon1 = Number(caseRow.longitude);
        const lat2 = Number(respLoc.latitude);
        const lon2 = Number(respLoc.longitude);
        const dlat = toRad(lat2 - lat1);
        const dlon = toRad(lon2 - lon1);
        const h =
          Math.sin(dlat / 2) ** 2 +
          Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dlon / 2) ** 2;
        distance = 6371 * 2 * Math.asin(Math.sqrt(h));
      }

      await admin.from('case_assignments').insert({
        case_id: data.case_id,
        responder_id: req.actor!.id,
        assistance_type: 'PCRN',
        distance_km: distance,
        status: 'ACCEPTED',
        responded_at: new Date().toISOString(),
      });
    }
  }

  await admin.from('case_status_history').insert({
    case_id: data.case_id,
    status: 'NEEDS_SUPPORT',
    changed_by: req.actor!.id,
    note: 'Level 2 claimed escalation',
  });

  await admin
    .from('notifications')
    .update({ read_at: new Date().toISOString() })
    .eq('user_id', req.actor!.id)
    .eq('case_id', data.case_id)
    .in('type', ['ESCALATION', 'ESCALATED_TO_L2'])
    .is('read_at', null);

  if (data.requested_by && data.requested_by !== req.actor!.id) {
    const caseLabel = caseRow?.case_code || data.case_id;
    await notifyOne(data.requested_by, {
      case_id: data.case_id,
      title: `Level 2 accepted escalation (${caseLabel})`,
      body: `A Level 2 coordinator has claimed ${caseLabel} and is now coordinating support.`,
      type: 'ESCALATION',
    });
  }

  await audit(req.actor!.id, 'ESCALATION_CLAIMED', 'escalation', escalationId, {
    case_id: data.case_id,
  });
  return res.json(data);
});

verificationRouter.post('/escalations/:id/update', requireRole('pcrn_l2'), async (req, res) => {
  const escalationId = String(req.params.id);
  const input = z.object({ notes: z.string().min(1).max(4000) }).safeParse(req.body);
  if (!input.success) return res.status(400).json({ error: 'Notes are required' });

  const { data: esc } = await admin
    .from('case_escalations')
    .select('id,case_id')
    .eq('id', escalationId)
    .eq('handled_by', req.actor!.id)
    .eq('status', 'IN_PROGRESS')
    .maybeSingle();
  if (!esc) {
    return res
      .status(403)
      .json({ error: 'You are not handling this escalation or it is not in progress' });
  }

  await admin.from('case_status_history').insert({
    case_id: esc.case_id,
    status: 'NEEDS_SUPPORT',
    changed_by: req.actor!.id,
    note: `L2 update: ${input.data.notes}`,
  });

  await audit(req.actor!.id, 'ESCALATION_UPDATED', 'escalation', escalationId, {
    case_id: esc.case_id,
  });
  return res.json({ escalation_id: escalationId, case_id: esc.case_id, update: 'recorded' });
});

verificationRouter.post(
  '/escalations/:id/evidence',
  requireRole('pcrn_l2'),
  evidenceUpload.single('file'),
  async (req, res) => {
    const escalationId = String(req.params.id);
    if (!req.file) {
      return res.status(400).json({ error: 'Supported image or video file required' });
    }
    if (!hasValidMediaMagicBytes(req.file.buffer, req.file.mimetype)) {
      return res.status(400).json({ error: 'Unsupported or corrupted file signature' });
    }

    const { data: esc } = await admin
      .from('case_escalations')
      .select('id,case_id')
      .eq('id', escalationId)
      .eq('handled_by', req.actor!.id)
      .eq('status', 'IN_PROGRESS')
      .maybeSingle();
    if (!esc) {
      return res
        .status(403)
        .json({ error: 'You are not handling this escalation or it is not in progress' });
    }

    const path = `${req.actor!.id}/${esc.case_id}/${randomUUID()}`;
    const up = await admin.storage
      .from(env.VERIFICATION_STORAGE_BUCKET)
      .upload(path, req.file.buffer, { contentType: req.file.mimetype, upsert: false });
    if (up.error) return res.status(400).json({ error: 'Evidence upload failed' });

    const { data, error } = await admin
      .from('verification_evidence')
      .insert({
        case_id: esc.case_id,
        verifier_id: req.actor!.id,
        storage_path: path,
        original_name: req.file.originalname,
        mime_type: req.file.mimetype,
        size_bytes: req.file.size,
      })
      .select('id,created_at')
      .single();

    if (error) {
      await admin.storage.from(env.VERIFICATION_STORAGE_BUCKET).remove([path]);
      return res.status(400).json({ error: sanitizeError(error) });
    }

    await audit(req.actor!.id, 'L2_EVIDENCE_UPLOADED', 'escalation', escalationId, {
      case_id: esc.case_id,
    });
    return res.status(201).json(data);
  },
);

verificationRouter.post('/escalations/:id/resolve', requireRole('pcrn_l2'), async (req, res) => {
  const escalationId = String(req.params.id);
  const input = z
    .object({
      resolution: z.enum(['VERIFIED', 'NOT_VERIFIED', 'RETURNED_TO_L1']),
      notes: z.string().trim().min(10).max(4000),
    })
    .strict()
    .safeParse(req.body);
  if (!input.success) {
    return res.status(400).json({ error: 'Resolution status and notes are required' });
  }

  const { data: esc, error: escErr } = await admin
    .from('case_escalations')
    .select('id,case_id')
    .eq('id', escalationId)
    .eq('handled_by', req.actor!.id)
    .eq('status', 'IN_PROGRESS')
    .maybeSingle();
  if (escErr || !esc) {
    return res
      .status(409)
      .json({ error: 'Escalation is not in progress or you are not the handler' });
  }

  const { data: currentCase, error: currentCaseError } = await admin
    .from('cases')
    .select('id,status,reported_by')
    .eq('id', esc.case_id)
    .maybeSingle();
  if (currentCaseError) return res.status(400).json({ error: sanitizeError(currentCaseError) });
  if (!currentCase) return res.status(404).json({ error: 'Case not found' });
  if (currentCase.status !== 'NEEDS_SUPPORT') {
    return res.status(409).json({ error: 'Case is no longer awaiting Level 2 review' });
  }

  const verificationStatus =
    input.data.resolution === 'RETURNED_TO_L1' ? 'NEEDS_SUPPORT' : input.data.resolution;
  const { data: verificationRow, error: verificationError } = await admin
    .from('case_verifications')
    .insert({
      case_id: esc.case_id,
      verifier_id: req.actor!.id,
      status: verificationStatus,
      notes: input.data.notes,
    })
    .select('id')
    .single();
  if (verificationError || !verificationRow) {
    return res.status(400).json({ error: sanitizeError(verificationError) });
  }

  const targetCaseStatus =
    input.data.resolution === 'RETURNED_TO_L1' ? 'VERIFICATION' : input.data.resolution;
  const { data: changed, error: changeError } = await admin
    .from('cases')
    .update({ status: targetCaseStatus })
    .eq('id', esc.case_id)
    .eq('status', 'NEEDS_SUPPORT')
    .select('id')
    .maybeSingle();

  if (changeError || !changed) {
    await admin.from('case_verifications').delete().eq('id', verificationRow.id);
    return res.status(409).json({ error: 'Case changed before the Level 2 decision was recorded' });
  }

  const historyNote =
    input.data.resolution === 'RETURNED_TO_L1'
      ? 'L2 returned case to Level 1 for further review'
      : `L2 resolution: ${input.data.resolution}`;
  const { error: historyError } = await admin.from('case_status_history').insert({
    case_id: esc.case_id,
    status: targetCaseStatus,
    changed_by: req.actor!.id,
    note: historyNote,
  });
  if (historyError) {
    return res.status(500).json({ error: 'Decision recorded but case history could not be recorded' });
  }

  if (input.data.resolution === 'VERIFIED') {
    const { data: pendingOrgs, error: pendingError } = await admin
      .from('case_assistance')
      .select('assistance_type')
      .eq('case_id', esc.case_id)
      .eq('status', 'PENDING')
      .in('assistance_type', ['NGO', 'HOSPITAL', 'POLICE']);
    if (pendingError) return res.status(400).json({ error: sanitizeError(pendingError) });

    if (pendingOrgs && pendingOrgs.length > 0) {
      const pendingTypes = pendingOrgs.map((o) => o.assistance_type as string);
      const { error: routingError } = await routeOrganizationsAfterVerification(
        esc.case_id,
        req.actor!.id,
        pendingTypes,
      );
      if (routingError) {
        return res
          .status(502)
          .json({ error: 'Verification was recorded; organization routing needs retry' });
      }
      const { error: routedHistoryError } = await admin.from('case_status_history').insert({
        case_id: esc.case_id,
        status: 'ORG_PENDING',
        changed_by: req.actor!.id,
        note: 'L2 verified. Organization routing initiated.',
      });
      if (routedHistoryError) {
        return res
          .status(500)
          .json({ error: 'Verification was recorded; routing history could not be recorded' });
      }
    }
  }

  const { data: resolvedEscalation, error: resolveError } = await admin
    .from('case_escalations')
    .update({ status: 'RESOLVED', handled_at: new Date().toISOString() })
    .eq('id', escalationId)
    .eq('handled_by', req.actor!.id)
    .eq('status', 'IN_PROGRESS')
    .select('id')
    .maybeSingle();
  if (resolveError || !resolvedEscalation) {
    return res
      .status(409)
      .json({ error: 'Case decision was recorded but escalation status could not be finalized' });
  }

  await audit(req.actor!.id, 'ESCALATION_RESOLVED', 'escalation', escalationId, {
    case_id: esc.case_id,
    resolution: input.data.resolution,
  });
  await notifyOne(currentCase.reported_by, {
    case_id: esc.case_id,
    title: 'Level 2 review completed',
    body:
      input.data.resolution === 'VERIFIED'
        ? 'Your report has passed Level 2 review.'
        : input.data.resolution === 'NOT_VERIFIED'
          ? 'Level 2 review is complete. Contact support if you need clarification.'
          : 'Level 2 returned your report for additional Level 1 review.',
    type: 'CASE_STATUS_UPDATED',
  });
  return res.json({
    escalation_id: escalationId,
    case_id: esc.case_id,
    resolution: input.data.resolution,
  });
});
