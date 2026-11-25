import { randomUUID } from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import { env } from '../config/env.js';
import { requireRole } from '../middleware/auth.js';
import { audit } from '../utils/audit.js';
import {
  countPendingInvitationsForUser,
  getUserProfessionalAffiliations,
  resolveActorEmail,
} from '../services/professional-management.service.js';
import { notifyMany } from '../utils/notify.js';
import { sanitizeError } from '../utils/sanitize-error.js';
import { admin } from '../utils/supabase.js';
import { avatarUpload, hasValidMediaMagicBytes } from '../utils/upload.js';

export const profileRouter = Router();

// L1 Registration — Verified Citizen Application
profileRouter.post('/l1/register', requireRole('citizen'), async (req, res) => {
  const input = z
    .object({
      id_type: z.enum(['Aadhaar', 'Other Government-Issued ID']),
      id_number: z.string().min(4),
      motivation: z.string().min(2).max(500),
      availability: z.array(z.enum(['Morning', 'Afternoon', 'Evening', 'Night'])).min(1),
      response_radius_km: z.number().min(1).max(50),
      emergency_contact: z.object({
        name: z.string().min(2),
        relationship: z.string().min(2),
        phone: z.string().min(7),
      }),
      code_of_conduct_accepted: z.literal(true),
    })
    .safeParse(req.body);
  if (!input.success) {
    return res
      .status(400)
      .json({ error: 'Invalid L1 registration data', details: input.error.flatten() });
  }

  const userId = req.actor!.id;

  const { data: existing } = await admin
    .from('user_roles')
    .select('user_id,approval_status')
    .eq('user_id', userId)
    .eq('role', 'pcrn_l1')
    .maybeSingle();

  if (existing && existing.approval_status === 'APPROVED') {
    return res.status(409).json({ error: 'You are already a verified L1 responder' });
  }
  if (existing && existing.approval_status === 'PENDING') {
    return res.status(409).json({ error: 'Your L1 application is already pending review' });
  }

  const { error: rpErr } = await admin.from('responder_profiles').upsert(
    {
      user_id: userId,
      id_type: input.data.id_type,
      id_number: input.data.id_number,
      motivation: input.data.motivation,
      availability: input.data.availability,
      response_radius_km: input.data.response_radius_km,
      emergency_contact_name: input.data.emergency_contact.name,
      emergency_contact_relationship: input.data.emergency_contact.relationship,
      emergency_contact_phone: input.data.emergency_contact.phone,
    },
    { onConflict: 'user_id' },
  );
  if (rpErr) {
    return res.status(400).json({ error: sanitizeError(rpErr) });
  }

  const { error: roleErr } = await admin
    .from('user_roles')
    .upsert(
      { user_id: userId, role: 'pcrn_l1', is_active: false, approval_status: 'PENDING' },
      { onConflict: 'user_id,role' },
    );
  if (roleErr) {
    return res.status(500).json({ error: 'Failed to submit L1 application' });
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
        title: 'New L1 Application',
        body: 'A citizen has applied for Level 1 verification. Review required.',
        type: 'L1_APPLICATION',
      },
    );
  }

  await audit(userId, 'L1_APPLICATION_SUBMITTED', 'user', userId);
  return res
    .status(201)
    .json({ message: 'L1 application submitted. A coordinator will review your application.' });
});

// L2 Registration — Certified Community Responder
profileRouter.post('/l2/register', requireRole('pcrn_l1'), async (req, res) => {
  const input = z
    .object({
      skills: z.array(z.string()).min(1),
      has_training: z.boolean(),
      training_areas: z.array(z.string()).optional().default([]),
      certification_name: z.string().optional().default(''),
      certification_org: z.string().optional().default(''),
      certification_date: z.string().optional().default(''),
      assessment_score: z.number().min(0).max(100),
      code_of_conduct_accepted: z.literal(true),
    })
    .safeParse(req.body);
  if (!input.success) {
    return res
      .status(400)
      .json({ error: 'Invalid L2 registration data', details: input.error.flatten() });
  }

  if (input.data.assessment_score < 80) {
    return res.status(400).json({ error: 'Assessment score must be 80% or higher to proceed' });
  }

  const userId = req.actor!.id;

  const { data: existing } = await admin
    .from('user_roles')
    .select('user_id,approval_status')
    .eq('user_id', userId)
    .eq('role', 'pcrn_l2')
    .maybeSingle();

  if (existing && existing.approval_status === 'APPROVED') {
    return res.status(409).json({ error: 'You are already a certified L2 responder' });
  }
  if (existing && existing.approval_status === 'PENDING') {
    return res.status(409).json({ error: 'Your L2 application is already pending review' });
  }

  const { error: rpErr } = await admin.from('responder_profiles').upsert(
    {
      user_id: userId,
      skills: input.data.skills,
      has_training: input.data.has_training,
      training_areas: input.data.training_areas,
      certification_name: input.data.certification_name,
      certification_org: input.data.certification_org,
      certification_date: input.data.certification_date,
      assessment_score: input.data.assessment_score,
    },
    { onConflict: 'user_id' },
  );
  if (rpErr) {
    return res.status(400).json({ error: sanitizeError(rpErr) });
  }

  const { error: roleErr } = await admin
    .from('user_roles')
    .upsert(
      { user_id: userId, role: 'pcrn_l2', is_active: false, approval_status: 'PENDING' },
      { onConflict: 'user_id,role' },
    );
  if (roleErr) {
    return res.status(500).json({ error: 'Failed to submit L2 application' });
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
        title: 'New L2 Application',
        body: 'An L1 responder has applied for Level 2 certification. Training and assessment review required.',
        type: 'L2_APPLICATION',
      },
    );
  }

  await audit(userId, 'L2_APPLICATION_SUBMITTED', 'user', userId);
  return res.status(201).json({
    message: 'L2 application submitted. A coordinator will review your training and certification.',
  });
});

// Current User Profile (multi-role safe)
profileRouter.get('/profile', async (req, res) => {
  const userId = req.actor!.id;

  const [
    { data: profile, error: profErr },
    { data: responder },
    { data: roleRows },
    resolvedEmail,
    affiliations,
  ] = await Promise.all([
    admin
      .from('profiles')
      .select('id,full_name,mobile_number,dob,city_district,state,avatar_url,created_at')
      .eq('id', userId)
      .maybeSingle(),
    admin
      .from('responder_profiles')
      .select(
        'organization_id,response_radius_km,active,approved,id_type,motivation,availability,emergency_contact_name,emergency_contact_relationship,skills,has_training,training_areas,certification_name,certification_org,certification_date,assessment_score',
      )
      .eq('user_id', userId)
      .maybeSingle(),
    admin
      .from('user_roles')
      .select('role,is_active,approval_status,approved_at,created_at')
      .eq('user_id', userId),
    resolveActorEmail(req.actor!),
    getUserProfessionalAffiliations(userId),
  ]);

  if (profErr) return res.status(400).json({ error: sanitizeError(profErr) });
  if (!profile) return res.status(404).json({ error: 'Profile not found' });

  const email = resolvedEmail ?? req.actor!.email ?? '';
  const pendingInvitationsCount = await countPendingInvitationsForUser(userId, email);

  let avatarSignedUrl: string | null = null;
  if (profile.avatar_url) {
    const { data: signed } = await admin.storage
      .from(env.STORAGE_BUCKET)
      .createSignedUrl(profile.avatar_url, env.SIGNED_URL_TTL_SECONDS);
    avatarSignedUrl = signed?.signedUrl ?? null;
  }

  const initials = (profile.full_name || '')
    .split(' ')
    .filter(Boolean)
    .map((n: string) => n[0])
    .join('')
    .toUpperCase()
    .slice(0, 2);

  return res.json({
    id: profile.id,
    name: profile.full_name,
    initials,
    email,
    mobile: profile.mobile_number,
    dob: profile.dob,
    city: profile.city_district,
    state: profile.state,
    joined: profile.created_at,
    role: req.actor!.role,
    roles: req.actor!.roles,
    role_statuses: (roleRows ?? []).map((r) => ({
      role: r.role,
      is_active: Boolean(r.is_active),
      approval_status: r.approval_status,
      approved_at: r.approved_at ?? null,
      created_at: r.created_at ?? null,
    })),
    verified: req.actor!.roles.length > 0,
    avatar_url: avatarSignedUrl,
    professional_affiliations: affiliations,
    pending_invitations_count: pendingInvitationsCount,
    responder: responder
      ? {
          organization_id: responder.organization_id,
          response_radius_km: responder.response_radius_km,
          active: responder.active,
          approved: responder.approved,
          id_type: responder.id_type ?? null,
          motivation: responder.motivation ?? null,
          availability: responder.availability ?? null,
          emergency_contact_name: responder.emergency_contact_name ?? null,
          emergency_contact_relationship: responder.emergency_contact_relationship ?? null,
          skills: responder.skills ?? null,
          has_training: responder.has_training ?? null,
          training_areas: responder.training_areas ?? null,
          certification_name: responder.certification_name ?? null,
          certification_org: responder.certification_org ?? null,
          certification_date: responder.certification_date ?? null,
          assessment_score: responder.assessment_score ?? null,
        }
      : null,
  });
});

profileRouter.patch('/profile', async (req, res) => {
  const input = z
    .object({
      full_name: z.string().min(2).max(200).optional(),
      mobile_number: z.string().min(7).max(20).optional(),
      dob: z.string().min(1).optional(),
      city_district: z.string().min(2).max(200).optional(),
      state: z.string().min(2).max(200).optional(),
      response_radius_km: z.number().min(1).max(50).optional(),
    })
    .safeParse(req.body);
  if (!input.success) {
    return res.status(400).json({ error: 'Invalid profile data', details: input.error.flatten() });
  }

  const userId = req.actor!.id;
  const updates: Record<string, string> = {};
  if (input.data.full_name) updates.full_name = input.data.full_name;
  if (input.data.mobile_number) updates.mobile_number = input.data.mobile_number;
  if (input.data.dob) updates.dob = input.data.dob;
  if (input.data.city_district) updates.city_district = input.data.city_district;
  if (input.data.state) updates.state = input.data.state;

  const hasRadiusUpdate = input.data.response_radius_km !== undefined;
  if (Object.keys(updates).length === 0 && !hasRadiusUpdate) {
    return res.status(400).json({ error: 'No fields to update' });
  }

  if (Object.keys(updates).length > 0) {
    const { error } = await req.db!.from('profiles').update(updates).eq('id', userId);
    if (error) return res.status(400).json({ error: sanitizeError(error) });
  }

  if (hasRadiusUpdate) {
    const { data: existingResponder } = await admin
      .from('responder_profiles')
      .select('user_id')
      .eq('user_id', userId)
      .maybeSingle();
    if (existingResponder) {
      const { error: rpErr } = await admin
        .from('responder_profiles')
        .update({ response_radius_km: input.data.response_radius_km! })
        .eq('user_id', userId);
      if (rpErr) return res.status(400).json({ error: sanitizeError(rpErr) });
    }
  }

  await audit(userId, 'PROFILE_UPDATED', 'profile', userId);
  return res.json({ message: 'Profile updated successfully' });
});

profileRouter.post('/profile/avatar', avatarUpload.single('file'), async (req, res) => {
  if (!req.file) {
    return res.status(400).json({ error: 'Image file required (JPEG, PNG, or WebP)' });
  }
  if (!hasValidMediaMagicBytes(req.file.buffer, req.file.mimetype)) {
    return res.status(400).json({ error: 'Invalid or corrupted image file signature' });
  }

  const userId = req.actor!.id;
  const path = `${userId}/avatars/${randomUUID()}`;

  const up = await admin.storage
    .from(env.STORAGE_BUCKET)
    .upload(path, req.file.buffer, { contentType: req.file.mimetype, upsert: false });
  if (up.error) return res.status(400).json({ error: 'Avatar upload failed' });

  const { data: signed } = await admin.storage
    .from(env.STORAGE_BUCKET)
    .createSignedUrl(path, 86400);

  const { error: updateErr } = await admin
    .from('profiles')
    .update({ avatar_url: path })
    .eq('id', userId);
  if (updateErr) {
    await admin.storage.from(env.STORAGE_BUCKET).remove([path]);
    return res.status(400).json({ error: 'Failed to save avatar' });
  }

  await audit(userId, 'AVATAR_UPDATED', 'profile', userId);
  return res.json({ avatar_url: signed?.signedUrl ?? path, storage_path: path });
});

profileRouter.delete('/profile/avatar', async (req, res) => {
  const userId = req.actor!.id;

  const { data: profile } = await admin
    .from('profiles')
    .select('avatar_url')
    .eq('id', userId)
    .maybeSingle();

  if (profile?.avatar_url) {
    await admin.storage.from(env.STORAGE_BUCKET).remove([profile.avatar_url]).catch(() => {});
  }

  const { error } = await admin
    .from('profiles')
    .update({ avatar_url: null })
    .eq('id', userId);
  if (error) return res.status(400).json({ error: sanitizeError(error) });

  await audit(userId, 'AVATAR_REMOVED', 'profile', userId);
  return res.json({ message: 'Avatar removed' });
});

// Training & Credentials
profileRouter.get('/training/modules', async (req, res) => {
  const role = req.actor!.role;
  const { data, error } = await admin
    .from('training_modules')
    .select('id,title,description')
    .or(`role_filter.eq.${role},role_filter.eq.all`);
  if (error) return res.status(400).json({ error: sanitizeError(error) });
  return res.json(data);
});

profileRouter.get('/training/modules/:moduleId', async (req, res) => {
  const moduleId = String(req.params.moduleId);

  const { data, error } = await admin
    .from('training_modules')
    .select('id,title,description,content,role_filter,duration_minutes,created_at')
    .eq('id', moduleId)
    .maybeSingle();
  if (error) return res.status(400).json({ error: sanitizeError(error) });
  if (!data) return res.status(404).json({ error: 'Training module not found' });

  const { data: progress } = await admin
    .from('user_training_progress')
    .select('status,completed_at')
    .eq('user_id', req.actor!.id)
    .eq('module_id', moduleId)
    .maybeSingle();

  return res.json({
    ...data,
    progress: progress ?? { status: 'pending', completed_at: null },
  });
});

profileRouter.get('/training/progress', async (req, res) => {
  const { data, error } = await admin
    .from('user_training_progress')
    .select('module_id,status,completed_at')
    .eq('user_id', req.actor!.id);
  if (error) return res.status(400).json({ error: sanitizeError(error) });
  return res.json(data);
});

profileRouter.post('/training/progress', async (req, res) => {
  const input = z
    .object({
      module_id: z.string().uuid(),
      status: z.enum(['pending', 'in_progress', 'completed']),
    })
    .safeParse(req.body);
  if (!input.success) return res.status(400).json({ error: 'Invalid training progress data' });

  const { data, error } = await admin
    .from('user_training_progress')
    .upsert(
      {
        user_id: req.actor!.id,
        module_id: input.data.module_id,
        status: input.data.status,
        completed_at: input.data.status === 'completed' ? new Date().toISOString() : null,
      },
      { onConflict: 'user_id,module_id' },
    )
    .select('module_id,status,completed_at')
    .single();
  if (error) return res.status(400).json({ error: sanitizeError(error) });
  return res.status(201).json(data);
});

profileRouter.get('/credentials', async (req, res) => {
  const { data, error } = await admin
    .from('user_credentials')
    .select('id,credential_type,title,note,tone,status,created_at')
    .eq('user_id', req.actor!.id)
    .order('created_at', { ascending: false });
  if (error) return res.status(400).json({ error: sanitizeError(error) });
  return res.json(data);
});
