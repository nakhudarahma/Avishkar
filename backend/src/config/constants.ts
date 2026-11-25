import type { AssistanceType, CaseStatus, Role } from '../types/index.js';

export const SYSTEM = {
  NAME: 'nirikshan-api',
  VERSION: '1.1.0',
  API_PREFIX: '/api',
  V1_PREFIX: '/api/v1',
} as const;

// Primary role = highest-privilege active approved role.
export const ROLE_PRIORITY: Role[] = [
  'admin',
  'pcrn_l3',
  'pcrn_l2',
  'pcrn_l1',
  'ngo',
  'hospital',
  'police',
  'citizen',
];

export const RESPONDER_ROLES: Role[] = ['pcrn_l1', 'pcrn_l2', 'ngo', 'hospital', 'police'];

export const CASE_STATUSES: readonly CaseStatus[] = [
  'SUBMITTED',
  'PENDING_ROUTING',
  'ROUTING',
  'ASSIGNED',
  'ACCEPTED',
  'VERIFICATION',
  'NEEDS_SUPPORT',
  'VERIFIED',
  'NOT_VERIFIED',
  'ORG_PENDING',
  'INTERVENTION',
  'FOLLOW_UP',
  'CLOSED',
  'CANCELLED',
] as const;

export const VERIFIED_ORG_VISIBLE_STATUSES: readonly CaseStatus[] = [
  'VERIFIED',
  'ORG_PENDING',
  'INTERVENTION',
  'FOLLOW_UP',
  'CLOSED',
] as const;

export const VERIFICATION_ELIGIBLE_STATUSES: readonly CaseStatus[] = [
  'ACCEPTED',
  'VERIFICATION',
  'NEEDS_SUPPORT',
] as const;

export const ROLE_TO_ASSISTANCE: Partial<Record<Role, Exclude<AssistanceType, 'PCRN'>>> = {
  ngo: 'NGO',
  hospital: 'HOSPITAL',
  police: 'POLICE',
};

export const ASSISTANCE_ROLES: Record<AssistanceType, Role[]> = {
  PCRN: ['pcrn_l1', 'pcrn_l2'],
  NGO: ['ngo'],
  HOSPITAL: ['hospital'],
  POLICE: ['police'],
};

export const REPORT_CATEGORIES = [
  'LOST',
  'UNATTENDED',
  'EXPLOITATION',
  'MEDICAL',
  'LABOUR',
  'UNSAFE',
  'MISSING',
  'OTHER',
] as const;

export const NATIONAL_EMERGENCY_CONTACTS = [
  '112 (Emergency Response Support System — India Unified Emergency)',
  '1098 (Child Helpline — Mission Vatsalya)',
  '100 (Police Helpline — Legacy Compatibility)',
] as const;

export const EMERGENCY_DISCLAIMER =
  'NIRIKSHAN is a community coordination platform and does not replace ERSS-112, Child Helpline 1098, or statutory child-protection authorities.';

export interface VerifiedNationalContact {
  id: string;
  contact_name: string;
  phone_number: string;
  agency_type: string;
  service_category: string;
  scope: 'NATIONAL';
  state: null;
  district: null;
  priority: number;
  is_primary: boolean;
  description: string;
  source_url: string;
  verification_status: 'VERIFIED';
  is_active: true;
}

export const VERIFIED_NATIONAL_EMERGENCY_FALLBACK: readonly VerifiedNationalContact[] = [
  {
    id: 'national-erss-112',
    contact_name: 'Emergency Response Support System (ERSS-112)',
    phone_number: '112',
    agency_type: 'UNIFIED_EMERGENCY',
    service_category: 'UNIFIED_EMERGENCY',
    scope: 'NATIONAL',
    state: null,
    district: null,
    priority: 1,
    is_primary: true,
    description:
      'India primary unified emergency response helpline coordinating police, medical, fire, and rescue services.',
    source_url: 'https://www.mha.gov.in/emergency-response-support-system-erss',
    verification_status: 'VERIFIED',
    is_active: true,
  },
  {
    id: 'national-childline-1098',
    contact_name: 'Child Helpline 1098 (Mission Vatsalya)',
    phone_number: '1098',
    agency_type: 'CHILD_HELPLINE',
    service_category: 'CHILD_HELPLINE',
    scope: 'NATIONAL',
    state: null,
    district: null,
    priority: 2,
    is_primary: true,
    description:
      '24x7 national child protection helpline under Mission Vatsalya, integrated with ERSS-112.',
    source_url: 'https://www.wcd.gov.in/child/child-helpline',
    verification_status: 'VERIFIED',
    is_active: true,
  },
  {
    id: 'national-police-100',
    contact_name: 'Police Helpline (Legacy Compatibility)',
    phone_number: '100',
    agency_type: 'POLICE',
    service_category: 'POLICE',
    scope: 'NATIONAL',
    state: null,
    district: null,
    priority: 10,
    is_primary: false,
    description:
      'Legacy police helpline retained for compatibility. Prefer ERSS-112 as India primary unified emergency number.',
    source_url: 'https://www.india.gov.in/directory/helpline',
    verification_status: 'VERIFIED',
    is_active: true,
  },
] as const;

export const PAGINATION = {
  DEFAULT_PAGE: 1,
  DEFAULT_LIMIT: 20,
  MAX_LIMIT: 100,
} as const;

export const RATE_LIMITS = {
  STANDARD_WINDOW_MS: 60 * 1000,
  STANDARD_MAX: 120,
  AUTH_WINDOW_MS: 15 * 60 * 1000,
  AUTH_MAX: 10,
} as const;
