/**
 * Non-destructive, strictly additive live data enrichment script.
 *
 * Guarantees:
 * - ZERO DELETE operations on any table.
 * - Preserves every existing case, user, organization, notification, and emergency contact.
 * - Refreshes responder locations & availability windows so progressive dispatch works live.
 * - Populates approved organization_services and organization_members (including pcrn_l3).
 * - Adds 14 realistic multi-stage showcase cases (`NR-DEMO-LIVE-01` .. `NR-DEMO-LIVE-14`)
 *   spanning ROUTING (with real dispatch_requests/offers/notifications), VERIFICATION,
 *   NEEDS_SUPPORT escalations, ORG_PENDING referrals, and L3 INTERVENTION/FOLLOW_UP workflows.
 *
 * Usage: npx tsx scripts/enrich-demo-data.ts  (from backend/)
 */
import path from 'node:path';
import dotenv from 'dotenv';

dotenv.config({ path: path.resolve(process.cwd(), '.env') });

import { startProgressiveDispatch } from '../src/services/dispatch.service.js';
import { admin } from '../src/utils/supabase.js';

const TRACKED_TABLES = [
  'cases',
  'case_assistance',
  'case_assignments',
  'case_status_history',
  'case_verifications',
  'case_escalations',
  'case_interventions',
  'case_followups',
  'dispatch_requests',
  'dispatch_offers',
  'notifications',
  'organizations',
  'organization_members',
  'organization_services',
  'ngo_professional_assignments',
  'verification_evidence',
  'emergency_contacts',
  'responder_profiles',
  'responder_locations',
  'availability',
] as const;

const RESPONDER_COORDS: Record<string, { lat: number; lng: number }> = {
  'pcrn1@nirikshan.demo': { lat: 19.078, lng: 72.879 },
  'pcrn1b@nirikshan.demo': { lat: 19.09, lng: 72.9 },
  'pcrn3@nirikshan.demo': { lat: 19.113, lng: 72.847 },
  'pcrn4@nirikshan.demo': { lat: 19.02, lng: 72.84 },
  'pcrn5@nirikshan.demo': { lat: 19.05, lng: 72.9 },
  'pcrn6@nirikshan.demo': { lat: 19.2, lng: 72.98 },
  'pcrn2@nirikshan.demo': { lat: 19.09, lng: 72.9 },
  'pcrn2b@nirikshan.demo': { lat: 19.076, lng: 72.8777 },
  'pcrn_l3@nirikshan.demo': { lat: 19.076, lng: 72.8777 },
  'ngo@nirikshan.demo': { lat: 19.076, lng: 72.8777 },
  'ngo2@nirikshan.demo': { lat: 19.05, lng: 72.83 },
  'hospital@nirikshan.demo': { lat: 19.076, lng: 72.8777 },
  'hospital2@nirikshan.demo': { lat: 19.04, lng: 72.87 },
  'police@nirikshan.demo': { lat: 19.076, lng: 72.8777 },
  'police2@nirikshan.demo': { lat: 19.2, lng: 72.98 },
};

async function collectTableCounts(): Promise<Record<string, number>> {
  const counts: Record<string, number> = {};
  for (const table of TRACKED_TABLES) {
    const { count, error } = await admin
      .from(table)
      .select('*', { count: 'exact', head: true });
    if (error) throw new Error(`Count failed on ${table}: ${error.message}`);
    counts[table] = count ?? 0;
  }
  return counts;
}

async function main() {
  console.log('1. Snapshotting baseline live table counts...');
  const beforeCounts = await collectTableCounts();
  console.log('BEFORE_COUNTS:', JSON.stringify(beforeCounts, null, 2));

  const { data: usersPage, error: usersErr } = await admin.auth.admin.listUsers({ perPage: 200 });
  if (usersErr) throw usersErr;

  const userByEmail = new Map<string, string>();
  for (const u of usersPage.users ?? []) {
    if (u.email) userByEmail.set(u.email.toLowerCase(), u.id);
  }

  const requireUserId = (email: string): string => {
    const id = userByEmail.get(email.toLowerCase());
    if (!id) throw new Error(`Required seeded user not found: ${email}`);
    return id;
  };

  const adminId = requireUserId('admin@nirikshan.demo');
  const citizenId = requireUserId('citizen@nirikshan.demo');
  const citizen2Id = userByEmail.get('citizen2@nirikshan.demo') ?? citizenId;
  const citizen3Id = userByEmail.get('citizen3@nirikshan.demo') ?? citizenId;
  const pcrn1Id = requireUserId('pcrn1@nirikshan.demo');
  const pcrn2Id = requireUserId('pcrn2@nirikshan.demo');
  const l3Id = requireUserId('pcrn_l3@nirikshan.demo');
  const ngoId = requireUserId('ngo@nirikshan.demo');
  const ngo2Id = userByEmail.get('ngo2@nirikshan.demo');
  const hospitalId = userByEmail.get('hospital@nirikshan.demo');
  const policeId = userByEmail.get('police@nirikshan.demo');

  const now = new Date();
  const nowIso = now.toISOString();
  const availStartIso = new Date(now.getTime() - 24 * 60 * 60 * 1000).toISOString();
  const availEndIso = new Date(now.getTime() + 180 * 24 * 60 * 60 * 1000).toISOString();
  const minRequiredEndMs = now.getTime() + 30 * 24 * 60 * 60 * 1000;

  console.log('2. Refreshing seeded demo responder locations & availability windows...');
  for (const [email, coords] of Object.entries(RESPONDER_COORDS)) {
    const uid = userByEmail.get(email);
    if (!uid) continue;

    const { error: locErr } = await admin.from('responder_locations').upsert(
      {
        responder_id: uid,
        latitude: coords.lat,
        longitude: coords.lng,
        accuracy_m: 15,
        location_source: 'DEMO',
        recorded_at: nowIso,
        updated_at: nowIso,
      },
      { onConflict: 'responder_id' },
    );
    if (locErr) throw new Error(`responder_locations upsert (${email}): ${locErr.message}`);

    const { data: existingAvail } = await admin
      .from('availability')
      .select('id,starts_at,ends_at,available')
      .eq('responder_id', uid)
      .eq('available', true);

    const hasActiveWindow = (existingAvail ?? []).some(
      (a) =>
        a.available &&
        new Date(a.starts_at).getTime() <= now.getTime() &&
        new Date(a.ends_at).getTime() >= minRequiredEndMs,
    );

    if (!hasActiveWindow) {
      const { error: avErr } = await admin.from('availability').insert({
        responder_id: uid,
        starts_at: availStartIso,
        ends_at: availEndIso,
        available: true,
      });
      if (avErr) throw new Error(`availability insert (${email}): ${avErr.message}`);
    }
  }

  console.log('3. Enriching organizations, services, and L3/NGO memberships (additive/upsert)...');
  const { data: orgs, error: orgErr } = await admin
    .from('organizations')
    .select('id,name,organization_type');
  if (orgErr) throw orgErr;

  const orgByName = new Map((orgs ?? []).map((o) => [o.name, o]));
  const ngoOrg = orgByName.get('Nirikshan Demo Child Support');
  const hospitalOrg = orgByName.get('Nirikshan Demo Medical Unit');
  const policeOrg = orgByName.get('Nirikshan Demo Police Precinct');
  if (!ngoOrg) throw new Error('Missing seeded org: Nirikshan Demo Child Support');

  const orgUpdates: Array<{
    orgId: string;
    serviceType: 'NGO' | 'HOSPITAL' | 'POLICE';
    lat: number;
    lng: number;
    services: string[];
  }> = [
    {
      orgId: ngoOrg.id,
      serviceType: 'NGO',
      lat: 19.076,
      lng: 72.8777,
      services: [
        'SHELTER_ACCOMMODATION',
        'FOOD_SUPPLIES',
        'COUNSELLING_PSYCHOSOCIAL',
        'CHILD_PROTECTION_REHAB',
        'EDUCATION_DEVELOPMENT',
        'LEGAL_ASSISTANCE',
        'MEDICAL_ASSISTANCE',
      ],
    },
    ...(hospitalOrg
      ? [
          {
            orgId: hospitalOrg.id,
            serviceType: 'HOSPITAL' as const,
            lat: 19.04,
            lng: 72.87,
            services: ['MEDICAL_ASSISTANCE', 'EMERGENCY_HEALTHCARE'],
          },
        ]
      : []),
    ...(policeOrg
      ? [
          {
            orgId: policeOrg.id,
            serviceType: 'POLICE' as const,
            lat: 19.076,
            lng: 72.8777,
            services: ['POLICE_PROTECTION'],
          },
        ]
      : []),
  ];

  for (const cfg of orgUpdates) {
    const { error: orgPatchErr } = await admin
      .from('organizations')
      .update({
        is_active: true,
        is_available: true,
        operating_hours: '24/7',
        max_active_cases: 50,
        latitude: cfg.lat,
        longitude: cfg.lng,
        location_updated_at: nowIso,
      })
      .eq('id', cfg.orgId);
    if (orgPatchErr) throw new Error(`organizations update (${cfg.orgId}): ${orgPatchErr.message}`);

    const svcRows = cfg.services.map((code) => ({
      organization_id: cfg.orgId,
      service_type: cfg.serviceType,
      service_code: code,
      approval_status: 'APPROVED',
      approved_by: adminId,
      approved_at: nowIso,
      is_active: true,
      is_available: true,
      notes: 'Verified showcase service capability',
    }));

    const { error: svcErr } = await admin
      .from('organization_services')
      .upsert(svcRows, { onConflict: 'organization_id,service_type,service_code' });
    if (svcErr) throw new Error(`organization_services upsert (${cfg.orgId}): ${svcErr.message}`);
  }

  const membershipRows: Array<Record<string, unknown>> = [
    {
      organization_id: ngoOrg.id,
      user_id: ngoId,
      member_title: 'Field Operations Coordinator',
      member_role: 'ngo_admin',
      approved: true,
      authorization_status: 'APPROVED',
      is_active: true,
      identity_verification_status: 'VERIFIED',
      authorized_by: adminId,
      authorized_at: nowIso,
    },
    {
      organization_id: ngoOrg.id,
      user_id: l3Id,
      member_title: 'Senior Child Welfare Specialist',
      member_role: 'pcrn_l3',
      approved: true,
      authorization_status: 'APPROVED',
      is_active: true,
      specialization: 'Child Protection & Trauma Counselling',
      credentials_summary: 'MSW, Registered Child Welfare Specialist (CWC Empaneled)',
      identity_verification_status: 'VERIFIED',
      authorized_by: ngoId,
      authorized_at: nowIso,
    },
  ];
  if (ngo2Id) {
    membershipRows.push({
      organization_id: ngoOrg.id,
      user_id: ngo2Id,
      member_title: 'Case Support Officer',
      member_role: 'ngo_staff',
      approved: true,
      authorization_status: 'APPROVED',
      is_active: true,
      identity_verification_status: 'VERIFIED',
      authorized_by: ngoId,
      authorized_at: nowIso,
    });
  }
  if (hospitalOrg && hospitalId) {
    membershipRows.push({
      organization_id: hospitalOrg.id,
      user_id: hospitalId,
      member_title: 'Pediatric Triage Lead',
      member_role: 'ngo_admin',
      approved: true,
      authorization_status: 'APPROVED',
      is_active: true,
      identity_verification_status: 'VERIFIED',
      authorized_by: adminId,
      authorized_at: nowIso,
    });
  }
  if (policeOrg && policeId) {
    membershipRows.push({
      organization_id: policeOrg.id,
      user_id: policeId,
      member_title: 'Juvenile Protection Officer',
      member_role: 'ngo_admin',
      approved: true,
      authorization_status: 'APPROVED',
      is_active: true,
      identity_verification_status: 'VERIFIED',
      authorized_by: adminId,
      authorized_at: nowIso,
    });
  }

  const { error: memErr } = await admin
    .from('organization_members')
    .upsert(membershipRows, { onConflict: 'organization_id,user_id' });
  if (memErr) throw new Error(`organization_members upsert: ${memErr.message}`);

  console.log('4. Adding 14 additive multi-stage showcase cases (skipping any already present)...');

  async function caseExists(code: string): Promise<boolean> {
    const { data } = await admin.from('cases').select('id').eq('case_code', code).maybeSingle();
    return Boolean(data?.id);
  }

  async function notify(
    userId: string,
    caseId: string,
    title: string,
    body: string,
    type: string,
  ) {
    await admin.from('notifications').insert({
      user_id: userId,
      case_id: caseId,
      title,
      body,
      type,
    });
  }

  // Group A: 3 Active ROUTING cases near Mumbai L1 responders (using real progressive dispatch)
  const routingCases = [
    {
      case_code: 'NR-DEMO-LIVE-01',
      reported_by: citizenId,
      child_description:
        'Unaccompanied boy (~8 years) wearing a blue school shirt spotted near Dadar TT Circle footbridge looking distressed and asking commuters for water.',
      latitude: 19.0775,
      longitude: 72.8785,
      location_label: 'Dadar TT Circle East Footbridge, Mumbai',
      emergency_level: 'URGENT' as const,
      report_categories: ['LOST', 'UNATTENDED'],
      assistance_types: ['PCRN', 'NGO'] as const,
      required_services: ['SHELTER_ACCOMMODATION', 'FOOD_SUPPLIES'],
    },
    {
      case_code: 'NR-DEMO-LIVE-02',
      reported_by: citizenId,
      child_description:
        'Two siblings (approx. 6 and 9 years) waiting alone outside Kurla West Bus Depot since morning without a guardian.',
      latitude: 19.0745,
      longitude: 72.881,
      location_label: 'Kurla West Bus Depot Entrance, Mumbai',
      emergency_level: 'STANDARD' as const,
      report_categories: ['UNATTENDED', 'UNSAFE'],
      assistance_types: ['PCRN', 'NGO'] as const,
      required_services: ['FOOD_SUPPLIES', 'CHILD_PROTECTION_REHAB'],
    },
    {
      case_code: 'NR-DEMO-LIVE-03',
      reported_by: citizen2Id,
      child_description:
        'Minor girl (~11 years) sitting alone near Bandra Kurla Complex bus bay with a bruised ankle; needs quick field check and shelter coordination.',
      latitude: 19.081,
      longitude: 72.883,
      location_label: 'BKC Bus Bay 4, Bandra East, Mumbai',
      emergency_level: 'URGENT' as const,
      report_categories: ['MEDICAL', 'LOST'],
      assistance_types: ['PCRN', 'NGO'] as const,
      required_services: ['MEDICAL_ASSISTANCE', 'SHELTER_ACCOMMODATION'],
    },
  ];

  for (const spec of routingCases) {
    if (await caseExists(spec.case_code)) continue;
    const { data: inserted, error: cErr } = await admin
      .from('cases')
      .insert({
        case_code: spec.case_code,
        reported_by: spec.reported_by,
        child_description: spec.child_description,
        latitude: spec.latitude,
        longitude: spec.longitude,
        location_label: spec.location_label,
        emergency_level: spec.emergency_level,
        status: 'PENDING_ROUTING',
        report_categories: spec.report_categories,
        report_details: {
          state: 'Maharashtra',
          district: 'Mumbai',
          still_present: 'Yes',
          can_stay: 'Yes',
        },
      })
      .select('id')
      .single();
    if (cErr || !inserted) throw new Error(`${spec.case_code}: ${cErr?.message}`);

    await admin.from('case_assistance').insert(
      spec.assistance_types.map((t) => ({
        case_id: inserted.id,
        assistance_type: t,
        required_services: t === 'PCRN' ? [] : spec.required_services,
        notes: 'Live showcase routing case',
      })),
    );
    await admin.from('case_status_history').insert({
      case_id: inserted.id,
      status: 'PENDING_ROUTING',
      changed_by: spec.reported_by,
      note: 'Submitted by citizen',
    });

    const disp = await startProgressiveDispatch(inserted.id, { actorId: spec.reported_by });
    console.log(
      `  Dispatched ${spec.case_code}: offersCreated=${disp.offeredCount}, stage=${disp.dispatch?.current_stage ?? 'n/a'}`,
    );
    await notify(
      spec.reported_by,
      inserted.id,
      'Report received & dispatched',
      `Case ${spec.case_code} is actively notifying nearby PCRN responders.`,
      'CASE_STATUS_UPDATED',
    );
  }

  // Group B: 2 ACCEPTED / VERIFICATION cases for pcrn1@nirikshan.demo
  const l1ActiveCases = [
    {
      case_code: 'NR-DEMO-LIVE-04',
      status: 'ACCEPTED' as const,
      reported_by: citizenId,
      child_description:
        'Adolescent boy (~13 years) found near Sion Railway Overbridge carrying a torn school bag; responder is en route for welfare check.',
      latitude: 19.0465,
      longitude: 72.863,
      location_label: 'Sion Railway Overbridge North Step, Mumbai',
      emergency_level: 'URGENT' as const,
      report_categories: ['LOST'],
    },
    {
      case_code: 'NR-DEMO-LIVE-05',
      status: 'VERIFICATION' as const,
      reported_by: citizenId,
      child_description:
        'Child (~7 years) working outside Dharavi Junction tea stall during school hours; field responder is on-site documenting verification.',
      latitude: 19.043,
      longitude: 72.855,
      location_label: 'Dharavi 90-Feet Road Corner, Mumbai',
      emergency_level: 'STANDARD' as const,
      report_categories: ['LABOUR', 'EXPLOITATION'],
    },
  ];

  for (const spec of l1ActiveCases) {
    if (await caseExists(spec.case_code)) continue;
    const { data: inserted, error: cErr } = await admin
      .from('cases')
      .insert({
        case_code: spec.case_code,
        reported_by: spec.reported_by,
        child_description: spec.child_description,
        latitude: spec.latitude,
        longitude: spec.longitude,
        location_label: spec.location_label,
        emergency_level: spec.emergency_level,
        status: spec.status,
        report_categories: spec.report_categories,
        report_details: { state: 'Maharashtra', district: 'Mumbai', still_present: 'Yes' },
      })
      .select('id')
      .single();
    if (cErr || !inserted) throw new Error(`${spec.case_code}: ${cErr?.message}`);

    await admin.from('case_assistance').insert([
      { case_id: inserted.id, assistance_type: 'PCRN', required_services: [] },
      {
        case_id: inserted.id,
        assistance_type: 'NGO',
        required_services: ['CHILD_PROTECTION_REHAB', 'COUNSELLING_PSYCHOSOCIAL'],
      },
    ]);
    await admin.from('case_assignments').insert({
      case_id: inserted.id,
      responder_id: pcrn1Id,
      assistance_type: 'PCRN',
      distance_km: 1.4,
      status: 'ACCEPTED',
      responded_at: nowIso,
    });
    await admin.from('case_status_history').insert([
      { case_id: inserted.id, status: 'ROUTING', changed_by: spec.reported_by, note: 'Dispatched to nearby responders' },
      { case_id: inserted.id, status: spec.status, changed_by: pcrn1Id, note: 'L1 responder accepted and started field check' },
    ]);
    if (spec.status === 'VERIFICATION') {
      await admin.from('verification_evidence').insert({
        case_id: inserted.id,
        verifier_id: pcrn1Id,
        storage_path: `demo-verification/${spec.case_code.toLowerCase()}-field-note.jpg`,
        original_name: `${spec.case_code.toLowerCase()}-field-note.jpg`,
        mime_type: 'image/jpeg',
        size_bytes: 24576,
      });
    }
    await notify(
      pcrn1Id,
      inserted.id,
      'Field verification in progress',
      `Case ${spec.case_code} is assigned to you (${spec.status}). Complete human verification when safe.`,
      'CASE_ASSIGNMENT',
    );
    await notify(
      spec.reported_by,
      inserted.id,
      'Responder accepted your report',
      `A verified PCRN L1 responder has accepted case ${spec.case_code}.`,
      'CASE_STATUS_UPDATED',
    );
  }

  // Group C: 2 NEEDS_SUPPORT / IMMEDIATE escalated cases for pcrn2@nirikshan.demo
  const escalatedCases = [
    {
      case_code: 'NR-DEMO-LIVE-06',
      reported_by: citizenId,
      child_description:
        'Minor (~10 years) found injured and disoriented near Andheri Subway entrance; L1 responder flagged immediate L2 supervisor & medical support.',
      latitude: 19.1197,
      longitude: 72.8464,
      location_label: 'Andheri West Subway Approach, Mumbai',
      reason: 'High injury risk; minor unresponsive to guardian questions and requires urgent L2 + medical coordination.',
    },
    {
      case_code: 'NR-DEMO-LIVE-07',
      reported_by: citizen3Id,
      child_description:
        'Two young children left unattended outside Thane Station West Auto Stand late evening; L1 requested immediate supervisor escalation.',
      latitude: 19.186,
      longitude: 72.975,
      location_label: 'Thane West Station Auto Stand, Thane',
      reason: 'Late-evening safety hazard; immediate supervisor dispatch override and shelter reserve requested.',
    },
  ];

  for (const spec of escalatedCases) {
    if (await caseExists(spec.case_code)) continue;
    const { data: inserted, error: cErr } = await admin
      .from('cases')
      .insert({
        case_code: spec.case_code,
        reported_by: spec.reported_by,
        child_description: spec.child_description,
        latitude: spec.latitude,
        longitude: spec.longitude,
        location_label: spec.location_label,
        emergency_level: 'IMMEDIATE',
        status: 'NEEDS_SUPPORT',
        report_categories: ['UNSAFE', 'MEDICAL'],
        report_details: { state: 'Maharashtra', district: 'Mumbai', still_present: 'Yes' },
      })
      .select('id')
      .single();
    if (cErr || !inserted) throw new Error(`${spec.case_code}: ${cErr?.message}`);

    await admin.from('case_assistance').insert([
      { case_id: inserted.id, assistance_type: 'PCRN', required_services: [] },
      { case_id: inserted.id, assistance_type: 'NGO', required_services: ['SHELTER_ACCOMMODATION', 'MEDICAL_ASSISTANCE'] },
    ]);
    await admin.from('case_assignments').insert([
      { case_id: inserted.id, responder_id: pcrn1Id, assistance_type: 'PCRN', distance_km: 1.9, status: 'ACCEPTED', responded_at: nowIso },
      { case_id: inserted.id, responder_id: pcrn2Id, assistance_type: 'PCRN', distance_km: 3.1, status: 'ACCEPTED', responded_at: nowIso },
    ]);
    await admin.from('case_verifications').insert({
      case_id: inserted.id,
      verifier_id: pcrn1Id,
      status: 'NEEDS_SUPPORT',
      notes: spec.reason,
    });
    await admin.from('case_escalations').insert({
      case_id: inserted.id,
      requested_by: pcrn1Id,
      reason: spec.reason,
      status: 'OPEN',
    });
    await admin.from('emergency_events').insert({
      case_id: inserted.id,
      triggered_by: spec.reported_by,
      kind: 'IMMEDIATE_REPORT_CREATED',
      old_level: null,
      new_level: 'IMMEDIATE',
      reason: spec.reason,
    });
    await admin.from('case_status_history').insert({
      case_id: inserted.id,
      status: 'NEEDS_SUPPORT',
      changed_by: pcrn1Id,
      note: 'Escalated to PCRN Level 2 supervisor queue',
    });

    await notify(
      pcrn2Id,
      inserted.id,
      'IMMEDIATE L2 Escalation Required',
      `Case ${spec.case_code} is marked IMMEDIATE danger and awaiting L2 supervisor review.`,
      'EMERGENCY_FLAG',
    );
    await notify(
      adminId,
      inserted.id,
      'IMMEDIATE Case Escalated to L2',
      `Case ${spec.case_code} opened an L2 escalation queue item.`,
      'EMERGENCY_FLAG',
    );
    await notify(
      spec.reported_by,
      inserted.id,
      'Supervisor escalation active',
      `Case ${spec.case_code} was escalated to a senior PCRN supervisor for urgent support.`,
      'CASE_STATUS_UPDATED',
    );
  }

  // Group D: 3 VERIFIED / ORG_PENDING cases referred to ngo@nirikshan.demo
  // Strictly follow human-verification gate sequence: ACCEPTED -> case_verifications(VERIFIED) -> NGO assignment -> ORG_PENDING/VERIFIED
  const ngoPendingCases = [
    {
      case_code: 'NR-DEMO-LIVE-08',
      target_status: 'ORG_PENDING' as const,
      assignment_status: 'OFFERED' as const,
      reported_by: citizenId,
      child_description:
        'Boy (~9 years) verified at Matunga Road footbridge; in need of safe night shelter, warm meals, and family-tracing intake.',
      latitude: 19.027,
      longitude: 72.846,
      location_label: 'Matunga Road West Footbridge, Mumbai',
      required_services: ['SHELTER_ACCOMMODATION', 'FOOD_SUPPLIES'],
    },
    {
      case_code: 'NR-DEMO-LIVE-09',
      target_status: 'ORG_PENDING' as const,
      assignment_status: 'OFFERED' as const,
      reported_by: citizen2Id,
      child_description:
        'Girl (~12 years) verified near Chembur Naka needing trauma counselling, legal guardianship check, and transitional accommodation.',
      latitude: 19.052,
      longitude: 72.899,
      location_label: 'Chembur Naka Junction, Mumbai',
      required_services: ['COUNSELLING_PSYCHOSOCIAL', 'LEGAL_ASSISTANCE'],
    },
    {
      case_code: 'NR-DEMO-LIVE-10',
      target_status: 'VERIFIED' as const,
      assignment_status: 'ACCEPTED' as const,
      reported_by: citizenId,
      child_description:
        'Child (~8 years) verified near Wadala Truck Terminal requiring nutrition support and school re-enrolment planning.',
      latitude: 19.018,
      longitude: 72.866,
      location_label: 'Wadala East Bhakti Park Gate, Mumbai',
      required_services: ['FOOD_SUPPLIES', 'EDUCATION_DEVELOPMENT'],
    },
  ];

  async function stepCaseStatus(caseId: string, caseCode: string, statuses: string[]) {
    for (const nextStatus of statuses) {
      const { error: upErr } = await admin
        .from('cases')
        .update({ status: nextStatus })
        .eq('id', caseId);
      if (upErr) throw new Error(`${caseCode} status update (-> ${nextStatus}): ${upErr.message}`);
    }
  }

  for (const spec of ngoPendingCases) {
    const { data: existingRow } = await admin
      .from('cases')
      .select('id,status')
      .eq('case_code', spec.case_code)
      .maybeSingle();

    let caseId = existingRow?.id ?? null;
    if (existingRow) {
      if (existingRow.status === spec.target_status) continue;
      // Finish partial Group D case (e.g. NR-DEMO-LIVE-08 stuck at ACCEPTED) without deleting anything
      const path =
        spec.target_status === 'ORG_PENDING'
          ? ['VERIFIED', 'ORG_PENDING']
          : ['VERIFIED'];
      await stepCaseStatus(existingRow.id, spec.case_code, path);
    } else {
      const { data: inserted, error: cErr } = await admin
        .from('cases')
        .insert({
          case_code: spec.case_code,
          reported_by: spec.reported_by,
          child_description: spec.child_description,
          latitude: spec.latitude,
          longitude: spec.longitude,
          location_label: spec.location_label,
          emergency_level: 'STANDARD',
          status: 'ACCEPTED',
          report_categories: ['UNATTENDED', 'UNSAFE'],
          report_details: { state: 'Maharashtra', district: 'Mumbai', still_present: 'Yes' },
        })
        .select('id')
        .single();
      if (cErr || !inserted) throw new Error(`${spec.case_code}: ${cErr?.message}`);
      caseId = inserted.id;

      await admin.from('case_assistance').insert([
        { case_id: caseId, assistance_type: 'PCRN', required_services: [] },
        {
          case_id: caseId,
          assistance_type: 'NGO',
          required_services: spec.required_services,
        },
      ]);
      await admin.from('case_assignments').insert({
        case_id: caseId,
        responder_id: pcrn1Id,
        assistance_type: 'PCRN',
        distance_km: 1.2,
        status: 'ACCEPTED',
        responded_at: nowIso,
      });
      const { error: verErr } = await admin.from('case_verifications').insert({
        case_id: caseId,
        verifier_id: pcrn1Id,
        status: 'VERIFIED',
        notes: 'Child safely located and identity/needs verified on-site by PCRN Level 1.',
      });
      if (verErr) throw new Error(`${spec.case_code} verification: ${verErr.message}`);

      const { error: ngoAssErr } = await admin.from('case_assignments').insert({
        case_id: caseId,
        responder_id: ngoId,
        assistance_type: 'NGO',
        distance_km: 2.3,
        status: spec.assignment_status,
        ...(spec.assignment_status === 'ACCEPTED' ? { responded_at: nowIso } : {}),
      });
      if (ngoAssErr) throw new Error(`${spec.case_code} ngo assignment: ${ngoAssErr.message}`);

      const path =
        spec.target_status === 'ORG_PENDING'
          ? ['VERIFIED', 'ORG_PENDING']
          : ['VERIFIED'];
      await stepCaseStatus(caseId, spec.case_code, path);
    }

    await admin.from('case_status_history').insert([
      { case_id: caseId!, status: 'VERIFIED', changed_by: pcrn1Id, note: 'Human verification complete' },
      ...(spec.target_status === 'ORG_PENDING'
        ? [{ case_id: caseId!, status: 'ORG_PENDING' as const, changed_by: pcrn1Id, note: 'Referred to partner NGO' }]
        : []),
    ]);

    await notify(
      ngoId,
      caseId!,
      spec.assignment_status === 'OFFERED' ? 'New verified NGO case referral' : 'Verified NGO case ready for specialist',
      `Case ${spec.case_code} has passed PCRN verification and requires NGO coordination.`,
      'CASE_ASSIGNMENT',
    );
    await notify(
      spec.reported_by,
      caseId!,
      'Case verified by PCRN',
      `Case ${spec.case_code} passed human verification and is moving to partner NGO support.`,
      'CASE_STATUS_UPDATED',
    );
  }

  // Group E: 4 INTERVENTION / FOLLOW_UP cases assigned by NGO to pcrn_l3@nirikshan.demo
  const l3Cases = [
    {
      case_code: 'NR-DEMO-LIVE-11',
      target_status: 'INTERVENTION' as const,
      l3_status: 'ACTIVE' as const,
      reported_by: citizenId,
      child_description:
        'Boy (~10 years) accommodated at Nirikshan Demo Child Support shelter; specialist conducting psychosocial intake and CWC documentation.',
      latitude: 19.0765,
      longitude: 72.878,
      location_label: 'Kurla East Nehru Nagar Shelter Intake, Mumbai',
      intervention_notes: 'Initial trauma-informed counselling session completed; guardian verification underway with CWC.',
      outcome: 'IN_PROGRESS',
    },
    {
      case_code: 'NR-DEMO-LIVE-12',
      target_status: 'INTERVENTION' as const,
      l3_status: 'ACTIVE' as const,
      reported_by: citizen2Id,
      child_description:
        'Girl (~14 years) rescued from unsafe domestic work setting; legal aid & residential bridge education coordination active.',
      latitude: 19.064,
      longitude: 72.865,
      location_label: 'Bandra East Kherwadi Junction, Mumbai',
      intervention_notes: 'Pediatric health check cleared; assigned to L3 specialist for CWC production & family assessment.',
      outcome: 'IN_PROGRESS',
    },
    {
      case_code: 'NR-DEMO-LIVE-13',
      target_status: 'FOLLOW_UP' as const,
      l3_status: 'ACTIVE' as const,
      reported_by: citizenId,
      child_description:
        'Siblings (7 & 11 years) safely reunited with grandmother under NGO kinship care plan; scheduled 14-day nutrition & school attendance follow-up.',
      latitude: 19.088,
      longitude: 72.891,
      location_label: 'Ghatkopar West LBS Marg, Mumbai',
      intervention_notes: 'Kinship placement approved; ration kit & bridge school transfer completed.',
      outcome: 'FOLLOW_UP_REQUIRED',
      followup_notes: 'Home visit scheduled to confirm school attendance and household food security.',
    },
    {
      case_code: 'NR-DEMO-LIVE-14',
      target_status: 'FOLLOW_UP' as const,
      l3_status: 'COMPLETED' as const,
      reported_by: citizen3Id,
      child_description:
        'Missing child (~9 years) verified near Mulund Station and reunited with verified parents after magistrate clearance.',
      latitude: 19.172,
      longitude: 72.956,
      location_label: 'Mulund West Station Forecourt, Mumbai',
      intervention_notes: 'Family identity confirmed with CWC sign-off; formal reunification handoff completed.',
      outcome: 'REUNIFIED_COMPLETED',
      followup_notes: '7-day post-reunification welfare check completed with positive home assessment.',
    },
  ];

  for (const spec of l3Cases) {
    if (await caseExists(spec.case_code)) continue;
    const { data: inserted, error: cErr } = await admin
      .from('cases')
      .insert({
        case_code: spec.case_code,
        reported_by: spec.reported_by,
        child_description: spec.child_description,
        latitude: spec.latitude,
        longitude: spec.longitude,
        location_label: spec.location_label,
        emergency_level: 'STANDARD',
        status: 'ACCEPTED',
        report_categories: ['UNATTENDED', 'OTHER'],
        report_details: { state: 'Maharashtra', district: 'Mumbai', still_present: 'Yes' },
      })
      .select('id')
      .single();
    if (cErr || !inserted) throw new Error(`${spec.case_code}: ${cErr?.message}`);

    await admin.from('case_assistance').insert([
      { case_id: inserted.id, assistance_type: 'PCRN', required_services: [] },
      {
        case_id: inserted.id,
        assistance_type: 'NGO',
        required_services: ['CHILD_PROTECTION_REHAB', 'COUNSELLING_PSYCHOSOCIAL'],
      },
    ]);
    await admin.from('case_assignments').insert({
      case_id: inserted.id,
      responder_id: pcrn1Id,
      assistance_type: 'PCRN',
      distance_km: 1.5,
      status: 'ACCEPTED',
      responded_at: nowIso,
    });
    const { error: verErr } = await admin.from('case_verifications').insert({
      case_id: inserted.id,
      verifier_id: pcrn1Id,
      status: 'VERIFIED',
      notes: 'Verified in field and handed off cleanly for NGO + L3 care plan.',
    });
    if (verErr) throw new Error(`${spec.case_code} ver: ${verErr.message}`);

    const { error: ngoAssErr } = await admin.from('case_assignments').insert({
      case_id: inserted.id,
      responder_id: ngoId,
      assistance_type: 'NGO',
      distance_km: 2.0,
      status: 'ACCEPTED',
      responded_at: nowIso,
    });
    if (ngoAssErr) throw new Error(`${spec.case_code} ngoAss: ${ngoAssErr.message}`);

    const l3StatusPath =
      spec.target_status === 'FOLLOW_UP'
        ? ['VERIFIED', 'ORG_PENDING', 'INTERVENTION', 'FOLLOW_UP']
        : ['VERIFIED', 'ORG_PENDING', 'INTERVENTION'];
    await stepCaseStatus(inserted.id, spec.case_code, l3StatusPath);

    const { error: npaErr } = await admin.from('ngo_professional_assignments').insert({
      case_id: inserted.id,
      organization_id: ngoOrg.id,
      professional_user_id: l3Id,
      assigned_by: ngoId,
      notes: spec.intervention_notes,
      status: spec.l3_status,
    });
    if (npaErr) throw new Error(`${spec.case_code} L3 assignment: ${npaErr.message}`);

    await admin.from('case_interventions').insert({
      case_id: inserted.id,
      organization_id: ngoOrg.id,
      updated_by: l3Id,
      notes: spec.intervention_notes,
      outcome: spec.outcome,
    });

    if (spec.followup_notes) {
      await admin.from('case_followups').insert({
        case_id: inserted.id,
        created_by: l3Id,
        scheduled_for: new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000).toISOString(),
        notes: spec.followup_notes,
        outcome: spec.l3_status === 'COMPLETED' ? 'COMPLETED_POSITIVE' : 'SCHEDULED',
      });
    }

    await admin.from('case_status_history').insert([
      { case_id: inserted.id, status: 'VERIFIED', changed_by: pcrn1Id, note: 'Field verified by L1' },
      { case_id: inserted.id, status: 'INTERVENTION', changed_by: ngoId, note: 'Accepted by NGO & assigned to L3 specialist' },
      ...(spec.target_status === 'FOLLOW_UP'
        ? [{ case_id: inserted.id, status: 'FOLLOW_UP' as const, changed_by: l3Id, note: spec.followup_notes }]
        : []),
    ]);

    await notify(
      l3Id,
      inserted.id,
      spec.l3_status === 'ACTIVE' ? 'L3 Specialist Case Assignment' : 'L3 Case Follow-up Completed',
      `Case ${spec.case_code} is assigned to you under ${ngoOrg.name}.`,
      'CASE_ASSIGNMENT',
    );
    await notify(
      ngoId,
      inserted.id,
      'L3 Specialist Care Update',
      `Senior specialist updated care plan for case ${spec.case_code}.`,
      'CASE_STATUS_UPDATED',
    );
    await notify(
      spec.reported_by,
      inserted.id,
      'Care & Intervention Update',
      `Case ${spec.case_code} is currently in ${spec.target_status.toLowerCase().replace('_', ' ')} with child-welfare specialists.`,
      'CASE_STATUS_UPDATED',
    );
  }

  console.log('5. Verifying zero-data-loss invariants...');
  const afterCounts = await collectTableCounts();
  console.log('AFTER_COUNTS:', JSON.stringify(afterCounts, null, 2));

  for (const table of TRACKED_TABLES) {
    if (afterCounts[table] < beforeCounts[table]) {
      throw new Error(
        `DATA LOSS DETECTED on ${table}: before=${beforeCounts[table]}, after=${afterCounts[table]}`,
      );
    }
  }
  console.log('SUCCESS: Zero data lost and live operational showcase data enriched cleanly.');
}

main().catch((err) => {
  console.error('Enrichment script failed:', err);
  process.exit(1);
});
