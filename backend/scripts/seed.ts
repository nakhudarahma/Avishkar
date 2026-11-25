/**
 * Demo data seed for NIRIKSHAN.
 * Creates one confirmed user per role, approves responder roles, and seeds availability & locations
 * so that the dynamic routing algorithm can find eligible responders during E2E tests.
 */
import { admin } from '../src/utils/supabase.js';

if (process.env.NODE_ENV === 'production') {
  console.error('Do not run seed script against production');
  process.exit(1);
}

type Role = 'citizen' | 'pcrn_l1' | 'pcrn_l2' | 'pcrn_l3' | 'ngo' | 'hospital' | 'police' | 'admin';

type CaseStatus = 'SUBMITTED' | 'PENDING_ROUTING' | 'ROUTING' | 'ASSIGNED' | 'ACCEPTED' | 'VERIFICATION' | 'NEEDS_SUPPORT' | 'VERIFIED' | 'NOT_VERIFIED' | 'ORG_PENDING' | 'INTERVENTION' | 'FOLLOW_UP' | 'CLOSED';
type AssistanceType = 'PCRN' | 'NGO' | 'HOSPITAL' | 'POLICE';

interface DemoUser {
  email: string;
  password: string;
  role: Role;
  full_name: string;
  mobile: string;
  city: string;
  state: string;
  location?: { latitude: number; longitude: number };
  radius_km?: 1 | 3 | 5 | 10;
}

function generatePassword(): string {
  const value = process.env.SEED_DEMO_PASSWORD?.trim();
  if (!value || value.length < 12) {
    console.error('ERROR: Set SEED_DEMO_PASSWORD (>= 12 chars) before running seed script.');
    process.exit(1);
  }
  return value;
}

const nearMumbai = { latitude: 19.076, longitude: 72.8777 };
const nearMumbaiClose = { latitude: 19.078, longitude: 72.879 };
const nearMumbaiMid = { latitude: 19.09, longitude: 72.9 };

const password = generatePassword();

const users: DemoUser[] = [
  { email: 'admin@nirikshan.demo', password, role: 'admin', full_name: 'Nirikshan Admin', mobile: '+911111100000', city: 'Mumbai', state: 'Maharashtra' },
  { email: 'citizen@nirikshan.demo', password, role: 'citizen', full_name: 'Priya Citizen', mobile: '+911111100011', city: 'Mumbai', state: 'Maharashtra' },
  { email: 'citizen2@nirikshan.demo', password, role: 'citizen', full_name: 'Aman Reporter', mobile: '+911111100012', city: 'Mumbai', state: 'Maharashtra' },
  { email: 'citizen3@nirikshan.demo', password, role: 'citizen', full_name: 'Sneha Resident', mobile: '+911111100013', city: 'Mumbai', state: 'Maharashtra' },
  { email: 'pcrn1@nirikshan.demo', password, role: 'pcrn_l1', full_name: 'Ravi PCRN-L1', mobile: '+911111100021', city: 'Mumbai', state: 'Maharashtra', location: nearMumbaiClose, radius_km: 10 },
  { email: 'pcrn1b@nirikshan.demo', password, role: 'pcrn_l1', full_name: 'Anita PCRN-L1', mobile: '+911111100022', city: 'Mumbai', state: 'Maharashtra', location: nearMumbaiMid, radius_km: 10 },
  { email: 'pcrn2@nirikshan.demo', password, role: 'pcrn_l2', full_name: 'Vikram PCRN-L2', mobile: '+911111100031', city: 'Mumbai', state: 'Maharashtra', location: nearMumbaiMid, radius_km: 10 },
  { email: 'pcrn_l3@nirikshan.demo', password, role: 'pcrn_l3', full_name: 'Dr. Aparna Iyer', mobile: '+911111100071', city: 'Mumbai', state: 'Maharashtra', location: nearMumbai, radius_km: 10 },
  { email: 'pcrn3@nirikshan.demo', password, role: 'pcrn_l1', full_name: 'Kiran L1 Andheri', mobile: '+911111100027', city: 'Mumbai', state: 'Maharashtra', location: { latitude: 19.113, longitude: 72.847 }, radius_km: 10 },
  { email: 'pcrn4@nirikshan.demo', password, role: 'pcrn_l1', full_name: 'Sameer L1 Dadar', mobile: '+911111100028', city: 'Mumbai', state: 'Maharashtra', location: { latitude: 19.02, longitude: 72.84 }, radius_km: 10 },
  { email: 'pcrn5@nirikshan.demo', password, role: 'pcrn_l1', full_name: 'Neha L1 Chembur', mobile: '+911111100029', city: 'Mumbai', state: 'Maharashtra', location: { latitude: 19.05, longitude: 72.9 }, radius_km: 10 },
  { email: 'pcrn6@nirikshan.demo', password, role: 'pcrn_l1', full_name: 'Arjun L1 Thane', mobile: '+911111100030', city: 'Thane', state: 'Maharashtra', location: { latitude: 19.2, longitude: 72.98 }, radius_km: 10 },
  { email: 'ngo2@nirikshan.demo', password, role: 'ngo', full_name: 'Seva Foundation Officer', mobile: '+911111100043', city: 'Mumbai', state: 'Maharashtra', location: { latitude: 19.05, longitude: 72.83 }, radius_km: 10 },
  { email: 'hospital2@nirikshan.demo', password, role: 'hospital', full_name: 'Lokmanya Hospital Coordinator', mobile: '+911111100053', city: 'Mumbai', state: 'Maharashtra', location: { latitude: 19.04, longitude: 72.87 }, radius_km: 10 },
  { email: 'police2@nirikshan.demo', password, role: 'police', full_name: 'Thane Police Liaison', mobile: '+911111100063', city: 'Thane', state: 'Maharashtra', location: { latitude: 19.2, longitude: 72.98 }, radius_km: 10 },
  { email: 'pcrn2b@nirikshan.demo', password, role: 'pcrn_l2', full_name: 'Meera PCRN-L2', mobile: '+911111100032', city: 'Mumbai', state: 'Maharashtra', location: nearMumbai, radius_km: 10 },
  { email: 'ngo@nirikshan.demo', password, role: 'ngo', full_name: 'Nirikshan NGO Officer', mobile: '+911111100041', city: 'Mumbai', state: 'Maharashtra', location: nearMumbai, radius_km: 10 },
  { email: 'hospital@nirikshan.demo', password, role: 'hospital', full_name: 'Nirikshan Hospital Coordinator', mobile: '+911111100051', city: 'Mumbai', state: 'Maharashtra', location: nearMumbai, radius_km: 10 },
  { email: 'police@nirikshan.demo', password, role: 'police', full_name: 'Nirikshan Police Liaison', mobile: '+911111100061', city: 'Mumbai', state: 'Maharashtra', location: nearMumbai, radius_km: 10 },
];

async function upsertOrganizations() {
  const { data, error } = await admin.from('organizations').upsert([
    { name: 'Nirikshan Demo Child Support', organization_type: 'NGO', approval_status: 'APPROVED' },
    { name: 'Nirikshan Demo Medical Unit', organization_type: 'HOSPITAL', approval_status: 'APPROVED' },
    { name: 'Nirikshan Demo Police Precinct', organization_type: 'POLICE', approval_status: 'APPROVED' },
  ], { onConflict: 'name' }).select('id,name,organization_type');
  if (error) throw error;
  return data ?? [];
}

async function findExistingUserId(email: string): Promise<string | null> {
  let page = 1;
  while (page < 20) {
    const { data, error } = await admin.auth.admin.listUsers({ page, perPage: 200 });
    if (error) throw error;
    const match = data.users.find(u => u.email?.toLowerCase() === email.toLowerCase());
    if (match) return match.id;
    if (data.users.length < 200) return null;
    page += 1;
  }
  return null;
}

async function ensureUser(u: DemoUser): Promise<string> {
  const existing = await findExistingUserId(u.email);
  if (existing) {
    await admin.auth.admin.updateUserById(existing, { password: u.password, email_confirm: true });
    return existing;
  }
  const created = await admin.auth.admin.createUser({ email: u.email, password: u.password, email_confirm: true, user_metadata: { full_name: u.full_name } });
  if (created.error || !created.data.user) throw created.error ?? new Error(`Unable to create ${u.email}`);
  return created.data.user.id;
}

async function ensureProfile(id: string, u: DemoUser) {
  const { error } = await admin.from('profiles').upsert({ id, full_name: u.full_name, mobile_number: u.mobile, city_district: u.city, state: u.state, dob: '1990-01-01' });
  if (error) throw error;
}

async function ensureRole(id: string, u: DemoUser) {
  // user_roles PK is (user_id, role); clear any stale roles from earlier seed runs/scrap data.
  await admin.from('user_roles').delete().eq('user_id', id);
  const { error } = await admin.from('user_roles').upsert({ user_id: id, role: u.role, is_active: true, approval_status: 'APPROVED' });
  if (error) throw error;
}

async function ensureResponderContext(id: string, u: DemoUser, organizationId?: string) {
  if (!u.location) return;
  const rp = await admin.from('responder_profiles').upsert({ user_id: id, response_radius_km: u.radius_km ?? 5, active: true, approved: true, organization_id: organizationId ?? null });
  if (rp.error) throw rp.error;
  const loc = await admin.from('responder_locations').upsert({ responder_id: id, latitude: u.location.latitude, longitude: u.location.longitude, recorded_at: new Date().toISOString() });
  if (loc.error) throw loc.error;
  await admin.from('availability').delete().eq('responder_id', id);
  const av = await admin.from('availability').insert({ responder_id: id, starts_at: new Date(Date.now() - 3600_000).toISOString(), ends_at: new Date(Date.now() + 30 * 24 * 3600_000).toISOString(), available: true });
  if (av.error) throw av.error;
}

/**
 * Demo case seeding.
 * Creates realistic cases across the full lifecycle so case lists, dashboards,
 * and all admin analytics endpoints have data to surface.
 */

type CaseRowInput = {
  code: string;
  reportedBy: string;
  childDescription: string;
  lat: number;
  lon: number;
  locationLabel: string;
  emergency: 'STANDARD' | 'URGENT' | 'IMMEDIATE';
  status: CaseStatus;
  daysAgo: number;
  hour: number;
};

interface DemoCaseConfig extends CaseRowInput {
  assistance: AssistanceType[];
  pcrn: string;
  org?: { type: Exclude<AssistanceType, 'PCRN'>; assignee: string };
  verifyNote?: string;
  interventionNote?: string;
  followupNote?: string;
}

interface Ids {
  [email: string]: string;
}

function minutesOffset(base: Date, minutes: number): string {
  return new Date(base.getTime() + minutes * 60_000).toISOString();
}

async function seedDemoCases(
  ids: Ids,
  orgByType: Record<Exclude<AssistanceType, 'PCRN'>, string>
) {
  await admin.from('cases').delete().like('case_code', 'NR-DEMO-%');

  const code = (n: number) => `NR-DEMO-${String(n).padStart(3, '0')}`;
  const cfg = ({ n, ...rest }: { n: number } & Omit<DemoCaseConfig, 'code'>): DemoCaseConfig => ({
    ...rest,
    code: code(n),
  });

  const featuredCases: DemoCaseConfig[] = [
    // ---- Recent / in-progress incidents (Andheri cluster) ----
    cfg({ n: 1, reportedBy: 'citizen@nirikshan.demo', childDescription: 'Child spotted alone near food stall late evening, looked distressed and was approached by unknown adult.', lat: 19.118, lon: 72.844, locationLabel: 'Andheri West, near station', emergency: 'URGENT', status: 'SUBMITTED', daysAgo: 0, hour: 21, assistance: ['PCRN'], pcrn: 'pcrn1@nirikshan.demo' }),
    cfg({ n: 2, reportedBy: 'citizen2@nirikshan.demo', childDescription: 'Minor engaged in selling flowers at traffic signal instead of attending school.', lat: 19.126, lon: 72.846, locationLabel: 'Andheri East signal', emergency: 'STANDARD', status: 'PENDING_ROUTING', daysAgo: 1, hour: 18, assistance: ['PCRN'], pcrn: 'pcrn1b@nirikshan.demo' }),
    cfg({ n: 3, reportedBy: 'citizen@nirikshan.demo', childDescription: 'Young girl asking strangers for money outside mall, no parent in sight.', lat: 19.119, lon: 72.841, locationLabel: 'Andheri West mall entrance', emergency: 'URGENT', status: 'ASSIGNED', daysAgo: 1, hour: 20, assistance: ['PCRN', 'NGO'], pcrn: 'pcrn1@nirikshan.demo', org: { type: 'NGO', assignee: 'ngo@nirikshan.demo' } }),
    cfg({ n: 4, reportedBy: 'citizen3@nirikshan.demo', childDescription: 'Child labour suspected at roadside eatery kitchen; minor seen chopping vegetables.', lat: 19.123, lon: 72.848, locationLabel: 'Andheri West lane', emergency: 'STANDARD', status: 'ACCEPTED', daysAgo: 2, hour: 17, assistance: ['PCRN', 'POLICE'], pcrn: 'pcrn1b@nirikshan.demo', org: { type: 'POLICE', assignee: 'police@nirikshan.demo' } }),
    cfg({ n: 5, reportedBy: 'citizen2@nirikshan.demo', childDescription: 'Child wandering alone near Chakala metro station at night, unresponsive to questions.', lat: 19.112, lon: 72.852, locationLabel: 'Chakala, Andheri East', emergency: 'IMMEDIATE', status: 'VERIFICATION', daysAgo: 3, hour: 23, assistance: ['PCRN', 'HOSPITAL'], pcrn: 'pcrn1@nirikshan.demo', org: { type: 'HOSPITAL', assignee: 'hospital@nirikshan.demo' }, verifyNote: 'On-site check in progress.' }),

    // ---- Needs support (Dadar cluster) ----
    cfg({ n: 6, reportedBy: 'citizen@nirikshan.demo', childDescription: 'Orphaned siblings living alone; neighbour reports no adult guardian since 2 days.', lat: 19.017, lon: 72.842, locationLabel: 'Dadar East shanties', emergency: 'URGENT', status: 'NEEDS_SUPPORT', daysAgo: 5, hour: 15, assistance: ['PCRN', 'NGO'], pcrn: 'pcrn1@nirikshan.demo', org: { type: 'NGO', assignee: 'ngo@nirikshan.demo' }, verifyNote: 'Situation more complex than initial report; needs NGO + child welfare support.' }),

    // ---- Verified / org pending (Dadar + Lower Parel cluster) ----
    cfg({ n: 7, reportedBy: 'citizen2@nirikshan.demo', childDescription: 'Minor involved in rag-picking during school hours near railway tracks.', lat: 19.020, lon: 72.836, locationLabel: 'Dadar West rail side', emergency: 'STANDARD', status: 'VERIFIED', daysAgo: 8, hour: 12, assistance: ['PCRN', 'NGO'], pcrn: 'pcrn1b@nirikshan.demo', org: { type: 'NGO', assignee: 'ngo@nirikshan.demo' }, verifyNote: 'Confirmed child welfare concern; case verified at site.' }),
    cfg({ n: 8, reportedBy: 'citizen3@nirikshan.demo', childDescription: 'Child domestic worker observed; no schooling, works from morning to late night.', lat: 18.998, lon: 72.826, locationLabel: 'Lower Parel residential', emergency: 'URGENT', status: 'VERIFIED', daysAgo: 10, hour: 16, assistance: ['PCRN', 'NGO', 'POLICE'], pcrn: 'pcrn1@nirikshan.demo', org: { type: 'NGO', assignee: 'ngo@nirikshan.demo' }, verifyNote: 'Verified: child employed as domestic help in violation of norms.' }),
    cfg({ n: 9, reportedBy: 'citizen@nirikshan.demo', childDescription: 'Child selling water bottles on footbridge at heavy traffic hours in place of school.', lat: 18.992, lon: 72.831, locationLabel: 'Lower Parel footbridge', emergency: 'STANDARD', status: 'ORG_PENDING', daysAgo: 12, hour: 19, assistance: ['PCRN', 'NGO'], pcrn: 'pcrn1b@nirikshan.demo', org: { type: 'NGO', assignee: 'ngo@nirikshan.demo' }, verifyNote: 'Verified at site; NGO intervention assigned.' }),

    // ---- Interventions in progress (Chembur cluster) ----
    cfg({ n: 10, reportedBy: 'citizen2@nirikshan.demo', childDescription: 'Child begging near market; neighbours report repeated behaviour over a month.', lat: 19.052, lon: 72.906, locationLabel: 'Chembur market', emergency: 'STANDARD', status: 'INTERVENTION', daysAgo: 15, hour: 14, assistance: ['PCRN', 'NGO'], pcrn: 'pcrn1@nirikshan.demo', org: { type: 'NGO', assignee: 'ngo@nirikshan.demo' }, verifyNote: 'Verified; NGO counselling started.', interventionNote: 'Counselling sessions being conducted with family.' }),
    cfg({ n: 11, reportedBy: 'citizen3@nirikshan.demo', childDescription: 'Runaway child found at busy junction; taken in by local shopkeeper.', lat: 19.060, lon: 72.912, locationLabel: 'Chembur junction', emergency: 'URGENT', status: 'INTERVENTION', daysAgo: 6, hour: 22, assistance: ['PCRN', 'HOSPITAL', 'POLICE'], pcrn: 'pcrn1b@nirikshan.demo', org: { type: 'HOSPITAL', assignee: 'hospital@nirikshan.demo' }, verifyNote: 'Verified; medical check-up arranged.', interventionNote: 'Medical evaluation complete; police informed for family tracing.' }),

    // ---- Follow-up (Thane cluster) ----
    cfg({ n: 12, reportedBy: 'citizen@nirikshan.demo', childDescription: 'Child not attending school; family needs enrolment assistance and ration support.', lat: 19.196, lon: 72.982, locationLabel: 'Kalwa, Thane', emergency: 'STANDARD', status: 'FOLLOW_UP', daysAgo: 20, hour: 11, assistance: ['PCRN', 'NGO'], pcrn: 'pcrn1@nirikshan.demo', org: { type: 'NGO', assignee: 'ngo@nirikshan.demo' }, verifyNote: 'Verified; school enrolment initiated.', interventionNote: 'Enrolment paperwork completed.', followupNote: 'Follow-up visit scheduled to confirm attendance.' }),

    // ---- Closed cases (spread across clusters, near and old) ----
    cfg({ n: 13, reportedBy: 'citizen2@nirikshan.demo', childDescription: 'Child left unattended at bus stop for hours; reunited with family.', lat: 19.127, lon: 72.849, locationLabel: 'Andheri bus stop', emergency: 'URGENT', status: 'CLOSED', daysAgo: 25, hour: 9, assistance: ['PCRN', 'HOSPITAL'], pcrn: 'pcrn1@nirikshan.demo', org: { type: 'HOSPITAL', assignee: 'hospital@nirikshan.demo' }, verifyNote: 'Verified; child safe.', interventionNote: 'Health check done; family contacted.', followupNote: 'Confirmed child reunited with guardian.' }),
    cfg({ n: 14, reportedBy: 'citizen3@nirikshan.demo', childDescription: 'Child found working at garage; employer counselled and child enrolled in school.', lat: 19.024, lon: 72.845, locationLabel: 'Dadar East garage', emergency: 'STANDARD', status: 'CLOSED', daysAgo: 30, hour: 10, assistance: ['PCRN', 'NGO', 'POLICE'], pcrn: 'pcrn1b@nirikshan.demo', org: { type: 'NGO', assignee: 'ngo@nirikshan.demo' }, verifyNote: 'Verified; labour practices flagged.', interventionNote: 'Employer warned; child enrolled in local school.', followupNote: 'Attendance confirmed for 4 weeks.' }),
    cfg({ n: 15, reportedBy: 'citizen@nirikshan.demo', childDescription: 'Missing child reported at evening fair; located safely within hours.', lat: 19.063, lon: 72.910, locationLabel: 'Chembur ground', emergency: 'URGENT', status: 'CLOSED', daysAgo: 40, hour: 20, assistance: ['PCRN', 'HOSPITAL'], pcrn: 'pcrn1@nirikshan.demo', org: { type: 'HOSPITAL', assignee: 'hospital@nirikshan.demo' }, verifyNote: 'Verified; child found with parents.', interventionNote: 'No injuries; released to family.', followupNote: 'None needed.' }),
    cfg({ n: 16, reportedBy: 'citizen2@nirikshan.demo', childDescription: 'Child hawking at railway station; referred to NGO helpline and counselling.', lat: 19.201, lon: 72.978, locationLabel: 'Thane station', emergency: 'STANDARD', status: 'CLOSED', daysAgo: 55, hour: 13, assistance: ['PCRN', 'NGO'], pcrn: 'pcrn1b@nirikshan.demo', org: { type: 'NGO', assignee: 'ngo@nirikshan.demo' }, verifyNote: 'Verified; hawking case.', interventionNote: 'Counselling + vocational support arranged.', followupNote: 'Child no longer hawking.' }),
    cfg({ n: 17, reportedBy: 'citizen3@nirikshan.demo', childDescription: 'Suspected begging ring involving children near tourist site.', lat: 18.995, lon: 72.833, locationLabel: 'Lower Parel Parade', emergency: 'IMMEDIATE', status: 'CLOSED', daysAgo: 70, hour: 18, assistance: ['PCRN', 'NGO', 'POLICE'], pcrn: 'pcrn1@nirikshan.demo', org: { type: 'POLICE', assignee: 'police@nirikshan.demo' }, verifyNote: 'Verified; ring involvement suspected.', interventionNote: 'Police action taken; children moved to shelter.', followupNote: 'Shelter confirmed; case closed.' }),
    cfg({ n: 18, reportedBy: 'citizen@nirikshan.demo', childDescription: 'Child observed without guardian overnight at bus depot.', lat: 19.108, lon: 72.855, locationLabel: 'Andheri bus depot', emergency: 'URGENT', status: 'CLOSED', daysAgo: 85, hour: 2, assistance: ['PCRN', 'HOSPITAL', 'POLICE'], pcrn: 'pcrn1@nirikshan.demo', org: { type: 'HOSPITAL', assignee: 'hospital@nirikshan.demo' }, verifyNote: 'Verified; child in distress.', interventionNote: 'Sheltered overnight; guardian traced next day.', followupNote: 'Reunited; no further issues.' }),
  ];

  // ---- Bulk generated demo cases (realistic volume across Mumbai metro) ----
  const hotspots: { area: string; lat: number; lon: number }[] = [
    { area: 'Andheri West', lat: 19.119, lon: 72.844 },
    { area: 'Andheri East', lat: 19.113, lon: 72.852 },
    { area: 'Dadar', lat: 19.017, lon: 72.842 },
    { area: 'Chembur', lat: 19.052, lon: 72.906 },
    { area: 'Lower Parel', lat: 18.998, lon: 72.826 },
    { area: 'Worli', lat: 19.025, lon: 72.817 },
    { area: 'Bandra', lat: 19.054, lon: 72.839 },
    { area: 'Ghatkopar', lat: 19.086, lon: 72.91 },
    { area: 'Kurla', lat: 19.076, lon: 72.88 },
    { area: 'Vikhroli', lat: 19.111, lon: 72.921 },
    { area: 'Mulund', lat: 19.171, lon: 72.955 },
    { area: 'Borivali', lat: 19.231, lon: 72.856 },
    { area: 'Goregaon', lat: 19.164, lon: 72.846 },
    { area: 'Santacruz', lat: 19.084, lon: 72.841 },
    { area: 'Bhandup', lat: 19.143, lon: 72.93 },
    { area: 'Malad', lat: 19.179, lon: 72.848 },
    { area: 'Byculla', lat: 18.978, lon: 72.834 },
    { area: 'Wadala', lat: 19.02, lon: 72.846 },
    { area: 'Thane', lat: 19.199, lon: 72.978 },
    { area: 'Dombivli', lat: 19.216, lon: 73.086 },
  ];
  // Legacy-only areas: old cases with no recent reporting -> blind-spot detection
  const legacyHotspots = [
    { area: 'Colaba', lat: 18.904, lon: 72.813 },
    { area: 'Nerul', lat: 19.03, lon: 73.02 },
    { area: 'Kalyan', lat: 19.242, lon: 73.138 },
  ];

  const reporters = ['citizen@nirikshan.demo', 'citizen2@nirikshan.demo', 'citizen3@nirikshan.demo'];
  const pcrnL1 = ['pcrn1@nirikshan.demo', 'pcrn1b@nirikshan.demo', 'pcrn3@nirikshan.demo', 'pcrn4@nirikshan.demo', 'pcrn5@nirikshan.demo', 'pcrn6@nirikshan.demo'];
  const ngoUsers = ['ngo@nirikshan.demo', 'ngo2@nirikshan.demo'];
  const hospitalUsers = ['hospital@nirikshan.demo', 'hospital2@nirikshan.demo'];
  const policeUsers = ['police@nirikshan.demo', 'police2@nirikshan.demo'];
  const emergencyLevels: DemoCaseConfig['emergency'][] = ['STANDARD', 'STANDARD', 'STANDARD', 'URGENT', 'URGENT', 'IMMEDIATE'];

  const statusByAge: { min: number; max: number; statuses: CaseStatus[] }[] = [
    { min: 0, max: 2, statuses: ['SUBMITTED', 'SUBMITTED', 'PENDING_ROUTING'] },
    { min: 2, max: 5, statuses: ['ASSIGNED', 'ACCEPTED', 'ACCEPTED', 'VERIFICATION'] },
    { min: 5, max: 10, statuses: ['ACCEPTED', 'VERIFICATION', 'NEEDS_SUPPORT'] },
    { min: 10, max: 25, statuses: ['VERIFIED', 'VERIFIED', 'NOT_VERIFIED', 'ORG_PENDING'] },
    { min: 25, max: 60, statuses: ['ORG_PENDING', 'INTERVENTION', 'INTERVENTION', 'FOLLOW_UP'] },
    { min: 60, max: 120, statuses: ['FOLLOW_UP', 'CLOSED', 'CLOSED'] },
    { min: 120, max: 365, statuses: ['CLOSED', 'CLOSED'] },
  ];

  const random = mulberry32(42);
  const pick = <T>(arr: T[]): T => arr[Math.floor(random() * arr.length)];
  const randInt = (min: number, max: number) => min + Math.floor(random() * (max - min + 1));
  const jitter = (c: number) => +(c + (random() - 0.5) * 0.03).toFixed(6);

  function mulberry32(seed: number) {
    return function () {
      seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  const generatedCases: DemoCaseConfig[] = [];
  let n = 19;
  const descriptions = [
    'Child spotted alone at busy market during school hours, appeared distressed.',
    'Minor seen working at roadside eatery instead of attending school.',
    'Child begging near traffic signal; no guardian in sight.',
    'Child wandering late at night near railway station, unresponsive.',
    'Suspected child labour at nearby warehouse; minor appears under school age.',
    'Young child selling flowers/items at junction; school absenteeism suspected.',
    'Child left unattended for several hours at residential complex.',
    'Minor involved in rag-picking during school hours.',
    'Child not enrolled in school; family needs enrolment assistance.',
    'Runaway child found near temple complex; sheltering with local shopkeeper.',
    'Child accompanied by unknown adult acting suspiciously near park.',
    'Neighbours report children living alone with no adult guardian.',
    'Child observed hawking on moving bus, high risk of injury.',
    'Minor engaged in hazardous cleaning work at commercial premises.',
    'Child repeatedly seen begging at metro station with group of adults.',
    'Staff at school report child has not attended in over a month.',
    'Child selling water bottles on footbridge during peak traffic.',
    'Suspicious strangers attempting to take child from community ground.',
    'Minor found alone at bus depot overnight, unable to locate family.',
    'Child domestic worker observed; no schooling, works long hours.',
  ];

  const buildCase = (
    opts: { area: string; lat: number; lon: number; ageDays: number; statusBias?: CaseStatus[] }
  ): DemoCaseConfig => {
    const status = opts.statusBias ? pick(opts.statusBias) : (() => {
      const band = statusByAge.find(b => opts.ageDays >= b.min && opts.ageDays <= b.max);
      return pick(band?.statuses ?? ['VERIFIED']);
    })();
    const orgStage = ['VERIFIED', 'ORG_PENDING', 'INTERVENTION', 'FOLLOW_UP', 'CLOSED'].includes(status);
    const pcrn = pick(pcrnL1);
    const reporter = pick(reporters);
    const urgency = pick(emergencyLevels);
    let org: DemoCaseConfig['org'] | undefined;
    const assistance: AssistanceType[] = ['PCRN'];
    if (orgStage) {
      const orgType: Exclude<AssistanceType, 'PCRN'> = pick(['NGO', 'NGO', 'HOSPITAL', 'POLICE']);
      org = { type: orgType, assignee: pick(orgType === 'NGO' ? ngoUsers : orgType === 'HOSPITAL' ? hospitalUsers : policeUsers) };
      assistance.push(orgType);
    }
    const closed = status === 'CLOSED';
    const code = `NR-DEMO-${String(n++).padStart(3, '0')}`;
    return {
      code,
      reportedBy: reporter,
      childDescription: pick(descriptions),
      lat: jitter(opts.lat),
      lon: jitter(opts.lon),
      locationLabel: `${opts.area}, Mumbai`,
      emergency: urgency,
      status,
      daysAgo: opts.ageDays,
      hour: randInt(6, 23),
      assistance,
      pcrn,
      org,
      verifyNote: orgStage ? (closed ? 'Verified; case resolved.' : 'Verified at site; proceeding with intervention.') : undefined,
      interventionNote: closed ? 'Intervention completed successfully.' : status === 'INTERVENTION' ? 'Intervention underway by assigned organization.' : undefined,
      followupNote: (closed || status === 'FOLLOW_UP') ? 'Follow-up visit done; child remains safe.' : undefined,
    };
  };

  const makeArea = (hs: { area: string; lat: number; lon: number }, baseAge: number, count: number, statusBias?: CaseStatus[]) => {
    for (let i = 0; i < count; i++) {
      const ageDays = baseAge + randInt(0, baseAge > 60 ? 40 : 3);
      generatedCases.push(buildCase({ area: hs.area, lat: hs.lat, lon: hs.lon, ageDays, statusBias }));
    }
  };

  // Active hotspots: a daily trickle of fresh incidents + a spread of older resolutions
  for (const hs of hotspots) {
    makeArea(hs, 0, 3, ['SUBMITTED', 'PENDING_ROUTING', 'ASSIGNED']);            // very recent
    makeArea(hs, 3, 4, ['ACCEPTED', 'VERIFICATION', 'NEEDS_SUPPORT', 'ACCEPTED']); // handling
    makeArea(hs, 12, 4, ['VERIFIED', 'ORG_PENDING', 'NOT_VERIFIED']);              // verified
    makeArea(hs, 30, 4, ['ORG_PENDING', 'INTERVENTION', 'FOLLOW_UP']);             // interventions
    makeArea(hs, 75, 5, ['CLOSED', 'FOLLOW_UP']);                                  // recently closed
    makeArea(hs, 180, 6, ['CLOSED', 'CLOSED', 'NOT_VERIFIED']);                    // older history (baseline)
  }

  // Legacy hotspots: historical-only volume in a different cell -> blind-spot analytics
  for (const hs of legacyHotspots) {
    makeArea(hs, 200, 12, ['CLOSED', 'NOT_VERIFIED']);
  }

  const caseConfigs: DemoCaseConfig[] = [...featuredCases, ...generatedCases];

  for (const c of caseConfigs) {
    const idx = Number(c.code.split('-')[2]);
    const base = new Date();
    base.setDate(base.getDate() - c.daysAgo);
    base.setHours(c.hour, 15 + idx % 40, 0, 0);
    const created = base.toISOString();

    const { data: cse, error: cErr } = await admin.from('cases').insert({
      case_code: c.code,
      reported_by: ids[c.reportedBy],
      child_description: c.childDescription,
      latitude: c.lat,
      longitude: c.lon,
      location_label: c.locationLabel,
      emergency_level: c.emergency,
      status: c.status,
      created_at: created,
    }).select('id').single();
    if (cErr) throw cErr;
    const caseId = cse.id;

    const assistanceRows = c.assistance.map(t => ({ case_id: caseId, assistance_type: t, status: 'PENDING', notes: t === 'PCRN' ? 'Human verification needed' : c.org?.type === t ? 'Verified case requires intervention' : undefined }));
    const { error: aErr } = await admin.from('case_assistance').upsert(assistanceRows, { onConflict: 'case_id,assistance_type' });
    if (aErr) throw aErr;

    const baseline: { history: { off: number; status: CaseStatus; by: string; note?: string }[]; pcrnAccepted?: boolean; verify?: { by: string; result: 'VERIFIED' | 'NOT_VERIFIED' | 'NEEDS_SUPPORT'; note: string; off: number }; orgAssigned?: boolean; intervention?: { note: string; off: number }; followup?: { note: string; off: number; scheduleDays: number; outcome: string } } = { history: [{ off: 0, status: 'SUBMITTED', by: c.reportedBy, note: 'Case submitted by citizen reporter' }] };

    switch (c.status) {
      case 'SUBMITTED':
        break;
      case 'PENDING_ROUTING':
        baseline.history.push({ off: 20, status: 'PENDING_ROUTING', by: 'admin@nirikshan.demo', note: 'Ready for responder routing' });
        break;
      case 'ASSIGNED':
        baseline.history.push({ off: 20, status: 'PENDING_ROUTING', by: 'admin@nirikshan.demo' });
        baseline.history.push({ off: 45, status: 'ASSIGNED', by: 'admin@nirikshan.demo', note: 'Offered to nearest PCRN responder' });
        break;
      case 'ACCEPTED':
        baseline.pcrnAccepted = true;
        baseline.history.push({ off: 20, status: 'PENDING_ROUTING', by: 'admin@nirikshan.demo' });
        baseline.history.push({ off: 45, status: 'ASSIGNED', by: 'admin@nirikshan.demo' });
        baseline.history.push({ off: 75, status: 'ACCEPTED', by: c.pcrn, note: 'PCRN responder accepted' });
        break;
      case 'VERIFICATION':
        baseline.pcrnAccepted = true;
        baseline.history.push({ off: 20, status: 'PENDING_ROUTING', by: 'admin@nirikshan.demo' });
        baseline.history.push({ off: 45, status: 'ASSIGNED', by: 'admin@nirikshan.demo' });
        baseline.history.push({ off: 75, status: 'ACCEPTED', by: c.pcrn });
        baseline.history.push({ off: 120, status: 'VERIFICATION', by: c.pcrn });
        break;
      case 'NEEDS_SUPPORT':
        baseline.pcrnAccepted = true;
        baseline.verify = { by: c.pcrn, result: 'NEEDS_SUPPORT', note: c.verifyNote ?? 'On-site assessment indicates more help required.', off: 300 };
        baseline.history.push({ off: 20, status: 'PENDING_ROUTING', by: 'admin@nirikshan.demo' });
        baseline.history.push({ off: 45, status: 'ASSIGNED', by: 'admin@nirikshan.demo' });
        baseline.history.push({ off: 75, status: 'ACCEPTED', by: c.pcrn });
        baseline.history.push({ off: 120, status: 'VERIFICATION', by: c.pcrn });
        baseline.history.push({ off: 300, status: 'NEEDS_SUPPORT', by: c.pcrn, note: c.verifyNote });
        break;
      case 'VERIFIED':
        baseline.pcrnAccepted = true;
        baseline.verify = { by: c.pcrn, result: 'VERIFIED', note: c.verifyNote ?? 'Verified at site by PCRN responder.', off: 300 };
        baseline.history.push({ off: 20, status: 'PENDING_ROUTING', by: 'admin@nirikshan.demo' });
        baseline.history.push({ off: 45, status: 'ASSIGNED', by: 'admin@nirikshan.demo' });
        baseline.history.push({ off: 75, status: 'ACCEPTED', by: c.pcrn });
        baseline.history.push({ off: 120, status: 'VERIFICATION', by: c.pcrn });
        baseline.history.push({ off: 300, status: 'VERIFIED', by: c.pcrn, note: c.verifyNote });
        break;
      case 'ORG_PENDING':
        baseline.pcrnAccepted = true;
        baseline.verify = { by: c.pcrn, result: 'VERIFIED', note: c.verifyNote ?? 'Verified; org routing in progress.', off: 300 };
        baseline.orgAssigned = true;
        baseline.history.push({ off: 20, status: 'PENDING_ROUTING', by: 'admin@nirikshan.demo' });
        baseline.history.push({ off: 45, status: 'ASSIGNED', by: 'admin@nirikshan.demo' });
        baseline.history.push({ off: 75, status: 'ACCEPTED', by: c.pcrn });
        baseline.history.push({ off: 120, status: 'VERIFICATION', by: c.pcrn });
        baseline.history.push({ off: 300, status: 'VERIFIED', by: c.pcrn });
        baseline.history.push({ off: 330, status: 'ORG_PENDING', by: 'admin@nirikshan.demo', note: 'Verified case offered to ' + (c.org?.type ?? 'NGO') });
        break;
      case 'INTERVENTION':
      case 'FOLLOW_UP':
      case 'CLOSED':
        baseline.pcrnAccepted = true;
        baseline.verify = { by: c.pcrn, result: 'VERIFIED', note: c.verifyNote ?? 'Verified; intervention stage.', off: 300 };
        baseline.orgAssigned = true;
        baseline.intervention = { note: c.interventionNote ?? 'Intervention initiated by assigned organization.', off: 390 };
        baseline.history.push({ off: 20, status: 'PENDING_ROUTING', by: 'admin@nirikshan.demo' });
        baseline.history.push({ off: 45, status: 'ASSIGNED', by: 'admin@nirikshan.demo' });
        baseline.history.push({ off: 75, status: 'ACCEPTED', by: c.pcrn });
        baseline.history.push({ off: 120, status: 'VERIFICATION', by: c.pcrn });
        baseline.history.push({ off: 300, status: 'VERIFIED', by: c.pcrn });
        baseline.history.push({ off: 330, status: 'ORG_PENDING', by: 'admin@nirikshan.demo' });
        baseline.history.push({ off: 390, status: 'INTERVENTION', by: c.org?.assignee ?? 'ngo@nirikshan.demo', note: c.interventionNote });
        if (c.status === 'FOLLOW_UP' || c.status === 'CLOSED') {
          baseline.followup = { note: c.followupNote ?? 'Follow-up scheduled to monitor outcome.', off: 390 + 2 * 1440, scheduleDays: 14, outcome: c.followupNote ? (c.status === 'CLOSED' ? 'Positive' : 'Pending') : 'Pending' };
          baseline.history.push({ off: 390 + 2 * 1440, status: 'FOLLOW_UP', by: c.org?.assignee ?? 'ngo@nirikshan.demo', note: c.followupNote ?? 'Follow-up scheduled.' });
        }
        if (c.status === 'CLOSED') {
          baseline.history.push({ off: 390 + 3 * 1440, status: 'CLOSED', by: c.org?.assignee ?? 'ngo@nirikshan.demo', note: 'Case resolved and closed after successful intervention and follow-up.' });
        }
        break;
      default:
        break;
    }

    const historyRows = baseline.history.map(h => ({ case_id: caseId, status: h.status, changed_by: ids[h.by], note: h.note, created_at: minutesOffset(base, h.off) }));
    const { error: hErr } = await admin.from('case_status_history').insert(historyRows);
    if (hErr) throw hErr;

    const assignments: any[] = [];
    const notifications: any[] = [];
    if (c.status !== 'SUBMITTED' && c.status !== 'PENDING_ROUTING') {
      assignments.push({
        case_id: caseId,
        responder_id: ids[c.pcrn],
        assistance_type: 'PCRN',
        distance_km: 0.7 + (idx % 5) * 0.4,
        status: baseline.pcrnAccepted ? 'ACCEPTED' : 'OFFERED',
        offered_at: minutesOffset(base, 45),
        responded_at: baseline.pcrnAccepted ? minutesOffset(base, 75) : null,
      });
      notifications.push({ user_id: ids[c.pcrn], case_id: caseId, title: 'New case available', body: 'A nearby human-verification request is available.', type: 'CASE_ASSIGNMENT', created_at: minutesOffset(base, 45) });
    }
    if (baseline.orgAssigned && c.org) {
      assignments.push({
        case_id: caseId,
        responder_id: ids[c.org.assignee],
        assistance_type: c.org.type,
        distance_km: 1.2 + (idx % 4) * 0.5,
        status: c.status === 'INTERVENTION' || c.status === 'FOLLOW_UP' || c.status === 'CLOSED' ? 'ACCEPTED' : 'OFFERED',
        offered_at: minutesOffset(base, 330),
        responded_at: (c.status === 'INTERVENTION' || c.status === 'FOLLOW_UP' || c.status === 'CLOSED') ? minutesOffset(base, 360) : null,
      });
      notifications.push({ user_id: ids[c.org.assignee], case_id: caseId, title: 'Verified case assigned', body: 'A verified child-welfare case requires your assistance.', type: 'ORG_ASSIGNMENT', created_at: minutesOffset(base, 330) });
    }
    if (assignments.length) {
      const { error: asgErr } = await admin.from('case_assignments').insert(assignments);
      if (asgErr) throw asgErr;
      const { error: nErr } = await admin.from('notifications').insert(notifications);
      if (nErr) throw nErr;
    }

    if (baseline.verify) {
      const { error: vErr } = await admin.from('case_verifications').insert({
        case_id: caseId,
        verifier_id: ids[baseline.verify.by],
        status: baseline.verify.result,
        notes: baseline.verify.note,
        created_at: minutesOffset(base, baseline.verify.off),
      });
      if (vErr) throw vErr;
    }

    if (baseline.intervention && c.org) {
      const { error: iErr } = await admin.from('case_interventions').insert({
        case_id: caseId,
        organization_id: orgByType[c.org.type],
        updated_by: ids[c.org.assignee],
        notes: baseline.intervention.note,
        outcome: c.status === 'CLOSED' ? 'Resolved' : null,
        created_at: minutesOffset(base, baseline.intervention.off),
      });
      if (iErr) throw iErr;
    }

    if (baseline.followup && c.org) {
      const { error: fErr } = await admin.from('case_followups').insert({
        case_id: caseId,
        created_by: ids[c.org.assignee],
        scheduled_for: new Date(base.getTime() + baseline.followup.scheduleDays * 86_400_000).toISOString(),
        notes: baseline.followup.note,
        outcome: baseline.followup.outcome,
        created_at: minutesOffset(base, baseline.followup.off),
      });
      if (fErr) throw fErr;
    }
  }

  console.log(`Seeded ${caseConfigs.length} demo cases.`);
}

async function main() {
  const organizations = await upsertOrganizations();
  const ngoOrg = organizations.find(o => o.organization_type === 'NGO')?.id;
  const hospitalOrg = organizations.find(o => o.organization_type === 'HOSPITAL')?.id;
  const policeOrg = organizations.find(o => o.organization_type === 'POLICE')?.id;

  const report: string[] = [];
  const ids: Ids = {};
  for (const u of users) {
    const id = await ensureUser(u);
    ids[u.email] = id;
    await ensureProfile(id, u);
    await ensureRole(id, u);
    const org = u.role === 'ngo' ? ngoOrg : u.role === 'hospital' ? hospitalOrg : u.role === 'police' ? policeOrg : undefined;
    await ensureResponderContext(id, u, org ?? undefined);
    report.push(`${u.role.padEnd(9)}  ${u.email.padEnd(28)}  password=${u.password}`);
  }
  console.log('Seeded users:\n' + report.join('\n'));

  if (!ngoOrg || !hospitalOrg || !policeOrg) throw new Error('Missing organizations');
  await seedDemoCases(ids, { NGO: ngoOrg, HOSPITAL: hospitalOrg, POLICE: policeOrg });
}

main().catch((error) => { console.error('Seed failed:', error); process.exit(1); });
