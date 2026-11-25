import { createHash, randomUUID } from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import {
  CASE_STATUSES,
  NATIONAL_EMERGENCY_CONTACTS,
  REPORT_CATEGORIES,
  ROLE_TO_ASSISTANCE,
  VERIFIED_ORG_VISIBLE_STATUSES,
} from '../config/constants.js';
import {
  ORGANIZATION_SERVICE_CODES,
  deriveRequiredServicesForAssistance,
  type OrgAssistanceType,
} from '../config/organization-services.js';
import { env } from '../config/env.js';
import { requireRole } from '../middleware/auth.js';
import {
  approvedOrganizationForResponder,
  hasCurrentHumanVerification,
  latestVerificationStatuses,
} from '../services/case-access.service.js';
import {
  hasAuthorizedL3CaseAccess,
  listAuthorizedL3AssignedCaseIds,
  type L3AssignmentMeta,
} from '../services/professional-management.service.js';
import {
  cancelActiveDispatch,
  startProgressiveDispatch,
} from '../services/dispatch.service.js';
import {
  resolveEmergencyContacts,
  triggerCaseEmergencyNotifications,
} from '../services/emergency.service.js';
import { evaluateOrganizationsForCase } from '../services/organization-routing.service.js';
import {
  beginIdempotentRequest,
  completeIdempotentRequest,
  computeRequestHash,
  releaseIdempotentRequest,
  validateIdempotencyKey,
} from '../services/idempotency.service.js';
import { audit, logAccess } from '../utils/audit.js';
import { notifyMany, notifyOne } from '../utils/notify.js';
import { sanitizeError } from '../utils/sanitize-error.js';
import { admin } from '../utils/supabase.js';
import { evidenceUpload, hasValidMediaMagicBytes } from '../utils/upload.js';

export const casesRouter = Router();

const createReportSchema = z
  .object({
    child_description: z.string().trim().min(10).max(5000),
    latitude: z.number().gte(-90).lte(90),
    longitude: z.number().gte(-180).lte(180),
    location_label: z.string().trim().max(300).optional(),
    emergency_level: z.enum(['STANDARD', 'URGENT', 'IMMEDIATE']).default('STANDARD'),
    assistance_types: z
      .array(z.enum(['PCRN', 'NGO', 'HOSPITAL', 'POLICE']))
      .min(1)
      .refine((types) => new Set(types).size === types.length, {
        message: 'Assistance types must be unique',
      })
      .refine((types) => types.includes('PCRN'), {
        message: 'PCRN assistance is required so a trained responder can verify the report',
      }),
    assistance_notes: z.string().trim().max(2000).optional(),
    required_services: z.array(z.enum(ORGANIZATION_SERVICE_CODES)).max(9).optional(),
    report_categories: z
      .array(z.enum(REPORT_CATEGORIES))
      .min(1)
      .max(8)
      .refine((values) => new Set(values).size === values.length, {
        message: 'Report categories must be unique',
      })
      .optional(),
    report_details: z
      .object({
        age_band: z.enum(['Under 5', '5–10', '11–14', '15–17', 'Unknown']).optional(),
        child_count: z.enum(['1', '2', '3+', 'Unknown']).optional(),
        still_present: z.enum(['Yes', 'No', 'Not sure']).optional(),
        can_stay: z.enum(['Yes', 'No']).optional(),
        state: z.string().trim().max(100).optional(),
        district: z.string().trim().max(100).optional(),
        notes: z.string().trim().max(4000).optional(),
      })
      .strict()
      .optional(),
  })
  .strict();

// List cases (role-scoped; L3 strictly post-verification only)
casesRouter.get('/cases', async (req, res) => {
  const roles = req.actor!.roles;
  const userId = req.actor!.id;

  const isResponder = roles.some((r) =>
    ['pcrn_l1', 'pcrn_l2', 'pcrn_l3', 'ngo', 'hospital', 'police'].includes(r),
  );
  const isCitizen = roles.includes('citizen');
  const isL3 = roles.includes('pcrn_l3');

  const idSet = new Set<string>();

  if (isCitizen) {
    const { data: own, error } = await admin
      .from('cases')
      .select('id')
      .eq('reported_by', userId);
    if (error) return res.status(400).json({ error: sanitizeError(error) });
    for (const c of own ?? []) idSet.add(c.id);
  }

  if (isResponder) {
    const { data: assignments, error } = await admin
      .from('case_assignments')
      .select('case_id,assistance_type,status')
      .eq('responder_id', userId);
    if (error) return res.status(400).json({ error: sanitizeError(error) });

    const roleTypes = new Set(roles.map((role) => ROLE_TO_ASSISTANCE[role]).filter(Boolean));
    const eligibleAssignments = (assignments ?? []).filter((a) => {
      if (a.assistance_type === 'PCRN') {
        return roles.some((r) => ['pcrn_l1', 'pcrn_l2'].includes(r));
      }
      return roleTypes.has(a.assistance_type) && a.status === 'ACCEPTED';
    });

    const orgAssignments = eligibleAssignments.filter((a) => a.assistance_type !== 'PCRN');
    const verificationStatuses = await latestVerificationStatuses(
      orgAssignments.map((a) => a.case_id),
    );
    const approvedOrgId = orgAssignments.length
      ? await approvedOrganizationForResponder(
          userId,
          [...roleTypes].filter((type): type is 'NGO' | 'HOSPITAL' | 'POLICE' => Boolean(type)),
        )
      : null;

    let approvedOrgType: string | null = null;
    if (approvedOrgId) {
      const { data: org, error: orgError } = await admin
        .from('organizations')
        .select('organization_type')
        .eq('id', approvedOrgId)
        .maybeSingle();
      if (orgError) return res.status(400).json({ error: sanitizeError(orgError) });
      approvedOrgType = org?.organization_type ?? null;
    }

    for (const a of eligibleAssignments) {
      if (
        a.assistance_type === 'PCRN' ||
        (approvedOrgType === a.assistance_type &&
          verificationStatuses.get(a.case_id) === 'VERIFIED')
      ) {
        idSet.add(a.case_id);
      }
    }
  }

  // L3 post-verification view ONLY, strictly scoped to active/completed NGO-authorized assignments
  const l3AssignmentsByCase = new Map<string, L3AssignmentMeta>();
  if (isL3 && !roles.includes('admin')) {
    const l3Data = await listAuthorizedL3AssignedCaseIds(userId);
    for (const [cid, meta] of l3Data.assignmentsByCase.entries()) {
      l3AssignmentsByCase.set(cid, meta);
    }

    const candidateIds = l3Data.allAssignedCaseIds;
    if (candidateIds.length > 0) {
      const [{ data: candidateCases, error: l3CasesErr }, vStatuses] = await Promise.all([
        admin
          .from('cases')
          .select('id,status')
          .in('id', candidateIds)
          .in('status', VERIFIED_ORG_VISIBLE_STATUSES as unknown as string[]),
        latestVerificationStatuses(candidateIds),
      ]);
      if (l3CasesErr) return res.status(400).json({ error: sanitizeError(l3CasesErr) });
      for (const c of candidateCases ?? []) {
        if (vStatuses.get(c.id) === 'VERIFIED') {
          idSet.add(c.id);
        }
      }
    }
  }

  if (idSet.size === 0) return res.json([]);

  const ids = [...idSet];
  const { data, error } = isL3
    ? await admin
        .from('cases')
        .select(
          'id,case_code,status,emergency_level,report_categories,child_description,location_label,cannot_call_emergency,reported_by,created_at,updated_at,case_assistance(assistance_type),case_status_history(status,note,created_at),case_interventions(notes,outcome,created_at)',
        )
        .in('id', ids)
        .order('created_at', { ascending: false })
        .limit(200)
    : await admin
        .from('cases')
        .select(
          'id,case_code,status,emergency_level,report_categories,child_description,location_label,cannot_call_emergency,reported_by,created_at,updated_at,case_assistance(assistance_type),case_status_history(status,note,created_at)',
        )
        .in('id', ids)
        .order('created_at', { ascending: false })
        .limit(200);
  if (error) return res.status(400).json({ error: sanitizeError(error) });

  const formatted = ((data ?? []) as Array<Record<string, unknown> & { id: string; reported_by?: string }>).map(
    (row) => {
      const { reported_by, ...rest } = row;
      return {
        ...rest,
        is_reported_by_me: reported_by === userId,
        is_assigned_l3: l3AssignmentsByCase.has(row.id),
        professional_assignment: l3AssignmentsByCase.get(row.id) ?? null,
      };
    },
  );
  return res.json(formatted);
});

// Create report (PCRN-first, idempotency-protected)
casesRouter.post('/cases', requireRole('citizen'), async (req, res, next) => {
  const input = createReportSchema.safeParse(req.body);
  if (!input.success) {
    return res.status(400).json({ error: 'Invalid report', details: input.error.flatten() });
  }

  const idemCheck = validateIdempotencyKey(req.header('idempotency-key'));
  if (idemCheck.error) {
    return res.status(400).json({ error: idemCheck.error });
  }

  let idemRecordId: string | null = null;
  let idemHash: string | null = null;

  if (idemCheck.key) {
    idemHash = computeRequestHash(input.data);
    try {
      const begin = await beginIdempotentRequest({
        scope: `POST:/cases:${req.actor!.id}`,
        key: idemCheck.key,
        requestHash: idemHash,
      });
      if (begin.outcome === 'REPLAY') {
        return res
          .status(begin.statusCode)
          .set('Idempotency-Replayed', 'true')
          .json(begin.body);
      }
      if (begin.outcome === 'CONFLICT') {
        return res.status(begin.statusCode).json({ error: begin.error });
      }
      idemRecordId = begin.recordId;
    } catch (err) {
      return res.status(500).json({ error: sanitizeError(err) });
    }
  }

  try {
    const { data: c, error } = await admin
      .from('cases')
      .insert({
        reported_by: req.actor!.id,
        child_description: input.data.child_description,
        report_categories: input.data.report_categories ?? ['OTHER'],
        report_details: input.data.report_details ?? {},
        latitude: input.data.latitude,
        longitude: input.data.longitude,
        location_label: input.data.location_label,
        emergency_level: input.data.emergency_level,
        status: 'PENDING_ROUTING',
      })
      .select('id,case_code,status,created_at,report_categories')
      .single();

    if (error || !c) {
      if (idemRecordId) await releaseIdempotentRequest(idemRecordId);
      return res.status(400).json({ error: sanitizeError(error) });
    }

    const assistance = await admin.from('case_assistance').insert(
      input.data.assistance_types.map((assistance_type) => ({
        case_id: c.id,
        assistance_type,
        notes: input.data.assistance_notes,
        required_services:
          assistance_type === 'PCRN'
            ? []
            : deriveRequiredServicesForAssistance({
                assistanceType: assistance_type as OrgAssistanceType,
                reportCategories: input.data.report_categories ?? ['OTHER'],
                notes: input.data.assistance_notes ?? input.data.child_description,
                explicitServices: input.data.required_services,
              }),
      })),
    );

    const history = await admin.from('case_status_history').insert({
      case_id: c.id,
      status: 'PENDING_ROUTING',
      changed_by: req.actor!.id,
    });

    const routed =
      assistance.error || history.error
        ? { dispatch: null, created: false, offeredCount: 0, error: assistance.error ?? history.error }
        : await startProgressiveDispatch(c.id, { actorId: req.actor!.id });

    const emergencyGuidance = await resolveEmergencyContacts({
      state: input.data.report_details?.state ?? null,
      district: input.data.report_details?.district ?? null,
    });

    // If emergency_level is IMMEDIATE, persist emergency_events and proactively alert L2/admins via durable outbox
    if (input.data.emergency_level === 'IMMEDIATE') {
      await admin.from('emergency_events').insert({
        case_id: c.id,
        triggered_by: req.actor!.id,
        kind: 'IMMEDIATE_REPORT_CREATED',
        old_level: null,
        new_level: 'IMMEDIATE',
        reason: 'Citizen submitted IMMEDIATE emergency report',
        metadata: {
          dispatch_id: routed.dispatch?.id ?? null,
          escalation_id: routed.dispatch?.escalation_id ?? null,
          escalation_status: routed.dispatch?.escalation_status ?? 'NONE',
        },
      });

      const emergencyRoles =
        routed.dispatch?.escalation_status === 'ESCALATED_L2' ? ['admin'] : ['pcrn_l2', 'admin'];
      const { data: emergencyWatchers } = await admin
        .from('user_roles')
        .select('user_id')
        .in('role', emergencyRoles)
        .eq('is_active', true)
        .eq('approval_status', 'APPROVED');
      if (emergencyWatchers && emergencyWatchers.length > 0) {
        await triggerCaseEmergencyNotifications({
          caseId: c.id,
          targetUserIds: emergencyWatchers.map((w) => w.user_id),
          dedupePrefix: `emergency-case-created:${c.id}`,
          title: 'IMMEDIATE emergency report submitted',
          body: `Case ${c.case_code} was marked IMMEDIATE danger and queued for PCRN human verification.`,
        });
      }
    }

    if (routed.error) {
      await audit(req.actor!.id, 'CASE_SUBMITTED_ROUTING_PENDING', 'case', c.id, {
        assistance_error: Boolean(assistance.error),
        history_error: Boolean(history.error),
        routing_error: Boolean(routed.error),
      });
      const { data: adminRoles } = await admin
        .from('user_roles')
        .select('user_id')
        .eq('role', 'admin')
        .eq('is_active', true)
        .eq('approval_status', 'APPROVED');
      await notifyMany((adminRoles ?? []).map((row) => row.user_id), {
        case_id: c.id,
        title: 'Report needs routing attention',
        body: `Case ${c.case_code} was saved but could not be fully queued. Review the case and its assistance requirements.`,
        type: 'CASE_ROUTING_REQUIRED',
      });

      const response202 = {
        ...c,
        status: c.status,
        routing_pending: true,
        emergency_contacts:
          input.data.emergency_level === 'IMMEDIATE' ? [...NATIONAL_EMERGENCY_CONTACTS] : [],
        emergency_guidance: emergencyGuidance,
        message:
          'Your report was saved and flagged for routing review. Keep your case code for reference.',
      };
      if (idemRecordId && idemHash) {
        await completeIdempotentRequest(idemRecordId, idemHash, 202, response202);
      }
      return res.status(202).json(response202);
    }

    await audit(req.actor!.id, 'CASE_CREATED', 'case', c.id, {
      assistance_types: input.data.assistance_types,
      emergency_level: input.data.emergency_level,
      dispatch_id: routed.dispatch?.id ?? null,
    });
    await notifyOne(req.actor!.id, {
      case_id: c.id,
      title: 'Report received',
      body: 'Your report was received and is awaiting PCRN human review.',
      type: 'CASE_STATUS_UPDATED',
    });

    const { data: after } = await admin.from('cases').select('status').eq('id', c.id).maybeSingle();
    const status = after?.status ?? c.status;

    const response201 = {
      ...c,
      status,
      queued_for_routing: status === 'ROUTING' || status === 'PENDING_ROUTING',
      dispatch: routed.dispatch
        ? {
            id: routed.dispatch.id,
            status: routed.dispatch.status,
            current_stage: routed.dispatch.current_stage,
            current_radius_m: routed.dispatch.current_radius_m,
            escalation_status: routed.dispatch.escalation_status,
            escalation_id: routed.dispatch.escalation_id,
            offers_created: routed.offeredCount,
          }
        : null,
      emergency_contacts:
        input.data.emergency_level === 'IMMEDIATE' ? [...NATIONAL_EMERGENCY_CONTACTS] : [],
      emergency_guidance: emergencyGuidance,
    };
    if (idemRecordId && idemHash) {
      await completeIdempotentRequest(idemRecordId, idemHash, 201, response201);
    }
    return res.status(201).json(response201);
  } catch (err) {
    if (idemRecordId) {
      await releaseIdempotentRequest(idemRecordId);
    }
    return next(err);
  }
});

// Search cases (must be registered BEFORE /cases/:id; scoped for L1/L2)
casesRouter.get('/cases/search', requireRole('admin', 'pcrn_l1', 'pcrn_l2'), async (req, res) => {
  const q = typeof req.query.q === 'string' ? req.query.q.replace(/[,()%]/g, ' ').trim() : '';
  const status = typeof req.query.status === 'string' ? req.query.status : undefined;
  const limit = Math.min(Number(req.query.limit) || 50, 200);

  if (!q && !status) {
    return res.status(400).json({ error: 'Provide a search query (q) or status filter' });
  }
  if (status && !CASE_STATUSES.includes(status as (typeof CASE_STATUSES)[number])) {
    return res.status(400).json({ error: 'Unknown status filter' });
  }

  const isAdmin = req.actor!.roles.includes('admin');
  let scopedIds: string[] | null = null;

  if (!isAdmin) {
    const [{ data: myAssignments }, { data: myEscalations }] = await Promise.all([
      admin
        .from('case_assignments')
        .select('case_id')
        .eq('responder_id', req.actor!.id)
        .in('status', ['ACCEPTED', 'OFFERED']),
      admin
        .from('case_escalations')
        .select('case_id')
        .eq('handled_by', req.actor!.id),
    ]);
    const idSet = new Set<string>([
      ...(myAssignments ?? []).map((a) => a.case_id),
      ...(myEscalations ?? []).map((e) => e.case_id),
    ]);
    if (req.actor!.roles.includes('pcrn_l2')) {
      const { data: openEsc } = await admin
        .from('case_escalations')
        .select('case_id')
        .eq('status', 'OPEN');
      for (const e of openEsc ?? []) idSet.add(e.case_id);
    }
    scopedIds = [...idSet];
    if (scopedIds.length === 0) return res.json([]);
  }

  let query = admin
    .from('cases')
    .select('id,case_code,status,emergency_level,location_label,created_at,updated_at');

  if (scopedIds !== null) {
    query = query.in('id', scopedIds);
  }
  if (q) {
    query = query.or(
      `case_code.ilike.%${q}%,location_label.ilike.%${q}%,child_description.ilike.%${q}%`,
    );
  }
  if (status) {
    query = query.eq('status', status);
  }

  const { data, error } = await query.order('created_at', { ascending: false }).limit(limit);
  if (error) return res.status(400).json({ error: sanitizeError(error) });
  return res.json(data);
});

// Get single case (role-based field projection; L3 restricted to VERIFIED cases)
casesRouter.get('/cases/:id', async (req, res) => {
  const caseId = String(req.params.id);
  const filterKey = caseId.startsWith('NR-') ? 'case_code' : 'id';
  const roles = req.actor!.roles;
  const userId = req.actor!.id;

  if (roles.includes('admin')) {
    const { data, error } = await admin
      .from('cases')
      .select(
        'id,case_code,status,emergency_level,report_categories,report_details,child_description,latitude,longitude,location_label,cannot_call_emergency,reported_by,created_at,updated_at,case_assistance(assistance_type,status,notes),case_status_history(status,changed_by,note,created_at),case_assignments(id,responder_id,assistance_type,distance_km,status,offered_at,responded_at),case_verifications(id,verifier_id,status,notes,created_at),case_escalations(id,requested_by,reason,status,handled_by,handled_at,created_at),case_interventions(id,organization_id,updated_by,notes,outcome,created_at),case_followups(id,created_by,scheduled_for,notes,outcome,created_at)',
      )
      .eq(filterKey, caseId)
      .maybeSingle();
    if (error) return res.status(400).json({ error: sanitizeError(error) });
    if (!data) return res.status(404).json({ error: 'Case not found' });
    return res.json(data);
  }

  const { data: base, error: baseErr } = await admin
    .from('cases')
    .select('id,status,reported_by')
    .eq(filterKey, caseId)
    .maybeSingle();
  if (baseErr) return res.status(400).json({ error: sanitizeError(baseErr) });
  if (!base) return res.status(404).json({ error: 'Case not found' });

  const isOwn = base.reported_by === userId;
  const isL3 = roles.includes('pcrn_l3');
  const isVerifiedForOrgOrL3 =
    (VERIFIED_ORG_VISIBLE_STATUSES as readonly string[]).includes(base.status) &&
    (await hasCurrentHumanVerification(base.id));

  // L3 can ONLY view verified post-verification cases actively assigned to them via their Partner NGO
  let l3View = false;
  let l3AssignmentMeta: L3AssignmentMeta | null = null;
  if (isL3 && isVerifiedForOrgOrL3) {
    const l3Access = await hasAuthorizedL3CaseAccess(base.id, userId, 'read');
    if (l3Access.allowed && l3Access.assignment) {
      l3View = true;
      l3AssignmentMeta = l3Access.assignment;
    }
  }

  let involved = isOwn || l3View;
  if (!involved) {
    const [{ data: assignment }, { data: escalation }] = await Promise.all([
      admin
        .from('case_assignments')
        .select('id,assistance_type')
        .eq('case_id', base.id)
        .eq('responder_id', userId)
        .eq('status', 'ACCEPTED'),
      admin
        .from('case_escalations')
        .select('id')
        .eq('case_id', base.id)
        .eq('handled_by', userId)
        .eq('status', 'IN_PROGRESS')
        .limit(1),
    ]);

    const acceptedPcrnAssignment = (assignment ?? []).some(
      (row) =>
        row.assistance_type === 'PCRN' &&
        roles.some((role) => ['pcrn_l1', 'pcrn_l2'].includes(role)),
    );
    const acceptedOrgAssignments = (assignment ?? []).filter((row) =>
      roles.some((role) => ROLE_TO_ASSISTANCE[role] === row.assistance_type),
    );

    let authorizedOrgAssignment = false;
    if (acceptedOrgAssignments.length > 0 && isVerifiedForOrgOrL3) {
      const orgId = await approvedOrganizationForResponder(
        userId,
        acceptedOrgAssignments.map((r) => r.assistance_type),
      );
      authorizedOrgAssignment = Boolean(orgId);
    }

    involved =
      acceptedPcrnAssignment ||
      authorizedOrgAssignment ||
      ((escalation ?? []).length > 0 && roles.some((r) => ['pcrn_l1', 'pcrn_l2'].includes(r)));
  }

  if (!involved) return res.status(404).json({ error: 'Case not found' });

  if (isOwn && !l3View) {
    const { data, error } = await admin
      .from('cases')
      .select(
        'id,case_code,status,emergency_level,report_categories,report_details,child_description,latitude,longitude,location_label,created_at,updated_at,cannot_call_emergency,case_assistance(assistance_type),case_status_history(status,created_at)',
      )
      .eq('id', base.id)
      .maybeSingle();
    if (error) return res.status(400).json({ error: sanitizeError(error) });
    if (!data) return res.status(404).json({ error: 'Case not found' });
    return res.json(data);
  }

  const { data, error } = await admin
    .from('cases')
    .select(
      'id,case_code,status,emergency_level,report_categories,report_details,child_description,latitude,longitude,location_label,cannot_call_emergency,created_at,updated_at,case_assistance(assistance_type,status),case_status_history(status,created_at)',
    )
    .eq('id', base.id)
    .maybeSingle();
  if (error) return res.status(400).json({ error: sanitizeError(error) });
  if (!data) return res.status(404).json({ error: 'Case not found' });

  const isOrgOnly =
    roles.some((role) => Boolean(ROLE_TO_ASSISTANCE[role])) &&
    !roles.some((role) => ['pcrn_l1', 'pcrn_l2', 'pcrn_l3', 'admin'].includes(role));
  if (isOrgOnly && data.report_details) {
    const { notes: _privateReporterNotes, ...operationalDetails } = data.report_details as Record<
      string,
      unknown
    >;
    return res.json({
      ...data,
      report_details: operationalDetails,
      ...(l3AssignmentMeta
        ? { is_assigned_l3: true, professional_assignment: l3AssignmentMeta }
        : {}),
    });
  }
  return res.json({
    ...data,
    ...(l3AssignmentMeta
      ? { is_assigned_l3: true, professional_assignment: l3AssignmentMeta }
      : {}),
  });
});

// Citizen evidence upload (with magic-byte check & optional Idempotency-Key retry guard)
casesRouter.post('/cases/:id/evidence', evidenceUpload.single('file'), async (req, res, next) => {
  const caseId = String(req.params.id);
  if (!req.file) {
    return res.status(400).json({ error: 'Supported image or video file required' });
  }
  if (!hasValidMediaMagicBytes(req.file.buffer, req.file.mimetype)) {
    return res.status(400).json({ error: 'Unsupported or corrupted file signature' });
  }

  const idemCheck = validateIdempotencyKey(req.header('idempotency-key'));
  if (idemCheck.error) {
    return res.status(400).json({ error: idemCheck.error });
  }

  const { data: own } = await req
    .db!.from('cases')
    .select('id')
    .eq('id', caseId)
    .eq('reported_by', req.actor!.id)
    .maybeSingle();
  if (!own) return res.status(404).json({ error: 'Case not found' });

  let idemRecordId: string | null = null;
  let idemHash: string | null = null;
  if (idemCheck.key) {
    const fileSha = createHash('sha256').update(req.file.buffer).digest('hex');
    idemHash = computeRequestHash({
      caseId: own.id,
      originalname: req.file.originalname,
      mimetype: req.file.mimetype,
      size: req.file.size,
      sha256: fileSha,
    });
    try {
      const begin = await beginIdempotentRequest({
        scope: `POST:/cases/${own.id}/evidence:${req.actor!.id}`,
        key: idemCheck.key,
        requestHash: idemHash,
      });
      if (begin.outcome === 'REPLAY') {
        return res
          .status(begin.statusCode)
          .set('Idempotency-Replayed', 'true')
          .json(begin.body);
      }
      if (begin.outcome === 'CONFLICT') {
        return res.status(begin.statusCode).json({ error: begin.error });
      }
      idemRecordId = begin.recordId;
    } catch (err) {
      return res.status(500).json({ error: sanitizeError(err) });
    }
  }

  try {
    const path = `${req.actor!.id}/${own.id}/${randomUUID()}`;
    const up = await admin.storage
      .from(env.STORAGE_BUCKET)
      .upload(path, req.file.buffer, { contentType: req.file.mimetype, upsert: false });
    if (up.error) {
      if (idemRecordId) await releaseIdempotentRequest(idemRecordId);
      return res.status(400).json({ error: 'Evidence upload failed' });
    }

    const { data, error } = await admin
      .from('case_evidence')
      .insert({
        case_id: own.id,
        storage_path: path,
        original_name: req.file.originalname,
        mime_type: req.file.mimetype,
        size_bytes: req.file.size,
        uploaded_by: req.actor!.id,
      })
      .select('id,created_at')
      .single();
    if (error) {
      await admin.storage.from(env.STORAGE_BUCKET).remove([path]);
      if (idemRecordId) await releaseIdempotentRequest(idemRecordId);
      return res.status(400).json({ error: sanitizeError(error) });
    }

    await audit(req.actor!.id, 'EVIDENCE_UPLOADED', 'case', own.id);
    if (idemRecordId && idemHash) {
      await completeIdempotentRequest(idemRecordId, idemHash, 201, data);
    }
    return res.status(201).json(data);
  } catch (err) {
    if (idemRecordId) await releaseIdempotentRequest(idemRecordId);
    return next(err);
  }
});

// Authorized case evidence retrieval (citizen owner, assigned PCRN, L2 handler, verified L3, verified assigned org, admin)
casesRouter.get('/cases/:id/evidence', async (req, res) => {
  const rawCaseId = String(req.params.id);
  const filterKey = rawCaseId.startsWith('NR-') ? 'case_code' : 'id';
  const roles = req.actor!.roles;
  const userId = req.actor!.id;

  const { data: caseRow, error: caseErr } = await admin
    .from('cases')
    .select('id,status,reported_by')
    .eq(filterKey, rawCaseId)
    .maybeSingle();
  if (caseErr) return res.status(400).json({ error: sanitizeError(caseErr) });
  if (!caseRow) return res.status(404).json({ error: 'Case not found' });

  const resolvedCaseId = caseRow.id;
  const isAdmin = roles.includes('admin');
  const isOwner = caseRow.reported_by === userId;
  let authorized = isAdmin || isOwner;

  if (!authorized && roles.includes('pcrn_l3')) {
    const isVerified =
      (VERIFIED_ORG_VISIBLE_STATUSES as readonly string[]).includes(caseRow.status) &&
      (await hasCurrentHumanVerification(resolvedCaseId));
    if (isVerified) {
      authorized = (await hasAuthorizedL3CaseAccess(resolvedCaseId, userId, 'read')).allowed;
    }
  }

  if (!authorized) {
    const [{ data: assignments }, { data: escalations }] = await Promise.all([
      admin
        .from('case_assignments')
        .select('id,assistance_type')
        .eq('case_id', resolvedCaseId)
        .eq('responder_id', userId)
        .eq('status', 'ACCEPTED'),
      admin
        .from('case_escalations')
        .select('id')
        .eq('case_id', resolvedCaseId)
        .eq('handled_by', userId)
        .eq('status', 'IN_PROGRESS')
        .limit(1),
    ]);

    const hasPcrn = (assignments ?? []).some(
      (a) =>
        a.assistance_type === 'PCRN' && roles.some((r) => ['pcrn_l1', 'pcrn_l2'].includes(r)),
    );
    const hasEscalation = (escalations ?? []).length > 0 && roles.includes('pcrn_l2');

    let hasVerifiedOrg = false;
    const orgMatches = (assignments ?? []).filter((a) =>
      roles.some((r) => ROLE_TO_ASSISTANCE[r] === a.assistance_type),
    );
    if (
      orgMatches.length > 0 &&
      (VERIFIED_ORG_VISIBLE_STATUSES as readonly string[]).includes(caseRow.status) &&
      (await hasCurrentHumanVerification(resolvedCaseId))
    ) {
      hasVerifiedOrg = Boolean(
        await approvedOrganizationForResponder(
          userId,
          orgMatches.map((a) => a.assistance_type),
        ),
      );
    }

    authorized = hasPcrn || hasEscalation || hasVerifiedOrg;
  }

  if (!authorized) {
    return res.status(403).json({ error: 'You are not authorized to access case evidence' });
  }

  const { data: files, error } = await admin
    .from('case_evidence')
    .select('id,case_id,storage_path,original_name,mime_type,size_bytes,created_at')
    .eq('case_id', resolvedCaseId)
    .order('created_at', { ascending: false });
  if (error) return res.status(400).json({ error: sanitizeError(error) });

  const withUrls = await Promise.all(
    (files ?? []).map(async (ev) => {
      const { data: signed } = await admin.storage
        .from(env.STORAGE_BUCKET)
        .createSignedUrl(ev.storage_path, env.SIGNED_URL_TTL_SECONDS);
      const expiresAtIso = new Date(Date.now() + env.SIGNED_URL_TTL_SECONDS * 1000).toISOString();
      return {
        id: ev.id,
        case_id: ev.case_id,
        original_name: ev.original_name,
        mime_type: ev.mime_type,
        size_bytes: ev.size_bytes,
        created_at: ev.created_at,
        signed_url: signed?.signedUrl ?? null,
        expires_in_seconds: env.SIGNED_URL_TTL_SECONDS,
        expires_at: expiresAtIso,
        unavailable: !signed?.signedUrl,
      };
    }),
  );

  await logAccess(userId, 'CASE_EVIDENCE_ACCESSED', 'case', resolvedCaseId, req, {
    count: withUrls.length,
  });
  await audit(userId, 'CASE_EVIDENCE_ACCESSED', 'case', resolvedCaseId, { count: withUrls.length });
  return res.json(withUrls);
});

// Verification evidence upload (PCRN L1/L2)
casesRouter.post(
  '/cases/:id/verification-evidence',
  requireRole('pcrn_l1', 'pcrn_l2'),
  evidenceUpload.single('file'),
  async (req, res) => {
    const caseId = String(req.params.id);
    if (!req.file) {
      return res.status(400).json({ error: 'Supported image or video file required' });
    }
    if (!hasValidMediaMagicBytes(req.file.buffer, req.file.mimetype)) {
      return res.status(400).json({ error: 'Unsupported or corrupted file signature' });
    }

    const { data: assign } = await admin
      .from('case_assignments')
      .select('id')
      .eq('case_id', caseId)
      .eq('responder_id', req.actor!.id)
      .eq('status', 'ACCEPTED')
      .in('assistance_type', ['PCRN'])
      .maybeSingle();

    const { data: escalation } = await admin
      .from('case_escalations')
      .select('id')
      .eq('case_id', caseId)
      .eq('handled_by', req.actor!.id)
      .eq('status', 'IN_PROGRESS')
      .maybeSingle();

    if (!assign && !escalation) {
      return res
        .status(403)
        .json({ error: 'You do not have an accepted assignment or escalation on this case' });
    }

    const path = `${req.actor!.id}/${caseId}/${randomUUID()}`;
    const up = await admin.storage
      .from(env.VERIFICATION_STORAGE_BUCKET)
      .upload(path, req.file.buffer, { contentType: req.file.mimetype, upsert: false });
    if (up.error) return res.status(400).json({ error: 'Verification evidence upload failed' });

    const { data, error } = await admin
      .from('verification_evidence')
      .insert({
        case_id: caseId,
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

    await audit(req.actor!.id, 'VERIFICATION_EVIDENCE_UPLOADED', 'case', caseId);
    return res.status(201).json(data);
  },
);

// Verification evidence list with signed URLs (L3 restricted to VERIFIED cases!)
casesRouter.get(
  '/cases/:id/verification-evidence',
  requireRole('pcrn_l1', 'pcrn_l2', 'pcrn_l3', 'admin'),
  async (req, res) => {
    const caseId = String(req.params.id);

    const { data: caseRow, error: caseError } = await admin
      .from('cases')
      .select('id,status')
      .eq('id', caseId)
      .maybeSingle();
    if (caseError) return res.status(400).json({ error: sanitizeError(caseError) });
    if (!caseRow) return res.status(404).json({ error: 'Case not found' });

    let authorized = req.actor!.roles.includes('admin');
    if (!authorized && req.actor!.roles.includes('pcrn_l3')) {
      const isVerified =
        (VERIFIED_ORG_VISIBLE_STATUSES as readonly string[]).includes(caseRow.status) &&
        (await hasCurrentHumanVerification(caseId));
      if (isVerified) {
        authorized = (await hasAuthorizedL3CaseAccess(caseId, req.actor!.id, 'read')).allowed;
      }
    }
    if (!authorized) {
      const [{ data: assignment }, { data: escalation }] = await Promise.all([
        admin
          .from('case_assignments')
          .select('id')
          .eq('case_id', caseId)
          .eq('responder_id', req.actor!.id)
          .eq('status', 'ACCEPTED')
          .eq('assistance_type', 'PCRN')
          .limit(1),
        admin
          .from('case_escalations')
          .select('id')
          .eq('case_id', caseId)
          .eq('handled_by', req.actor!.id)
          .eq('status', 'IN_PROGRESS')
          .limit(1),
      ]);
      authorized = (assignment ?? []).length > 0 || (escalation ?? []).length > 0;
    }
    if (!authorized) {
      return res.status(403).json({ error: 'You are not authorized to access this case evidence' });
    }

    const [
      { data: verificationFiles, error: verificationError },
      { data: reporterFiles, error: reporterError },
    ] = await Promise.all([
      admin
        .from('verification_evidence')
        .select('id,case_id,storage_path,original_name,mime_type,size_bytes,created_at')
        .eq('case_id', caseId),
      admin
        .from('case_evidence')
        .select('id,case_id,storage_path,original_name,mime_type,size_bytes,created_at')
        .eq('case_id', caseId),
    ]);
    if (verificationError || reporterError) {
      return res.status(400).json({ error: sanitizeError(verificationError ?? reporterError) });
    }

    const files = [
      ...(verificationFiles ?? []).map((file) => ({
        ...file,
        evidence_type: 'verification',
        bucket: env.VERIFICATION_STORAGE_BUCKET,
      })),
      ...(reporterFiles ?? []).map((file) => ({
        ...file,
        evidence_type: 'report',
        bucket: env.STORAGE_BUCKET,
      })),
    ].sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());

    const withUrls = await Promise.all(
      files.map(async (ev) => {
        const { data: signed } = await admin.storage
          .from(ev.bucket)
          .createSignedUrl(ev.storage_path, env.SIGNED_URL_TTL_SECONDS);
        return {
          id: ev.id,
          case_id: ev.case_id,
          original_name: ev.original_name,
          mime_type: ev.mime_type,
          size_bytes: ev.size_bytes,
          created_at: ev.created_at,
          evidence_type: ev.evidence_type,
          signed_url: signed?.signedUrl ?? null,
        };
      }),
    );

    await logAccess(req.actor!.id, 'VERIFICATION_EVIDENCE_ACCESSED', 'case', caseId, req, {
      count: withUrls.length,
    });
    await audit(req.actor!.id, 'VERIFICATION_EVIDENCE_ACCESSED', 'case', caseId, {
      count: withUrls.length,
    });

    return res.json(withUrls);
  },
);

// Case update (pre-review owner or admin)
casesRouter.patch('/cases/:id', async (req, res) => {
  const caseId = String(req.params.id);
  const isAdmin = req.actor!.roles.includes('admin');
  const isCitizen = req.actor!.roles.includes('citizen');

  const input = z
    .object({
      child_description: z.string().min(10).max(5000).optional(),
      location_label: z.string().max(300).optional(),
      emergency_level: z.enum(['STANDARD', 'URGENT', 'IMMEDIATE']).optional(),
    })
    .strict()
    .safeParse(req.body);
  if (!input.success) {
    return res.status(400).json({ error: 'Invalid update data', details: input.error.flatten() });
  }

  if (isCitizen && !isAdmin) {
    const { data: own } = await admin
      .from('cases')
      .select('id,status')
      .eq('id', caseId)
      .eq('reported_by', req.actor!.id)
      .maybeSingle();
    if (!own) return res.status(404).json({ error: 'Case not found' });
    if (!['PENDING_ROUTING', 'ROUTING'].includes(own.status)) {
      return res.status(409).json({ error: 'Case can no longer be edited' });
    }
  } else if (!isAdmin) {
    return res.status(403).json({ error: 'Only the case owner or an admin can update a case' });
  }

  const updates: Record<string, string> = {};
  if (input.data.child_description) updates.child_description = input.data.child_description;
  if (input.data.location_label !== undefined) updates.location_label = input.data.location_label;
  if (input.data.emergency_level) updates.emergency_level = input.data.emergency_level;

  if (Object.keys(updates).length === 0) {
    return res.status(400).json({ error: 'No fields to update' });
  }

  updates.updated_at = new Date().toISOString();

  const { data, error } = await admin
    .from('cases')
    .update(updates)
    .eq('id', caseId)
    .select('id,case_code,status,child_description,location_label,emergency_level,updated_at')
    .single();
  if (error) return res.status(400).json({ error: sanitizeError(error) });

  await audit(req.actor!.id, 'CASE_UPDATED', 'case', caseId, { fields: Object.keys(updates) });
  return res.json(data);
});

// Case cancellation (audit-preserving)
casesRouter.delete('/cases/:id', async (req, res) => {
  const caseId = String(req.params.id);
  const isAdmin = req.actor!.roles.includes('admin');
  const isCitizen = req.actor!.roles.includes('citizen');

  if (!isCitizen && !isAdmin) {
    return res.status(403).json({ error: 'Only the case owner or an admin can cancel a case' });
  }

  const input = z
    .object({ reason: z.string().trim().min(10).max(1000).optional() })
    .strict()
    .safeParse(req.body ?? {});
  if (!input.success || (isAdmin && !input.data.reason)) {
    return res.status(400).json({
      error: 'A valid cancellation reason is required for administrative cancellation',
    });
  }

  const { data: caseRow, error: caseError } = await admin
    .from('cases')
    .select('id,status,reported_by')
    .eq('id', caseId)
    .maybeSingle();
  if (caseError) return res.status(400).json({ error: sanitizeError(caseError) });
  if (!caseRow) return res.status(404).json({ error: 'Case not found' });

  if (!isAdmin && caseRow.reported_by !== req.actor!.id) {
    return res.status(404).json({ error: 'Case not found' });
  }

  if (!['PENDING_ROUTING', 'ROUTING'].includes(caseRow.status)) {
    return res.status(409).json({ error: 'Only a case awaiting PCRN review can be cancelled' });
  }

  const { data: cancelled, error: cancelError } = await admin
    .from('cases')
    .update({ status: 'CANCELLED' })
    .eq('id', caseId)
    .in('status', ['PENDING_ROUTING', 'ROUTING'])
    .select('id')
    .maybeSingle();
  if (cancelError) return res.status(400).json({ error: sanitizeError(cancelError) });
  if (!cancelled) {
    return res.status(409).json({ error: 'Case changed before cancellation could be recorded' });
  }

  await cancelActiveDispatch(
    caseId,
    req.actor!.id,
    isAdmin
      ? `Administrative cancellation: ${input.data.reason}`
      : 'Report withdrawn by its reporter',
  );

  const { error: assignmentError } = await admin
    .from('case_assignments')
    .update({ status: 'EXPIRED', responded_at: new Date().toISOString() })
    .eq('case_id', caseId)
    .eq('status', 'OFFERED');
  if (assignmentError) {
    return res
      .status(500)
      .json({ error: 'Case cancelled but outstanding offers could not be expired' });
  }

  const { error: historyError } = await admin.from('case_status_history').insert({
    case_id: caseId,
    status: 'CANCELLED',
    changed_by: req.actor!.id,
    note: isAdmin
      ? `Administrative cancellation: ${input.data.reason}`
      : 'Report withdrawn by its reporter',
  });
  if (historyError) {
    return res
      .status(500)
      .json({ error: 'Case cancelled but its history entry could not be recorded' });
  }

  if (isAdmin) {
    await notifyOne(caseRow.reported_by, {
      case_id: caseId,
      title: 'Case status updated',
      body: 'A coordinator cancelled your report before PCRN review began.',
      type: 'CASE_STATUS_UPDATED',
    });
  }
  await audit(req.actor!.id, 'CASE_CANCELLED', 'case', caseId, { administrative: isAdmin });
  return res.json({ case_id: caseId, status: 'CANCELLED', cancelled: true, deleted: false });
});

// Case escalation flow timeline
casesRouter.get('/cases/:id/flow', async (req, res) => {
  const caseId = String(req.params.id);

  const { data: caseRecord } = await admin
    .from('cases')
    .select('id,reported_by,status')
    .eq('id', caseId)
    .maybeSingle();
  if (!caseRecord) return res.status(404).json({ error: 'Case not found' });

  const [{ data: assignments }, { data: isEscalationHandler }] = await Promise.all([
    admin
      .from('case_assignments')
      .select('id,assistance_type,status')
      .eq('case_id', caseId)
      .eq('responder_id', req.actor!.id)
      .eq('status', 'ACCEPTED'),
    admin
      .from('case_escalations')
      .select('id')
      .eq('case_id', caseId)
      .eq('handled_by', req.actor!.id)
      .in('status', ['IN_PROGRESS', 'RESOLVED'])
      .maybeSingle(),
  ]);

  let isVerifiedL3 = false;
  if (
    req.actor!.roles.includes('pcrn_l3') &&
    (VERIFIED_ORG_VISIBLE_STATUSES as readonly string[]).includes(caseRecord.status) &&
    (await hasCurrentHumanVerification(caseRecord.id))
  ) {
    isVerifiedL3 = (await hasAuthorizedL3CaseAccess(caseRecord.id, req.actor!.id, 'read')).allowed;
  }

  const isInvolved =
    req.actor!.roles.includes('admin') ||
    caseRecord.reported_by === req.actor!.id ||
    (assignments ?? []).length > 0 ||
    Boolean(isEscalationHandler) ||
    isVerifiedL3;
  if (!isInvolved) return res.status(403).json({ error: 'Insufficient permissions' });

  const orgAssignments = (assignments ?? []).filter((a) =>
    ['NGO', 'HOSPITAL', 'POLICE'].includes(a.assistance_type),
  );
  if (orgAssignments.length) {
    const organization = await approvedOrganizationForResponder(
      req.actor!.id,
      orgAssignments.map((a) => a.assistance_type),
    );
    if (!organization || !(await hasCurrentHumanVerification(caseRecord.id))) {
      return res.status(404).json({ error: 'Case not found' });
    }
  }

  const { data: escalations, error } = await admin
    .from('case_escalations')
    .select('id,requested_by,reason,status,handled_by,handled_at,created_at')
    .eq('case_id', caseId)
    .order('created_at', { ascending: true });
  if (error) return res.status(400).json({ error: sanitizeError(error) });

  const flow: string[] = [];
  const updates: Array<{ at: string; by: string; text: string }> = [];

  for (const esc of escalations ?? []) {
    const { data: reqUser } = await admin
      .from('user_roles')
      .select('role')
      .eq('user_id', esc.requested_by)
      .maybeSingle();
    const reqRole = reqUser?.role ?? 'citizen';
    const level =
      reqRole === 'pcrn_l1'
        ? 'l1'
        : reqRole === 'pcrn_l2'
          ? 'l2'
          : reqRole === 'pcrn_l3'
            ? 'l3'
            : reqRole;

    if (!flow.includes(level)) flow.push(level);

    let byLabel = level;
    if (reqUser) {
      const { data: profile } = await admin
        .from('profiles')
        .select('full_name')
        .eq('id', esc.requested_by)
        .maybeSingle();
      byLabel = `${level.charAt(0).toUpperCase() + level.slice(1)} · ${profile?.full_name ?? 'Unknown'}`;
    }

    updates.push({
      at: esc.created_at,
      by: byLabel,
      text:
        req.actor!.roles.includes('admin') ||
        req.actor!.roles.some((r) => ['pcrn_l1', 'pcrn_l2', 'pcrn_l3'].includes(r))
          ? esc.reason
          : 'Additional PCRN review was requested.',
    });

    if (esc.status === 'RESOLVED' && esc.handled_at && esc.handled_by) {
      const { data: handlerProfile } = await admin
        .from('profiles')
        .select('full_name')
        .eq('id', esc.handled_by)
        .maybeSingle();
      updates.push({
        at: esc.handled_at,
        by: `Level 2 · ${handlerProfile?.full_name ?? 'Unknown'}`,
        text: 'Escalation resolved',
      });
    }
  }

  let current = 'l1';
  if (flow.includes('l3')) current = 'l3';
  else if (flow.includes('l2')) current = 'l2';
  else if (flow.includes('l1')) current = 'l1';

  return res.json({ flow, current, updates });
});

// Explainable organization routing diagnostics (admin & PCRN Level 2 oversight)
casesRouter.get(
  '/cases/:id/routing-diagnostics',
  requireRole('admin', 'pcrn_l2'),
  async (req, res) => {
    const caseId = String(req.params.id);
    const diagnostics = await evaluateOrganizationsForCase(caseId);
    if (!diagnostics) return res.status(404).json({ error: 'Case not found' });
    return res.json(diagnostics);
  },
);
