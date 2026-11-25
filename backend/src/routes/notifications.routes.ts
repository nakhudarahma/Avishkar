import { Router } from 'express';
import { z } from 'zod';
import { env } from '../config/env.js';
import { audit } from '../utils/audit.js';
import { sanitizeError } from '../utils/sanitize-error.js';
import { admin } from '../utils/supabase.js';

export const notificationsRouter = Router();

notificationsRouter.get('/realtime/config', (_req, res) => {
  const configured =
    Boolean(env.SUPABASE_URL && env.SUPABASE_PUBLISHABLE_KEY) &&
    !env.SUPABASE_URL.includes('placeholder') &&
    !env.SUPABASE_PUBLISHABLE_KEY.includes('placeholder');

  return res.json({
    enabled: configured,
    supabase_url: configured ? env.SUPABASE_URL : null,
    supabase_anon_key: configured ? env.SUPABASE_PUBLISHABLE_KEY : null,
    tables: [
      'notifications',
      'cases',
      'case_assignments',
      'case_escalations',
      'dispatch_offers',
      'dispatch_requests',
      'ngo_professional_assignments',
      'chat_messages',
      'verification_evidence',
    ],
  });
});

notificationsRouter.patch('/notifications/read-all', async (req, res) => {
  const { error } = await req
    .db!.from('notifications')
    .update({ read_at: new Date().toISOString() })
    .eq('user_id', req.actor!.id)
    .is('read_at', null);
  if (error) return res.status(400).json({ error: sanitizeError(error) });
  return res.json({ message: 'All notifications marked as read' });
});

notificationsRouter.get('/notifications/preferences', async (req, res) => {
  const { data, error } = await admin
    .from('notification_preferences')
    .select('type,enabled')
    .eq('user_id', req.actor!.id);
  if (error) return res.status(400).json({ error: sanitizeError(error) });

  const defaults = [
    { type: 'CASE_ROUTED', enabled: true },
    { type: 'CASE_VERIFIED', enabled: true },
    { type: 'CASE_CLOSED', enabled: true },
    { type: 'ESCALATION', enabled: true },
    { type: 'ASSIGNMENT', enabled: true },
    { type: 'EMERGENCY_FLAG', enabled: true },
    { type: 'L1_APPLICATION', enabled: true },
    { type: 'L2_APPLICATION', enabled: true },
    { type: 'ORG_REGISTRATION', enabled: true },
    { type: 'PROFESSIONAL_ASSIGNMENT', enabled: true },
  ];

  if (!data || data.length === 0) return res.json(defaults);

  const prefMap = new Map(data.map((p) => [p.type, p.enabled]));
  return res.json(defaults.map((d) => ({ type: d.type, enabled: prefMap.get(d.type) ?? d.enabled })));
});

notificationsRouter.post('/notifications/preferences', async (req, res) => {
  const input = z
    .object({
      preferences: z
        .array(
          z.object({
            type: z.string().min(1),
            enabled: z.boolean(),
          }),
        )
        .min(1),
    })
    .safeParse(req.body);
  if (!input.success) return res.status(400).json({ error: 'Invalid preferences data' });

  const userId = req.actor!.id;
  const rows = input.data.preferences.map((p) => ({
    user_id: userId,
    type: p.type,
    enabled: p.enabled,
  }));

  const { error } = await admin
    .from('notification_preferences')
    .upsert(rows, { onConflict: 'user_id,type' });
  if (error) return res.status(400).json({ error: sanitizeError(error) });

  await audit(userId, 'NOTIFICATION_PREFS_UPDATED', 'user', userId);
  return res.json({ message: 'Notification preferences updated' });
});

notificationsRouter.get('/notifications', async (req, res) => {
  const { data, error } = await req
    .db!.from('notifications')
    .select('id,case_id,title,body,type,read_at,created_at')
    .eq('user_id', req.actor!.id)
    .order('created_at', { ascending: false })
    .limit(100);
  if (error) return res.status(400).json({ error: sanitizeError(error) });
  return res.json(data);
});

notificationsRouter.patch('/notifications/:id/read', async (req, res) => {
  const notifId = String(req.params.id);
  const { error } = await req
    .db!.from('notifications')
    .update({ read_at: new Date().toISOString() })
    .eq('id', notifId)
    .eq('user_id', req.actor!.id)
    .is('read_at', null);
  if (error) return res.status(400).json({ error: sanitizeError(error) });
  return res.json({ id: notifId, read: true });
});
