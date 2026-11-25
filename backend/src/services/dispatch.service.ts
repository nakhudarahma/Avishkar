import { randomUUID } from 'node:crypto';
import { getDispatchConfig } from '../config/dispatch.js';
import type {
  CaseDispatchStatusView,
  DispatchAttemptSummary,
  DispatchConfig,
  DispatchEscalationSummary,
  DispatchEventRecord,
  DispatchEventType,
  DispatchOfferRecord,
  DispatchOfferStatus,
  DispatchRequestRecord,
  DispatchStatus,
  DispatchWorkerTickStats,
  ResponderDispatchOfferView,
} from '../types/dispatch.js';
import { audit } from '../utils/audit.js';
import { logger } from '../utils/logger.js';
import { notifyOne, type NotificationInput } from '../utils/notify.js';
import { admin } from '../utils/supabase.js';

const ACTIVE_DISPATCH_STATUSES: readonly DispatchStatus[] = ['PENDING', 'SEARCHING', 'EXPANDING'];
const OPEN_CASE_ROUTING_STATUSES = ['SUBMITTED', 'PENDING_ROUTING', 'ROUTING', 'ASSIGNED'];
const MAX_OUTBOX_ATTEMPTS = 5;

export class DispatchServiceError extends Error {
  readonly statusCode: number;

  constructor(statusCode: number, message: string) {
    super(message);
    this.name = 'DispatchServiceError';
    this.statusCode = statusCode;
  }
}

export interface EligibleResponderCandidate {
  responder_id: string;
  distance_m: number;
  latitude: number;
  longitude: number;
  recorded_at: string;
  accuracy_m: number | null;
  location_source: string;
}

export interface AcceptOfferResult {
  dispatch_id: string;
  offer_id: string;
  case_id: string;
  assignment_id: string;
  assigned_responder_id: string;
  assigned_at: string;
  case_status: 'ACCEPTED';
  human_verification_required: true;
}

export interface DeclineOfferResult {
  dispatch_id: string;
  offer_id: string;
  case_id: string;
  status: 'DECLINED';
  responded_at: string;
  stage_exhausted_early: boolean;
}

export type NotificationDeliveryFn = (userId: string, input: NotificationInput) => Promise<void>;

async function defaultNotificationDeliverer(
  userId: string,
  input: NotificationInput,
): Promise<void> {
  const { data: prefs, error: prefErr } = await admin
    .from('notification_preferences')
    .select('enabled')
    .eq('user_id', userId)
    .eq('type', input.type)
    .maybeSingle();

  if (prefErr) {
    logger.warn('Dispatch notification preference lookup failed; proceeding with safe insert', {
      type: input.type,
      reason: prefErr.message,
    });
  }

  if (prefs && prefs.enabled === false) {
    return;
  }

  const { error } = await admin.from('notifications').insert({
    user_id: userId,
    case_id: input.case_id ?? null,
    title: input.title,
    body: input.body,
    type: input.type,
  });

  if (error) {
    throw new Error(error.message || 'Notification insert failed');
  }
}

let notificationDeliverer: NotificationDeliveryFn = defaultNotificationDeliverer;

/**
 * Test-only hook to simulate transient or persistent notification failures without
 * coupling business logic or rolling back committed dispatch offers/assignments.
 */
export function setNotificationDelivererForTest(fn: NotificationDeliveryFn | null): void {
  notificationDeliverer = fn ?? defaultNotificationDeliverer;
}

function isPgUniqueViolation(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const code = (err as { code?: string }).code;
  return code === '23505';
}

function haversineMeters(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  const clamped = Math.min(1, Math.max(0, a));
  return Math.round(6_371_000 * 2 * Math.asin(Math.sqrt(clamped)) * 100) / 100;
}

export async function deliverNotificationWithOutbox(
  userId: string,
  input: NotificationInput,
  dedupeKey: string,
): Promise<{ delivered: boolean; queuedOutbox: boolean }> {
  if (!userId) return { delivered: false, queuedOutbox: false };

  try {
    await notificationDeliverer(userId, input);
    return { delivered: true, queuedOutbox: false };
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    logger.warn('Direct notification delivery failed; enqueuing durable outbox retry', {
      type: input.type,
      dedupeKey,
      reason,
    });

    const { error: outboxErr } = await admin.from('outbox_events').upsert(
      {
        event_id: randomUUID(),
        event_type: 'DISPATCH_NOTIFICATION',
        payload: {
          userId,
          notification: {
            case_id: input.case_id ?? null,
            title: input.title,
            body: input.body,
            type: input.type,
          },
          lastError: reason,
        },
        status: 'PENDING',
        attempts: 0,
        next_attempt_at: null,
        dedupe_key: dedupeKey,
      },
      { onConflict: 'dedupe_key', ignoreDuplicates: true },
    );

    if (outboxErr) {
      logger.error('Failed to persist dispatch notification retry to outbox_events', {
        dedupeKey,
        reason: outboxErr.message,
      });
      return { delivered: false, queuedOutbox: false };
    }

    return { delivered: false, queuedOutbox: true };
  }
}

export async function processNotificationOutbox(limit = 20): Promise<{
  claimed: number;
  completed: number;
  rescheduled: number;
  deadLettered: number;
}> {
  const stats = { claimed: 0, completed: 0, rescheduled: 0, deadLettered: 0 };

  const { data: claimedRows, error: claimErr } = await admin.rpc('claim_due_outbox_events', {
    p_limit: limit,
    p_event_type: 'DISPATCH_NOTIFICATION',
  });

  if (claimErr) {
    logger.error('Failed to claim due dispatch outbox events', { reason: claimErr.message });
    return stats;
  }

  const events = Array.isArray(claimedRows)
    ? (claimedRows as Array<{
        id: string;
        event_id: string;
        attempts: number;
        payload: { userId?: string; notification?: NotificationInput };
      }>)
    : [];

  stats.claimed = events.length;

  for (const ev of events) {
    const userId = ev.payload?.userId;
    const notif = ev.payload?.notification;
    if (!userId || !notif) {
      await admin.from('dead_letters').insert({
        event_id: ev.event_id,
        reason: 'INVALID_DISPATCH_NOTIFICATION_PAYLOAD',
        last_error: 'Missing userId or notification payload',
        payload: ev.payload ?? {},
      });
      await admin
        .from('outbox_events')
        .update({ status: 'FAILED', processed_at: new Date().toISOString() })
        .eq('id', ev.id);
      stats.deadLettered += 1;
      continue;
    }

    try {
      await notificationDeliverer(userId, notif);
      await admin
        .from('outbox_events')
        .update({ status: 'COMPLETED', processed_at: new Date().toISOString() })
        .eq('id', ev.id);
      stats.completed += 1;
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      if ((ev.attempts ?? 1) >= MAX_OUTBOX_ATTEMPTS) {
        await admin.from('dead_letters').insert({
          event_id: ev.event_id,
          reason: 'DISPATCH_NOTIFICATION_RETRIES_EXHAUSTED',
          last_error: reason,
          payload: ev.payload ?? {},
        });
        await admin
          .from('outbox_events')
          .update({ status: 'FAILED', processed_at: new Date().toISOString() })
          .eq('id', ev.id);
        stats.deadLettered += 1;
      } else {
        const backoffSecs = Math.min(300, 5 * 2 ** Math.max(0, (ev.attempts ?? 1) - 1));
        const nextAttemptIso = new Date(Date.now() + backoffSecs * 1000).toISOString();
        await admin
          .from('outbox_events')
          .update({
            status: 'PENDING',
            next_attempt_at: nextAttemptIso,
            payload: { ...ev.payload, lastError: reason },
          })
          .eq('id', ev.id);
        stats.rescheduled += 1;
      }
    }
  }

  return stats;
}

async function recordDispatchEvent(input: {
  dispatchId: string;
  caseId: string;
  eventType: DispatchEventType;
  offerId?: string | null;
  actorId?: string | null;
  stageIndex?: number | null;
  radiusM?: number | null;
  payload?: Record<string, unknown>;
}): Promise<void> {
  const { error } = await admin.from('dispatch_events').insert({
    dispatch_id: input.dispatchId,
    case_id: input.caseId,
    offer_id: input.offerId ?? null,
    actor_id: input.actorId ?? null,
    event_type: input.eventType,
    stage_index: input.stageIndex ?? null,
    radius_m: input.radiusM ?? null,
    payload: input.payload ?? {},
  });

  if (error) {
    logger.warn('Failed to write dispatch_events row', {
      dispatchId: input.dispatchId,
      eventType: input.eventType,
      reason: error.message,
    });
  }
}

export async function loadDispatchConfig(emergencyLevel?: string): Promise<DispatchConfig> {
  const preferredId = emergencyLevel === 'IMMEDIATE' ? 'pcrn_l1_emergency' : 'pcrn_l1_default';
  const { data, error } = await admin
    .from('dispatch_configs')
    .select(
      'id,radii_meters,stage_timeouts_seconds,location_freshness_seconds,max_offers_per_stage,is_active',
    )
    .eq('id', preferredId)
    .eq('is_active', true)
    .maybeSingle();

  if (!error && data && Array.isArray(data.radii_meters) && data.radii_meters.length > 0) {
    return {
      id: data.id,
      radiiMeters: data.radii_meters.map(Number),
      stageTimeoutsSeconds: data.stage_timeouts_seconds.map(Number),
      locationFreshnessSeconds: Number(data.location_freshness_seconds),
      maxOffersPerStage: Number(data.max_offers_per_stage),
    };
  }

  if (preferredId !== 'pcrn_l1_default') {
    const { data: fallbackRow } = await admin
      .from('dispatch_configs')
      .select(
        'id,radii_meters,stage_timeouts_seconds,location_freshness_seconds,max_offers_per_stage,is_active',
      )
      .eq('id', 'pcrn_l1_default')
      .eq('is_active', true)
      .maybeSingle();

    if (fallbackRow && Array.isArray(fallbackRow.radii_meters) && fallbackRow.radii_meters.length > 0) {
      return {
        id: fallbackRow.id,
        radiiMeters: fallbackRow.radii_meters.map(Number),
        stageTimeoutsSeconds: fallbackRow.stage_timeouts_seconds.map(Number),
        locationFreshnessSeconds: Number(fallbackRow.location_freshness_seconds),
        maxOffersPerStage: Number(fallbackRow.max_offers_per_stage),
      };
    }
  }

  return getDispatchConfig();
}

async function resolveEscalationRequesterId(preferredUserId?: string | null): Promise<string> {
  if (preferredUserId) return preferredUserId;
  const { data: adminRole } = await admin
    .from('user_roles')
    .select('user_id')
    .eq('role', 'admin')
    .eq('is_active', true)
    .eq('approval_status', 'APPROVED')
    .limit(1)
    .maybeSingle();

  if (adminRole?.user_id) return adminRole.user_id;
  throw new DispatchServiceError(500, 'Unable to resolve requester user for L2 escalation');
}

async function listActivePcrnL2UserIds(): Promise<string[]> {
  const { data: roles, error } = await admin
    .from('user_roles')
    .select('user_id')
    .eq('role', 'pcrn_l2')
    .eq('is_active', true)
    .eq('approval_status', 'APPROVED');

  if (error) {
    logger.warn('Failed to load active PCRN L2 users for dispatch notification', {
      reason: error.message,
    });
    return [];
  }

  return [...new Set((roles ?? []).map((r) => r.user_id as string).filter(Boolean))];
}

async function ensureL2EscalationRecord(
  caseRow: {
    id: string;
    case_code?: string | null;
    reported_by?: string | null;
    emergency_level?: string | null;
  },
  dispatch: DispatchRequestRecord,
  options: { emergencyOverride: boolean; reason: string },
): Promise<{
  escalation: { id: string; status: string; dispatch_request_id: string | null };
  created: boolean;
}> {
  const { data: existing } = await admin
    .from('case_escalations')
    .select('id,status,dispatch_request_id')
    .eq('case_id', caseRow.id)
    .in('status', ['OPEN', 'IN_PROGRESS'])
    .maybeSingle();

  if (existing) {
    if (!existing.dispatch_request_id) {
      await admin
        .from('case_escalations')
        .update({ dispatch_request_id: dispatch.id })
        .eq('id', existing.id);
    }
    return { escalation: { ...existing, dispatch_request_id: dispatch.id }, created: false };
  }

  const requesterId = await resolveEscalationRequesterId(caseRow.reported_by);

  const { data: inserted, error: insErr } = await admin
    .from('case_escalations')
    .insert({
      case_id: caseRow.id,
      requested_by: requesterId,
      reason: options.reason,
      status: 'OPEN',
      dispatch_request_id: dispatch.id,
    })
    .select('id,status,dispatch_request_id')
    .single();

  if (insErr || !inserted) {
    if (isPgUniqueViolation(insErr)) {
      const { data: concurrent } = await admin
        .from('case_escalations')
        .select('id,status,dispatch_request_id')
        .eq('case_id', caseRow.id)
        .in('status', ['OPEN', 'IN_PROGRESS'])
        .maybeSingle();
      if (concurrent) {
        return { escalation: concurrent, created: false };
      }
    }
    throw new DispatchServiceError(
      500,
      insErr?.message || 'Unable to create PCRN Level 2 escalation record',
    );
  }

  return { escalation: inserted, created: true };
}

async function notifyPcrnL2ForEscalation(
  caseRow: { id: string; case_code?: string | null },
  escalationId: string,
  options: { emergencyOverride: boolean; maxRadiusM: number },
): Promise<void> {
  const l2Users = await listActivePcrnL2UserIds();
  const label = caseRow.case_code ? `Case ${caseRow.case_code}` : 'A case';
  const title = options.emergencyOverride
    ? 'IMMEDIATE emergency report escalated to Level 2'
    : 'Progressive L1 dispatch exhausted — escalated to Level 2';
  const body = options.emergencyOverride
    ? `${label} was marked IMMEDIATE danger and escalated to PCRN Level 2 without waiting for ordinary timeouts.`
    : `${label} reached the maximum ${options.maxRadiusM}m Level 1 radius without acceptance and requires PCRN Level 2 intervention.`;

  for (const l2UserId of l2Users) {
    const dedupeKey = options.emergencyOverride
      ? `emergency-l2-esc:${escalationId}:${l2UserId}`
      : `l2-exhausted:${escalationId}:${l2UserId}`;

    await deliverNotificationWithOutbox(
      l2UserId,
      {
        case_id: caseRow.id,
        title,
        body,
        type: options.emergencyOverride ? 'EMERGENCY_FLAG' : 'ESCALATED_TO_L2',
      },
      dedupeKey,
    );
  }
}

async function discoverAndOfferStage(
  dispatch: DispatchRequestRecord,
  caseRow: { id: string; case_code?: string | null; emergency_level?: string | null; location_label?: string | null },
  stageIndex: number,
  radiusMeters: number,
  timeoutSeconds: number,
  freshnessSeconds: number,
  maxOffersPerStage: number,
): Promise<{ discoveredCount: number; offersCreated: DispatchOfferRecord[] }> {
  const { data: candidatesRaw, error: rpcErr } = await admin.rpc(
    'find_eligible_pcrn_l1_responders',
    {
      p_case_lat: Number(dispatch.case_latitude),
      p_case_lon: Number(dispatch.case_longitude),
      p_radius_m: radiusMeters,
      p_freshness_seconds: freshnessSeconds,
      p_dispatch_id: dispatch.id,
      p_limit: maxOffersPerStage,
    },
  );

  if (rpcErr) {
    throw new DispatchServiceError(500, rpcErr.message || 'Responder discovery RPC failed');
  }

  const rawList = Array.isArray(candidatesRaw)
    ? (candidatesRaw as EligibleResponderCandidate[])
    : [];

  // Enforce Section 3 requirement: exclude responders already assigned to this case
  const { data: existingAssignments } = await admin
    .from('case_assignments')
    .select('responder_id,status')
    .eq('case_id', dispatch.case_id)
    .in('status', ['OFFERED', 'ACCEPTED']);

  const alreadyAssignedIds = new Set(
    (existingAssignments ?? []).map((a) => a.responder_id as string),
  );

  const eligible = rawList.filter((c) => !alreadyAssignedIds.has(c.responder_id));

  await recordDispatchEvent({
    dispatchId: dispatch.id,
    caseId: dispatch.case_id,
    eventType: 'RESPONDERS_DISCOVERED',
    stageIndex,
    radiusM: radiusMeters,
    payload: {
      raw_candidate_count: rawList.length,
      eligible_candidate_count: eligible.length,
    },
  });

  if (eligible.length === 0) {
    return { discoveredCount: 0, offersCreated: [] };
  }

  const offersCreated: DispatchOfferRecord[] = [];
  const safeTimeoutSecs = Math.max(1, Number(timeoutSeconds) || 60);
  const notifiedMs = Date.now();
  const notifiedIso = new Date(notifiedMs).toISOString();
  const expiresIso = new Date(notifiedMs + safeTimeoutSecs * 1000).toISOString();

  for (const cand of eligible) {
    const { data: offerRow, error: insErr } = await admin
      .from('dispatch_offers')
      .insert({
        dispatch_id: dispatch.id,
        case_id: dispatch.case_id,
        responder_id: cand.responder_id,
        expansion_stage: stageIndex,
        radius_m: radiusMeters,
        distance_m: Number(cand.distance_m),
        responder_latitude: Number(cand.latitude),
        responder_longitude: Number(cand.longitude),
        location_recorded_at: cand.recorded_at,
        status: 'OFFERED',
        notified_at: notifiedIso,
        expires_at: expiresIso,
      })
      .select('*')
      .single();

    if (insErr) {
      if (isPgUniqueViolation(insErr)) {
        // Duplicate-offer constraint guard: never emit a second offer for the same (dispatch_id, responder_id)
        continue;
      }
      logger.warn('Failed inserting progressive dispatch offer for candidate', {
        dispatchId: dispatch.id,
        responderId: cand.responder_id,
        reason: insErr.message,
      });
      continue;
    }

    if (offerRow) {
      offersCreated.push(offerRow as DispatchOfferRecord);
    }
  }

  if (offersCreated.length > 0) {
    await recordDispatchEvent({
      dispatchId: dispatch.id,
      caseId: dispatch.case_id,
      eventType: 'OFFERS_SENT',
      stageIndex,
      radiusM: radiusMeters,
      payload: {
        offers_sent: offersCreated.length,
        expires_at: expiresIso,
      },
    });

    const isEmergency = caseRow.emergency_level === 'IMMEDIATE';
    const areaNote = caseRow.location_label ? ` Area: ${caseRow.location_label}.` : '';
    const title = isEmergency
      ? 'URGENT dispatch verification offer'
      : 'New verification dispatch offer';
    const body = `${caseRow.case_code ?? 'A case'} within ${(radiusMeters / 1000).toFixed(1)} km needs PCRN L1 review.${areaNote} Respond before expiry.`;

    for (const offer of offersCreated) {
      await deliverNotificationWithOutbox(
        offer.responder_id,
        {
          case_id: dispatch.case_id,
          title,
          body,
          type: 'CASE_ASSIGNMENT',
        },
        `dispatch-offer:${offer.id}`,
      );
    }
  }

  return { discoveredCount: eligible.length, offersCreated };
}

export async function startProgressiveDispatch(
  caseId: string,
  options?: {
    actorId?: string | null;
    configOverride?: DispatchConfig;
  },
): Promise<{
  dispatch: DispatchRequestRecord | null;
  created: boolean;
  offeredCount: number;
  error: unknown | null;
}> {
  try {
    const { data: caseRow, error: caseErr } = await admin
      .from('cases')
      .select('id,case_code,status,emergency_level,latitude,longitude,location_label,reported_by')
      .eq('id', caseId)
      .maybeSingle();

    if (caseErr || !caseRow) {
      return {
        dispatch: null,
        created: false,
        offeredCount: 0,
        error: caseErr ?? new Error('Case not found'),
      };
    }

    if (!['SUBMITTED', 'PENDING_ROUTING', 'ROUTING'].includes(caseRow.status)) {
      return { dispatch: null, created: false, offeredCount: 0, error: null };
    }

    const [{ data: assistanceRows }, { data: existingAcceptedPcrn }, { data: existingActive }] =
      await Promise.all([
        admin
          .from('case_assistance')
          .select('assistance_type')
          .eq('case_id', caseId)
          .eq('assistance_type', 'PCRN'),
        admin
          .from('case_assignments')
          .select('id')
          .eq('case_id', caseId)
          .eq('assistance_type', 'PCRN')
          .eq('status', 'ACCEPTED')
          .maybeSingle(),
        admin
          .from('dispatch_requests')
          .select('*')
          .eq('case_id', caseId)
          .in('status', [...ACTIVE_DISPATCH_STATUSES])
          .maybeSingle(),
      ]);

    if (!assistanceRows || assistanceRows.length === 0) {
      return {
        dispatch: null,
        created: false,
        offeredCount: 0,
        error: new Error('Case does not require PCRN verification routing'),
      };
    }

    if (existingAcceptedPcrn) {
      return { dispatch: null, created: false, offeredCount: 0, error: null };
    }

    if (existingActive) {
      return {
        dispatch: existingActive as DispatchRequestRecord,
        created: false,
        offeredCount: 0,
        error: null,
      };
    }

    const config = options?.configOverride ?? (await loadDispatchConfig(caseRow.emergency_level));
    const firstRadius = config.radiiMeters[0]!;
    const maxRadius = config.radiiMeters[config.radiiMeters.length - 1]!;
    const firstTimeoutSecs = config.stageTimeoutsSeconds[0] ?? 60;
    const nextExpansionAt = new Date(Date.now() + firstTimeoutSecs * 1000).toISOString();

    const { data: insertedDispatch, error: insertErr } = await admin
      .from('dispatch_requests')
      .insert({
        case_id: caseRow.id,
        config_id: config.id,
        target_role: 'pcrn_l1',
        status: 'SEARCHING',
        current_stage: 0,
        current_radius_m: firstRadius,
        max_radius_m: maxRadius,
        radii_meters: config.radiiMeters,
        stage_timeouts_seconds: config.stageTimeoutsSeconds,
        location_freshness_seconds: config.locationFreshnessSeconds,
        case_latitude: Number(caseRow.latitude),
        case_longitude: Number(caseRow.longitude),
        next_expansion_at: nextExpansionAt,
        escalation_status: 'NONE',
      })
      .select('*')
      .single();

    if (insertErr || !insertedDispatch) {
      if (isPgUniqueViolation(insertErr)) {
        const { data: raced } = await admin
          .from('dispatch_requests')
          .select('*')
          .eq('case_id', caseRow.id)
          .in('status', [...ACTIVE_DISPATCH_STATUSES])
          .maybeSingle();
        if (raced) {
          return {
            dispatch: raced as DispatchRequestRecord,
            created: false,
            offeredCount: 0,
            error: null,
          };
        }
      }
      return {
        dispatch: null,
        created: false,
        offeredCount: 0,
        error: insertErr ?? new Error('Failed to create dispatch request'),
      };
    }

    let dispatch = insertedDispatch as DispatchRequestRecord;

    if (['SUBMITTED', 'PENDING_ROUTING'].includes(caseRow.status)) {
      const { data: movedToRouting } = await admin
        .from('cases')
        .update({ status: 'ROUTING' })
        .eq('id', caseRow.id)
        .in('status', ['SUBMITTED', 'PENDING_ROUTING'])
        .select('id')
        .maybeSingle();

      if (movedToRouting) {
        await admin.from('case_status_history').insert({
          case_id: caseRow.id,
          status: 'ROUTING',
          changed_by: options?.actorId ?? caseRow.reported_by,
          note: `Progressive PCRN L1 dispatch started at ${firstRadius}m radius`,
        });
      }
    }

    await recordDispatchEvent({
      dispatchId: dispatch.id,
      caseId: caseRow.id,
      actorId: options?.actorId ?? caseRow.reported_by ?? null,
      eventType: 'DISPATCH_CREATED',
      stageIndex: 0,
      radiusM: firstRadius,
      payload: {
        config_id: config.id,
        radii_meters: config.radiiMeters,
        stage_timeouts_seconds: config.stageTimeoutsSeconds,
        emergency_level: caseRow.emergency_level,
      },
    });

    await audit(
      options?.actorId ?? caseRow.reported_by ?? dispatch.id,
      'PROGRESSIVE_DISPATCH_CREATED',
      'case',
      caseRow.id,
      { dispatch_id: dispatch.id, radius_m: firstRadius, emergency_level: caseRow.emergency_level },
    );

    // Emergency safety override FIRST: IMMEDIATE cases escalate to L2 immediately and never
    // wait for ordinary L1 candidate discovery or radius stage timeouts.
    if (caseRow.emergency_level === 'IMMEDIATE') {
      const { escalation, created: escCreated } = await ensureL2EscalationRecord(
        caseRow,
        dispatch,
        {
          emergencyOverride: true,
          reason:
            'Emergency safety override: IMMEDIATE danger case escalated to PCRN Level 2 without waiting for ordinary L1 timeouts.',
        },
      );

      const { data: escLinked } = await admin
        .from('dispatch_requests')
        .update({
          escalation_status: 'ESCALATED_L2',
          escalation_id: escalation.id,
        })
        .eq('id', dispatch.id)
        .in('status', [...ACTIVE_DISPATCH_STATUSES])
        .select('*')
        .maybeSingle();

      if (escLinked) {
        dispatch = escLinked as DispatchRequestRecord;
      }

      if (escCreated) {
        await recordDispatchEvent({
          dispatchId: dispatch.id,
          caseId: caseRow.id,
          eventType: 'ESCALATED_TO_L2',
          stageIndex: 0,
          radiusM: firstRadius,
          payload: {
            escalation_id: escalation.id,
            emergency_override: true,
            waited_for_timeouts: false,
          },
        });
        await audit(
          options?.actorId ?? caseRow.reported_by ?? dispatch.id,
          'DISPATCH_EMERGENCY_ESCALATED_L2',
          'case',
          caseRow.id,
          { dispatch_id: dispatch.id, escalation_id: escalation.id },
        );
      }

      await notifyPcrnL2ForEscalation(caseRow, escalation.id, {
        emergencyOverride: true,
        maxRadiusM: maxRadius,
      });
    }

    // Stage 0 candidate discovery & offer delivery (isolated so IMMEDIATE L2 escalation cannot be delayed)
    let offersCreatedCount = 0;
    try {
      const stageZero = await discoverAndOfferStage(
        dispatch,
        caseRow,
        0,
        firstRadius,
        firstTimeoutSecs,
        config.locationFreshnessSeconds,
        config.maxOffersPerStage,
      );
      offersCreatedCount = stageZero.offersCreated.length;
    } catch (stageErr) {
      if (caseRow.emergency_level !== 'IMMEDIATE') {
        throw stageErr;
      }
      logger.warn('Stage 0 L1 discovery failed on IMMEDIATE case; L2 escalation already active', {
        caseId: caseRow.id,
        dispatchId: dispatch.id,
        reason: stageErr instanceof Error ? stageErr.message : String(stageErr),
      });
    }

    return {
      dispatch,
      created: true,
      offeredCount: offersCreatedCount,
      error: null,
    };
  } catch (err) {
    logger.error('startProgressiveDispatch failed', {
      caseId,
      reason: err instanceof Error ? err.message : String(err),
    });
    return { dispatch: null, created: false, offeredCount: 0, error: err };
  }
}

async function escalateExhaustedDispatchToL2(
  dispatch: DispatchRequestRecord,
  caseRow: {
    id: string;
    case_code?: string | null;
    status: string;
    reported_by?: string | null;
    emergency_level?: string | null;
  },
): Promise<boolean> {
  // Expire any lingering OFFERED rows on exhaustion
  await admin
    .from('dispatch_offers')
    .update({ status: 'EXPIRED' })
    .eq('dispatch_id', dispatch.id)
    .eq('status', 'OFFERED');

  // Guarded transition -> EXHAUSTED (stops further expansion, aborted if concurrently assigned)
  const { data: exhaustedRow, error: exErr } = await admin
    .from('dispatch_requests')
    .update({
      status: 'EXHAUSTED',
      next_expansion_at: null,
      lease_owner: null,
      lease_expires_at: null,
      last_error: null,
    })
    .eq('id', dispatch.id)
    .in('status', [...ACTIVE_DISPATCH_STATUSES])
    .is('assigned_responder_id', null)
    .select('*')
    .maybeSingle();

  if (exErr || !exhaustedRow) {
    return false;
  }

  await recordDispatchEvent({
    dispatchId: dispatch.id,
    caseId: dispatch.case_id,
    eventType: 'DISPATCH_EXHAUSTED',
    stageIndex: dispatch.current_stage,
    radiusM: dispatch.current_radius_m,
    payload: {
      radii_tried_meters: dispatch.radii_meters,
      final_radius_m: dispatch.current_radius_m,
    },
  });

  const radiiLabel = dispatch.radii_meters.map((r) => `${r}m`).join(' -> ');
  const { escalation, created: escalationCreated } = await ensureL2EscalationRecord(
    caseRow,
    dispatch,
    {
      emergencyOverride: false,
      reason: `Automatic PCRN L2 escalation: progressive L1 dispatch exhausted radii (${radiiLabel}) without responder acceptance.`,
    },
  );

  // Transition case to NEEDS_SUPPORT so L2 claim & resolution workflows work seamlessly
  if (['SUBMITTED', 'PENDING_ROUTING', 'ROUTING', 'ASSIGNED'].includes(caseRow.status)) {
    const { data: caseMoved } = await admin
      .from('cases')
      .update({ status: 'NEEDS_SUPPORT' })
      .eq('id', caseRow.id)
      .in('status', ['SUBMITTED', 'PENDING_ROUTING', 'ROUTING', 'ASSIGNED'])
      .select('id')
      .maybeSingle();

    if (caseMoved) {
      const historyActor = caseRow.reported_by ?? (await resolveEscalationRequesterId(null));
      await admin.from('case_status_history').insert({
        case_id: caseRow.id,
        status: 'NEEDS_SUPPORT',
        changed_by: historyActor,
        note: `Progressive L1 dispatch exhausted at ${dispatch.current_radius_m}m; escalated to PCRN L2.`,
      });
    }
  }

  const nowIso = new Date().toISOString();
  await admin
    .from('dispatch_requests')
    .update({
      status: 'ESCALATED_L2',
      escalation_status: 'ESCALATED_L2',
      escalation_id: escalation.id,
      completed_at: nowIso,
      next_expansion_at: null,
      lease_owner: null,
      lease_expires_at: null,
      last_error: null,
    })
    .eq('id', dispatch.id)
    .in('status', ['EXHAUSTED', ...ACTIVE_DISPATCH_STATUSES]);

  await recordDispatchEvent({
    dispatchId: dispatch.id,
    caseId: dispatch.case_id,
    eventType: 'ESCALATED_TO_L2',
    stageIndex: dispatch.current_stage,
    radiusM: dispatch.current_radius_m,
    payload: {
      escalation_id: escalation.id,
      escalation_created: escalationCreated,
      final_radius_m: dispatch.current_radius_m,
    },
  });

  // Notify L2 coordinator(s) with dedupeKey (or if emergency override didn't already create this escalation)
  if (escalationCreated || dispatch.escalation_status !== 'ESCALATED_L2') {
    await notifyPcrnL2ForEscalation(caseRow, escalation.id, {
      emergencyOverride: false,
      maxRadiusM: dispatch.max_radius_m,
    });
  }

  const auditActor = caseRow.reported_by ?? (await resolveEscalationRequesterId(null));
  await audit(auditActor, 'DISPATCH_EXHAUSTED_ESCALATED_L2', 'case', caseRow.id, {
    dispatch_id: dispatch.id,
    escalation_id: escalation.id,
    final_radius_m: dispatch.current_radius_m,
  });

  return true;
}

async function processSingleClaimedDispatch(
  dispatch: DispatchRequestRecord,
  stats: DispatchWorkerTickStats,
): Promise<void> {
  const { data: caseRow } = await admin
    .from('cases')
    .select('id,case_code,status,emergency_level,location_label,reported_by')
    .eq('id', dispatch.case_id)
    .maybeSingle();

  const { data: acceptedPcrn } = await admin
    .from('case_assignments')
    .select('id,responder_id')
    .eq('case_id', dispatch.case_id)
    .eq('assistance_type', 'PCRN')
    .eq('status', 'ACCEPTED')
    .maybeSingle();

  if (
    !caseRow ||
    !OPEN_CASE_ROUTING_STATUSES.includes(caseRow.status) ||
    acceptedPcrn ||
    dispatch.assigned_responder_id
  ) {
    // Stop expansion safely without mutating already-accepted assignment state
    await admin
      .from('dispatch_offers')
      .update({ status: 'CANCELLED' })
      .eq('dispatch_id', dispatch.id)
      .eq('status', 'OFFERED');

    if (acceptedPcrn && !dispatch.assigned_responder_id) {
      await admin
        .from('dispatch_requests')
        .update({
          status: 'ASSIGNED',
          assigned_responder_id: acceptedPcrn.responder_id,
          assignment_id: acceptedPcrn.id,
          assigned_at: new Date().toISOString(),
          next_expansion_at: null,
          lease_owner: null,
          lease_expires_at: null,
        })
        .eq('id', dispatch.id)
        .in('status', [...ACTIVE_DISPATCH_STATUSES]);
    } else {
      await admin
        .from('dispatch_requests')
        .update({
          status: 'CANCELLED',
          cancelled_at: new Date().toISOString(),
          completed_at: new Date().toISOString(),
          next_expansion_at: null,
          lease_owner: null,
          lease_expires_at: null,
        })
        .eq('id', dispatch.id)
        .in('status', [...ACTIVE_DISPATCH_STATUSES]);

      await recordDispatchEvent({
        dispatchId: dispatch.id,
        caseId: dispatch.case_id,
        eventType: 'DISPATCH_CANCELLED',
        stageIndex: dispatch.current_stage,
        radiusM: dispatch.current_radius_m,
        payload: {
          reason: caseRow ? `Case status is ${caseRow.status}` : 'Case not found',
        },
      });
    }

    stats.cancelledCount += 1;
    return;
  }

  // Expire elapsed offers for this dispatch
  const nowIso = new Date().toISOString();
  const { data: expiredOffers } = await admin
    .from('dispatch_offers')
    .update({ status: 'EXPIRED' })
    .eq('dispatch_id', dispatch.id)
    .eq('status', 'OFFERED')
    .lte('expires_at', nowIso)
    .select('id,expansion_stage,radius_m');

  if (expiredOffers && expiredOffers.length > 0) {
    stats.expiredOffersCount += expiredOffers.length;
    await recordDispatchEvent({
      dispatchId: dispatch.id,
      caseId: dispatch.case_id,
      eventType: 'OFFER_EXPIRED',
      stageIndex: dispatch.current_stage,
      radiusM: dispatch.current_radius_m,
      payload: {
        expired_offer_ids: expiredOffers.map((o) => o.id),
        expired_count: expiredOffers.length,
      },
    });
  }

  // Determine whether next radius stage exists or dispatch is exhausted
  const nextStage = dispatch.current_stage + 1;
  if (nextStage < dispatch.radii_meters.length) {
    const nextRadius = Number(dispatch.radii_meters[nextStage]!);
    const nextTimeoutSecs = Number(
      dispatch.stage_timeouts_seconds[nextStage] ??
        dispatch.stage_timeouts_seconds[dispatch.stage_timeouts_seconds.length - 1] ??
        60,
    );
    const nextExpansionAt = new Date(Date.now() + Math.max(1, nextTimeoutSecs) * 1000).toISOString();

    const { data: expandedRow, error: expandErr } = await admin
      .from('dispatch_requests')
      .update({
        status: 'EXPANDING',
        current_stage: nextStage,
        current_radius_m: nextRadius,
        next_expansion_at: nextExpansionAt,
        lease_owner: null,
        lease_expires_at: null,
        last_error: null,
      })
      .eq('id', dispatch.id)
      .in('status', [...ACTIVE_DISPATCH_STATUSES])
      .eq('current_stage', dispatch.current_stage)
      .is('assigned_responder_id', null)
      .select('*')
      .maybeSingle();

    if (expandErr) {
      throw new Error(expandErr.message || 'Failed expanding dispatch radius');
    }
    if (!expandedRow) {
      // Concurrently accepted or closed while leased; stop immediately
      return;
    }

    stats.expandedCount += 1;

    await recordDispatchEvent({
      dispatchId: dispatch.id,
      caseId: dispatch.case_id,
      eventType: 'RADIUS_EXPANDED',
      stageIndex: nextStage,
      radiusM: nextRadius,
      payload: {
        previous_stage: dispatch.current_stage,
        previous_radius_m: dispatch.current_radius_m,
        next_expansion_at: nextExpansionAt,
      },
    });

    const cfg = await loadDispatchConfig(caseRow.emergency_level);
    const discovered = await discoverAndOfferStage(
      expandedRow as DispatchRequestRecord,
      caseRow,
      nextStage,
      nextRadius,
      nextTimeoutSecs,
      dispatch.location_freshness_seconds,
      cfg.maxOffersPerStage,
    );
    stats.offersCreatedCount += discovered.offersCreated.length;
    return;
  }

  // Maximum radius reached & elapsed without acceptance -> automatic PCRN L2 escalation
  const escalated = await escalateExhaustedDispatchToL2(dispatch, caseRow);
  if (escalated) {
    stats.exhaustedCount += 1;
  }
}

export async function processDueDispatches(
  workerId: string,
  options?: { leaseSeconds?: number; limit?: number },
): Promise<DispatchWorkerTickStats> {
  const startedAt = new Date().toISOString();
  const stats: DispatchWorkerTickStats = {
    workerId,
    startedAt,
    finishedAt: startedAt,
    claimedCount: 0,
    expandedCount: 0,
    exhaustedCount: 0,
    cancelledCount: 0,
    expiredOffersCount: 0,
    offersCreatedCount: 0,
    errorCount: 0,
    outboxClaimedCount: 0,
    outboxCompletedCount: 0,
    outboxFailedCount: 0,
    outboxDeadLetteredCount: 0,
  };

  const { data: claimed, error: claimErr } = await admin.rpc('claim_due_dispatch_requests', {
    p_worker_id: workerId,
    p_lease_seconds: options?.leaseSeconds ?? 30,
    p_limit: options?.limit ?? 10,
  });

  if (claimErr) {
    logger.error('claim_due_dispatch_requests RPC failed', {
      workerId,
      reason: claimErr.message,
    });
    stats.errorCount += 1;
  } else {
    const dispatches = Array.isArray(claimed) ? (claimed as DispatchRequestRecord[]) : [];
    stats.claimedCount = dispatches.length;

    for (const d of dispatches) {
      try {
        await processSingleClaimedDispatch(d, stats);
      } catch (err) {
        stats.errorCount += 1;
        const msg = err instanceof Error ? err.message : String(err);
        logger.error('Dispatch worker failed processing claimed dispatch', {
          workerId,
          dispatchId: d.id,
          caseId: d.case_id,
          reason: msg,
        });

        // Release lease with brief backoff so another tick/worker can safely retry
        const backoffSecs = Math.min(60, 5 * Math.max(1, d.processing_attempts ?? 1));
        await admin
          .from('dispatch_requests')
          .update({
            lease_owner: null,
            lease_expires_at: new Date(Date.now() + backoffSecs * 1000).toISOString(),
            last_error: msg.slice(0, 500),
          })
          .eq('id', d.id)
          .in('status', [...ACTIVE_DISPATCH_STATUSES]);
      }
    }
  }

  const outboxStats = await processNotificationOutbox(Math.max(20, (options?.limit ?? 10) * 2));
  stats.outboxClaimedCount = outboxStats.claimed;
  stats.outboxCompletedCount = outboxStats.completed;
  stats.outboxFailedCount = outboxStats.rescheduled;
  stats.outboxDeadLetteredCount = outboxStats.deadLettered;
  stats.finishedAt = new Date().toISOString();

  return stats;
}

export async function acceptDispatchOffer(
  offerId: string,
  responderId: string,
): Promise<AcceptOfferResult> {
  const { data, error } = await admin.rpc('accept_dispatch_offer_atomic', {
    p_offer_id: offerId,
    p_responder_id: responderId,
  });

  if (error) {
    const code = (error as { code?: string }).code ?? '';
    const msg = error.message || 'Unable to accept dispatch offer';
    if (code === 'P0002' || /not found/i.test(msg)) {
      throw new DispatchServiceError(404, 'Dispatch offer not found');
    }
    if (code === '42501' || /belong|eligible|available/i.test(msg)) {
      throw new DispatchServiceError(403, msg);
    }
    if (code === '23505' || code === '23514' || /already|expired|no longer/i.test(msg)) {
      throw new DispatchServiceError(409, msg);
    }
    throw new DispatchServiceError(400, msg);
  }

  const row = (Array.isArray(data) ? data[0] : data) as
    | {
        dispatch_id: string;
        offer_id: string;
        case_id: string;
        assignment_id: string;
        assigned_responder_id: string;
        assigned_at: string;
      }
    | undefined;

  if (!row) {
    throw new DispatchServiceError(500, 'Atomic dispatch acceptance returned no result');
  }

  // Post-commit housekeeping: release any stale lease, sync case_assistance, write history & reporter notification
  await admin
    .from('dispatch_requests')
    .update({ lease_owner: null, lease_expires_at: null })
    .eq('id', row.dispatch_id);

  await admin
    .from('case_assistance')
    .update({ status: 'ACCEPTED' })
    .eq('case_id', row.case_id)
    .eq('assistance_type', 'PCRN');

  await admin.from('case_status_history').insert({
    case_id: row.case_id,
    status: 'ACCEPTED',
    changed_by: responderId,
    note: 'PCRN Level 1 responder accepted progressive dispatch offer',
  });

  const { data: caseRow } = await admin
    .from('cases')
    .select('reported_by,case_code')
    .eq('id', row.case_id)
    .maybeSingle();

  if (caseRow?.reported_by) {
    await deliverNotificationWithOutbox(
      caseRow.reported_by,
      {
        case_id: row.case_id,
        title: 'Report review started',
        body: 'A PCRN Level 1 responder has accepted your report for human verification.',
        type: 'CASE_STATUS_UPDATED',
      },
      `dispatch-accepted-reporter:${row.assignment_id}`,
    );
  }

  await audit(responderId, 'DISPATCH_OFFER_ACCEPTED', 'case', row.case_id, {
    dispatch_id: row.dispatch_id,
    offer_id: row.offer_id,
    assignment_id: row.assignment_id,
  });

  return {
    ...row,
    case_status: 'ACCEPTED',
    human_verification_required: true,
  };
}

export async function declineDispatchOffer(
  offerId: string,
  responderId: string,
  reason?: string,
): Promise<DeclineOfferResult> {
  const { data: offer, error: offerErr } = await admin
    .from('dispatch_offers')
    .select('id,dispatch_id,case_id,responder_id,expansion_stage,radius_m,status,expires_at')
    .eq('id', offerId)
    .maybeSingle();

  if (offerErr) {
    throw new DispatchServiceError(400, offerErr.message);
  }
  if (!offer) {
    throw new DispatchServiceError(404, 'Dispatch offer not found');
  }
  if (offer.responder_id !== responderId) {
    throw new DispatchServiceError(403, 'Offer does not belong to this responder');
  }
  if (offer.status !== 'OFFERED') {
    throw new DispatchServiceError(409, `Offer is already ${offer.status}`);
  }

  const nowIso = new Date().toISOString();
  if (new Date(offer.expires_at).getTime() <= Date.now()) {
    await admin
      .from('dispatch_offers')
      .update({ status: 'EXPIRED' })
      .eq('id', offer.id)
      .eq('status', 'OFFERED');
    throw new DispatchServiceError(409, 'Expired dispatch offer cannot be declined');
  }

  const { data: declined, error: decErr } = await admin
    .from('dispatch_offers')
    .update({
      status: 'DECLINED',
      responded_at: nowIso,
      decline_reason: reason?.trim() || null,
    })
    .eq('id', offer.id)
    .eq('responder_id', responderId)
    .eq('status', 'OFFERED')
    .select('id,dispatch_id,case_id,status,responded_at')
    .maybeSingle();

  if (decErr || !declined) {
    throw new DispatchServiceError(409, 'Dispatch offer is no longer open');
  }

  await recordDispatchEvent({
    dispatchId: declined.dispatch_id,
    caseId: declined.case_id,
    offerId: declined.id,
    actorId: responderId,
    eventType: 'OFFER_DECLINED',
    stageIndex: offer.expansion_stage,
    radiusM: offer.radius_m,
    payload: { reason: reason?.trim() || null },
  });

  await audit(responderId, 'DISPATCH_OFFER_DECLINED', 'case', declined.case_id, {
    dispatch_id: declined.dispatch_id,
    offer_id: declined.id,
  });

  // Check if all offers for the current dispatch stage have been declined/closed using DB server clock
  let stageExhaustedEarly = false;
  const { data: nudged, error: nudgeErr } = await admin.rpc('nudge_dispatch_due', {
    p_dispatch_id: declined.dispatch_id,
  });
  if (!nudgeErr) {
    stageExhaustedEarly = Boolean(nudged);
  } else {
    logger.warn('nudge_dispatch_due RPC failed after offer decline', {
      dispatchId: declined.dispatch_id,
      reason: nudgeErr.message,
    });
  }

  return {
    dispatch_id: declined.dispatch_id,
    offer_id: declined.id,
    case_id: declined.case_id,
    status: 'DECLINED',
    responded_at: declined.responded_at,
    stage_exhausted_early: stageExhaustedEarly,
  };
}

export async function cancelActiveDispatch(
  caseId: string,
  actorId: string,
  reason: string,
): Promise<boolean> {
  const { data: active } = await admin
    .from('dispatch_requests')
    .select('id,current_stage,current_radius_m,status')
    .eq('case_id', caseId)
    .in('status', [...ACTIVE_DISPATCH_STATUSES])
    .maybeSingle();

  if (!active) return false;

  await admin
    .from('dispatch_offers')
    .update({ status: 'CANCELLED' })
    .eq('dispatch_id', active.id)
    .eq('status', 'OFFERED');

  const nowIso = new Date().toISOString();
  const { data: cancelled } = await admin
    .from('dispatch_requests')
    .update({
      status: 'CANCELLED',
      cancelled_at: nowIso,
      completed_at: nowIso,
      next_expansion_at: null,
      lease_owner: null,
      lease_expires_at: null,
    })
    .eq('id', active.id)
    .in('status', [...ACTIVE_DISPATCH_STATUSES])
    .select('id')
    .maybeSingle();

  if (!cancelled) return false;

  await recordDispatchEvent({
    dispatchId: active.id,
    caseId,
    actorId,
    eventType: 'DISPATCH_CANCELLED',
    stageIndex: active.current_stage,
    radiusM: active.current_radius_m,
    payload: { reason },
  });

  await audit(actorId, 'DISPATCH_CANCELLED', 'case', caseId, {
    dispatch_id: active.id,
    reason,
  });

  return true;
}

export async function offerActiveDispatchesToResponder(responderId: string): Promise<number> {
  try {
    const now = new Date();
    const nowIso = now.toISOString();

    const [{ data: role }, { data: profile }, { data: avail }, { data: loc }] = await Promise.all([
      admin
        .from('user_roles')
        .select('role')
        .eq('user_id', responderId)
        .eq('role', 'pcrn_l1')
        .eq('is_active', true)
        .eq('approval_status', 'APPROVED')
        .maybeSingle(),
      admin
        .from('responder_profiles')
        .select('approved,active')
        .eq('user_id', responderId)
        .maybeSingle(),
      admin
        .from('availability')
        .select('id')
        .eq('responder_id', responderId)
        .eq('available', true)
        .lte('starts_at', nowIso)
        .gte('ends_at', nowIso)
        .limit(1),
      admin
        .from('responder_locations')
        .select('latitude,longitude,recorded_at')
        .eq('responder_id', responderId)
        .maybeSingle(),
    ]);

    if (!role || !profile?.approved || !profile.active || !avail?.length || !loc?.recorded_at) {
      return 0;
    }

    const { data: activeDispatches } = await admin
      .from('dispatch_requests')
      .select('*, cases(id,case_code,status,emergency_level,location_label)')
      .in('status', ['SEARCHING', 'EXPANDING'])
      .is('assigned_responder_id', null)
      .order('created_at', { ascending: false })
      .limit(25);

    if (!activeDispatches || activeDispatches.length === 0) return 0;

    let sent = 0;
    for (const row of activeDispatches) {
      const dispatch = row as DispatchRequestRecord & {
        cases?:
          | { id: string; case_code?: string | null; status: string; emergency_level?: string | null; location_label?: string | null }
          | Array<{ id: string; case_code?: string | null; status: string; emergency_level?: string | null; location_label?: string | null }>;
      };
      const c = Array.isArray(dispatch.cases) ? dispatch.cases[0] : dispatch.cases;
      if (!c || !OPEN_CASE_ROUTING_STATUSES.includes(c.status)) continue;

      const locAgeSecs = (Date.now() - new Date(loc.recorded_at).getTime()) / 1000;
      if (locAgeSecs > dispatch.location_freshness_seconds) continue;

      const distM = haversineMeters(
        Number(dispatch.case_latitude),
        Number(dispatch.case_longitude),
        Number(loc.latitude),
        Number(loc.longitude),
      );
      if (distM > dispatch.current_radius_m) continue;

      // Skip if responder already offered in this dispatch or already assigned to this case
      const [{ data: priorOffer }, { data: priorAssign }] = await Promise.all([
        admin
          .from('dispatch_offers')
          .select('id')
          .eq('dispatch_id', dispatch.id)
          .eq('responder_id', responderId)
          .maybeSingle(),
        admin
          .from('case_assignments')
          .select('id')
          .eq('case_id', dispatch.case_id)
          .eq('responder_id', responderId)
          .in('status', ['OFFERED', 'ACCEPTED'])
          .maybeSingle(),
      ]);
      if (priorOffer || priorAssign) continue;

      const notifiedMs = Date.now();
      const nextExpMs = dispatch.next_expansion_at
        ? new Date(dispatch.next_expansion_at).getTime()
        : 0;
      const expiresIso = new Date(Math.max(nextExpMs, notifiedMs + 30_000)).toISOString();

      const { data: createdOffer, error: offerErr } = await admin
        .from('dispatch_offers')
        .insert({
          dispatch_id: dispatch.id,
          case_id: dispatch.case_id,
          responder_id: responderId,
          expansion_stage: dispatch.current_stage,
          radius_m: dispatch.current_radius_m,
          distance_m: distM,
          responder_latitude: Number(loc.latitude),
          responder_longitude: Number(loc.longitude),
          location_recorded_at: loc.recorded_at,
          status: 'OFFERED',
          notified_at: new Date(notifiedMs).toISOString(),
          expires_at: expiresIso,
        })
        .select('id')
        .single();

      if (offerErr || !createdOffer) continue;

      sent += 1;
      await recordDispatchEvent({
        dispatchId: dispatch.id,
        caseId: dispatch.case_id,
        offerId: createdOffer.id,
        eventType: 'OFFERS_SENT',
        stageIndex: dispatch.current_stage,
        radiusM: dispatch.current_radius_m,
        payload: { triggered_by_responder_update: responderId },
      });

      await deliverNotificationWithOutbox(
        responderId,
        {
          case_id: dispatch.case_id,
          title:
            c.emergency_level === 'IMMEDIATE'
              ? 'URGENT dispatch verification offer'
              : 'New verification dispatch offer',
          body: `${c.case_code ?? 'A case'} within ${(dispatch.current_radius_m / 1000).toFixed(1)} km needs PCRN L1 review.`,
          type: 'CASE_ASSIGNMENT',
        },
        `dispatch-offer:${createdOffer.id}`,
      );
    }

    return sent;
  } catch (err) {
    logger.warn('offerActiveDispatchesToResponder failed', {
      responderId,
      reason: err instanceof Error ? err.message : String(err),
    });
    return 0;
  }
}

export async function listResponderDispatchOffers(
  responderId: string,
  options?: { status?: 'OFFERED' | 'ALL' },
): Promise<ResponderDispatchOfferView[]> {
  const nowIso = new Date().toISOString();

  // Opportunistically mark the caller's expired pending offers cleanly
  await admin
    .from('dispatch_offers')
    .update({ status: 'EXPIRED' })
    .eq('responder_id', responderId)
    .eq('status', 'OFFERED')
    .lte('expires_at', nowIso);

  let query = admin
    .from('dispatch_offers')
    .select(
      'id,dispatch_id,case_id,expansion_stage,radius_m,distance_m,status,notified_at,expires_at,responded_at,decline_reason,dispatch_requests(current_radius_m,radii_meters,status),cases(id,case_code,status,emergency_level,location_label,created_at)',
    )
    .eq('responder_id', responderId)
    .order('notified_at', { ascending: false })
    .limit(100);

  if ((options?.status ?? 'OFFERED') === 'OFFERED') {
    query = query.eq('status', 'OFFERED');
  }

  const { data, error } = await query;
  if (error) {
    throw new DispatchServiceError(400, error.message);
  }

  return (data ?? []).map((row) => {
    const dr = Array.isArray(row.dispatch_requests)
      ? row.dispatch_requests[0]
      : row.dispatch_requests;
    const c = Array.isArray(row.cases) ? row.cases[0] : row.cases;
    const distanceM = Number(row.distance_m);

    // Explicitly project privacy-safe pre-acceptance fields ONLY (no coordinates, no child description)
    return {
      offer_id: row.id as string,
      dispatch_id: row.dispatch_id as string,
      case_id: row.case_id as string,
      case_code: (c?.case_code as string | undefined) ?? (row.case_id as string),
      case_status: (c?.status as string | undefined) ?? 'ROUTING',
      emergency_level: (c?.emergency_level as string | undefined) ?? 'STANDARD',
      location_label: (c?.location_label as string | null | undefined) ?? null,
      case_created_at: (c?.created_at as string | undefined) ?? (row.notified_at as string),
      expansion_stage: Number(row.expansion_stage),
      radius_m: Number(row.radius_m),
      current_radius_m: Number(dr?.current_radius_m ?? row.radius_m),
      radii_meters: Array.isArray(dr?.radii_meters)
        ? dr.radii_meters.map(Number)
        : [Number(row.radius_m)],
      distance_m: distanceM,
      distance_km: Math.round((distanceM / 1000) * 100) / 100,
      status: row.status as DispatchOfferStatus,
      notified_at: row.notified_at as string,
      expires_at: row.expires_at as string,
      responded_at: (row.responded_at as string | null) ?? null,
      decline_reason: (row.decline_reason as string | null) ?? null,
    };
  });
}

export async function getAuthorizedCaseDispatch(
  caseId: string,
  actor: { id: string; roles: string[] },
): Promise<CaseDispatchStatusView> {
  const [{ data: dispatchRow, error: drErr }, { data: caseRow }] = await Promise.all([
    admin
      .from('dispatch_requests')
      .select(
        'id,case_id,config_id,status,current_stage,current_radius_m,max_radius_m,radii_meters,stage_timeouts_seconds,location_freshness_seconds,next_expansion_at,assigned_responder_id,assignment_id,escalation_status,escalation_id,created_at,updated_at,assigned_at,completed_at,cancelled_at',
      )
      .eq('case_id', caseId)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle(),
    admin
      .from('cases')
      .select('id,case_code,status,emergency_level,location_label')
      .eq('id', caseId)
      .maybeSingle(),
  ]);

  if (drErr) throw new DispatchServiceError(400, drErr.message);
  if (!caseRow || !dispatchRow) {
    throw new DispatchServiceError(404, 'Dispatch record not found for case');
  }

  const dispatch = dispatchRow as DispatchRequestRecord;
  const isAdmin = actor.roles.includes('admin');
  const isL2 = actor.roles.includes('pcrn_l2');
  const isL1 = actor.roles.includes('pcrn_l1');

  const [{ data: offers }, { data: events }, { data: escalation }] = await Promise.all([
    admin
      .from('dispatch_offers')
      .select(
        'id,responder_id,expansion_stage,radius_m,distance_m,status,notified_at,expires_at,responded_at,decline_reason',
      )
      .eq('dispatch_id', dispatch.id)
      .order('expansion_stage', { ascending: true })
      .order('notified_at', { ascending: true }),
    admin
      .from('dispatch_events')
      .select('id,dispatch_id,case_id,offer_id,actor_id,event_type,stage_index,radius_m,payload,created_at')
      .eq('dispatch_id', dispatch.id)
      .order('created_at', { ascending: true }),
    dispatch.escalation_id
      ? admin
          .from('case_escalations')
          .select('id,status,reason,handled_by,created_at,handled_at')
          .eq('id', dispatch.escalation_id)
          .maybeSingle()
      : admin
          .from('case_escalations')
          .select('id,status,reason,handled_by,created_at,handled_at')
          .eq('dispatch_request_id', dispatch.id)
          .maybeSingle(),
  ]);

  const myOffer = (offers ?? []).find((o) => o.responder_id === actor.id);
  const isAssignedL1 = isL1 && dispatch.assigned_responder_id === actor.id;
  const isOfferedL1 = isL1 && Boolean(myOffer);
  const isAuthorizedL2 =
    isL2 &&
    (['EXHAUSTED', 'ESCALATED_L2'].includes(dispatch.status) ||
      dispatch.escalation_status === 'ESCALATED_L2' ||
      Boolean(escalation) ||
      caseRow.emergency_level === 'IMMEDIATE');

  if (!isAdmin && !isAssignedL1 && !isOfferedL1 && !isAuthorizedL2) {
    throw new DispatchServiceError(403, 'You are not authorized to access this dispatch record');
  }

  const visibleOffers =
    isAdmin || isAuthorizedL2 || isAssignedL1
      ? offers ?? []
      : (offers ?? []).filter((o) => o.responder_id === actor.id);

  const visibleEvents =
    isAdmin || isAuthorizedL2 || isAssignedL1
      ? events ?? []
      : (events ?? []).map((ev) => ({
          ...ev,
          actor_id: ev.actor_id === actor.id ? ev.actor_id : null,
        }));

  return {
    dispatch: {
      id: dispatch.id,
      case_id: dispatch.case_id,
      case_code: caseRow.case_code,
      case_status: caseRow.status,
      emergency_level: caseRow.emergency_level,
      location_label: caseRow.location_label,
      config_id: dispatch.config_id,
      status: dispatch.status,
      current_stage: dispatch.current_stage,
      current_radius_m: dispatch.current_radius_m,
      max_radius_m: dispatch.max_radius_m,
      radii_meters: dispatch.radii_meters.map(Number),
      stage_timeouts_seconds: dispatch.stage_timeouts_seconds.map(Number),
      location_freshness_seconds: Number(dispatch.location_freshness_seconds),
      next_expansion_at: dispatch.next_expansion_at,
      assigned_responder_id: isAdmin || isAuthorizedL2 || isAssignedL1 ? dispatch.assigned_responder_id : null,
      assignment_id: isAdmin || isAuthorizedL2 || isAssignedL1 ? dispatch.assignment_id : null,
      escalation_status: dispatch.escalation_status,
      escalation_id: dispatch.escalation_id,
      created_at: dispatch.created_at,
      updated_at: dispatch.updated_at,
      assigned_at: dispatch.assigned_at,
      completed_at: dispatch.completed_at,
      cancelled_at: dispatch.cancelled_at,
    },
    offers: visibleOffers.map((o) => ({
      id: o.id as string,
      responder_id: o.responder_id as string,
      expansion_stage: Number(o.expansion_stage),
      radius_m: Number(o.radius_m),
      distance_m: Number(o.distance_m),
      distance_km: Math.round((Number(o.distance_m) / 1000) * 100) / 100,
      status: o.status as DispatchOfferStatus,
      notified_at: o.notified_at as string,
      expires_at: o.expires_at as string,
      responded_at: (o.responded_at as string | null) ?? null,
      decline_reason: (o.decline_reason as string | null) ?? null,
    })),
    events: visibleEvents as DispatchEventRecord[],
    escalation: escalation ?? null,
  };
}

export async function enrichEscalationsWithDispatchSummary<
  T extends { id: string; dispatch_request_id?: string | null },
>(escalations: T[]): Promise<Array<T & { dispatch_summary: DispatchEscalationSummary | null }>> {
  if (!escalations.length) return [];

  const dispatchIds = [
    ...new Set(
      escalations
        .map((e) => e.dispatch_request_id)
        .filter((id): id is string => typeof id === 'string' && id.length > 0),
    ),
  ];

  if (dispatchIds.length === 0) {
    return escalations.map((e) => ({ ...e, dispatch_summary: null }));
  }

  const [{ data: dispatchRows }, { data: offerRows }, { data: eventRows }] = await Promise.all([
    admin
      .from('dispatch_requests')
      .select('id,status,escalation_status,current_stage,current_radius_m,max_radius_m,radii_meters')
      .in('id', dispatchIds),
    admin
      .from('dispatch_offers')
      .select('id,dispatch_id,expansion_stage,radius_m,status,notified_at')
      .in('dispatch_id', dispatchIds)
      .order('expansion_stage', { ascending: true }),
    admin
      .from('dispatch_events')
      .select('id,dispatch_id,event_type,stage_index,radius_m,payload,created_at')
      .in('dispatch_id', dispatchIds)
      .order('created_at', { ascending: true }),
  ]);

  const dispatchMap = new Map(
    (dispatchRows ?? []).map((dr) => [dr.id as string, dr]),
  );

  return escalations.map((esc) => {
    const dr = esc.dispatch_request_id ? dispatchMap.get(esc.dispatch_request_id) : undefined;
    if (!dr) {
      return { ...esc, dispatch_summary: null };
    }

    const offersForDispatch = (offerRows ?? []).filter((o) => o.dispatch_id === dr.id);
    const eventsForDispatch = (eventRows ?? []).filter((ev) => ev.dispatch_id === dr.id);

    const attempts: DispatchAttemptSummary[] = offersForDispatch.length
      ? offersForDispatch.map((o) => ({
          id: o.id as string,
          stage: Number(o.expansion_stage) + 1,
          radiusM: Number(o.radius_m),
          status: o.status as string,
          createdAt: o.notified_at as string,
        }))
      : eventsForDispatch
          .filter((ev) =>
            ['DISPATCH_CREATED', 'RADIUS_EXPANDED', 'DISPATCH_EXHAUSTED', 'ESCALATED_TO_L2'].includes(
              ev.event_type as string,
            ),
          )
          .map((ev) => ({
            id: ev.id as string,
            stage: Number(ev.stage_index ?? 0) + 1,
            radiusM: Number(ev.radius_m ?? dr.current_radius_m),
            status:
              ev.event_type === 'DISPATCH_EXHAUSTED' || ev.event_type === 'ESCALATED_TO_L2'
                ? (ev.event_type as string)
                : 'NO_CANDIDATE_OR_TIMEOUT',
            eventType: ev.event_type as DispatchEventType,
            createdAt: ev.created_at as string,
          }));

    const hasEmergencyOverride = eventsForDispatch.some(
      (ev) =>
        ev.event_type === 'ESCALATED_TO_L2' &&
        Boolean((ev.payload as Record<string, unknown> | null)?.emergency_override),
    );

    const summary: DispatchEscalationSummary = {
      dispatch_id: dr.id as string,
      status: dr.status as DispatchStatus,
      escalation_status: dr.escalation_status,
      current_stage: Number(dr.current_stage),
      current_radius_m: Number(dr.current_radius_m),
      max_radius_m: Number(dr.max_radius_m),
      radii_meters: Array.isArray(dr.radii_meters) ? dr.radii_meters.map(Number) : [],
      escalation_source: hasEmergencyOverride
        ? 'Emergency Safety Override (Immediate L2)'
        : 'Progressive L1 Dispatch Exhaustion',
      attempts,
    };

    return { ...esc, dispatch_summary: summary };
  });
}

// Keep unused-import-free fallback helper for non-dispatch notifications if callers need it
export { notifyOne };

/**
 * Ensures an open L2 escalation exists for an emergency-flagged case without modifying
 * or corrupting active progressive dispatch stages or accepted assignments.
 */
export async function ensureEmergencyL2EscalationForCase(
  caseId: string,
  actorId: string,
  reason: string,
): Promise<{ escalationId: string | null; created: boolean }> {
  const [{ data: existing }, { data: activeDispatch }] = await Promise.all([
    admin
      .from('case_escalations')
      .select('id,dispatch_request_id')
      .eq('case_id', caseId)
      .in('status', ['OPEN', 'IN_PROGRESS'])
      .maybeSingle(),
    admin
      .from('dispatch_requests')
      .select('id,escalation_status,escalation_id')
      .eq('case_id', caseId)
      .in('status', [...ACTIVE_DISPATCH_STATUSES])
      .maybeSingle(),
  ]);

  if (existing) {
    if (activeDispatch && activeDispatch.escalation_status !== 'ESCALATED_L2') {
      await admin
        .from('dispatch_requests')
        .update({ escalation_status: 'ESCALATED_L2', escalation_id: existing.id })
        .eq('id', activeDispatch.id);
    }
    return { escalationId: existing.id as string, created: false };
  }

  const { data: inserted, error: insErr } = await admin
    .from('case_escalations')
    .insert({
      case_id: caseId,
      requested_by: actorId,
      reason,
      status: 'OPEN',
      dispatch_request_id: activeDispatch?.id ?? null,
    })
    .select('id')
    .single();

  if (insErr || !inserted) {
    if (isPgUniqueViolation(insErr)) {
      const { data: raced } = await admin
        .from('case_escalations')
        .select('id')
        .eq('case_id', caseId)
        .in('status', ['OPEN', 'IN_PROGRESS'])
        .maybeSingle();
      if (raced) return { escalationId: raced.id as string, created: false };
    }
    logger.warn('Failed to ensure emergency L2 escalation row', {
      caseId,
      reason: insErr?.message,
    });
    return { escalationId: null, created: false };
  }

  if (activeDispatch) {
    await admin
      .from('dispatch_requests')
      .update({ escalation_status: 'ESCALATED_L2', escalation_id: inserted.id })
      .eq('id', activeDispatch.id)
      .in('status', [...ACTIVE_DISPATCH_STATUSES]);

    await recordDispatchEvent({
      dispatchId: activeDispatch.id as string,
      caseId,
      actorId,
      eventType: 'ESCALATED_TO_L2',
      payload: {
        escalation_id: inserted.id,
        emergency_flag_override: true,
      },
    });
  }

  return { escalationId: inserted.id as string, created: true };
}
