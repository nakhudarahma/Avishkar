import type { NextFunction, Request, Response } from 'express';
import { RESPONDER_ROLES, ROLE_PRIORITY } from '../config/constants.js';
import type { Role } from '../types/index.js';
import { admin, clientForToken } from '../utils/supabase.js';

export { RESPONDER_ROLES, type Role };

export async function requireAuth(req: Request, res: Response, next: NextFunction) {
  try {
    const header = req.header('authorization');
    if (!header?.startsWith('Bearer ')) {
      return res.status(401).json({ error: 'Authentication required' });
    }
    const token = header.slice(7).trim();
    if (!token) {
      return res.status(401).json({ error: 'Authentication required' });
    }

    const { data, error } = await admin.auth.getUser(token);
    if (error || !data.user) {
      return res.status(401).json({ error: 'Invalid or expired token' });
    }

    const { data: roleRows, error: roleErr } = await admin
      .from('user_roles')
      .select('role')
      .eq('user_id', data.user.id)
      .eq('is_active', true)
      .eq('approval_status', 'APPROVED');
    if (roleErr) {
      return res.status(401).json({ error: 'Authentication failed' });
    }

    const roles = (roleRows ?? []).map((r) => r.role as Role);
    if (roles.length === 0) {
      return res.status(403).json({ error: 'Account has no active approved role' });
    }

    const primary = ROLE_PRIORITY.find((r) => roles.includes(r)) ?? roles[0]!;

    req.actor = {
      id: data.user.id,
      email: data.user.email ?? undefined,
      role: primary,
      roles,
      token,
    };
    req.db = clientForToken(token);
    next();
  } catch {
    return res.status(401).json({ error: 'Authentication failed' });
  }
}

// Passes when the caller holds ANY of the allowed roles (multi-role safe).
export const requireRole =
  (...roles: Role[]) =>
  (req: Request, res: Response, next: NextFunction) =>
    req.actor &&
    (roles.includes(req.actor.role) || req.actor.roles.some((r) => roles.includes(r)))
      ? next()
      : res.status(403).json({ error: 'Insufficient permissions' });
