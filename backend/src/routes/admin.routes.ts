import { Router } from 'express';
import { z } from 'zod';
import { requireRole } from '../middleware/auth.js';
import { rerouteStuck, routeInitialPcrn } from '../services/routing.service.js';
import { audit } from '../utils/audit.js';
import { sanitizeError } from '../utils/sanitize-error.js';
import { admin } from '../utils/supabase.js';

export const adminRouter = Router();
adminRouter.use('/admin', requireRole('admin'));

adminRouter.get('/admin/overview', async (_req, res) => {
  const [{ count: total }, { count: active }, { count: closed }] = await Promise.all([
    admin.from('cases').select('*', { count: 'exact', head: true }),
    admin
      .from('cases')
      .select('*', { count: 'exact', head: true })
      .not('status', 'in', '(CLOSED,NOT_VERIFIED,CANCELLED)'),
    admin.from('cases').select('*', { count: 'exact', head: true }).eq('status', 'CLOSED'),
  ]);
  return res.json({
    total_cases: total ?? 0,
    active_cases: active ?? 0,
    resolved_cases: closed ?? 0,
  });
});

adminRouter.get('/admin/users', async (_req, res) => {
  const { data, error } = await admin
    .from('user_roles')
    .select('user_id,role,is_active,approval_status,approved_by,approved_at,created_at')
    .order('created_at', { ascending: false });
  if (error) return res.status(400).json({ error: sanitizeError(error) });
  return res.json(data);
});

// Static paths BEFORE /admin/users/:userId/...
adminRouter.get('/admin/users/search', async (req, res) => {
  const rawQ = typeof req.query.q === 'string' ? req.query.q : '';
  const q = rawQ.replace(/[,()%]/g, ' ').trim();
  const role = typeof req.query.role === 'string' ? req.query.role : undefined;
  const limit = Math.min(Number(req.query.limit) || 50, 200);

  if (!q && !role) {
    return res.status(400).json({ error: 'Provide a search query (q) or role filter' });
  }

  let query = admin
    .from('user_roles')
    .select('user_id,role,is_active,approval_status,created_at');

  if (role) {
    query = query.eq('role', role);
  }

  if (q) {
    const { data: profileMatches } = await admin
      .from('profiles')
      .select('id')
      .or(`full_name.ilike.%${q}%,mobile_number.ilike.%${q}%`)
      .limit(limit);

    const profileIds = (profileMatches ?? []).map((p: { id: string }) => p.id);
    if (profileIds.length > 0) {
      query = query.in('user_id', profileIds);
    } else if (/^[0-9a-f-]{36}$/i.test(q)) {
      query = query.eq('user_id', q);
    } else {
      return res.json([]);
    }
  }

  const { data, error } = await query.order('created_at', { ascending: false }).limit(limit);
  if (error) return res.status(400).json({ error: sanitizeError(error) });

  const userIds = (data ?? []).map((r) => r.user_id);
  const { data: profiles } = await admin
    .from('profiles')
    .select('id,full_name,mobile_number')
    .in('id', userIds);

  const profileMap = new Map(
    (profiles ?? []).map((p: { id: string; full_name?: string; mobile_number?: string }) => [p.id, p]),
  );
  const enriched = (data ?? []).map((r) => ({
    ...r,
    full_name: profileMap.get(r.user_id)?.full_name ?? null,
    mobile_number: profileMap.get(r.user_id)?.mobile_number ?? null,
  }));

  return res.json(enriched);
});

adminRouter.post('/admin/users/batch-approval', async (req, res) => {
  const input = z
    .object({
      decisions: z
        .array(
          z.object({
            user_id: z.string().uuid(),
            role: z.enum(['pcrn_l1', 'pcrn_l2', 'pcrn_l3', 'ngo', 'hospital', 'police']),
            approval_status: z.enum(['APPROVED', 'REJECTED']),
          }),
        )
        .min(1)
        .max(50),
    })
    .safeParse(req.body);
  if (!input.success) {
    return res.status(400).json({ error: 'Invalid batch data', details: input.error.flatten() });
  }

  const results = [];
  for (const d of input.data.decisions) {
    const { error } = await admin
      .from('user_roles')
      .update({
        approval_status: d.approval_status,
        is_active: d.approval_status === 'APPROVED',
        approved_by: req.actor!.id,
        approved_at: new Date().toISOString(),
      })
      .eq('user_id', d.user_id)
      .eq('role', d.role)
      .eq('approval_status', 'PENDING')
      .select('user_id,role,approval_status')
      .single();

    results.push({
      user_id: d.user_id,
      role: d.role,
      success: !error,
      error: error ? sanitizeError(error) : null,
    });

    if (!error) {
      await admin.from('responder_profiles').upsert(
        {
          user_id: d.user_id,
          approved: d.approval_status === 'APPROVED',
          active: d.approval_status === 'APPROVED',
        },
        { onConflict: 'user_id' },
      );
    }
  }

  await audit(req.actor!.id, 'BATCH_APPROVAL', 'user', null, { decisions: input.data.decisions });
  return res.json({ results });
});

adminRouter.patch('/admin/users/:userId/approval', async (req, res) => {
  const userId = String(req.params.userId);
  const input = z
    .object({
      role: z.enum(['pcrn_l1', 'pcrn_l2', 'pcrn_l3', 'ngo', 'hospital', 'police']),
      approval_status: z.enum(['APPROVED', 'REJECTED', 'SUSPENDED']),
      is_active: z.boolean().default(true),
    })
    .safeParse(req.body);
  if (!input.success) return res.status(400).json({ error: 'Invalid approval decision' });

  const { data, error } = await admin
    .from('user_roles')
    .update({
      approval_status: input.data.approval_status,
      is_active: input.data.is_active,
      approved_by: req.actor!.id,
      approved_at: new Date().toISOString(),
    })
    .eq('user_id', userId)
    .eq('role', input.data.role)
    .select('user_id,role,is_active,approval_status,approved_at')
    .single();
  if (error) return res.status(400).json({ error: sanitizeError(error) });

  await admin.from('responder_profiles').upsert(
    {
      user_id: userId,
      approved: input.data.approval_status === 'APPROVED',
      active: input.data.is_active,
    },
    { onConflict: 'user_id' },
  );

  await audit(req.actor!.id, 'USER_ROLE_APPROVED', 'user', userId, input.data);
  return res.json(data);
});

adminRouter.post('/admin/users/:userId/roles', async (req, res) => {
  const userId = String(req.params.userId);
  const input = z
    .object({
      role: z.enum([
        'citizen',
        'pcrn_l1',
        'pcrn_l2',
        'pcrn_l3',
        'ngo',
        'hospital',
        'police',
        'admin',
      ]),
      approval_status: z.enum(['APPROVED', 'REJECTED', 'SUSPENDED', 'PENDING']).default('APPROVED'),
      is_active: z.boolean().default(true),
    })
    .safeParse(req.body);
  if (!input.success) {
    return res.status(400).json({ error: 'Invalid role data', details: input.error.flatten() });
  }

  const { data, error } = await admin
    .from('user_roles')
    .upsert(
      {
        user_id: userId,
        role: input.data.role,
        approval_status: input.data.approval_status,
        is_active: input.data.is_active,
        approved_by: req.actor!.id,
        approved_at: new Date().toISOString(),
      },
      { onConflict: 'user_id,role' },
    )
    .select('user_id,role,is_active,approval_status,approved_at')
    .single();
  if (error) return res.status(400).json({ error: sanitizeError(error) });

  if (['pcrn_l1', 'pcrn_l2', 'pcrn_l3'].includes(input.data.role)) {
    await admin.from('responder_profiles').upsert(
      {
        user_id: userId,
        approved: input.data.approval_status === 'APPROVED',
        active: input.data.is_active,
      },
      { onConflict: 'user_id' },
    );
  }

  await audit(req.actor!.id, 'USER_ROLE_ASSIGNED', 'user', userId, input.data);
  return res.json(data);
});

adminRouter.delete('/admin/users/:userId/roles/:role', async (req, res) => {
  const userId = String(req.params.userId);
  const role = String(req.params.role);

  if (role === 'admin') {
    const { count, error: countErr } = await admin
      .from('user_roles')
      .select('*', { count: 'exact', head: true })
      .eq('role', 'admin')
      .eq('is_active', true)
      .eq('approval_status', 'APPROVED');
    if (countErr) return res.status(400).json({ error: sanitizeError(countErr) });
    if ((count ?? 0) <= 1) {
      return res.status(409).json({ error: 'Cannot revoke the last active administrator role' });
    }
  }

  const { error } = await admin
    .from('user_roles')
    .delete()
    .eq('user_id', userId)
    .eq('role', role);
  if (error) return res.status(400).json({ error: sanitizeError(error) });

  await audit(req.actor!.id, 'USER_ROLE_REVOKED', 'user', userId, { role });
  return res.json({ user_id: userId, role, revoked: true });
});

adminRouter.get('/admin/users/:userId/roles', async (req, res) => {
  const userId = String(req.params.userId);
  const { data, error } = await admin
    .from('user_roles')
    .select('user_id,role,is_active,approval_status,approved_by,approved_at,created_at')
    .eq('user_id', userId)
    .order('created_at', { ascending: false });
  if (error) return res.status(400).json({ error: sanitizeError(error) });
  return res.json(data);
});

adminRouter.patch('/admin/organizations/:organizationId/approval', async (req, res) => {
  const organizationId = String(req.params.organizationId);
  const input = z
    .object({
      approval_status: z.enum(['APPROVED', 'REJECTED', 'SUSPENDED']),
      is_active: z.boolean().optional(),
    })
    .safeParse(req.body);
  if (!input.success) return res.status(400).json({ error: 'Invalid organization decision' });

  const patch: Record<string, unknown> = {
    approval_status: input.data.approval_status,
    approved_by: req.actor!.id,
    approved_at: new Date().toISOString(),
  };
  if (input.data.is_active !== undefined) {
    patch.is_active = input.data.is_active;
  }

  const { data, error } = await admin
    .from('organizations')
    .update(patch)
    .eq('id', organizationId)
    .select('id,name,organization_type,approval_status,is_active')
    .single();
  if (error) return res.status(400).json({ error: sanitizeError(error) });

  await audit(req.actor!.id, 'ORGANIZATION_APPROVED', 'organization', organizationId, input.data);
  return res.json(data);
});

adminRouter.patch(
  '/admin/organizations/:organizationId/services/:serviceId/approval',
  async (req, res) => {
    const organizationId = String(req.params.organizationId);
    const serviceId = String(req.params.serviceId);
    const input = z
      .object({
        approval_status: z.enum(['APPROVED', 'REJECTED', 'SUSPENDED']),
        is_active: z.boolean().optional(),
      })
      .strict()
      .safeParse(req.body);
    if (!input.success) return res.status(400).json({ error: 'Invalid service approval decision' });

    const patch: Record<string, unknown> = {
      approval_status: input.data.approval_status,
      approved_by: req.actor!.id,
      approved_at: new Date().toISOString(),
    };
    if (input.data.is_active !== undefined) {
      patch.is_active = input.data.is_active;
    }

    const { data, error } = await admin
      .from('organization_services')
      .update(patch)
      .eq('id', serviceId)
      .eq('organization_id', organizationId)
      .select('id,organization_id,service_type,service_code,approval_status,is_active,is_available,approved_at')
      .maybeSingle();
    if (error) return res.status(400).json({ error: sanitizeError(error) });
    if (!data) return res.status(404).json({ error: 'Organization service not found' });

    await audit(req.actor!.id, 'ORG_SERVICE_APPROVAL_UPDATED', 'organization', organizationId, {
      service_id: serviceId,
      service_code: data.service_code,
      approval_status: data.approval_status,
    });

    if (data.approval_status === 'APPROVED' && data.is_active !== false && data.is_available !== false) {
      await rerouteStuck(data.service_type);
    }
    return res.json(data);
  },
);

adminRouter.get('/admin/cases', async (req, res) => {
  const status = typeof req.query.status === 'string' ? req.query.status : undefined;
  let query = admin
    .from('cases')
    .select('id,case_code,status,emergency_level,location_label,created_at,updated_at')
    .order('created_at', { ascending: false });
  if (status) query = query.eq('status', status);
  const { data, error } = await query.limit(500);
  if (error) return res.status(400).json({ error: sanitizeError(error) });
  return res.json(data);
});

adminRouter.post('/admin/cases', async (req, res) => {
  const input = z
    .object({
      child_description: z.string().min(10).max(5000),
      latitude: z.number().gte(-90).lte(90),
      longitude: z.number().gte(-180).lte(180),
      location_label: z.string().max(300).optional(),
      emergency_level: z.enum(['STANDARD', 'URGENT', 'IMMEDIATE']).default('STANDARD'),
      assistance_types: z
        .array(z.enum(['PCRN', 'NGO', 'HOSPITAL', 'POLICE']))
        .min(1)
        .refine((types) => types.includes('PCRN'), {
          message: 'PCRN assistance is required so a trained responder can verify the report',
        }),
      assistance_notes: z.string().max(2000).optional(),
      reported_by: z.string().uuid().optional(),
    })
    .safeParse(req.body);
  if (!input.success) {
    return res.status(400).json({ error: 'Invalid case data', details: input.error.flatten() });
  }

  const reporterId = input.data.reported_by || req.actor!.id;

  const { data: c, error } = await admin
    .from('cases')
    .insert({
      reported_by: reporterId,
      child_description: input.data.child_description,
      latitude: input.data.latitude,
      longitude: input.data.longitude,
      location_label: input.data.location_label,
      emergency_level: input.data.emergency_level,
      status: 'PENDING_ROUTING',
    })
    .select('id,case_code,status,created_at')
    .single();
  if (error || !c) return res.status(400).json({ error: sanitizeError(error) });

  await admin.from('case_assistance').insert(
    input.data.assistance_types.map((assistance_type) => ({
      case_id: c.id,
      assistance_type,
      notes: input.data.assistance_notes,
    })),
  );

  await admin.from('case_status_history').insert({
    case_id: c.id,
    status: 'PENDING_ROUTING',
    changed_by: req.actor!.id,
    note: 'Admin-created case',
  });

  await routeInitialPcrn(c.id);
  await audit(req.actor!.id, 'ADMIN_CASE_CREATED', 'case', c.id);

  return res.status(201).json(c);
});

adminRouter.get('/admin/audit-logs', async (_req, res) => {
  const { data, error } = await admin
    .from('audit_logs')
    .select('id,actor_id,action,entity_type,entity_id,metadata,created_at')
    .order('created_at', { ascending: false })
    .limit(500);
  if (error) return res.status(400).json({ error: sanitizeError(error) });
  return res.json(data);
});

adminRouter.get('/admin/access-logs', async (_req, res) => {
  const { data, error } = await admin
    .from('access_logs')
    .select('id,actor_id,action,resource_type,resource_id,metadata,created_at')
    .order('created_at', { ascending: false })
    .limit(500);
  if (error) return res.status(400).json({ error: sanitizeError(error) });
  return res.json(data);
});

adminRouter.get('/admin/analytics', async (_req, res) => {
  const [{ data: statuses }, { data: assistance }, { data: verifications }] = await Promise.all([
    admin.from('cases').select('status'),
    admin.from('case_assistance').select('assistance_type'),
    admin.from('case_verifications').select('status'),
  ]);
  const count = (rows: unknown[] | null, key: string) =>
    Object.entries(
      (rows ?? []).reduce<Record<string, number>>((a, r) => {
        const k = String((r as Record<string, unknown>)[key]);
        a[k] = (a[k] ?? 0) + 1;
        return a;
      }, {}),
    );
  return res.json({
    case_statuses: count(statuses, 'status'),
    assistance_types: count(assistance, 'assistance_type'),
    verification_outcomes: count(verifications, 'status'),
  });
});

