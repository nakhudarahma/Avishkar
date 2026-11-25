export type OrgAssistanceType = 'NGO' | 'HOSPITAL' | 'POLICE';

export const ORGANIZATION_SERVICE_CODES = [
  'MEDICAL_ASSISTANCE',
  'EMERGENCY_HEALTHCARE',
  'SHELTER_ACCOMMODATION',
  'FOOD_SUPPLIES',
  'LEGAL_ASSISTANCE',
  'COUNSELLING_PSYCHOSOCIAL',
  'CHILD_PROTECTION_REHAB',
  'EDUCATION_DEVELOPMENT',
  'POLICE_PROTECTION',
] as const;

export type OrganizationServiceCode = (typeof ORGANIZATION_SERVICE_CODES)[number];

export interface OrganizationServiceDefinition {
  code: OrganizationServiceCode;
  label: string;
  description: string;
  allowed_types: readonly OrgAssistanceType[];
  requires_approval: true;
}

export const ORGANIZATION_SERVICES_CATALOG: readonly OrganizationServiceDefinition[] = [
  {
    code: 'MEDICAL_ASSISTANCE',
    label: 'Medical assistance',
    description: 'Primary clinical evaluation, first aid, and pediatric medical coordination.',
    allowed_types: ['NGO', 'HOSPITAL'],
    requires_approval: true,
  },
  {
    code: 'EMERGENCY_HEALTHCARE',
    label: 'Emergency healthcare',
    description: 'Urgent hospital stabilization, trauma intake, and emergency pediatric treatment.',
    allowed_types: ['HOSPITAL', 'NGO'],
    requires_approval: true,
  },
  {
    code: 'SHELTER_ACCOMMODATION',
    label: 'Shelter and temporary accommodation',
    description: 'Verified safe-house placement and transitional residential care for minors.',
    allowed_types: ['NGO'],
    requires_approval: true,
  },
  {
    code: 'FOOD_SUPPLIES',
    label: 'Food and essential supplies',
    description: 'Immediate nutrition, clothing, hygiene kits, and essential child-care supplies.',
    allowed_types: ['NGO'],
    requires_approval: true,
  },
  {
    code: 'LEGAL_ASSISTANCE',
    label: 'Legal assistance',
    description: 'CWC liaison, legal advocacy, statutory filings, and victim rights representation.',
    allowed_types: ['NGO'],
    requires_approval: true,
  },
  {
    code: 'COUNSELLING_PSYCHOSOCIAL',
    label: 'Counselling and psychosocial support',
    description: 'Trauma-informed child counselling and family psychosocial assessment.',
    allowed_types: ['NGO'],
    requires_approval: true,
  },
  {
    code: 'CHILD_PROTECTION_REHAB',
    label: 'Child protection and rehabilitation',
    description: 'Rescue follow-through, family tracing, protective care, and rehabilitation planning.',
    allowed_types: ['NGO'],
    requires_approval: true,
  },
  {
    code: 'EDUCATION_DEVELOPMENT',
    label: 'Education and child development',
    description: 'Bridge schooling, school re-enrolment, and child development support.',
    allowed_types: ['NGO'],
    requires_approval: true,
  },
  {
    code: 'POLICE_PROTECTION',
    label: 'Police protection and rescue',
    description: 'Law enforcement protection, statutory intervention, and unsafe-premise extraction.',
    allowed_types: ['POLICE'],
    requires_approval: true,
  },
] as const;

const SERVICE_DEFINITION_BY_CODE = new Map<OrganizationServiceCode, OrganizationServiceDefinition>(
  ORGANIZATION_SERVICES_CATALOG.map((item) => [item.code, item]),
);

const GENERIC_NON_SERVICE_TOKENS = new Set(['NGO', 'PCRN', 'OTHER', 'ALL', 'GENERAL', '']);

const EXACT_ALIAS_TO_CODE = new Map<string, OrganizationServiceCode>([
  ['MEDICAL_ASSISTANCE', 'MEDICAL_ASSISTANCE'],
  ['MEDICAL ASSISTANCE', 'MEDICAL_ASSISTANCE'],
  ['MEDICAL', 'MEDICAL_ASSISTANCE'],
  ['HEALTHCARE', 'MEDICAL_ASSISTANCE'],
  ['MEDICAL_SUPPORT', 'MEDICAL_ASSISTANCE'],
  ['EMERGENCY_HEALTHCARE', 'EMERGENCY_HEALTHCARE'],
  ['EMERGENCY HEALTHCARE', 'EMERGENCY_HEALTHCARE'],
  ['EMERGENCY_MEDICAL', 'EMERGENCY_HEALTHCARE'],
  ['EMERGENCY MEDICAL', 'EMERGENCY_HEALTHCARE'],
  ['HOSPITAL', 'EMERGENCY_HEALTHCARE'],
  ['TRAUMA_CARE', 'EMERGENCY_HEALTHCARE'],
  ['SHELTER_ACCOMMODATION', 'SHELTER_ACCOMMODATION'],
  ['SHELTER ACCOMMODATION', 'SHELTER_ACCOMMODATION'],
  ['SHELTER', 'SHELTER_ACCOMMODATION'],
  ['TEMPORARY_ACCOMMODATION', 'SHELTER_ACCOMMODATION'],
  ['SAFE_HOUSE', 'SHELTER_ACCOMMODATION'],
  ['FOOD_SUPPLIES', 'FOOD_SUPPLIES'],
  ['FOOD SUPPLIES', 'FOOD_SUPPLIES'],
  ['FOOD', 'FOOD_SUPPLIES'],
  ['NUTRITION', 'FOOD_SUPPLIES'],
  ['SUPPLIES', 'FOOD_SUPPLIES'],
  ['RATION', 'FOOD_SUPPLIES'],
  ['LEGAL_ASSISTANCE', 'LEGAL_ASSISTANCE'],
  ['LEGAL ASSISTANCE', 'LEGAL_ASSISTANCE'],
  ['LEGAL', 'LEGAL_ASSISTANCE'],
  ['LEGAL_AID', 'LEGAL_ASSISTANCE'],
  ['LEGAL AID', 'LEGAL_ASSISTANCE'],
  ['CWC', 'LEGAL_ASSISTANCE'],
  ['COUNSELLING_PSYCHOSOCIAL', 'COUNSELLING_PSYCHOSOCIAL'],
  ['COUNSELLING PSYCHOSOCIAL', 'COUNSELLING_PSYCHOSOCIAL'],
  ['COUNSELLING', 'COUNSELLING_PSYCHOSOCIAL'],
  ['COUNSELING', 'COUNSELLING_PSYCHOSOCIAL'],
  ['PSYCHOSOCIAL', 'COUNSELLING_PSYCHOSOCIAL'],
  ['PSYCHOSOCIAL_SUPPORT', 'COUNSELLING_PSYCHOSOCIAL'],
  ['MENTAL_HEALTH', 'COUNSELLING_PSYCHOSOCIAL'],
  ['TRAUMA', 'COUNSELLING_PSYCHOSOCIAL'],
  ['CHILD_PROTECTION_REHAB', 'CHILD_PROTECTION_REHAB'],
  ['CHILD PROTECTION REHAB', 'CHILD_PROTECTION_REHAB'],
  ['CHILD_PROTECTION', 'CHILD_PROTECTION_REHAB'],
  ['CHILD PROTECTION', 'CHILD_PROTECTION_REHAB'],
  ['REHABILITATION', 'CHILD_PROTECTION_REHAB'],
  ['REHAB', 'CHILD_PROTECTION_REHAB'],
  ['RESCUE', 'CHILD_PROTECTION_REHAB'],
  ['LABOUR', 'CHILD_PROTECTION_REHAB'],
  ['EXPLOITATION', 'CHILD_PROTECTION_REHAB'],
  ['EDUCATION_DEVELOPMENT', 'EDUCATION_DEVELOPMENT'],
  ['EDUCATION DEVELOPMENT', 'EDUCATION_DEVELOPMENT'],
  ['EDUCATION', 'EDUCATION_DEVELOPMENT'],
  ['SCHOOLING', 'EDUCATION_DEVELOPMENT'],
  ['CHILD_DEVELOPMENT', 'EDUCATION_DEVELOPMENT'],
  ['POLICE_PROTECTION', 'POLICE_PROTECTION'],
  ['POLICE PROTECTION', 'POLICE_PROTECTION'],
  ['POLICE', 'POLICE_PROTECTION'],
  ['LAW_ENFORCEMENT', 'POLICE_PROTECTION'],
]);

/** Default freshness window for mobile GPS locations on organization responders. */
export const DEFAULT_ORG_LOCATION_MAX_AGE_HOURS = 168;

/**
 * Normalizes a canonical code or alias to an OrganizationServiceCode.
 * Deliberately rejects generic labels (`NGO`, `PCRN`, `OTHER`, `ALL`, `GENERAL`)
 * so an unspecific capability tag never grants access to every specialized service.
 */
export function normalizeOrganizationServiceCode(
  raw: string | null | undefined,
): OrganizationServiceCode | null {
  if (typeof raw !== 'string') return null;
  const cleaned = raw.trim().toUpperCase().replace(/[\s\-&/]+/g, '_').replace(/_+/g, '_').replace(/^_|_$/g, '');
  if (!cleaned || GENERIC_NON_SERVICE_TOKENS.has(cleaned)) {
    return null;
  }

  const direct = EXACT_ALIAS_TO_CODE.get(cleaned) ?? EXACT_ALIAS_TO_CODE.get(cleaned.replace(/_/g, ' '));
  if (direct) return direct;

  if (cleaned.includes('EMERGENCY') && (cleaned.includes('HEALTH') || cleaned.includes('MEDICAL'))) {
    return 'EMERGENCY_HEALTHCARE';
  }
  if (cleaned.includes('MEDICAL') || cleaned.includes('HEALTHCARE')) {
    return 'MEDICAL_ASSISTANCE';
  }
  if (cleaned.includes('SHELTER') || cleaned.includes('ACCOMMODATION') || cleaned.includes('SAFE_HOUSE')) {
    return 'SHELTER_ACCOMMODATION';
  }
  if (cleaned.includes('FOOD') || cleaned.includes('NUTRITION') || cleaned.includes('RATION')) {
    return 'FOOD_SUPPLIES';
  }
  if (cleaned.includes('LEGAL') || cleaned.includes('CWC')) {
    return 'LEGAL_ASSISTANCE';
  }
  if (cleaned.includes('COUNSEL') || cleaned.includes('PSYCHOSOCIAL') || cleaned.includes('MENTAL_HEALTH') || cleaned.includes('TRAUMA')) {
    return 'COUNSELLING_PSYCHOSOCIAL';
  }
  if (cleaned.includes('PROTECTION') || cleaned.includes('REHAB') || cleaned.includes('RESCUE')) {
    return cleaned.includes('POLICE') ? 'POLICE_PROTECTION' : 'CHILD_PROTECTION_REHAB';
  }
  if (cleaned.includes('EDUCATION') || cleaned.includes('SCHOOL') || cleaned.includes('DEVELOPMENT')) {
    return 'EDUCATION_DEVELOPMENT';
  }
  if (cleaned.includes('POLICE')) {
    return 'POLICE_PROTECTION';
  }
  return null;
}

export function isServiceCompatibleWithType(
  code: OrganizationServiceCode,
  assistanceType: OrgAssistanceType,
): boolean {
  const def = SERVICE_DEFINITION_BY_CODE.get(code);
  return Boolean(def && def.allowed_types.includes(assistanceType));
}

export function deriveRequiredServicesForAssistance(params: {
  assistanceType: OrgAssistanceType;
  reportCategories?: string[] | null;
  notes?: string | null;
  explicitServices?: string[] | null;
}): OrganizationServiceCode[] {
  const { assistanceType, reportCategories, notes, explicitServices } = params;

  const explicit = (explicitServices ?? [])
    .map((s) => normalizeOrganizationServiceCode(s))
    .filter((code): code is OrganizationServiceCode =>
      Boolean(code && isServiceCompatibleWithType(code, assistanceType)),
    );
  if (explicit.length > 0) {
    return [...new Set(explicit)];
  }

  if (assistanceType === 'HOSPITAL') {
    return ['EMERGENCY_HEALTHCARE', 'MEDICAL_ASSISTANCE'];
  }
  if (assistanceType === 'POLICE') {
    return ['POLICE_PROTECTION'];
  }

  const out = new Set<OrganizationServiceCode>();
  for (const cat of reportCategories ?? []) {
    const normalizedCat = String(cat).trim().toUpperCase();
    switch (normalizedCat) {
      case 'MEDICAL':
        out.add('MEDICAL_ASSISTANCE');
        break;
      case 'UNSAFE':
      case 'UNATTENDED':
        out.add('SHELTER_ACCOMMODATION');
        out.add('CHILD_PROTECTION_REHAB');
        break;
      case 'LOST':
      case 'MISSING':
        out.add('CHILD_PROTECTION_REHAB');
        out.add('SHELTER_ACCOMMODATION');
        break;
      case 'EXPLOITATION':
        out.add('CHILD_PROTECTION_REHAB');
        out.add('LEGAL_ASSISTANCE');
        out.add('COUNSELLING_PSYCHOSOCIAL');
        break;
      case 'LABOUR':
        out.add('CHILD_PROTECTION_REHAB');
        out.add('EDUCATION_DEVELOPMENT');
        out.add('LEGAL_ASSISTANCE');
        break;
      default:
        break;
    }
  }

  const lowerNotes = (notes ?? '').toLowerCase();
  if (lowerNotes) {
    if (/(shelter|accommodation|safe house|housing|stay)/.test(lowerNotes)) {
      out.add('SHELTER_ACCOMMODATION');
    }
    if (/(food|meal|ration|nutrition|supplies|clothing)/.test(lowerNotes)) {
      out.add('FOOD_SUPPLIES');
    }
    if (/(legal|cwc|fir|court|lawyer|advocate)/.test(lowerNotes)) {
      out.add('LEGAL_ASSISTANCE');
    }
    if (/(counsel|psychosocial|trauma|therapy|mental)/.test(lowerNotes)) {
      out.add('COUNSELLING_PSYCHOSOCIAL');
    }
    if (/(medical|doctor|injury|clinic|health)/.test(lowerNotes)) {
      out.add('MEDICAL_ASSISTANCE');
    }
    if (/(education|school|tuition|learning)/.test(lowerNotes)) {
      out.add('EDUCATION_DEVELOPMENT');
    }
    if (/(rehab|protection|rescue|tracing|guardian)/.test(lowerNotes)) {
      out.add('CHILD_PROTECTION_REHAB');
    }
  }

  if (out.size === 0) {
    out.add('CHILD_PROTECTION_REHAB');
  }
  return [...out];
}

/** Parses stored radius text such as `"25"`, `"25 km"`, or `"12.5km"` into positive km. */
export function parseRadiusKm(raw: string | number | null | undefined): number | null {
  if (typeof raw === 'number') {
    return Number.isFinite(raw) && raw > 0 ? raw : null;
  }
  if (typeof raw !== 'string') return null;
  const match = raw.trim().match(/^([0-9]+(?:\.[0-9]+)?)\s*(?:km)?$/i);
  if (!match) return null;
  const value = Number(match[1]);
  return Number.isFinite(value) && value > 0 ? value : null;
}
