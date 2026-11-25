import { Router } from 'express';
import { requireRole } from '../middleware/auth.js';
import {
  approvedOrganizationForResponder,
  latestVerificationStatuses,
} from '../services/case-access.service.js';
import {
  countPendingInvitationsForUser,
  getUserProfessionalAffiliations,
  listAuthorizedL3AssignedCaseIds,
  resolveActorEmail,
} from '../services/professional-management.service.js';
import { admin } from '../utils/supabase.js';

export const dashboardsRouter = Router();

dashboardsRouter.get('/dashboard/citizen', async (req, res) => {
  const userId = req.actor!.id;

  const [{ count: total }, { count: verified }, { count: closed }, { data: cases }] =
    await Promise.all([
      admin
        .from('cases')
        .select('*', { count: 'exact', head: true })
        .eq('reported_by', userId),
      admin
        .from('cases')
        .select('*', { count: 'exact', head: true })
        .eq('reported_by', userId)
        .in('status', ['VERIFIED', 'ORG_PENDING', 'INTERVENTION', 'FOLLOW_UP', 'CLOSED']),
      admin
        .from('cases')
        .select('*', { count: 'exact', head: true })
        .eq('reported_by', userId)
        .eq('status', 'CLOSED'),
      admin
        .from('cases')
        .select('id,created_at,case_status_history(status,created_at)')
        .eq('reported_by', userId)
        .order('created_at', { ascending: false })
        .limit(50),
    ]);

  let totalResponseMs = 0;
  let responseCount = 0;
  for (const c of cases ?? []) {
    const verifiedEvent = c.case_status_history.find(
      (h: { status: string }) =>
        h.status === 'VERIFIED' || h.status === 'INTERVENTION' || h.status === 'CLOSED',
    );
    if (verifiedEvent) {
      totalResponseMs +=
        new Date(verifiedEvent.created_at).getTime() - new Date(c.created_at).getTime();
      responseCount++;
    }
  }
  const avgResponseMinutes = responseCount
    ? Math.round(totalResponseMs / responseCount / 60000)
    : null;

  return res.json({
    submitted: total ?? 0,
    verified: verified ?? 0,
    connected: closed ?? 0,
    closed: closed ?? 0,
    avgResponseMinutes,
  });
});

dashboardsRouter.get('/dashboard/l1', requireRole('pcrn_l1', 'admin'), async (req, res) => {
  const userId = req.actor!.id;

  const [{ count: accepted }, { count: active }, { data: recentAssignments }] =
    await Promise.all([
      admin
        .from('case_assignments')
        .select('*', { count: 'exact', head: true })
        .eq('responder_id', userId)
        .eq('status', 'ACCEPTED'),
      admin
        .from('case_assignments')
        .select('*', { count: 'exact', head: true })
        .eq('responder_id', userId)
        .eq('status', 'ACCEPTED')
        .in('assistance_type', ['PCRN']),
      admin
        .from('case_assignments')
        .select('id,case_id,status,offered_at,responded_at')
        .eq('responder_id', userId)
        .order('offered_at', { ascending: false })
        .limit(50),
    ]);

  let totalResponseMs = 0;
  let responseCount = 0;
  for (const a of recentAssignments ?? []) {
    if (a.responded_at) {
      totalResponseMs += new Date(a.responded_at).getTime() - new Date(a.offered_at).getTime();
      responseCount++;
    }
  }
  const avgResponseMinutes = responseCount
    ? Math.round(totalResponseMs / responseCount / 60000)
    : null;

  return res.json({
    accepted: accepted ?? 0,
    active: active ?? 0,
    avgResponseMinutes,
  });
});

dashboardsRouter.get('/dashboard/l2', requireRole('pcrn_l2', 'admin'), async (req, res) => {
  const userId = req.actor!.id;

  const [{ count: open }, { count: inProgress }, { count: resolved }, { data: handledRows }] =
    await Promise.all([
      admin
        .from('case_escalations')
        .select('*', { count: 'exact', head: true })
        .eq('status', 'OPEN'),
      admin
        .from('case_escalations')
        .select('*', { count: 'exact', head: true })
        .eq('handled_by', userId)
        .eq('status', 'IN_PROGRESS'),
      admin
        .from('case_escalations')
        .select('*', { count: 'exact', head: true })
        .eq('handled_by', userId)
        .eq('status', 'RESOLVED'),
      admin
        .from('case_escalations')
        .select('created_at,handled_at')
        .eq('handled_by', userId)
        .not('handled_at', 'is', null)
        .order('handled_at', { ascending: false })
        .limit(50),
    ]);

  let totalMs = 0;
  let sampleCount = 0;
  for (const row of handledRows ?? []) {
    if (!row.handled_at || !row.created_at) continue;
    const diff = new Date(row.handled_at).getTime() - new Date(row.created_at).getTime();
    if (diff >= 0) {
      totalMs += diff;
      sampleCount++;
    }
  }
  const avgResponseMinutes = sampleCount > 0 ? Math.round(totalMs / sampleCount / 60000) : null;

  return res.json({
    open: open ?? 0,
    inProgress: inProgress ?? 0,
    resolved: resolved ?? 0,
    avgResponseMinutes,
  });
});

dashboardsRouter.get('/dashboard/l3', requireRole('pcrn_l3', 'admin'), async (req, res) => {
  const userId = req.actor!.id;
  const email = await resolveActorEmail(req.actor!);

  const [l3Assignments, affiliations, pendingInvitations] = await Promise.all([
    listAuthorizedL3AssignedCaseIds(userId),
    getUserProfessionalAffiliations(userId),
    countPendingInvitationsForUser(userId, email),
  ]);

  const assignedIds = l3Assignments.allAssignedCaseIds;
  let active = 0;
  let highPriority = 0;
  let completed = 0;
  let total = 0;

  if (assignedIds.length > 0) {
    const [{ data: assignedCases }, vStatuses] = await Promise.all([
      admin
        .from('cases')
        .select('id,status,emergency_level')
        .in('id', assignedIds),
      latestVerificationStatuses(assignedIds),
    ]);

    for (const c of assignedCases ?? []) {
      if (vStatuses.get(c.id) !== 'VERIFIED') continue;
      if (['VERIFIED', 'ORG_PENDING', 'INTERVENTION', 'FOLLOW_UP'].includes(c.status)) {
        active++;
        if (['IMMEDIATE', 'URGENT'].includes(c.emergency_level)) {
          highPriority++;
        }
        total++;
      } else if (c.status === 'CLOSED') {
        completed++;
        total++;
      }
    }
  }

  return res.json({
    active,
    highPriority,
    completed,
    total,
    assigned_total: l3Assignments.activeCaseIds.length,
    affiliations,
    pending_invitations_count: pendingInvitations,
  });
});

dashboardsRouter.get('/dashboard/ngo', requireRole('ngo', 'admin'), async (req, res) => {
  const userId = req.actor!.id;
  const orgId = await approvedOrganizationForResponder(userId, 'NGO');

  if (!orgId) {
    return res.json({
      newReferrals: 0,
      active: 0,
      needsAttention: 0,
      completedThisMonth: 0,
      completedAllTime: 0,
      avgResponse: null,
      areasServed: [],
    });
  }

  const startOfMonth = new Date();
  startOfMonth.setDate(1);
  startOfMonth.setHours(0, 0, 0, 0);

  const [
    { data: offeredAssignments },
    { count: active },
    { count: completedAllTime },
    { data: areas },
    { count: completedThisMonth },
  ] = await Promise.all([
    admin
      .from('case_assignments')
      .select('case_id')
      .eq('responder_id', userId)
      .eq('assistance_type', 'NGO')
      .eq('status', 'OFFERED'),
    admin
      .from('case_assignments')
      .select('*', { count: 'exact', head: true })
      .eq('responder_id', userId)
      .eq('status', 'ACCEPTED')
      .eq('assistance_type', 'NGO'),
    admin
      .from('case_interventions')
      .select('*', { count: 'exact', head: true })
      .eq('organization_id', orgId),
    admin
      .from('ngo_areas_served')
      .select('area_name')
      .eq('organization_id', orgId),
    admin
      .from('case_followups')
      .select('*', { count: 'exact', head: true })
      .eq('created_by', userId)
      .gte('created_at', startOfMonth.toISOString()),
  ]);

  const verificationStatuses = await latestVerificationStatuses(
    (offeredAssignments ?? []).map((a) => a.case_id),
  );
  const newReferrals = (offeredAssignments ?? []).filter(
    (a) => verificationStatuses.get(a.case_id) === 'VERIFIED',
  ).length;

  return res.json({
    newReferrals,
    active: active ?? 0,
    needsAttention: 0,
    completedThisMonth: completedThisMonth ?? 0,
    completedAllTime: completedAllTime ?? 0,
    avgResponse: null,
    areasServed: (areas ?? []).map((a: { area_name: string }) => a.area_name),
  });
});
