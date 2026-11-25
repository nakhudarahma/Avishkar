import { Router } from 'express';
import { z } from 'zod';
import { requireRole } from '../middleware/auth.js';
import {
  acceptDispatchOffer,
  declineDispatchOffer,
  DispatchServiceError,
  getAuthorizedCaseDispatch,
  listResponderDispatchOffers,
  processDueDispatches,
} from '../services/dispatch.service.js';
import { sanitizeError } from '../utils/sanitize-error.js';
import { admin } from '../utils/supabase.js';

export const dispatchRouter = Router();

const uuidSchema = z.string().uuid();

function handleDispatchError(res: Parameters<Parameters<typeof dispatchRouter.get>[1]>[1], err: unknown) {
  if (err instanceof DispatchServiceError) {
    return res.status(err.statusCode).json({ error: err.message });
  }
  return res.status(500).json({ error: sanitizeError(err) });
}

// Active dispatch configuration (read-only for authorized L1/L2/admin roles)
dispatchRouter.get(
  '/dispatch/config',
  requireRole('pcrn_l1', 'pcrn_l2', 'admin'),
  async (_req, res) => {
    const { data, error } = await admin
      .from('dispatch_configs')
      .select(
        'id,radii_meters,stage_timeouts_seconds,location_freshness_seconds,max_offers_per_stage,is_active,updated_at',
      )
      .eq('is_active', true)
      .order('id');

    if (error) return res.status(400).json({ error: sanitizeError(error) });
    return res.json(data ?? []);
  },
);

// List caller's PCRN L1 dispatch offers (strictly privacy-minimized before acceptance)
dispatchRouter.get('/dispatch/offers', requireRole('pcrn_l1'), async (req, res) => {
  const statusQuery = z
    .enum(['OFFERED', 'ALL'])
    .default('OFFERED')
    .safeParse(req.query.status ?? 'OFFERED');
  if (!statusQuery.success) {
    return res.status(400).json({ error: 'Invalid status query parameter (expected OFFERED or ALL)' });
  }

  try {
    const offers = await listResponderDispatchOffers(req.actor!.id, {
      status: statusQuery.data,
    });
    return res.json(offers);
  } catch (err) {
    return handleDispatchError(res, err);
  }
});

// Atomically accept a PCRN L1 progressive dispatch offer
dispatchRouter.post('/dispatch/offers/:offerId/accept', requireRole('pcrn_l1'), async (req, res) => {
  const offerIdParsed = uuidSchema.safeParse(req.params.offerId);
  if (!offerIdParsed.success) {
    return res.status(400).json({ error: 'Invalid dispatch offer identifier' });
  }

  try {
    const result = await acceptDispatchOffer(offerIdParsed.data, req.actor!.id);
    return res.json(result);
  } catch (err) {
    return handleDispatchError(res, err);
  }
});

// Decline a PCRN L1 progressive dispatch offer
dispatchRouter.post('/dispatch/offers/:offerId/decline', requireRole('pcrn_l1'), async (req, res) => {
  const offerIdParsed = uuidSchema.safeParse(req.params.offerId);
  if (!offerIdParsed.success) {
    return res.status(400).json({ error: 'Invalid dispatch offer identifier' });
  }

  const bodyParsed = z
    .object({ reason: z.string().trim().max(1000).optional() })
    .strict()
    .safeParse(req.body ?? {});
  if (!bodyParsed.success) {
    return res.status(400).json({ error: 'Invalid decline payload' });
  }

  try {
    const result = await declineDispatchOffer(
      offerIdParsed.data,
      req.actor!.id,
      bodyParsed.data.reason,
    );
    return res.json(result);
  } catch (err) {
    return handleDispatchError(res, err);
  }
});

// Authorized dispatch status & timeline lookup by case ID
dispatchRouter.get(
  '/dispatch/cases/:caseId',
  requireRole('pcrn_l1', 'pcrn_l2', 'admin'),
  async (req, res) => {
    const caseIdParsed = uuidSchema.safeParse(req.params.caseId);
    if (!caseIdParsed.success) {
      return res.status(400).json({ error: 'Invalid case identifier' });
    }

    try {
      const detail = await getAuthorizedCaseDispatch(caseIdParsed.data, {
        id: req.actor!.id,
        roles: req.actor!.roles,
      });
      return res.json(detail);
    } catch (err) {
      return handleDispatchError(res, err);
    }
  },
);

// Admin-triggered due-dispatch sweep for diagnostics and operational control
dispatchRouter.post('/admin/dispatch/process-due', requireRole('admin'), async (req, res) => {
  const bodyParsed = z
    .object({ limit: z.coerce.number().int().min(1).max(100).default(20) })
    .strict()
    .safeParse(req.body ?? {});
  if (!bodyParsed.success) {
    return res.status(400).json({ error: 'Invalid dispatch sweep parameters' });
  }

  try {
    const stats = await processDueDispatches(`admin-${req.actor!.id.slice(0, 8)}`, {
      limit: bodyParsed.data.limit,
    });
    return res.json(stats);
  } catch (err) {
    return handleDispatchError(res, err);
  }
});
