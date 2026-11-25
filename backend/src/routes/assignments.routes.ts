import { Router } from 'express';
import { z } from 'zod';
import { ASSISTANCE_ROLES, ROLE_TO_ASSISTANCE } from '../config/constants.js';
import { requireRole } from '../middleware/auth.js';
import {
  approvedOrganizationForResponder,
  hasCurrentHumanVerification,
  isResponderEligible,
  latestVerificationStatuses,
} from '../services/case-access.service.js';
import {
  acceptDispatchOffer,
  declineDispatchOffer,
  DispatchServiceError,
  listResponderDispatchOffers,
  offerActiveDispatchesToResponder,
} from '../services/dispatch.service.js';
import { rerouteAfterDecline, rerouteStuck } from '../services/routing.service.js';
import type { AssistanceType } from '../types/index.js';
import { audit } from '../utils/audit.js';
import { notifyOne } from '../utils/notify.js';
import { sanitizeError } from '../utils/sanitize-error.js';
import { admin } from '../utils/supabase.js';

export const assignmentsRouter = Router();

assignmentsRouter.get(
  '/responders/availability',
  requireRole('pcrn_l1', 'pcrn_l2', 'ngo', 'hospital', 'police'),
  async (req, res) => {
    const { data, error } = await admin
      .from('availability')
      .select('id,starts_at,ends_at,available')
      .eq('responder_id', req.actor!.id)
      .order('starts_at');
    if (error) return res.status(400).json({ error: sanitizeError(error) });
    return res.json(data);
  },
);

assignmentsRouter.put(
  '/responders/availability',
  requireRole('pcrn_l1', 'pcrn_l2', 'ngo', 'hospital', 'police'),
  async (req, res) => {
    const input = z
      .object({
        starts_at: z.string().datetime(),
        ends_at: z.string().datetime(),
        available: z.boolean().default(true),
      })
      .safeParse(req.body);
    if (!input.success) return res.status(400).json({ error: 'Invalid availability period' });

    const { data, error } = await admin
      .from('availability')
      .insert({ responder_id: req.actor!.id, ...input.data })
      .select('id,starts_at,ends_at,available')
      .single();
    if (error) return res.status(400).json({ error: sanitizeError(error) });

    await audit(req.actor!.id, 'AVAILABILITY_UPDATED', 'responder', req.actor!.id);

    const roles = req.actor!.roles;
    if (input.data.available) {
      if (roles.includes('pcrn_l1')) {
        await offerActiveDispatchesToResponder(req.actor!.id);
      }
      if (roles.includes('ngo')) await rerouteStuck('NGO');
      if (roles.includes('hospital')) await rerouteStuck('HOSPITAL');
      if (roles.includes('police')) await rerouteStuck('POLICE');
    }

    return res.status(201).json(data);
  },
);

assignmentsRouter.get(
  '/responders/location',
  requireRole('pcrn_l1', 'pcrn_l2', 'ngo', 'hospital', 'police'),
  async (req, res) => {
    const { data, error } = await admin
      .from('responder_locations')
      .select('responder_id,latitude,longitude,accuracy_m,location_source,recorded_at,updated_at')
      .eq('responder_id', req.actor!.id)
      .maybeSingle();

    if (error) return res.status(400).json({ error: sanitizeError(error) });
    return res.json(data ?? null);
  },
);

assignmentsRouter.put(
  '/responders/location',
  requireRole('pcrn_l1', 'pcrn_l2', 'ngo', 'hospital', 'police'),
  async (req, res) => {
    const input = z
      .object({
        latitude: z.number().gte(-90).lte(90),
        longitude: z.number().gte(-180).lte(180),
        accuracy_m: z.number().min(0).max(100_000).nullable().optional(),
        location_source: z.enum(['GPS', 'MANUAL', 'APPROXIMATE', 'DEMO']).optional(),
      })
      .strict()
      .safeParse(req.body);
    if (!input.success) return res.status(400).json({ error: 'Valid coordinates are required' });

    const locationPayload: {
      responder_id: string;
      latitude: number;
      longitude: number;
      recorded_at: string;
      accuracy_m?: number | null;
      location_source?: 'GPS' | 'MANUAL' | 'APPROXIMATE' | 'DEMO';
    } = {
      responder_id: req.actor!.id,
      latitude: input.data.latitude,
      longitude: input.data.longitude,
      recorded_at: new Date().toISOString(),
    };
    if (input.data.accuracy_m !== undefined) {
      locationPayload.accuracy_m = input.data.accuracy_m;
    }
    if (input.data.location_source !== undefined) {
      locationPayload.location_source = input.data.location_source;
    }

    const { data, error } = await admin
      .from('responder_locations')
      .upsert(locationPayload)
      .select('responder_id,latitude,longitude,accuracy_m,location_source,recorded_at')
      .single();
    if (error) return res.status(400).json({ error: sanitizeError(error) });

    await audit(req.actor!.id, 'RESPONDER_LOCATION_UPDATED', 'responder', req.actor!.id, {
      location_source: input.data.location_source ?? 'GPS',
    });

    const roles = req.actor!.roles;
    if (roles.includes('pcrn_l1')) {
      await offerActiveDispatchesToResponder(req.actor!.id);
    }
    if (roles.includes('ngo')) await rerouteStuck('NGO');
    if (roles.includes('hospital')) await rerouteStuck('HOSPITAL');
    if (roles.includes('police')) await rerouteStuck('POLICE');

    return res.json(data);
  },
);

assignmentsRouter.get(
  '/responders/queue',
  requireRole('pcrn_l1', 'pcrn_l2', 'ngo', 'hospital', 'police'),
  async (req, res) => {
    const allowedTypes = [
      ...new Set(
        req.actor!.roles.flatMap((role) => {
          const type = ROLE_TO_ASSISTANCE[role];
          if (type) return [type];
          return ['pcrn_l1', 'pcrn_l2'].includes(role) ? ['PCRN'] : [];
        }),
      ),
    ];
    if (!allowedTypes.length) return res.status(403).json({ error: 'Responder role required' });

    const { data, error } = await admin
      .from('case_assignments')
      .select(
        'id,case_id,organization_id,assistance_type,distance_km,status,offered_at,routing_metadata, cases(id,case_code,status,emergency_level,report_categories,child_description,location_label,created_at)',
      )
      .eq('responder_id', req.actor!.id)
      .in('assistance_type', allowedTypes)
      .order('offered_at', { ascending: false })
      .limit(100);
    if (error) return res.status(400).json({ error: sanitizeError(error) });

    const orgAssignments = (data ?? []).filter((a) => a.assistance_type !== 'PCRN');
    const verificationStatuses = await latestVerificationStatuses(
      orgAssignments.map((a) => a.case_id),
    );

    const approvedOrgByType = new Map<string, string>();
    for (const assistanceType of ['NGO', 'HOSPITAL', 'POLICE'] as const) {
      if (orgAssignments.some((a) => a.assistance_type === assistanceType)) {
        const orgId = await approvedOrganizationForResponder(req.actor!.id, assistanceType);
        if (orgId) approvedOrgByType.set(assistanceType, orgId);
      }
    }

    const visible = (data ?? []).filter((a) => {
      if (a.assistance_type === 'PCRN') return true;
      const callerOrgId = approvedOrgByType.get(a.assistance_type);
      if (!callerOrgId) return false;
      const assignmentOrgId = (a as { organization_id?: string | null }).organization_id;
      if (assignmentOrgId && assignmentOrgId !== callerOrgId) return false;
      return verificationStatuses.get(a.case_id) === 'VERIFIED';
    });

    if (!req.actor!.roles.includes('pcrn_l1')) {
      return res.json(visible);
    }

    let progressiveOffers: Awaited<ReturnType<typeof listResponderDispatchOffers>> = [];
    try {
      progressiveOffers = await listResponderDispatchOffers(req.actor!.id, { status: 'OFFERED' });
    } catch {
      progressiveOffers = [];
    }

    const existingCaseIds = new Set(
      visible
        .filter((item) => item.assistance_type === 'PCRN' && item.status === 'ACCEPTED')
        .map((item) => item.case_id),
    );

    const progressiveQueueItems = progressiveOffers
      .filter((offer) => !existingCaseIds.has(offer.case_id))
      .map((offer) => ({
        id: offer.offer_id,
        offer_id: offer.offer_id,
        dispatch_id: offer.dispatch_id,
        case_id: offer.case_id,
        assistance_type: 'PCRN',
        distance_km: offer.distance_km,
        distance_m: offer.distance_m,
        current_radius_m: offer.current_radius_m,
        expansion_stage: offer.expansion_stage,
        expires_at: offer.expires_at,
        status: offer.status,
        offered_at: offer.notified_at,
        source: 'PROGRESSIVE_DISPATCH',
        cases: {
          id: offer.case_id,
          case_code: offer.case_code,
          status: offer.case_status,
          emergency_level: offer.emergency_level,
          location_label: offer.location_label,
          created_at: offer.case_created_at,
        },
      }));

    return res.json([...progressiveQueueItems, ...visible]);
  },
);

// Accept / Decline assignment (with concurrency protection & duplicate-acceptance prevention)
assignmentsRouter.post(
  '/cases/:id/assignments/respond',
  requireRole('pcrn_l1', 'pcrn_l2', 'ngo', 'hospital', 'police'),
  async (req, res) => {
    const caseId = String(req.params.id);
    const input = z
      .object({
        assignment_id: z.string().uuid(),
        decision: z.enum(['ACCEPTED', 'DECLINED']),
        reason: z.string().max(1000).optional(),
      })
      .safeParse(req.body);
    if (!input.success) return res.status(400).json({ error: 'Invalid assignment response' });

    const { data: offered, error: offeredError } = await admin
      .from('case_assignments')
      .select('id,assistance_type,case_id,status,organization_id')
      .eq('id', input.data.assignment_id)
      .eq('case_id', caseId)
      .eq('responder_id', req.actor!.id)
      .eq('status', 'OFFERED')
      .maybeSingle();
    if (offeredError) return res.status(400).json({ error: sanitizeError(offeredError) });

    if (!offered && req.actor!.roles.includes('pcrn_l1')) {
      const { data: dispatchOffer } = await admin
        .from('dispatch_offers')
        .select('id')
        .eq('id', input.data.assignment_id)
        .eq('case_id', caseId)
        .maybeSingle();

      if (dispatchOffer) {
        try {
          if (input.data.decision === 'ACCEPTED') {
            const accepted = await acceptDispatchOffer(input.data.assignment_id, req.actor!.id);
            return res.json({
              case_id: accepted.case_id,
              status: 'ACCEPTED',
              assistance_type: 'PCRN',
              dispatch_id: accepted.dispatch_id,
              offer_id: accepted.offer_id,
              assignment_id: accepted.assignment_id,
            });
          }
          const declined = await declineDispatchOffer(
            input.data.assignment_id,
            req.actor!.id,
            input.data.reason,
          );
          return res.json({
            case_id: declined.case_id,
            status: 'DECLINED',
            assistance_type: 'PCRN',
            dispatch_id: declined.dispatch_id,
            offer_id: declined.offer_id,
          });
        } catch (err) {
          if (err instanceof DispatchServiceError) {
            return res.status(err.statusCode).json({ error: err.message });
          }
          return res.status(500).json({ error: sanitizeError(err) });
        }
      }
    }

    if (!offered) return res.status(409).json({ error: 'Assignment is no longer available' });

    const allowedRoles = ASSISTANCE_ROLES[offered.assistance_type as AssistanceType] ?? [];
    if (!allowedRoles.some((role) => req.actor!.roles.includes(role))) {
      return res.status(403).json({ error: 'Your approved role does not match this assignment' });
    }

    const trimmedReason = input.data.reason?.trim();
    if (
      input.data.decision === 'DECLINED' &&
      offered.assistance_type !== 'PCRN' &&
      (!trimmedReason || trimmedReason.length < 3)
    ) {
      return res.status(400).json({
        error: 'A decline reason (at least 3 characters) is required for organization referrals',
      });
    }

    // Verify responder is approved and active before allowing acceptance
    if (input.data.decision === 'ACCEPTED') {
      if (!(await isResponderEligible(req.actor!.id))) {
        return res.status(403).json({ error: 'Active approved responder profile is required' });
      }

      // Duplicate acceptance prevention: only one ACCEPTED assignment per (case, assistance_type)
      const { data: existingAccepted, error: dupErr } = await admin
        .from('case_assignments')
        .select('id')
        .eq('case_id', caseId)
        .eq('assistance_type', offered.assistance_type)
        .eq('status', 'ACCEPTED')
        .neq('id', offered.id)
        .limit(1)
        .maybeSingle();
      if (dupErr) return res.status(400).json({ error: sanitizeError(dupErr) });
      if (existingAccepted) {
        return res
          .status(409)
          .json({ error: 'Another responder has already accepted this assignment' });
      }

      if (offered.assistance_type !== 'PCRN') {
        if (!(await hasCurrentHumanVerification(caseId))) {
          return res
            .status(409)
            .json({ error: 'Organizations may only accept human-verified cases' });
        }
        const orgId = await approvedOrganizationForResponder(
          req.actor!.id,
          offered.assistance_type,
        );
        if (!orgId) {
          return res
            .status(403)
            .json({ error: 'An approved membership in the matching organization is required' });
        }
        const assignmentOrgId = (offered as { organization_id?: string | null }).organization_id;
        if (assignmentOrgId && assignmentOrgId !== orgId) {
          return res
            .status(403)
            .json({ error: 'This referral belongs to a different organization' });
        }
      }
    }

    const { data: updatedAssignment, error } = await admin
      .from('case_assignments')
      .update({
        status: input.data.decision,
        decision_reason: trimmedReason ?? null,
        responded_at: new Date().toISOString(),
      })
      .eq('id', input.data.assignment_id)
      .eq('case_id', caseId)
      .eq('responder_id', req.actor!.id)
      .eq('status', 'OFFERED')
      .select('case_id,assistance_type,organization_id')
      .maybeSingle();
    if (error || !updatedAssignment) {
      return res.status(409).json({ error: 'Assignment is no longer available' });
    }

    let reroutedNextResponderId: string | null = null;
    if (input.data.decision === 'ACCEPTED') {
      const newStatus = updatedAssignment.assistance_type === 'PCRN' ? 'ACCEPTED' : 'ORG_PENDING';
      const { data: caseUpdate, error: caseUpdateError } = await admin
        .from('cases')
        .update({ status: newStatus })
        .eq('id', updatedAssignment.case_id)
        .in(
          'status',
          updatedAssignment.assistance_type === 'PCRN'
            ? ['PENDING_ROUTING', 'ROUTING', 'ASSIGNED']
            : ['VERIFIED', 'ORG_PENDING'],
        )
        .select('id,reported_by')
        .maybeSingle();

      if (caseUpdateError || !caseUpdate) {
        await admin
          .from('case_assignments')
          .update({ status: 'OFFERED', responded_at: null, decision_reason: null })
          .eq('id', input.data.assignment_id)
          .eq('status', 'ACCEPTED');
        return res.status(409).json({ error: 'Case is no longer available for this assignment' });
      }

      // Expire any other competing OFFERED rows for the same assistance type on this case
      await admin
        .from('case_assignments')
        .update({ status: 'EXPIRED', responded_at: new Date().toISOString() })
        .eq('case_id', updatedAssignment.case_id)
        .eq('assistance_type', updatedAssignment.assistance_type)
        .eq('status', 'OFFERED')
        .neq('id', input.data.assignment_id);

      const { error: historyError } = await admin.from('case_status_history').insert({
        case_id: updatedAssignment.case_id,
        status: newStatus,
        changed_by: req.actor!.id,
        note: `Assignment accepted (${updatedAssignment.assistance_type})`,
      });
      if (historyError) {
        return res
          .status(500)
          .json({ error: 'Assignment accepted but case history could not be recorded' });
      }

      const { error: assistanceError } = await admin
        .from('case_assistance')
        .update({ status: 'ACCEPTED' })
        .eq('case_id', updatedAssignment.case_id)
        .eq('assistance_type', updatedAssignment.assistance_type);
      if (assistanceError) {
        return res
          .status(500)
          .json({ error: 'Assignment accepted but assistance status could not be updated' });
      }

      if (caseUpdate.reported_by) {
        await notifyOne(caseUpdate.reported_by, {
          case_id: updatedAssignment.case_id,
          title:
            updatedAssignment.assistance_type === 'PCRN'
              ? 'Report review started'
              : 'Organization accepted the case',
          body:
            updatedAssignment.assistance_type === 'PCRN'
              ? 'A PCRN reviewer has accepted your report for review.'
              : 'An approved organization has accepted your verified case.',
          type: 'CASE_STATUS_UPDATED',
        });
      }
    } else {
      const { data: currentCase } = await admin
        .from('cases')
        .select('status,reported_by')
        .eq('id', updatedAssignment.case_id)
        .maybeSingle();

      const rerouteOut = await rerouteAfterDecline(
        updatedAssignment.case_id,
        updatedAssignment.assistance_type as AssistanceType,
        req.actor!.id,
        currentCase?.status ?? 'ROUTING',
        trimmedReason,
      );
      reroutedNextResponderId = rerouteOut.nextResponderId;

      if (currentCase?.reported_by) {
        await notifyOne(currentCase.reported_by, {
          case_id: updatedAssignment.case_id,
          title: 'Case assignment updated',
          body: 'A responder declined the assignment. The case remains under review for another eligible responder.',
          type: 'CASE_STATUS_UPDATED',
        });
      }
    }

    const assignedOrgId = (updatedAssignment as { organization_id?: string | null }).organization_id;
    await audit(req.actor!.id, `ASSIGNMENT_${input.data.decision}`, 'case', updatedAssignment.case_id, {
      assistance_type: updatedAssignment.assistance_type,
      ...(assignedOrgId ? { organization_id: assignedOrgId } : {}),
      ...(trimmedReason ? { reason: trimmedReason } : {}),
    });
    return res.json({
      case_id: updatedAssignment.case_id,
      status: input.data.decision,
      assistance_type: updatedAssignment.assistance_type,
      ...(input.data.decision === 'DECLINED' ? { rerouted: reroutedNextResponderId !== null } : {}),
    });
  },
);

