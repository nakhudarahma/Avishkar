import {
  DEFAULT_ORG_LOCATION_MAX_AGE_HOURS,
  deriveRequiredServicesForAssistance,
  isServiceCompatibleWithType,
  normalizeOrganizationServiceCode,
  parseRadiusKm,
  type OrgAssistanceType,
  type OrganizationServiceCode,
} from '../config/organization-services.js';
import { admin } from '../utils/supabase.js';

export interface OrganizationServiceRecord {
  id?: string;
  organization_id: string;
  service_type: OrgAssistanceType;
  service_code: OrganizationServiceCode | string;
  approval_status: 'PENDING' | 'APPROVED' | 'REJECTED' | 'SUSPENDED';
  is_active: boolean;
  is_available?: boolean;
  notes?: string | null;
  approved_at?: string | null;
  created_at?: string;
}

export interface OrganizationAreaRecord {
  id?: string;
  organization_id: string;
  area_name: string;
  latitude?: number | string | null;
  longitude?: number | string | null;
  radius_km?: number | string | null;
  created_at?: string;
}

export interface RoutingCaseContext {
  id: string;
  status: string;
  latest_verification_status: string | null;
  latitude: number | null;
  longitude: number | null;
  location_label?: string | null;
  assistance_type: OrgAssistanceType;
  report_categories?: string[] | null;
  assistance_notes?: string | null;
  explicit_required_services?: string[] | null;
}

export interface CandidateOrganizationInput {
  organization_id: string;
  organization_name: string;
  organization_type: OrgAssistanceType;
  approval_status: string;
  is_active: boolean;
  is_available: boolean;
  operating_hours?: string | null;
  response_availability?: string | null;
  max_response_radius?: string | number | null;
  max_active_cases?: number | null;
  case_capabilities?: unknown;
  org_latitude?: number | null;
  org_longitude?: number | null;
  org_location_updated_at?: string | null;
  responder_id: string;
  responder_role_active: boolean;
  responder_role_approved: boolean;
  responder_profile_active: boolean;
  responder_profile_approved: boolean;
  responder_membership_approved: boolean;
  responder_radius_km: number | null;
  responder_latitude?: number | null;
  responder_longitude?: number | null;
  responder_location_recorded_at?: string | null;
  responder_location_source?: string | null;
  has_active_availability_window: boolean;
  previously_assigned_to_case: boolean;
  active_workload_count: number;
  services: OrganizationServiceRecord[];
  areas_served: OrganizationAreaRecord[];
}

export type AreaMatchType = 'AREA_GEO' | 'AREA_NAME' | 'RADIUS_ONLY';

export interface AreaCoverageEvaluation {
  covered: boolean;
  matchType: AreaMatchType | null;
  matchedAreaName: string | null;
  reason: string;
}

export interface CandidateEvaluationResult {
  organization_id: string;
  organization_name: string;
  responder_id: string;
  eligible: boolean;
  exclusion_reasons: string[];
  required_services: OrganizationServiceCode[];
  effective_services: OrganizationServiceCode[];
  matched_services: OrganizationServiceCode[];
  full_service_match: boolean;
  distance_km: number | null;
  effective_radius_km: number | null;
  area_match_type: AreaMatchType | null;
  matched_area_name: string | null;
  active_workload_count: number;
  capacity_configured: boolean;
  max_active_cases: number | null;
}

const AREA_STOP_WORDS = new Set([
  'zone',
  'area',
  'district',
  'region',
  'division',
  'sector',
  'ward',
  'near',
  'road',
  'street',
  'marg',
  'west',
  'east',
  'north',
  'south',
  'central',
  'phase',
]);

const COMPASS_PAIRS: ReadonlyArray<readonly [string, string]> = [
  ['east', 'west'],
  ['north', 'south'],
];

export function haversineDistanceKm(
  lat1: number,
  lon1: number,
  lat2: number,
  lon2: number,
): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  const clamped = Math.min(1, Math.max(0, a));
  return 6371 * 2 * Math.asin(Math.sqrt(clamped));
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

export function isValidCoordinates(
  lat: number | null | undefined,
  lon: number | null | undefined,
): boolean {
  return (
    isFiniteNumber(lat) &&
    isFiniteNumber(lon) &&
    lat >= -90 &&
    lat <= 90 &&
    lon >= -180 &&
    lon <= 180
  );
}

export function isOrgLocationFresh(
  recordedAt: string | null | undefined,
  source: string | null | undefined,
  maxAgeHours = DEFAULT_ORG_LOCATION_MAX_AGE_HOURS,
  nowMs = Date.now(),
): boolean {
  const normalizedSource = (source ?? 'GPS').trim().toUpperCase();
  if (normalizedSource === 'MANUAL' || normalizedSource === 'OFFICE') {
    return true;
  }
  if (!recordedAt) return false;
  const ts = Date.parse(recordedAt);
  if (!Number.isFinite(ts)) return false;
  return nowMs - ts <= maxAgeHours * 3600 * 1000;
}

/**
 * Evaluates configured operating hours / availability text against IST (Asia/Kolkata).
 * Treats `null`, `'24x7'`, `'24/7'`, `'ALWAYS'`, `'OPEN'` as open so active availability
 * windows and `is_available` control routing.
 */
export function isOperatingHoursOpen(
  operatingHours: string | null | undefined,
  responseAvailability?: string | null | undefined,
  nowDate = new Date(),
): boolean {
  const combined = `${operatingHours ?? ''} ${responseAvailability ?? ''}`.trim().toUpperCase();
  if (!combined) return true;
  if (/(UNAVAILABLE|OFFLINE|CLOSED|PAUSED|INACTIVE)/.test(combined)) {
    return false;
  }

  const target = (operatingHours ?? '').trim().toUpperCase();
  if (!target || target === '24X7' || target === '24/7' || target === 'ALWAYS' || target === 'OPEN') {
    return true;
  }

  const match = target.match(/^([0-2]\d):([0-5]\d)\s*-\s*([0-2]\d):([0-5]\d)$/);
  if (!match) {
    return true;
  }

  const startMins = Number(match[1]) * 60 + Number(match[2]);
  const endMins = Number(match[3]) * 60 + Number(match[4]);
  if (startMins === endMins) return true;

  const istParts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Kolkata',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(nowDate);
  const hour = Number(istParts.find((p) => p.type === 'hour')?.value ?? '0');
  const minute = Number(istParts.find((p) => p.type === 'minute')?.value ?? '0');
  const currentMins = hour * 60 + minute;

  if (startMins < endMins) {
    return currentMins >= startMins && currentMins <= endMins;
  }
  return currentMins >= startMins || currentMins <= endMins;
}

/**
 * Computes effective approved & operationally available service codes for an organization.
 * Explicitly managed `organization_services` rows override legacy `case_capabilities` tags
 * if a specific service was marked inactive, unavailable, pending, or rejected.
 */
export function resolveEffectiveApprovedServices(params: {
  organizationType: OrgAssistanceType;
  assistanceType: OrgAssistanceType;
  caseCapabilities?: unknown;
  serviceRows: OrganizationServiceRecord[];
}): OrganizationServiceCode[] {
  const { organizationType, assistanceType, caseCapabilities, serviceRows } = params;
  const approvedSet = new Set<OrganizationServiceCode>();
  const explicitlyBlocked = new Set<OrganizationServiceCode>();

  for (const row of serviceRows) {
    const code = normalizeOrganizationServiceCode(row.service_code);
    if (!code || row.service_type !== assistanceType || !isServiceCompatibleWithType(code, assistanceType)) {
      continue;
    }
    const isOperational =
      row.approval_status === 'APPROVED' && row.is_active !== false && row.is_available !== false;
    if (isOperational) {
      approvedSet.add(code);
    } else {
      explicitlyBlocked.add(code);
    }
  }

  // Legacy approved organization capabilities (strictly non-generic tokens only)
  if (organizationType === assistanceType && Array.isArray(caseCapabilities)) {
    for (const rawCap of caseCapabilities) {
      if (typeof rawCap !== 'string') continue;
      const code = normalizeOrganizationServiceCode(rawCap);
      if (code && isServiceCompatibleWithType(code, assistanceType) && !explicitlyBlocked.has(code)) {
        approvedSet.add(code);
      }
    }
  }

  return [...approvedSet];
}

function normalizeAreaText(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function meaningfulAreaTokens(normalized: string): string[] {
  return normalized
    .split(/\s+/)
    .filter((tok) => tok.length >= 3 && !AREA_STOP_WORDS.has(tok));
}

function hasOpposingCompassQualifier(areaNorm: string, labelNorm: string): boolean {
  const areaWords = new Set(areaNorm.split(/\s+/).filter(Boolean));
  const labelWords = new Set(labelNorm.split(/\s+/).filter(Boolean));
  for (const [a, b] of COMPASS_PAIRS) {
    if (areaWords.has(a) && labelWords.has(b) && !labelWords.has(a)) return true;
    if (areaWords.has(b) && labelWords.has(a) && !labelWords.has(b)) return true;
  }
  return false;
}

export function areaNameMatchesCaseLabel(areaName: string, caseLabel: string | null | undefined): boolean {
  if (!caseLabel) return false;
  const normArea = normalizeAreaText(areaName);
  const normLabel = normalizeAreaText(caseLabel);
  if (normArea.length < 3 || normLabel.length < 3) return false;
  if (hasOpposingCompassQualifier(normArea, normLabel)) return false;

  if (` ${normLabel} `.includes(` ${normArea} `)) return true;

  const labelMeaningful = meaningfulAreaTokens(normLabel);
  if (labelMeaningful.length > 0 && ` ${normArea} `.includes(` ${normLabel} `)) {
    return true;
  }

  const areaMeaningful = meaningfulAreaTokens(normArea);
  if (areaMeaningful.length === 0 || labelMeaningful.length === 0) return false;
  const labelSet = new Set(labelMeaningful);
  return areaMeaningful.some((tok) => labelSet.has(tok));
}

export function evaluateAreaCoverage(params: {
  areasServed: OrganizationAreaRecord[];
  caseLat: number;
  caseLon: number;
  caseLabel?: string | null;
  distanceKm: number;
  effectiveRadiusKm: number | null;
}): AreaCoverageEvaluation {
  const { areasServed, caseLat, caseLon, caseLabel, distanceKm, effectiveRadiusKm } = params;

  if (effectiveRadiusKm !== null && distanceKm > effectiveRadiusKm) {
    return {
      covered: false,
      matchType: null,
      matchedAreaName: null,
      reason: `Distance ${distanceKm.toFixed(2)} km exceeds effective response radius ${effectiveRadiusKm} km`,
    };
  }

  if (areasServed.length === 0) {
    return {
      covered: true,
      matchType: 'RADIUS_ONLY',
      matchedAreaName: null,
      reason:
        effectiveRadiusKm !== null
          ? `Within response radius (${distanceKm.toFixed(2)} <= ${effectiveRadiusKm} km)`
          : 'No geographic area restriction configured',
    };
  }

  for (const area of areasServed) {
    const aLat = area.latitude != null ? Number(area.latitude) : null;
    const aLon = area.longitude != null ? Number(area.longitude) : null;
    const aRad = area.radius_km != null ? Number(area.radius_km) : null;
    if (aLat !== null && aLon !== null && isValidCoordinates(aLat, aLon) && aRad !== null && Number.isFinite(aRad) && aRad > 0) {
      const areaDistance = haversineDistanceKm(caseLat, caseLon, aLat, aLon);
      if (areaDistance <= aRad) {
        return {
          covered: true,
          matchType: 'AREA_GEO',
          matchedAreaName: area.area_name,
          reason: `Inside geographic service zone "${area.area_name}" (${areaDistance.toFixed(2)} <= ${aRad} km)`,
        };
      }
    }
  }

  for (const area of areasServed) {
    if (area.latitude == null && areaNameMatchesCaseLabel(area.area_name, caseLabel)) {
      return {
        covered: true,
        matchType: 'AREA_NAME',
        matchedAreaName: area.area_name,
        reason: `Matches configured service area "${area.area_name}"`,
      };
    }
  }

  return {
    covered: false,
    matchType: null,
    matchedAreaName: null,
    reason: 'Case location does not match any configured ngo_areas_served coverage zone',
  };
}

export function evaluateCandidateOrganization(
  caseCtx: RoutingCaseContext,
  candidate: CandidateOrganizationInput,
  nowDate = new Date(),
): CandidateEvaluationResult {
  const exclusionReasons: string[] = [];
  const requiredServices = deriveRequiredServicesForAssistance({
    assistanceType: caseCtx.assistance_type,
    reportCategories: caseCtx.report_categories,
    notes: caseCtx.assistance_notes,
    explicitServices: caseCtx.explicit_required_services,
  });

  if (caseCtx.latest_verification_status !== 'VERIFIED') {
    exclusionReasons.push('Case does not have a current VERIFIED PCRN human verification');
  }

  if (candidate.approval_status !== 'APPROVED') {
    exclusionReasons.push(`Organization approval_status is ${candidate.approval_status} (APPROVED required)`);
  }
  if (!candidate.is_active) {
    exclusionReasons.push('Organization is marked inactive');
  }
  if (!candidate.responder_membership_approved) {
    exclusionReasons.push('Responder does not hold an approved organization membership');
  }
  if (!candidate.responder_profile_approved || !candidate.responder_profile_active) {
    exclusionReasons.push('Responder profile is not approved and active');
  }
  if (!candidate.responder_role_approved || !candidate.responder_role_active) {
    exclusionReasons.push('Responder role is not approved and active');
  }

  const hasApprovedTypedService = candidate.services.some(
    (s) =>
      s.service_type === caseCtx.assistance_type &&
      s.approval_status === 'APPROVED' &&
      s.is_active !== false &&
      s.is_available !== false,
  );
  if (candidate.organization_type !== caseCtx.assistance_type && !hasApprovedTypedService) {
    exclusionReasons.push(
      `Organization type (${candidate.organization_type}) does not support ${caseCtx.assistance_type} without an approved ${caseCtx.assistance_type} service`,
    );
  }

  if (candidate.previously_assigned_to_case) {
    exclusionReasons.push('Organization already declined or was previously assigned this case referral');
  }

  const effectiveServices = resolveEffectiveApprovedServices({
    organizationType: candidate.organization_type,
    assistanceType: caseCtx.assistance_type,
    caseCapabilities: candidate.case_capabilities,
    serviceRows: candidate.services,
  });
  const requiredSet = new Set(requiredServices);
  const matchedServices = effectiveServices.filter((s) => requiredSet.has(s));
  if (matchedServices.length === 0) {
    exclusionReasons.push(
      `No matching approved service capability for required services: ${requiredServices.join(', ')}`,
    );
  }

  let coordsLat: number | null = null;
  let coordsLon: number | null = null;
  const nowMs = nowDate.getTime();
  if (
    isValidCoordinates(candidate.responder_latitude, candidate.responder_longitude) &&
    isOrgLocationFresh(
      candidate.responder_location_recorded_at,
      candidate.responder_location_source,
      DEFAULT_ORG_LOCATION_MAX_AGE_HOURS,
      nowMs,
    )
  ) {
    coordsLat = candidate.responder_latitude ?? null;
    coordsLon = candidate.responder_longitude ?? null;
  } else if (isValidCoordinates(candidate.org_latitude, candidate.org_longitude)) {
    coordsLat = candidate.org_latitude ?? null;
    coordsLon = candidate.org_longitude ?? null;
  } else {
    exclusionReasons.push('Organization responder location is missing, invalid, or stale');
  }

  const parsedOrgRadius = parseRadiusKm(candidate.max_response_radius);
  const effectiveRadiusKm =
    candidate.responder_radius_km !== null && parsedOrgRadius !== null
      ? Math.min(candidate.responder_radius_km, parsedOrgRadius)
      : candidate.responder_radius_km ?? parsedOrgRadius;

  let distanceKm: number | null = null;
  let areaMatchType: AreaMatchType | null = null;
  let matchedAreaName: string | null = null;

  if (
    caseCtx.latitude !== null &&
    caseCtx.longitude !== null &&
    coordsLat !== null &&
    coordsLon !== null &&
    isValidCoordinates(caseCtx.latitude, caseCtx.longitude) &&
    isValidCoordinates(coordsLat, coordsLon)
  ) {
    distanceKm = haversineDistanceKm(caseCtx.latitude, caseCtx.longitude, coordsLat, coordsLon);
    const coverage = evaluateAreaCoverage({
      areasServed: candidate.areas_served,
      caseLat: caseCtx.latitude,
      caseLon: caseCtx.longitude,
      caseLabel: caseCtx.location_label,
      distanceKm,
      effectiveRadiusKm,
    });
    areaMatchType = coverage.matchType;
    matchedAreaName = coverage.matchedAreaName;
    if (!coverage.covered) {
      exclusionReasons.push(coverage.reason);
    }
  } else if (!isValidCoordinates(caseCtx.latitude, caseCtx.longitude)) {
    exclusionReasons.push('Case coordinates are missing or invalid');
  }

  if (!candidate.is_available) {
    exclusionReasons.push('Organization is currently marked unavailable for referrals');
  }
  if (!isOperatingHoursOpen(candidate.operating_hours, candidate.response_availability, nowDate)) {
    exclusionReasons.push('Organization is currently outside configured operating hours');
  }
  if (!candidate.has_active_availability_window) {
    exclusionReasons.push('No active responder availability window covering current time');
  }

  const maxActiveCases =
    typeof candidate.max_active_cases === 'number' && candidate.max_active_cases > 0
      ? candidate.max_active_cases
      : null;
  if (maxActiveCases !== null && candidate.active_workload_count >= maxActiveCases) {
    exclusionReasons.push(
      `Organization at configured active case capacity (${candidate.active_workload_count}/${maxActiveCases})`,
    );
  }

  return {
    organization_id: candidate.organization_id,
    organization_name: candidate.organization_name,
    responder_id: candidate.responder_id,
    eligible: exclusionReasons.length === 0,
    exclusion_reasons: exclusionReasons,
    required_services: requiredServices,
    effective_services: effectiveServices,
    matched_services: matchedServices,
    full_service_match: requiredServices.every((req) => matchedServices.includes(req)),
    distance_km: distanceKm !== null ? Number(distanceKm.toFixed(2)) : null,
    effective_radius_km: effectiveRadiusKm,
    area_match_type: areaMatchType,
    matched_area_name: matchedAreaName,
    active_workload_count: candidate.active_workload_count,
    capacity_configured: maxActiveCases !== null,
    max_active_cases: maxActiveCases,
  };
}

const AREA_PRIORITY: Record<AreaMatchType, number> = {
  AREA_GEO: 0,
  AREA_NAME: 1,
  RADIUS_ONLY: 2,
};

export function rankEligibleCandidates(
  evaluations: CandidateEvaluationResult[],
): CandidateEvaluationResult[] {
  return evaluations
    .filter((item) => item.eligible)
    .slice()
    .sort((a, b) => {
      if (a.full_service_match !== b.full_service_match) {
        return a.full_service_match ? -1 : 1;
      }
      if (a.matched_services.length !== b.matched_services.length) {
        return b.matched_services.length - a.matched_services.length;
      }
      const aArea = a.area_match_type ? AREA_PRIORITY[a.area_match_type] : 9;
      const bArea = b.area_match_type ? AREA_PRIORITY[b.area_match_type] : 9;
      if (aArea !== bArea) return aArea - bArea;
      if (a.active_workload_count !== b.active_workload_count) {
        return a.active_workload_count - b.active_workload_count;
      }
      const aDist = a.distance_km ?? Number.POSITIVE_INFINITY;
      const bDist = b.distance_km ?? Number.POSITIVE_INFINITY;
      if (aDist !== bDist) return aDist - bDist;
      const orgCmp = a.organization_id.localeCompare(b.organization_id);
      if (orgCmp !== 0) return orgCmp;
      return a.responder_id.localeCompare(b.responder_id);
    });
}

export async function getOrganizationWorkloadCount(orgId: string): Promise<number> {
  const { data: activeAssignments } = await admin
    .from('case_assignments')
    .select('id,case_id,responder_id,organization_id,cases(status)')
    .eq('status', 'ACCEPTED')
    .in('assistance_type', ['NGO', 'HOSPITAL', 'POLICE']);

  if (!activeAssignments || activeAssignments.length === 0) return 0;

  const { data: orgResponders } = await admin
    .from('responder_profiles')
    .select('user_id')
    .eq('organization_id', orgId);
  const memberIds = new Set((orgResponders ?? []).map((r) => r.user_id));

  let count = 0;
  for (const row of activeAssignments) {
    const belongsToOrg =
      row.organization_id === orgId || (row.organization_id == null && memberIds.has(row.responder_id));
    if (!belongsToOrg) continue;
    const caseObj = Array.isArray(row.cases) ? row.cases[0] : row.cases;
    const caseStatus = caseObj?.status as string | undefined;
    if (!caseStatus || !['CLOSED', 'CANCELLED', 'NOT_VERIFIED'].includes(caseStatus)) {
      count += 1;
    }
  }
  return count;
}

export async function getOrganizationRoutingProfile(orgId: string, actorUserId: string) {
  const [
    { data: org, error: orgErr },
    { data: services, error: svcErr },
    { data: areas, error: areaErr },
    { data: responderProfile },
    { data: responderLocation },
    { data: availabilities },
  ] = await Promise.all([
    admin
      .from('organizations')
      .select(
        'id,name,organization_type,approval_status,approved_at,created_at,is_active,is_available,operating_hours,response_availability,max_response_radius,max_active_cases,latitude,longitude,location_updated_at,state_district,address,pin_code,official_email,official_contact,case_capabilities',
      )
      .eq('id', orgId)
      .maybeSingle(),
    admin
      .from('organization_services')
      .select('id,organization_id,service_type,service_code,approval_status,is_active,is_available,notes,approved_at,created_at')
      .eq('organization_id', orgId)
      .order('created_at', { ascending: true }),
    admin
      .from('ngo_areas_served')
      .select('id,organization_id,area_name,latitude,longitude,radius_km,created_at')
      .eq('organization_id', orgId)
      .order('area_name', { ascending: true }),
    admin
      .from('responder_profiles')
      .select('user_id,organization_id,response_radius_km,active,approved')
      .eq('user_id', actorUserId)
      .maybeSingle(),
    admin
      .from('responder_locations')
      .select('latitude,longitude,recorded_at,location_source,accuracy_m')
      .eq('responder_id', actorUserId)
      .maybeSingle(),
    admin
      .from('availability')
      .select('id,starts_at,ends_at,available')
      .eq('responder_id', actorUserId)
      .order('ends_at', { ascending: false })
      .limit(10),
  ]);

  if (orgErr) throw orgErr;
  if (svcErr) throw svcErr;
  if (areaErr) throw areaErr;
  if (!org) return null;

  const activeWorkload = await getOrganizationWorkloadCount(orgId);
  const orgType = org.organization_type as OrgAssistanceType;
  const effectiveServices = resolveEffectiveApprovedServices({
    organizationType: orgType,
    assistanceType: orgType,
    caseCapabilities: org.case_capabilities,
    serviceRows: (services ?? []) as OrganizationServiceRecord[],
  });

  const now = new Date();
  const activeWindow = (availabilities ?? []).find((av) => {
    const start = Date.parse(av.starts_at);
    const end = Date.parse(av.ends_at);
    return av.available && Number.isFinite(start) && Number.isFinite(end) && now.getTime() >= start && now.getTime() <= end;
  });

  const hasValidResponderLoc = Boolean(
    responderLocation &&
      isValidCoordinates(Number(responderLocation.latitude), Number(responderLocation.longitude)) &&
      isOrgLocationFresh(
        responderLocation.recorded_at,
        responderLocation.location_source,
        DEFAULT_ORG_LOCATION_MAX_AGE_HOURS,
        now.getTime(),
      ),
  );
  const hasValidOrgLoc = isValidCoordinates(
    org.latitude != null ? Number(org.latitude) : null,
    org.longitude != null ? Number(org.longitude) : null,
  );
  const hasValidLocation = hasValidResponderLoc || hasValidOrgLoc;

  const hoursOpen = isOperatingHoursOpen(org.operating_hours, org.response_availability, now);
  const maxActiveCases = org.max_active_cases != null ? Number(org.max_active_cases) : null;
  const capacityOk = maxActiveCases === null || activeWorkload < maxActiveCases;
  const responderReady = Boolean(responderProfile?.approved && responderProfile?.active);

  const checks = [
    {
      code: 'ORG_APPROVED',
      passed: org.approval_status === 'APPROVED',
      detail:
        org.approval_status === 'APPROVED'
          ? 'Organization onboarding approved'
          : `Organization status is ${org.approval_status}`,
    },
    {
      code: 'ORG_ACTIVE',
      passed: org.is_active !== false,
      detail: org.is_active !== false ? 'Organization account is active' : 'Organization is deactivated',
    },
    {
      code: 'APPROVED_SERVICES',
      passed: effectiveServices.length > 0,
      detail:
        effectiveServices.length > 0
          ? `${effectiveServices.length} approved service capability(s) active for routing`
          : 'No approved specialized services configured yet; routing excludes generic NGOs without matched capabilities',
    },
    {
      code: 'LOCATION_CONFIGURED',
      passed: hasValidLocation,
      detail: hasValidLocation
        ? 'Valid fresh location coordinates present'
        : 'Set responder or organization coordinates for distance and coverage checks',
    },
    {
      code: 'OPERATIONAL_AVAILABILITY',
      passed: org.is_available !== false && hoursOpen && Boolean(activeWindow) && responderReady,
      detail:
        org.is_available !== false && hoursOpen && Boolean(activeWindow) && responderReady
          ? 'Accepting referrals with active duty window'
          : [
              org.is_available === false ? 'Organization referrals paused' : null,
              !hoursOpen ? 'Outside configured operating hours' : null,
              !activeWindow ? 'No active duty availability window' : null,
              !responderReady ? 'Responder profile inactive/unapproved' : null,
            ]
              .filter(Boolean)
              .join('; '),
    },
    {
      code: 'CAPACITY',
      passed: capacityOk,
      detail:
        maxActiveCases === null
          ? `Capacity cap not configured (${activeWorkload} active case(s))`
          : `${activeWorkload} of ${maxActiveCases} active case slots used`,
    },
  ];

  return {
    organization: org,
    services: services ?? [],
    effective_approved_services: effectiveServices,
    areas_served: areas ?? [],
    availability: {
      is_available: org.is_available !== false,
      operating_hours: org.operating_hours ?? null,
      response_availability: org.response_availability ?? null,
      max_response_radius_km: parseRadiusKm(org.max_response_radius),
      responder_radius_km:
        responderProfile?.response_radius_km != null ? Number(responderProfile.response_radius_km) : null,
      active_duty_window: activeWindow ?? null,
      active_workload_count: activeWorkload,
      max_active_cases: maxActiveCases,
      capacity_configured: maxActiveCases !== null,
      location_valid: hasValidLocation,
      location_source: hasValidResponderLoc ? responderLocation?.location_source ?? 'GPS' : hasValidOrgLoc ? 'ORG_BASE' : null,
      location_recorded_at: hasValidResponderLoc
        ? responderLocation?.recorded_at ?? null
        : org.location_updated_at ?? null,
    },
    routing_eligibility: {
      eligible: checks.every((c) => c.passed),
      checks,
    },
  };
}

export async function evaluateOrganizationsForCase(caseId: string) {
  const [{ data: caseRow, error: caseErr }, { data: verRow, error: verErr }, { data: assistRows, error: assistErr }] =
    await Promise.all([
      admin
        .from('cases')
        .select('id,case_code,status,latitude,longitude,location_label,report_categories,deleted_at')
        .eq('id', caseId)
        .maybeSingle(),
      admin
        .from('case_verifications')
        .select('status')
        .eq('case_id', caseId)
        .order('created_at', { ascending: false })
        .order('id', { ascending: false })
        .limit(1)
        .maybeSingle(),
      admin
        .from('case_assistance')
        .select('assistance_type,status,notes,required_services')
        .eq('case_id', caseId)
        .in('assistance_type', ['NGO', 'HOSPITAL', 'POLICE']),
    ]);

  if (caseErr || verErr || assistErr) throw caseErr ?? verErr ?? assistErr;
  if (!caseRow || caseRow.deleted_at) return null;

  const [
    { data: orgs },
    { data: services },
    { data: areas },
    { data: members },
    { data: profiles },
    { data: locations },
    { data: roles },
    { data: avRows },
    { data: priorAssignments },
    { data: acceptedAll },
  ] = await Promise.all([
    admin
      .from('organizations')
      .select(
        'id,name,organization_type,approval_status,is_active,is_available,operating_hours,response_availability,max_response_radius,max_active_cases,case_capabilities,latitude,longitude,location_updated_at',
      ),
    admin
      .from('organization_services')
      .select('id,organization_id,service_type,service_code,approval_status,is_active,is_available'),
    admin
      .from('ngo_areas_served')
      .select('id,organization_id,area_name,latitude,longitude,radius_km'),
    admin.from('organization_members').select('organization_id,user_id,approved'),
    admin
      .from('responder_profiles')
      .select('user_id,organization_id,response_radius_km,active,approved'),
    admin
      .from('responder_locations')
      .select('responder_id,latitude,longitude,recorded_at,location_source'),
    admin
      .from('user_roles')
      .select('user_id,role,is_active,approval_status')
      .in('role', ['ngo', 'hospital', 'police']),
    admin
      .from('availability')
      .select('responder_id,starts_at,ends_at,available')
      .eq('available', true),
    admin
      .from('case_assignments')
      .select('responder_id,organization_id,assistance_type,status')
      .eq('case_id', caseId),
    admin
      .from('case_assignments')
      .select('case_id,responder_id,organization_id,cases(status)')
      .eq('status', 'ACCEPTED')
      .in('assistance_type', ['NGO', 'HOSPITAL', 'POLICE']),
  ]);

  const now = new Date();
  const orgMap = new Map((orgs ?? []).map((o) => [o.id, o]));
  const profileMap = new Map((profiles ?? []).map((p) => [p.user_id, p]));
  const locMap = new Map((locations ?? []).map((l) => [l.responder_id, l]));

  const activeAvUsers = new Set<string>();
  for (const av of avRows ?? []) {
    const start = Date.parse(av.starts_at);
    const end = Date.parse(av.ends_at);
    if (Number.isFinite(start) && Number.isFinite(end) && now.getTime() >= start && now.getTime() <= end) {
      activeAvUsers.add(av.responder_id);
    }
  }

  const workloadByOrg = new Map<string, number>();
  for (const row of acceptedAll ?? []) {
    const cStatus = (Array.isArray(row.cases) ? row.cases[0] : row.cases)?.status as string | undefined;
    if (cStatus && ['CLOSED', 'CANCELLED', 'NOT_VERIFIED'].includes(cStatus)) continue;
    const oid = row.organization_id ?? profileMap.get(row.responder_id)?.organization_id;
    if (oid) workloadByOrg.set(oid, (workloadByOrg.get(oid) ?? 0) + 1);
  }

  const resultsByType: Record<
    string,
    {
      assistance_status: string;
      required_services: OrganizationServiceCode[];
      eligible_ranked: CandidateEvaluationResult[];
      excluded: CandidateEvaluationResult[];
    }
  > = {};

  for (const assist of assistRows ?? []) {
    const aType = assist.assistance_type as OrgAssistanceType;
    const required = deriveRequiredServicesForAssistance({
      assistanceType: aType,
      reportCategories: (caseRow.report_categories as string[]) ?? [],
      notes: assist.notes,
      explicitServices: (assist.required_services as string[]) ?? [],
    });

    const priorOrgs = new Set<string>();
    const priorResponders = new Set<string>();
    for (const p of priorAssignments ?? []) {
      if (p.assistance_type !== aType) continue;
      priorResponders.add(p.responder_id);
      const oid = p.organization_id ?? profileMap.get(p.responder_id)?.organization_id;
      if (oid) priorOrgs.add(oid);
    }

    const evaluations: CandidateEvaluationResult[] = [];
    for (const mem of members ?? []) {
      const org = orgMap.get(mem.organization_id);
      const prof = profileMap.get(mem.user_id);
      if (!org || !prof || prof.organization_id !== org.id) continue;
      const roleRow = (roles ?? []).find(
        (r) => r.user_id === mem.user_id && String(r.role).toUpperCase() === aType,
      );
      if (!roleRow) continue;

      const loc = locMap.get(mem.user_id);
      evaluations.push(
        evaluateCandidateOrganization(
          {
            id: caseRow.id,
            status: caseRow.status,
            latest_verification_status: verRow?.status ?? null,
            latitude: caseRow.latitude != null ? Number(caseRow.latitude) : null,
            longitude: caseRow.longitude != null ? Number(caseRow.longitude) : null,
            location_label: caseRow.location_label,
            assistance_type: aType,
            report_categories: (caseRow.report_categories as string[]) ?? [],
            assistance_notes: assist.notes,
            explicit_required_services: (assist.required_services as string[]) ?? [],
          },
          {
            organization_id: org.id,
            organization_name: org.name,
            organization_type: org.organization_type as OrgAssistanceType,
            approval_status: org.approval_status,
            is_active: org.is_active !== false,
            is_available: org.is_available !== false,
            operating_hours: org.operating_hours,
            response_availability: org.response_availability,
            max_response_radius: org.max_response_radius,
            max_active_cases: org.max_active_cases != null ? Number(org.max_active_cases) : null,
            case_capabilities: org.case_capabilities,
            org_latitude: org.latitude != null ? Number(org.latitude) : null,
            org_longitude: org.longitude != null ? Number(org.longitude) : null,
            org_location_updated_at: org.location_updated_at,
            responder_id: mem.user_id,
            responder_role_active: Boolean(roleRow.is_active),
            responder_role_approved: roleRow.approval_status === 'APPROVED',
            responder_profile_active: Boolean(prof.active),
            responder_profile_approved: Boolean(prof.approved),
            responder_membership_approved: Boolean(mem.approved),
            responder_radius_km: prof.response_radius_km != null ? Number(prof.response_radius_km) : null,
            responder_latitude: loc?.latitude != null ? Number(loc.latitude) : null,
            responder_longitude: loc?.longitude != null ? Number(loc.longitude) : null,
            responder_location_recorded_at: loc?.recorded_at ?? null,
            responder_location_source: loc?.location_source ?? null,
            has_active_availability_window: activeAvUsers.has(mem.user_id),
            previously_assigned_to_case:
              priorOrgs.has(org.id) || priorResponders.has(mem.user_id),
            active_workload_count: workloadByOrg.get(org.id) ?? 0,
            services: ((services ?? []) as OrganizationServiceRecord[]).filter(
              (s) => s.organization_id === org.id,
            ),
            areas_served: ((areas ?? []) as OrganizationAreaRecord[]).filter(
              (a) => a.organization_id === org.id,
            ),
          },
          now,
        ),
      );
    }

    const eligibleRanked = rankEligibleCandidates(evaluations);
    const excluded = evaluations.filter((e) => !e.eligible);
    resultsByType[aType] = {
      assistance_status: assist.status,
      required_services: required,
      eligible_ranked: eligibleRanked,
      excluded,
    };
  }

  return {
    case_id: caseRow.id,
    case_code: caseRow.case_code,
    case_status: caseRow.status,
    verification_status: verRow?.status ?? null,
    human_verification_passed: verRow?.status === 'VERIFIED',
    assistance_evaluations: resultsByType,
  };
}
