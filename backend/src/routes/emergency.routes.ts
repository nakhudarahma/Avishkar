import { Router } from 'express';
import { z } from 'zod';
import { NATIONAL_EMERGENCY_CONTACTS } from '../config/constants.js';
import { requireRole } from '../middleware/auth.js';
import { ensureEmergencyL2EscalationForCase } from '../services/dispatch.service.js';
import {
  resolveEmergencyContacts,
  triggerCaseEmergencyNotifications,
} from '../services/emergency.service.js';
import { audit } from '../utils/audit.js';
import { logger } from '../utils/logger.js';
import { sanitizeError } from '../utils/sanitize-error.js';
import { admin } from '../utils/supabase.js';

export const emergencyPublicRouter = Router();
export const emergencyRouter = Router();

const contactCreateSchema = z
  .object({
    contact_name: z.string().trim().min(2).max(200),
    phone_number: z
      .string()
      .trim()
      .min(3)
      .max(30)
      .regex(/^[+0-9()\-\s]+$/, 'Invalid helpline phone format'),
    alternate_phone: z.string().trim().max(30).nullable().optional(),
    email: z.string().trim().email().nullable().optional(),
    agency_type: z.string().trim().min(2).max(80),
    service_category: z.string().trim().min(2).max(80).default('GENERAL_EMERGENCY'),
    scope: z.enum(['NATIONAL', 'STATE', 'DISTRICT']),
    state: z.string().trim().max(100).nullable().optional(),
    district: z.string().trim().max(100).nullable().optional(),
    description: z.string().trim().max(1000).nullable().optional(),
    priority: z.number().int().min(1).max(1000).default(50),
    source_url: z
      .string()
      .trim()
      .url()
      .refine((u) => /^https?:\/\//i.test(u), 'Source URL must be http or https'),
    verification_status: z.enum(['VERIFIED', 'UNVERIFIED', 'EXPIRED']).default('UNVERIFIED'),
    expires_at: z.string().datetime().nullable().optional(),
    is_active: z.boolean().default(true),
  })
  .strict()
  .superRefine((val, ctx) => {
    if (val.scope === 'STATE' && !val.state) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'State is required for STATE scope contacts',
      });
    }
    if (val.scope === 'DISTRICT' && (!val.state || !val.district)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Both state and district are required for DISTRICT scope contacts',
      });
    }
  });

const contactPatchSchema = z
  .object({
    contact_name: z.string().trim().min(2).max(200).optional(),
    phone_number: z
      .string()
      .trim()
      .min(3)
      .max(30)
      .regex(/^[+0-9()\-\s]+$/, 'Invalid helpline phone format')
      .optional(),
    alternate_phone: z.string().trim().max(30).nullable().optional(),
    email: z.string().trim().email().nullable().optional(),
    agency_type: z.string().trim().min(2).max(80).optional(),
    service_category: z.string().trim().min(2).max(80).optional(),
    description: z.string().trim().max(1000).nullable().optional(),
    priority: z.number().int().min(1).max(1000).optional(),
    source_url: z
      .string()
      .trim()
      .url()
      .refine((u) => /^https?:\/\//i.test(u), 'Source URL must be http or https')
      .optional(),
    verification_status: z.enum(['VERIFIED', 'UNVERIFIED', 'EXPIRED']).optional(),
    expires_at: z.string().datetime().nullable().optional(),
    is_active: z.boolean().optional(),
  })
  .strict();

// Public, non-gated verified emergency helpline resolution with guaranteed national fallback
emergencyPublicRouter.get('/emergency/contacts', async (req, res) => {
  const input = z
    .object({
      state: z.string().trim().max(100).optional(),
      district: z.string().trim().max(100).optional(),
    })
    .safeParse(req.query);
  if (!input.success) return res.status(400).json({ error: 'Invalid query parameters' });

  const resolved = await resolveEmergencyContacts({
    state: input.data.state ?? null,
    district: input.data.district ?? null,
  });
  return res.json(resolved);
});

// Citizen-triggered inability to call 112/1098 directly (hardened & idempotent)
emergencyRouter.post('/cases/:id/emergency-flag', requireRole('citizen'), async (req, res) => {
  const caseId = String(req.params.id);

  const { data: caseRow, error: fetchErr } = await admin
    .from('cases')
    .select('id,case_code,reported_by,emergency_level,cannot_call_emergency,status,report_details')
    .eq('id', caseId)
    .eq('reported_by', req.actor!.id)
    .maybeSingle();
  if (fetchErr) return res.status(400).json({ error: sanitizeError(fetchErr) });
  if (!caseRow) return res.status(404).json({ error: 'Case not found' });

  const details = (caseRow.report_details ?? {}) as Record<string, unknown>;
  const guidance = await resolveEmergencyContacts({
    state: typeof details.state === 'string' ? details.state : null,
    district: typeof details.district === 'string' ? details.district : null,
  });

  // Check for existing active/historical CANNOT_CALL_EMERGENCY flag to prevent duplicate uncontrolled triggers
  const { data: existingEvent } = await admin
    .from('emergency_events')
    .select('id,created_at')
    .eq('case_id', caseId)
    .eq('kind', 'CANNOT_CALL_EMERGENCY')
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();

  if (caseRow.cannot_call_emergency && existingEvent) {
    return res.json({
      case_id: caseId,
      cannot_call_emergency: true,
      already_flagged: true,
      emergency_event_id: existingEvent.id,
      emergency_contacts: [...NATIONAL_EMERGENCY_CONTACTS],
      emergency_guidance: guidance,
    });
  }

  const { error: flagErr } = await admin
    .from('cases')
    .update({ cannot_call_emergency: true })
    .eq('id', caseId);
  if (flagErr) return res.status(500).json({ error: 'Failed to set emergency flag' });

  // Escalate to PCRN Level 2 without altering active dispatch stage ordering or accepted assignments
  const escalation = await ensureEmergencyL2EscalationForCase(
    caseId,
    req.actor!.id,
    'Reporter flagged inability to call official emergency services directly.',
  );

  // Collect all authorized responders: case_assignments PCRN + active dispatch_offers PCRN + active L2 + active admin
  const [{ data: pcrnAssign }, { data: pcrnOffers }, { data: elevated }] = await Promise.all([
    admin
      .from('case_assignments')
      .select('responder_id')
      .eq('case_id', caseId)
      .eq('assistance_type', 'PCRN')
      .in('status', ['ACCEPTED', 'OFFERED']),
    admin
      .from('dispatch_offers')
      .select('responder_id')
      .eq('case_id', caseId)
      .eq('status', 'OFFERED'),
    admin
      .from('user_roles')
      .select('user_id')
      .in('role', ['pcrn_l2', 'admin'])
      .eq('is_active', true)
      .eq('approval_status', 'APPROVED'),
  ]);

  const targets = [
    ...(pcrnAssign ?? []).map((p) => p.responder_id as string),
    ...(pcrnOffers ?? []).map((o) => o.responder_id as string),
    ...(elevated ?? []).map((e) => e.user_id as string),
  ];

  const caseLabel = caseRow.case_code ? `Case ${caseRow.case_code}` : 'An active case';
  const deliverySummary = await triggerCaseEmergencyNotifications({
    caseId,
    targetUserIds: targets,
    dedupePrefix: `emergency-flag:${caseId}`,
    title: 'EMERGENCY: Citizen cannot contact services',
    body: `${caseLabel}: Reporter flagged that they cannot contact 112/1098 directly. Immediate PCRN human triage required.`,
  });

  // Record emergency timeline event
  let eventId: string | null = existingEvent?.id ?? null;
  if (!eventId) {
    const { data: evRow, error: evErr } = await admin
      .from('emergency_events')
      .insert({
        case_id: caseId,
        triggered_by: req.actor!.id,
        kind: 'CANNOT_CALL_EMERGENCY',
        old_level: caseRow.emergency_level,
        new_level: caseRow.emergency_level,
        reason: 'Reporter flagged inability to contact official emergency services directly',
        metadata: {
          escalation_id: escalation.escalationId,
          case_status_at_flag: caseRow.status,
          recipients_targeted: deliverySummary.recipients_targeted,
          persisted_db_count: deliverySummary.persisted_db_count,
          queued_for_retry_count: deliverySummary.queued_for_retry_count,
        },
      })
      .select('id')
      .single();

    if (evErr) {
      logger.warn('Failed to write emergency_events row', { caseId, reason: evErr.message });
    } else {
      eventId = evRow?.id ?? null;
    }
  }

  await audit(req.actor!.id, 'EMERGENCY_FLAGGED', 'case', caseId, {
    emergency_event_id: eventId,
    escalation_id: escalation.escalationId,
    notified_count: deliverySummary.recipients_targeted,
    persisted_db_count: deliverySummary.persisted_db_count,
    queued_for_retry_count: deliverySummary.queued_for_retry_count,
  });

  return res.json({
    case_id: caseId,
    cannot_call_emergency: true,
    already_flagged: false,
    emergency_event_id: eventId,
    escalation_id: escalation.escalationId,
    delivery_summary: deliverySummary,
    emergency_contacts: [...NATIONAL_EMERGENCY_CONTACTS],
    emergency_guidance: guidance,
  });
});

// Maintainer-only backend management of official emergency contacts (no UI dashboard)
emergencyRouter.get('/emergency/contacts/manage', requireRole('admin'), async (_req, res) => {
  const { data, error } = await admin
    .from('emergency_contacts')
    .select(
      'id,state,district,scope,contact_name,agency_type,service_category,phone_number,alternate_phone,email,description,priority,source_url,verification_status,verified_at,expires_at,verified_by,is_active,created_at,updated_at',
    )
    .order('scope')
    .order('priority', { ascending: true })
    .limit(200);
  if (error) return res.status(400).json({ error: sanitizeError(error) });
  return res.json(data ?? []);
});

emergencyRouter.post('/emergency/contacts', requireRole('admin'), async (req, res) => {
  const input = contactCreateSchema.safeParse(req.body);
  if (!input.success) {
    return res.status(400).json({ error: 'Invalid emergency contact data', details: input.error.flatten() });
  }

  const nowIso = new Date().toISOString();
  const isVerified = input.data.verification_status === 'VERIFIED';

  const { data, error } = await admin
    .from('emergency_contacts')
    .insert({
      contact_name: input.data.contact_name,
      phone_number: input.data.phone_number,
      alternate_phone: input.data.alternate_phone ?? null,
      email: input.data.email ?? null,
      agency_type: input.data.agency_type,
      service_category: input.data.service_category,
      scope: input.data.scope,
      state: input.data.scope === 'NATIONAL' ? null : input.data.state ?? null,
      district: input.data.scope === 'DISTRICT' ? input.data.district ?? null : null,
      description: input.data.description ?? null,
      priority: input.data.priority,
      source_url: input.data.source_url,
      verification_status: input.data.verification_status,
      verified_at: isVerified ? nowIso : null,
      verified_by: isVerified ? req.actor!.id : null,
      expires_at: input.data.expires_at ?? null,
      is_active: input.data.is_active,
    })
    .select('*')
    .single();

  if (error || !data) {
    return res.status(400).json({ error: sanitizeError(error) });
  }

  await audit(req.actor!.id, 'EMERGENCY_CONTACT_CREATED', 'emergency_contact', data.id, {
    scope: data.scope,
    state: data.state,
    district: data.district,
    verification_status: data.verification_status,
    source_url: data.source_url,
  });

  return res.status(201).json(data);
});

emergencyRouter.patch('/emergency/contacts/:id', requireRole('admin'), async (req, res) => {
  const contactId = String(req.params.id);
  const input = contactPatchSchema.safeParse(req.body);
  if (!input.success) {
    return res.status(400).json({ error: 'Invalid emergency contact update', details: input.error.flatten() });
  }

  const patch: Record<string, unknown> = {
    ...input.data,
    updated_at: new Date().toISOString(),
  };
  if (input.data.verification_status === 'VERIFIED') {
    patch.verified_at = new Date().toISOString();
    patch.verified_by = req.actor!.id;
  }

  const { data, error } = await admin
    .from('emergency_contacts')
    .update(patch)
    .eq('id', contactId)
    .select('*')
    .maybeSingle();

  if (error) return res.status(400).json({ error: sanitizeError(error) });
  if (!data) return res.status(404).json({ error: 'Emergency contact not found' });

  await audit(req.actor!.id, 'EMERGENCY_CONTACT_UPDATED', 'emergency_contact', contactId, {
    changes: Object.keys(input.data),
    verification_status: data.verification_status,
    is_active: data.is_active,
  });

  return res.json(data);
});

emergencyRouter.get('/emergency/contacts/:id/history', requireRole('admin'), async (req, res) => {
  const contactId = String(req.params.id);
  const { data, error } = await admin
    .from('audit_logs')
    .select('id,actor_id,action,entity_type,entity_id,metadata,created_at')
    .eq('entity_type', 'emergency_contact')
    .eq('entity_id', contactId)
    .order('created_at', { ascending: false })
    .limit(50);

  if (error) return res.status(400).json({ error: sanitizeError(error) });
  return res.json(data ?? []);
});
