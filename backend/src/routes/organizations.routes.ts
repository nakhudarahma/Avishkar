import { Router } from 'express';
import { z } from 'zod';
import {
  ORGANIZATION_SERVICES_CATALOG,
  ORGANIZATION_SERVICE_CODES,
  isServiceCompatibleWithType,
  parseRadiusKm,
  type OrgAssistanceType,
  type OrganizationServiceCode,
} from '../config/organization-services.js';
import { requireRole } from '../middleware/auth.js';
import { getOrganizationRoutingProfile } from '../services/organization-routing.service.js';
import { rerouteStuck } from '../services/routing.service.js';
import { audit } from '../utils/audit.js';
import { notifyMany } from '../utils/notify.js';
import { sanitizeError } from '../utils/sanitize-error.js';
import { admin } from '../utils/supabase.js';
import {
  isConfirmedOutcome,
  K_ANONYMITY_THRESHOLD,
  partitionByDataSource,
} from './analytics.routes.js';

export const organizationsRouter = Router();

type MembershipCheckResult =
  | {
      ok: true;
      org: {
        id: string;
        name: string;
        organization_type: OrgAssistanceType;
        approval_status: string;
        is_active: boolean | null;
      };
    }
  | { ok: false; errorStatus: number; error: string };

async function verifyApprovedOrgMembership(
  orgId: string,
  userId: string,
  isAdmin = false,
): Promise<MembershipCheckResult> {
  const { data: org, error: orgErr } = await admin
    .from('organizations')
    .select('id,name,organization_type,approval_status,is_active')
    .eq('id', orgId)
    .maybeSingle();
  if (orgErr) return { ok: false, errorStatus: 400, error: sanitizeError(orgErr) };
  if (!org) return { ok: false, errorStatus: 404, error: 'Organization not found' };

  const typedOrg = org as {
    id: string;
    name: string;
    organization_type: OrgAssistanceType;
    approval_status: string;
    is_active: boolean | null;
  };

  if (isAdmin) {
    return { ok: true, org: typedOrg };
  }

  const { data: membership, error: memErr } = await admin
    .from('organization_members')
    .select('user_id,member_title')
    .eq('organization_id', orgId)
    .eq('user_id', userId)
    .eq('approved', true)
    .maybeSingle();
  if (memErr) return { ok: false, errorStatus: 400, error: sanitizeError(memErr) };
  if (!membership) {
    return { ok: false, errorStatus: 403, error: 'You are not an approved member of this organization' };
  }
  return { ok: true, org: typedOrg };
}

// Static route BEFORE /organizations/:orgId/...
organizationsRouter.get('/organizations/mine', async (req, res) => {
  const { data: memberships, error: memErr } = await admin
    .from('organization_members')
    .select('organization_id,member_title,approved')
    .eq('user_id', req.actor!.id)
    .eq('approved', true);
  if (memErr) return res.status(400).json({ error: sanitizeError(memErr) });
  if (!memberships || memberships.length === 0) return res.json([]);

  const ids = memberships.map((m) => m.organization_id);
  const { data: orgs, error: orgErr } = await admin
    .from('organizations')
    .select('id,name,organization_type,approval_status,created_at')
    .in('id', ids);
  if (orgErr) return res.status(400).json({ error: sanitizeError(orgErr) });

  const titleById = new Map(memberships.map((m) => [m.organization_id, m.member_title]));
  return res.json(
    (orgs ?? []).map((o) => ({
      ...o,
      member_title: titleById.get(o.id) ?? null,
    })),
  );
});

organizationsRouter.get('/organizations/services/catalog', (_req, res) => {
  return res.json(ORGANIZATION_SERVICES_CATALOG);
});

organizationsRouter.get('/organizations', async (req, res) => {
  const query =
    req.actor!.role === 'admin'
      ? admin.from('organizations').select('id,name,organization_type,approval_status,created_at')
      : admin
          .from('organizations')
          .select('id,name,organization_type,approval_status,created_at')
          .eq('approval_status', 'APPROVED');
  const { data, error } = await query.order('name');
  if (error) return res.status(400).json({ error: sanitizeError(error) });
  return res.json(data);
});

organizationsRouter.post('/organizations', async (req, res) => {
  const input = z
    .object({
      organization_type: z.enum(['NGO', 'HOSPITAL', 'POLICE']),
      name: z.string().min(2).max(200),
      address: z.string().min(2),
      state_district: z.string().min(2),
      pin_code: z.string().min(4),
      website: z.string().url().optional().or(z.literal('')),
      official_email: z.string().email(),
      official_contact: z.string().min(7),
      legal_details: z.record(z.string()).optional().default({}),
      authorized_rep: z.object({
        name: z.string().min(2),
        designation: z.string().min(2),
        email: z.string().email(),
        phone: z.string().min(7),
        id_number: z.string().min(2),
      }),
      case_capabilities: z.array(z.string()).min(1),
      response_availability: z.string().min(1),
      max_response_radius: z.string().min(1),
    })
    .safeParse(req.body);
  if (!input.success) {
    return res
      .status(400)
      .json({ error: 'Invalid organization data', details: input.error.flatten() });
  }

  const { data, error } = await admin
    .from('organizations')
    .insert({
      name: input.data.name,
      organization_type: input.data.organization_type,
      address: input.data.address,
      state_district: input.data.state_district,
      pin_code: input.data.pin_code,
      website: input.data.website || null,
      official_email: input.data.official_email,
      official_contact: input.data.official_contact,
      legal_details: input.data.legal_details,
      authorized_rep_name: input.data.authorized_rep.name,
      authorized_rep_designation: input.data.authorized_rep.designation,
      authorized_rep_email: input.data.authorized_rep.email,
      authorized_rep_phone: input.data.authorized_rep.phone,
      authorized_rep_id: input.data.authorized_rep.id_number,
      case_capabilities: input.data.case_capabilities,
      response_availability: input.data.response_availability,
      max_response_radius: input.data.max_response_radius,
      approval_status: 'PENDING',
    })
    .select('id,name,organization_type,approval_status')
    .single();
  if (error || !data) return res.status(400).json({ error: sanitizeError(error) });

  // Fixed: schema uses `member_title` (not non-existent `role`), and check errors cleanly
  if (req.actor?.id) {
    const { error: memErr } = await admin.from('organization_members').insert({
      organization_id: data.id,
      user_id: req.actor.id,
      member_title: 'Organization Admin',
      approved: true,
    });
    if (memErr) {
      await admin.from('organizations').delete().eq('id', data.id);
      return res.status(500).json({ error: 'Failed to register organization membership' });
    }
  }

  const { data: admins } = await admin
    .from('user_roles')
    .select('user_id')
    .eq('role', 'admin')
    .eq('is_active', true)
    .eq('approval_status', 'APPROVED');

  if (admins && admins.length > 0) {
    await notifyMany(
      admins.map((a) => a.user_id),
      {
        title: 'New Organization Registration',
        body: `A new ${input.data.organization_type} has registered as a partner. Verification required.`,
        type: 'ORG_REGISTRATION',
      },
    );
  }

  await audit(req.actor?.id ?? 'anonymous', 'ORGANIZATION_CREATED', 'organization', data.id);
  return res.status(201).json(data);
});

organizationsRouter.get(
  '/organizations/:orgId/routing-profile',
  requireRole('ngo', 'hospital', 'police', 'admin'),
  async (req, res) => {
    const orgId = String(req.params.orgId);
    const isAdmin = req.actor!.roles.includes('admin');
    const access = await verifyApprovedOrgMembership(orgId, req.actor!.id, isAdmin);
    if (!access.ok) {
      return res.status(access.errorStatus).json({ error: access.error });
    }

    const profile = await getOrganizationRoutingProfile(orgId, req.actor!.id);
    if (!profile) return res.status(404).json({ error: 'Organization not found' });
    return res.json(profile);
  },
);

organizationsRouter.post(
  '/organizations/:orgId/services',
  requireRole('ngo', 'hospital', 'police'),
  async (req, res) => {
    const orgId = String(req.params.orgId);
    const access = await verifyApprovedOrgMembership(orgId, req.actor!.id, false);
    if (!access.ok) {
      return res.status(access.errorStatus).json({ error: access.error });
    }

    const input = z
      .object({
        service_code: z.enum(ORGANIZATION_SERVICE_CODES),
        service_type: z.enum(['NGO', 'HOSPITAL', 'POLICE']).optional(),
        notes: z.string().trim().max(1000).optional(),
      })
      .strict()
      .safeParse(req.body);
    if (!input.success) {
      return res.status(400).json({
        error: 'Invalid service capability request',
        details: input.error.flatten(),
      });
    }

    const targetServiceType = (input.data.service_type ?? access.org.organization_type) as OrgAssistanceType;
    if (
      !isServiceCompatibleWithType(
        input.data.service_code as OrganizationServiceCode,
        targetServiceType,
      )
    ) {
      return res.status(400).json({
        error: `Service ${input.data.service_code} is not compatible with organization type ${targetServiceType}`,
      });
    }

    const { data: existing, error: existingErr } = await admin
      .from('organization_services')
      .select('id,approval_status')
      .eq('organization_id', orgId)
      .eq('service_type', targetServiceType)
      .eq('service_code', input.data.service_code)
      .maybeSingle();
    if (existingErr) return res.status(400).json({ error: sanitizeError(existingErr) });
    if (existing?.approval_status === 'APPROVED') {
      return res.status(409).json({ error: 'This service is already approved for your organization' });
    }

    const servicePayload = {
      organization_id: orgId,
      service_type: targetServiceType,
      service_code: input.data.service_code,
      approval_status: 'PENDING' as const,
      approved_by: null,
      approved_at: null,
      is_active: true,
      is_available: true,
      notes: input.data.notes ?? null,
    };

    const query = existing
      ? admin
          .from('organization_services')
          .update(servicePayload)
          .eq('id', existing.id)
          .select('id,organization_id,service_type,service_code,approval_status,is_active,is_available,notes,created_at')
          .single()
      : admin
          .from('organization_services')
          .insert(servicePayload)
          .select('id,organization_id,service_type,service_code,approval_status,is_active,is_available,notes,created_at')
          .single();

    const { data, error } = await query;
    if (error || !data) return res.status(400).json({ error: sanitizeError(error) });

    const { data: admins } = await admin
      .from('user_roles')
      .select('user_id')
      .eq('role', 'admin')
      .eq('is_active', true)
      .eq('approval_status', 'APPROVED');
    if (admins && admins.length > 0) {
      await notifyMany(
        admins.map((a) => a.user_id),
        {
          title: 'Organization service verification needed',
          body: `${access.org.name} submitted ${input.data.service_code} for approval.`,
          type: 'ORG_SERVICE_APPROVAL_REQUIRED',
        },
      );
    }

    await audit(req.actor!.id, 'ORG_SERVICE_SUBMITTED', 'organization', orgId, {
      service_id: data.id,
      service_code: input.data.service_code,
      service_type: targetServiceType,
      approval_status: 'PENDING',
    });
    return res.status(201).json(data);
  },
);

organizationsRouter.patch(
  '/organizations/:orgId/services/:serviceId',
  requireRole('ngo', 'hospital', 'police'),
  async (req, res) => {
    const orgId = String(req.params.orgId);
    const serviceId = String(req.params.serviceId);
    const access = await verifyApprovedOrgMembership(orgId, req.actor!.id, false);
    if (!access.ok) {
      return res.status(access.errorStatus).json({ error: access.error });
    }

    const input = z
      .object({
        is_available: z.boolean().optional(),
        notes: z.string().trim().max(1000).nullable().optional(),
      })
      .strict()
      .refine((v) => v.is_available !== undefined || v.notes !== undefined, {
        message: 'Provide is_available or notes to update',
      })
      .safeParse(req.body);
    if (!input.success) {
      return res.status(400).json({
        error: 'Invalid service update payload',
        details: input.error.flatten(),
      });
    }

    const { data: existing, error: fetchErr } = await admin
      .from('organization_services')
      .select('id,service_type,service_code,approval_status,is_active')
      .eq('id', serviceId)
      .eq('organization_id', orgId)
      .maybeSingle();
    if (fetchErr) return res.status(400).json({ error: sanitizeError(fetchErr) });
    if (!existing) return res.status(404).json({ error: 'Organization service not found' });

    if (input.data.is_available !== undefined && existing.approval_status !== 'APPROVED') {
      return res.status(409).json({
        error: 'Only approved services can toggle operational routing availability',
      });
    }

    const patch: Record<string, unknown> = { updated_at: new Date().toISOString() };
    if (input.data.is_available !== undefined) patch.is_available = input.data.is_available;
    if (input.data.notes !== undefined) patch.notes = input.data.notes;

    const { data, error } = await admin
      .from('organization_services')
      .update(patch)
      .eq('id', serviceId)
      .eq('organization_id', orgId)
      .select('id,organization_id,service_type,service_code,approval_status,is_active,is_available,notes,updated_at')
      .single();
    if (error || !data) return res.status(400).json({ error: sanitizeError(error) });

    await audit(req.actor!.id, 'ORG_SERVICE_AVAILABILITY_UPDATED', 'organization', orgId, {
      service_id: serviceId,
      service_code: existing.service_code,
      is_available: data.is_available,
    });

    if (data.is_available && existing.approval_status === 'APPROVED' && existing.is_active) {
      await rerouteStuck(existing.service_type);
    }
    return res.json(data);
  },
);

organizationsRouter.patch(
  '/organizations/:orgId/availability',
  requireRole('ngo', 'hospital', 'police'),
  async (req, res) => {
    const orgId = String(req.params.orgId);
    const access = await verifyApprovedOrgMembership(orgId, req.actor!.id, false);
    if (!access.ok) {
      return res.status(access.errorStatus).json({ error: access.error });
    }

    const input = z
      .object({
        is_available: z.boolean().optional(),
        operating_hours: z.string().trim().max(120).nullable().optional(),
        max_response_radius: z.string().trim().max(40).nullable().optional(),
        max_active_cases: z.number().int().positive().max(1000).nullable().optional(),
        latitude: z.number().gte(-90).lte(90).nullable().optional(),
        longitude: z.number().gte(-180).lte(180).nullable().optional(),
      })
      .strict()
      .safeParse(req.body);
    if (!input.success) {
      return res.status(400).json({
        error: 'Invalid organization availability update',
        details: input.error.flatten(),
      });
    }

    if (input.data.max_response_radius != null && !parseRadiusKm(input.data.max_response_radius)) {
      return res.status(400).json({
        error: 'max_response_radius must be a positive distance in km (e.g., "15 km")',
      });
    }

    const hasLat = input.data.latitude !== undefined;
    const hasLon = input.data.longitude !== undefined;
    if (hasLat !== hasLon || (input.data.latitude === null) !== (input.data.longitude === null)) {
      return res.status(400).json({ error: 'Both latitude and longitude must be provided together' });
    }

    const patch: Record<string, unknown> = {};
    if (input.data.is_available !== undefined) patch.is_available = input.data.is_available;
    if (input.data.operating_hours !== undefined) patch.operating_hours = input.data.operating_hours;
    if (input.data.max_response_radius !== undefined) {
      patch.max_response_radius = input.data.max_response_radius;
    }
    if (input.data.max_active_cases !== undefined) {
      patch.max_active_cases = input.data.max_active_cases;
    }
    if (input.data.latitude !== undefined && input.data.longitude !== undefined) {
      patch.latitude = input.data.latitude;
      patch.longitude = input.data.longitude;
      patch.location_updated_at = input.data.latitude === null ? null : new Date().toISOString();
    }

    if (Object.keys(patch).length === 0) {
      return res.status(400).json({ error: 'No availability fields provided' });
    }

    const { data, error } = await admin
      .from('organizations')
      .update(patch)
      .eq('id', orgId)
      .select(
        'id,name,organization_type,approval_status,is_active,is_available,operating_hours,max_response_radius,max_active_cases,latitude,longitude,location_updated_at',
      )
      .single();
    if (error || !data) return res.status(400).json({ error: sanitizeError(error) });

    await audit(req.actor!.id, 'ORG_AVAILABILITY_UPDATED', 'organization', orgId, patch);

    if (data.is_available && access.org.approval_status === 'APPROVED' && access.org.is_active !== false) {
      await rerouteStuck(access.org.organization_type);
    }
    return res.json(data);
  },
);

organizationsRouter.get('/ngo/areas', requireRole('ngo'), async (req, res) => {
  const { data: membership } = await admin
    .from('organization_members')
    .select('organization_id')
    .eq('user_id', req.actor!.id)
    .eq('approved', true)
    .maybeSingle();
  if (!membership) return res.json([]);

  const { data, error } = await admin
    .from('ngo_areas_served')
    .select('id,area_name,latitude,longitude,radius_km,created_at')
    .eq('organization_id', membership.organization_id)
    .order('area_name');
  if (error) return res.status(400).json({ error: sanitizeError(error) });
  return res.json(data);
});

organizationsRouter.post('/ngo/areas', requireRole('ngo'), async (req, res) => {
  const input = z
    .object({
      area_name: z.string().trim().min(2).max(200),
      latitude: z.number().gte(-90).lte(90).optional(),
      longitude: z.number().gte(-180).lte(180).optional(),
      radius_km: z.number().gt(0).lte(500).optional(),
    })
    .strict()
    .safeParse(req.body);
  if (!input.success) return res.status(400).json({ error: 'Area name is required' });

  const hasGeoFields = [input.data.latitude, input.data.longitude, input.data.radius_km].filter(
    (v) => v !== undefined,
  );
  if (hasGeoFields.length > 0 && hasGeoFields.length < 3) {
    return res.status(400).json({
      error: 'latitude, longitude, and radius_km must all be provided when defining a geo zone',
    });
  }

  const { data: membership } = await admin
    .from('organization_members')
    .select('organization_id')
    .eq('user_id', req.actor!.id)
    .eq('approved', true)
    .maybeSingle();
  if (!membership) {
    return res.status(403).json({ error: 'You are not a member of any organization' });
  }

  const payload =
    hasGeoFields.length === 3
      ? {
          organization_id: membership.organization_id,
          area_name: input.data.area_name,
          latitude: input.data.latitude,
          longitude: input.data.longitude,
          radius_km: input.data.radius_km,
        }
      : {
          organization_id: membership.organization_id,
          area_name: input.data.area_name,
        };

  const selectCols =
    hasGeoFields.length === 3 ? 'id,area_name,latitude,longitude,radius_km' : 'id,area_name';

  const { data, error } = await admin
    .from('ngo_areas_served')
    .upsert(payload, { onConflict: 'organization_id,area_name' })
    .select(selectCols)
    .single();
  if (error) return res.status(400).json({ error: sanitizeError(error) });

  await audit(req.actor!.id, 'NGO_AREA_ADDED', 'organization', membership.organization_id, {
    area_name: input.data.area_name,
  });
  return res.status(201).json(data);
});

organizationsRouter.delete('/ngo/areas/:areaId', requireRole('ngo'), async (req, res) => {
  const areaId = String(req.params.areaId);
  if (!z.string().uuid().safeParse(areaId).success) {
    return res.status(400).json({ error: 'Invalid area ID' });
  }

  const { data: membership } = await admin
    .from('organization_members')
    .select('organization_id')
    .eq('user_id', req.actor!.id)
    .eq('approved', true)
    .maybeSingle();
  if (!membership) {
    return res.status(403).json({ error: 'You are not a member of any organization' });
  }

  const { data: deleted, error } = await admin
    .from('ngo_areas_served')
    .delete()
    .eq('id', areaId)
    .eq('organization_id', membership.organization_id)
    .select('id,area_name')
    .maybeSingle();
  if (error) return res.status(400).json({ error: sanitizeError(error) });
  if (!deleted) return res.status(404).json({ error: 'Service area not found' });

  await audit(req.actor!.id, 'NGO_AREA_REMOVED', 'organization', membership.organization_id, {
    area_id: areaId,
    area_name: deleted.area_name,
  });
  return res.json({ deleted: true, id: areaId });
});

const orgImpactQuerySchema = z.object({
  window_days: z.coerce.number().int().min(7).max(3650).default(180),
  data_source: z.enum(['AUTO', 'DEMO', 'LIVE', 'ALL']).default('AUTO'),
});

function chunkArray<T>(items: T[], size = 200): T[][] {
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    chunks.push(items.slice(i, i + size));
  }
  return chunks;
}

/**
 * Organization-scoped operational & outcome impact summary.
 * Strictly isolated to approved members of :orgId (or admins), reusing demo/live
 * classification and confirmed-outcome rules from analytics without widening deep analytics RBAC.
 */
organizationsRouter.get(
  '/organizations/:orgId/impact',
  requireRole('ngo', 'hospital', 'police', 'admin'),
  async (req, res) => {
    const orgId = String(req.params.orgId);
    if (!z.string().uuid().safeParse(orgId).success) {
      return res.status(400).json({ error: 'Invalid organization ID' });
    }

    const parsed = orgImpactQuerySchema.safeParse(req.query);
    if (!parsed.success) {
      return res.status(400).json({ error: 'Invalid impact query parameters' });
    }
    const { window_days, data_source } = parsed.data;

    const isAdmin = req.actor!.roles.includes('admin');
    const access = await verifyApprovedOrgMembership(orgId, req.actor!.id, isAdmin);
    if (!access.ok) {
      return res.status(access.errorStatus).json({ error: access.error });
    }

    const now = new Date();
    const start = new Date(now);
    start.setDate(start.getDate() - window_days);
    const startIso = start.toISOString();
    const endIso = now.toISOString();

    const [membersRes, rpRes, byOrgAssignRes, interventionsRes, l3Res, areasRes] =
      await Promise.all([
        admin
          .from('organization_members')
          .select('user_id,member_role,authorization_status,is_active,approved')
          .eq('organization_id', orgId),
        admin.from('responder_profiles').select('user_id').eq('organization_id', orgId),
        admin
          .from('case_assignments')
          .select('id,case_id,responder_id,assistance_type,status,offered_at,responded_at,organization_id')
          .eq('organization_id', orgId)
          .gte('offered_at', startIso),
        admin
          .from('case_interventions')
          .select('id,case_id,organization_id,outcome,created_at')
          .eq('organization_id', orgId)
          .gte('created_at', startIso),
        admin
          .from('ngo_professional_assignments')
          .select('id,case_id,status,created_at')
          .eq('organization_id', orgId),
        admin
          .from('ngo_areas_served')
          .select('id,area_name,radius_km')
          .eq('organization_id', orgId)
          .order('area_name', { ascending: true }),
      ]);

    if (
      membersRes.error ||
      byOrgAssignRes.error ||
      interventionsRes.error ||
      l3Res.error ||
      areasRes.error
    ) {
      return res.status(400).json({
        error: sanitizeError(
          membersRes.error ??
            byOrgAssignRes.error ??
            interventionsRes.error ??
            l3Res.error ??
            areasRes.error,
        ),
      });
    }

    const orgUserIds = Array.from(
      new Set([
        ...(membersRes.data ?? []).map((m) => m.user_id),
        ...((rpRes.data as Array<{ user_id: string }> | null) ?? []).map((r) => r.user_id),
      ]),
    );

    type AssignmentRow = {
      id: string;
      case_id: string;
      responder_id: string;
      assistance_type: string;
      status: string;
      offered_at: string;
      responded_at: string | null;
      organization_id: string | null;
    };

    const assignMap = new Map<string, AssignmentRow>();
    for (const row of (byOrgAssignRes.data ?? []) as AssignmentRow[]) {
      assignMap.set(row.id, row);
    }

    // Legacy seeded referrals have organization_id = null and link via responder_id within this org
    if (orgUserIds.length > 0) {
      const legacyAssignRes = await admin
        .from('case_assignments')
        .select('id,case_id,responder_id,assistance_type,status,offered_at,responded_at,organization_id')
        .is('organization_id', null)
        .in('responder_id', orgUserIds)
        .eq('assistance_type', access.org.organization_type)
        .gte('offered_at', startIso);
      if (legacyAssignRes.error) {
        return res.status(400).json({ error: sanitizeError(legacyAssignRes.error) });
      }
      for (const row of (legacyAssignRes.data ?? []) as AssignmentRow[]) {
        assignMap.set(row.id, row);
      }
    }

    const allAssignments = Array.from(assignMap.values());
    const allInterventions = (interventionsRes.data ?? []) as Array<{
      id: string;
      case_id: string;
      organization_id: string | null;
      outcome: string | null;
      created_at: string;
    }>;
    const allL3Assignments = (l3Res.data ?? []) as Array<{
      id: string;
      case_id: string;
      status: string;
      created_at: string;
    }>;

    const scopedCaseIds = Array.from(
      new Set([
        ...allAssignments.map((a) => a.case_id),
        ...allInterventions.map((i) => i.case_id),
      ]),
    );

    type ScopedCaseRow = {
      id: string;
      case_code?: string | null;
      child_description?: string | null;
      status: string;
      location_label?: string | null;
      created_at: string;
    };
    type FollowupRow = {
      id: string;
      case_id: string;
      outcome: string | null;
      created_at: string;
    };

    const scopedCases: ScopedCaseRow[] = [];
    const scopedFollowups: FollowupRow[] = [];

    for (const chunk of chunkArray(scopedCaseIds, 200)) {
      const [cRes, fRes] = await Promise.all([
        admin
          .from('cases')
          .select('id,case_code,child_description,status,location_label,created_at')
          .in('id', chunk),
        admin
          .from('case_followups')
          .select('id,case_id,outcome,created_at')
          .in('case_id', chunk)
          .gte('created_at', startIso),
      ]);
      if (cRes.error) return res.status(400).json({ error: sanitizeError(cRes.error) });
      if (fRes.error) return res.status(400).json({ error: sanitizeError(fRes.error) });
      scopedCases.push(...((cRes.data ?? []) as ScopedCaseRow[]));
      scopedFollowups.push(...((fRes.data ?? []) as FollowupRow[]));
    }

    const partitioned = partitionByDataSource(scopedCases, data_source, (c) => c);
    const selectedCases = partitioned.selected;
    const visibleCaseIds = new Set(selectedCases.map((c) => c.id));

    const visibleAssignments = allAssignments.filter((a) => visibleCaseIds.has(a.case_id));
    const visibleInterventions = allInterventions.filter((i) => visibleCaseIds.has(i.case_id));
    const visibleFollowups = scopedFollowups.filter((f) => visibleCaseIds.has(f.case_id));
    const visibleL3ActiveCases = new Set(
      allL3Assignments
        .filter((l) => l.status === 'ACTIVE' && visibleCaseIds.has(l.case_id))
        .map((l) => l.case_id),
    );

    let accepted = 0;
    let declined = 0;
    let pendingOffer = 0;
    let otherStatus = 0;
    let respTotalMs = 0;
    let respCount = 0;

    for (const a of visibleAssignments) {
      if (a.status === 'ACCEPTED') accepted++;
      else if (a.status === 'DECLINED') declined++;
      else if (a.status === 'OFFERED') pendingOffer++;
      else otherStatus++;

      if (a.responded_at && a.offered_at) {
        const diff = new Date(a.responded_at).getTime() - new Date(a.offered_at).getTime();
        if (diff >= 0) {
          respTotalMs += diff;
          respCount++;
        }
      }
    }

    const avgResponseMinutes = respCount > 0 ? Math.round(respTotalMs / respCount / 60000) : null;

    const followupsByCase = new Map<string, FollowupRow[]>();
    let followupsCompleted = 0;
    for (const f of visibleFollowups) {
      if (!followupsByCase.has(f.case_id)) followupsByCase.set(f.case_id, []);
      followupsByCase.get(f.case_id)!.push(f);
      if (isConfirmedOutcome(f.outcome)) followupsCompleted++;
    }
    const followupsPending = visibleFollowups.length - followupsCompleted;

    const confirmedCaseIds = new Set<string>();
    const interventionCaseIds = new Set<string>();
    for (const inv of visibleInterventions) {
      interventionCaseIds.add(inv.case_id);
      const fuList = followupsByCase.get(inv.case_id) ?? [];
      if (isConfirmedOutcome(inv.outcome) || fuList.some((f) => isConfirmedOutcome(f.outcome))) {
        confirmedCaseIds.add(inv.case_id);
      }
    }

    let closedCases = 0;
    let closedWithoutConfirmedOutcome = 0;
    let activeCases = 0;
    for (const c of selectedCases) {
      if (c.status === 'CLOSED') {
        closedCases++;
        if (!confirmedCaseIds.has(c.id)) closedWithoutConfirmedOutcome++;
      } else if (!['NOT_VERIFIED', 'REJECTED'].includes(c.status)) {
        activeCases++;
      }
    }

    const partnerConfirmedOutcomes = confirmedCaseIds.size;
    const confirmedOutcomeRatePct =
      interventionCaseIds.size > 0
        ? Math.round((partnerConfirmedOutcomes / interventionCaseIds.size) * 100)
        : null;

    // Monthly series derived strictly from actual organization records
    const monthBuckets = new Map<
      string,
      { month: string; label: string; received: number; accepted: number; interventions: number; confirmed_outcomes: number }
    >();
    const ensureMonth = (iso: string) => {
      const d = new Date(iso);
      if (Number.isNaN(d.getTime())) return null;
      const key = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
      if (!monthBuckets.has(key)) {
        const label = d.toLocaleDateString('en-IN', { month: 'short', year: 'numeric', timeZone: 'UTC' });
        monthBuckets.set(key, {
          month: key,
          label,
          received: 0,
          accepted: 0,
          interventions: 0,
          confirmed_outcomes: 0,
        });
      }
      return monthBuckets.get(key)!;
    };

    for (const a of visibleAssignments) {
      const bucket = ensureMonth(a.offered_at);
      if (bucket) {
        bucket.received++;
        if (a.status === 'ACCEPTED') bucket.accepted++;
      }
    }
    for (const inv of visibleInterventions) {
      const bucket = ensureMonth(inv.created_at);
      if (bucket) {
        bucket.interventions++;
        const fuList = followupsByCase.get(inv.case_id) ?? [];
        if (isConfirmedOutcome(inv.outcome) || fuList.some((f) => isConfirmedOutcome(f.outcome))) {
          bucket.confirmed_outcomes++;
        }
      }
    }

    const monthlyActivity = Array.from(monthBuckets.values()).sort((x, y) =>
      x.month.localeCompare(y.month),
    );

    // Privacy-safe area distribution (k >= 5 suppression, no coordinates/child identifiers)
    const areaCounts = new Map<string, number>();
    for (const c of selectedCases) {
      const label = (c.location_label ?? '').trim() || 'Unlabeled area';
      areaCounts.set(label, (areaCounts.get(label) ?? 0) + 1);
    }
    const areaDistribution = Array.from(areaCounts.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 15)
      .map(([area, count]) => {
        const suppressed = count < K_ANONYMITY_THRESHOLD;
        return {
          area,
          count: suppressed ? null : count,
          suppressed,
        };
      });

    const orgMembers = membersRes.data ?? [];
    const authorizedL3Active = orgMembers.filter(
      (m) => m.member_role === 'pcrn_l3' && m.authorization_status === 'APPROVED' && m.is_active,
    ).length;

    res.setHeader('X-Data-Origin', partitioned.origin);
    res.setHeader('X-Demo-Count', String(partitioned.demoCount));
    res.setHeader('X-Live-Count', String(partitioned.liveCount));
    res.setHeader('X-Suppression-K', String(K_ANONYMITY_THRESHOLD));

    return res.json({
      organization: {
        id: access.org.id,
        name: access.org.name,
        organization_type: access.org.organization_type,
        approval_status: access.org.approval_status,
      },
      date_range: { from: startIso, to: endIso, window_days },
      data_origin: partitioned.origin,
      demo_count: partitioned.demoCount,
      live_count: partitioned.liveCount,
      suppression: { k: K_ANONYMITY_THRESHOLD },
      referrals: {
        received: visibleAssignments.length,
        accepted,
        declined,
        pending_offer: pendingOffer,
        other_status: otherStatus,
        avg_response_minutes: avgResponseMinutes,
      },
      team: {
        total_members: orgMembers.length,
        authorized_l3_active: authorizedL3Active,
        assigned_cases_to_l3: visibleL3ActiveCases.size,
      },
      outcomes: {
        interventions_recorded: visibleInterventions.length,
        followups_total: visibleFollowups.length,
        followups_completed: followupsCompleted,
        followups_pending: followupsPending,
        partner_confirmed_outcomes: partnerConfirmedOutcomes,
        closed_cases: closedCases,
        closed_without_confirmed_outcome: closedWithoutConfirmedOutcome,
        active_cases: activeCases,
        confirmed_outcome_rate_pct: confirmedOutcomeRatePct,
      },
      monthly_activity: monthlyActivity,
      area_distribution: areaDistribution,
      areas_served: areasRes.data ?? [],
      methodology:
        'Aggregated strictly from referrals, interventions, follow-ups, and L3 assignments scoped to your organization. Case closure alone is separated from partner-confirmed outcomes.',
      limitations:
        'Area counts below k = 5 are suppressed for child and reporter privacy. Synthetic demo records are segregated from live pilot submissions.',
    });
  },
);
