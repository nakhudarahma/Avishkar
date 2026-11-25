export type DispatchStatus =
  | 'PENDING'
  | 'SEARCHING'
  | 'EXPANDING'
  | 'ASSIGNED'
  | 'EXHAUSTED'
  | 'ESCALATED_L2'
  | 'CANCELLED'
  | 'COMPLETED';

export type DispatchOfferStatus =
  | 'OFFERED'
  | 'ACCEPTED'
  | 'DECLINED'
  | 'EXPIRED'
  | 'SUPERSEDED'
  | 'CANCELLED';

export type DispatchEventType =
  | 'DISPATCH_CREATED'
  | 'RESPONDERS_DISCOVERED'
  | 'OFFERS_SENT'
  | 'OFFER_ACCEPTED'
  | 'OFFER_DECLINED'
  | 'OFFER_EXPIRED'
  | 'RADIUS_EXPANDED'
  | 'ASSIGNMENT_CONFIRMED'
  | 'DISPATCH_EXHAUSTED'
  | 'ESCALATED_TO_L2'
  | 'DISPATCH_CANCELLED';

export type EscalationStatus = 'NONE' | 'PENDING' | 'ESCALATED_L2' | 'RESOLVED';

export type LocationSource = 'GPS' | 'MANUAL' | 'APPROXIMATE' | 'DEMO';

export interface DispatchConfig {
  id: string;
  radiiMeters: number[];
  stageTimeoutsSeconds: number[];
  locationFreshnessSeconds: number;
  maxOffersPerStage: number;
}

export interface DispatchRequestRecord {
  id: string;
  case_id: string;
  config_id: string;
  target_role: 'pcrn_l1' | 'pcrn_l2';
  status: DispatchStatus;
  current_stage: number;
  current_radius_m: number;
  max_radius_m: number;
  radii_meters: number[];
  stage_timeouts_seconds: number[];
  location_freshness_seconds: number;
  case_latitude: number;
  case_longitude: number;
  next_expansion_at: string | null;
  assigned_responder_id: string | null;
  assignment_id: string | null;
  escalation_status: EscalationStatus;
  escalation_id: string | null;
  created_at: string;
  updated_at: string;
  assigned_at: string | null;
  completed_at: string | null;
  cancelled_at: string | null;
  lease_owner?: string | null;
  lease_expires_at?: string | null;
  processing_attempts?: number;
  last_error?: string | null;
}

export interface DispatchOfferRecord {
  id: string;
  dispatch_id: string;
  case_id: string;
  responder_id: string;
  expansion_stage: number;
  radius_m: number;
  distance_m: number;
  responder_latitude: number;
  responder_longitude: number;
  location_recorded_at: string;
  status: DispatchOfferStatus;
  notified_at: string;
  expires_at: string;
  responded_at: string | null;
  decline_reason: string | null;
  created_at: string;
}

export interface DispatchEventRecord {
  id: string;
  dispatch_id: string;
  case_id: string;
  offer_id: string | null;
  actor_id: string | null;
  event_type: DispatchEventType;
  stage_index: number | null;
  radius_m: number | null;
  payload: Record<string, unknown>;
  created_at: string;
}

/**
 * Privacy-minimized dispatch offer payload returned to an offered PCRN L1 responder
 * BEFORE acceptance. Exact coordinates, child description, and reporter identity are withheld.
 */
export interface ResponderDispatchOfferView {
  offer_id: string;
  dispatch_id: string;
  case_id: string;
  case_code: string;
  case_status: string;
  emergency_level: string;
  location_label: string | null;
  case_created_at: string;
  expansion_stage: number;
  radius_m: number;
  current_radius_m: number;
  radii_meters: number[];
  distance_m: number;
  distance_km: number;
  status: DispatchOfferStatus;
  notified_at: string;
  expires_at: string;
  responded_at: string | null;
  decline_reason: string | null;
}

export interface DispatchAttemptSummary {
  id: string;
  stage: number;
  radiusM: number;
  status: string;
  eventType?: DispatchEventType;
  createdAt?: string;
}

export interface DispatchEscalationSummary {
  dispatch_id: string;
  status: DispatchStatus;
  escalation_status: EscalationStatus;
  current_stage: number;
  current_radius_m: number;
  max_radius_m: number;
  radii_meters: number[];
  escalation_source: string;
  attempts: DispatchAttemptSummary[];
}

export interface CaseDispatchStatusView {
  dispatch: {
    id: string;
    case_id: string;
    case_code: string;
    case_status: string;
    emergency_level: string;
    location_label: string | null;
    config_id: string;
    status: DispatchStatus;
    current_stage: number;
    current_radius_m: number;
    max_radius_m: number;
    radii_meters: number[];
    stage_timeouts_seconds: number[];
    location_freshness_seconds: number;
    next_expansion_at: string | null;
    assigned_responder_id: string | null;
    assignment_id: string | null;
    escalation_status: EscalationStatus;
    escalation_id: string | null;
    created_at: string;
    updated_at: string;
    assigned_at: string | null;
    completed_at: string | null;
    cancelled_at: string | null;
  };
  offers: Array<{
    id: string;
    responder_id: string;
    expansion_stage: number;
    radius_m: number;
    distance_m: number;
    distance_km: number;
    status: DispatchOfferStatus;
    notified_at: string;
    expires_at: string;
    responded_at: string | null;
    decline_reason: string | null;
  }>;
  events: DispatchEventRecord[];
  escalation: {
    id: string;
    status: string;
    reason: string;
    handled_by: string | null;
    created_at: string;
    handled_at: string | null;
  } | null;
}

export interface DispatchWorkerTickStats {
  workerId: string;
  startedAt: string;
  finishedAt: string;
  claimedCount: number;
  expandedCount: number;
  exhaustedCount: number;
  cancelledCount: number;
  expiredOffersCount: number;
  offersCreatedCount: number;
  errorCount: number;
  outboxClaimedCount: number;
  outboxCompletedCount: number;
  outboxFailedCount: number;
  outboxDeadLetteredCount: number;
}
