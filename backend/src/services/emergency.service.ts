import {
  EMERGENCY_DISCLAIMER,
  NATIONAL_EMERGENCY_CONTACTS,
  VERIFIED_NATIONAL_EMERGENCY_FALLBACK,
} from '../config/constants.js';
import { logger } from '../utils/logger.js';
import { admin } from '../utils/supabase.js';
import { deliverNotificationWithOutbox } from './dispatch.service.js';

export interface EmergencyContactRecord {
  id: string;
  state: string | null;
  district: string | null;
  scope: 'NATIONAL' | 'STATE' | 'DISTRICT';
  contact_name: string;
  agency_type: string;
  service_category: string;
  phone_number: string;
  alternate_phone?: string | null;
  email?: string | null;
  description?: string | null;
  priority: number;
  is_primary?: boolean;
  source_url?: string | null;
  verification_status: 'VERIFIED' | 'UNVERIFIED' | 'EXPIRED';
  verified_at?: string | null;
  expires_at?: string | null;
  is_active: boolean;
}

export interface EmergencyGuidancePayload {
  disclaimer: string;
  location_query: {
    state: string | null;
    district: string | null;
  };
  regional_coverage: 'VERIFIED_REGIONAL_AVAILABLE' | 'NATIONAL_FALLBACK_ONLY';
  national_contacts: EmergencyContactRecord[];
  regional_contacts: EmergencyContactRecord[];
  contacts: EmergencyContactRecord[];
  national_helplines: string[];
}

export interface EmergencyNotificationDeliverySummary {
  recipients_targeted: number;
  persisted_db_count: number;
  queued_for_retry_count: number;
  failed_count: number;
  external_channel_status: 'IN_APP_ONLY_NO_SMS_PROVIDER_CONFIGURED';
}

const CONTACT_PUBLIC_SELECT =
  'id,state,district,scope,contact_name,agency_type,service_category,phone_number,alternate_phone,email,description,priority,source_url,verification_status,verified_at,expires_at,is_active';

function cleanLocationTerm(raw?: string | null): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim().replace(/\s+/g, ' ');
  if (!trimmed || trimmed.length > 100) return null;
  return trimmed;
}

function isContactCurrentlyVerified(row: EmergencyContactRecord, nowMs: number): boolean {
  if (!row.is_active) return false;
  if (row.verification_status !== 'VERIFIED') return false;
  if (row.expires_at) {
    const expMs = new Date(row.expires_at).getTime();
    if (Number.isFinite(expMs) && expMs <= nowMs) return false;
  }
  return true;
}

function normalizeContactRow(raw: Record<string, unknown>): EmergencyContactRecord {
  const scope = (raw.scope as EmergencyContactRecord['scope']) || 'DISTRICT';
  const phone = String(raw.phone_number ?? '').trim();
  return {
    id: String(raw.id),
    state: raw.state ? String(raw.state) : null,
    district: raw.district ? String(raw.district) : null,
    scope,
    contact_name: String(raw.contact_name ?? ''),
    agency_type: String(raw.agency_type ?? 'GENERAL_EMERGENCY'),
    service_category: String(raw.service_category ?? raw.agency_type ?? 'GENERAL_EMERGENCY'),
    phone_number: phone,
    alternate_phone: raw.alternate_phone ? String(raw.alternate_phone) : null,
    email: raw.email ? String(raw.email) : null,
    description: raw.description ? String(raw.description) : null,
    priority: Number.isFinite(Number(raw.priority)) ? Number(raw.priority) : 50,
    is_primary: scope === 'NATIONAL' && (phone === '112' || phone === '1098'),
    source_url: raw.source_url ? String(raw.source_url) : null,
    verification_status:
      (raw.verification_status as EmergencyContactRecord['verification_status']) || 'UNVERIFIED',
    verified_at: raw.verified_at ? String(raw.verified_at) : null,
    expires_at: raw.expires_at ? String(raw.expires_at) : null,
    is_active: Boolean(raw.is_active),
  };
}

/**
 * Resolves verified national and strictly matching regional emergency contacts without ever
 * inferring districts from unverified free text or blocking workflows when regional rows are absent.
 */
export async function resolveEmergencyContacts(input?: {
  state?: string | null;
  district?: string | null;
}): Promise<EmergencyGuidancePayload> {
  const cleanState = cleanLocationTerm(input?.state);
  const cleanDistrict = cleanState ? cleanLocationTerm(input?.district) : null;
  const nowMs = Date.now();

  let nationalContacts: EmergencyContactRecord[] = [];
  let regionalContacts: EmergencyContactRecord[] = [];

  try {
    const [{ data: natRows, error: natErr }, regResult] = await Promise.all([
      admin
        .from('emergency_contacts')
        .select(CONTACT_PUBLIC_SELECT)
        .eq('is_active', true)
        .eq('verification_status', 'VERIFIED')
        .eq('scope', 'NATIONAL')
        .order('priority', { ascending: true })
        .limit(25),
      cleanState
        ? admin
            .from('emergency_contacts')
            .select(CONTACT_PUBLIC_SELECT)
            .eq('is_active', true)
            .eq('verification_status', 'VERIFIED')
            .in('scope', ['STATE', 'DISTRICT'])
            .ilike('state', cleanState)
            .order('priority', { ascending: true })
            .limit(100)
        : Promise.resolve({ data: [], error: null }),
    ]);

    if (!natErr && Array.isArray(natRows)) {
      nationalContacts = natRows
        .map((r) => normalizeContactRow(r as Record<string, unknown>))
        .filter((r) => isContactCurrentlyVerified(r, nowMs));
    }

    if (!regResult.error && Array.isArray(regResult.data) && cleanState) {
      const normalizedDistrict = cleanDistrict?.toLowerCase() ?? null;
      regionalContacts = regResult.data
        .map((r) => normalizeContactRow(r as Record<string, unknown>))
        .filter((r) => isContactCurrentlyVerified(r, nowMs))
        .filter((r) => {
          if (r.scope === 'STATE') return true;
          if (r.scope === 'DISTRICT') {
            if (!normalizedDistrict || !r.district) return false;
            return r.district.trim().toLowerCase() === normalizedDistrict;
          }
          return false;
        });
    }
  } catch (err) {
    logger.warn('Emergency contact lookup failed; falling back to verified national directory', {
      reason: err instanceof Error ? err.message : String(err),
    });
  }

  if (nationalContacts.length === 0) {
    nationalContacts = VERIFIED_NATIONAL_EMERGENCY_FALLBACK.map((item) => ({
      ...item,
      alternate_phone: null,
      email: null,
      verified_at: null,
      expires_at: null,
    }));
  }

  nationalContacts.sort((a, b) => a.priority - b.priority);
  regionalContacts.sort((a, b) => {
    if (a.scope !== b.scope) return a.scope === 'DISTRICT' ? -1 : 1;
    return a.priority - b.priority;
  });

  return {
    disclaimer: EMERGENCY_DISCLAIMER,
    location_query: {
      state: cleanState,
      district: cleanDistrict,
    },
    regional_coverage:
      regionalContacts.length > 0 ? 'VERIFIED_REGIONAL_AVAILABLE' : 'NATIONAL_FALLBACK_ONLY',
    national_contacts: nationalContacts,
    regional_contacts: regionalContacts,
    contacts: [...regionalContacts, ...nationalContacts],
    national_helplines: [...NATIONAL_EMERGENCY_CONTACTS],
  };
}

/**
 * Delivers privacy-safe emergency notifications via durable outbox retry and reports exact
 * DB persistence vs retry-queue status without claiming unconfigured external SMS delivery.
 */
export async function triggerCaseEmergencyNotifications(input: {
  caseId: string;
  targetUserIds: Array<string | null | undefined>;
  title: string;
  body: string;
  dedupePrefix: string;
}): Promise<EmergencyNotificationDeliverySummary> {
  const uniqueTargets = [...new Set(input.targetUserIds.filter((id): id is string => Boolean(id)))];

  let persisted = 0;
  let queued = 0;
  let failed = 0;

  for (const userId of uniqueTargets) {
    const result = await deliverNotificationWithOutbox(
      userId,
      {
        case_id: input.caseId,
        title: input.title,
        body: input.body,
        type: 'EMERGENCY_FLAG',
      },
      `${input.dedupePrefix}:${userId}`,
    );

    if (result.delivered) {
      persisted += 1;
    } else if (result.queuedOutbox) {
      queued += 1;
    } else {
      failed += 1;
    }
  }

  return {
    recipients_targeted: uniqueTargets.length,
    persisted_db_count: persisted,
    queued_for_retry_count: queued,
    failed_count: failed,
    external_channel_status: 'IN_APP_ONLY_NO_SMS_PROVIDER_CONFIGURED',
  };
}
