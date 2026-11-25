import type { Request } from 'express';
import { admin } from './supabase.js';
import { logger } from './logger.js';

/**
 * Shared audit trail writer. Inserts are best-effort for the request path,
 * and failures are logged through the structured redacting logger.
 */
export async function audit(
  actor: string,
  action: string,
  entity: string,
  id: string | null,
  metadata: Record<string, unknown> = {},
): Promise<void> {
  try {
    const actorId = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(actor)
      ? actor
      : null;
    const { error } = await admin
      .from('audit_logs')
      .insert({ actor_id: actorId, action, entity_type: entity, entity_id: id, metadata });
    if (error) {
      logger.error('Audit log insert failed', { action, entity, entityId: id, reason: error.message });
    }
  } catch (err) {
    logger.error('Audit log threw unexpectedly', {
      action,
      entity,
      reason: err instanceof Error ? err.message : String(err),
    });
  }
}

/**
 * Forensics log for evidence downloads and sensitive record inspections.
 * Writes best-effort to `access_logs` without crashing the request if unavailable.
 */
export async function logAccess(
  actorId: string | null,
  action: string,
  resourceType: string,
  resourceId: string | null,
  req?: Request,
  metadata: Record<string, unknown> = {},
): Promise<void> {
  try {
    const userAgentHeader = req?.headers['user-agent'];
    const userAgent = typeof userAgentHeader === 'string' ? userAgentHeader.slice(0, 300) : null;
    const { error } = await admin.from('access_logs').insert({
      actor_id: actorId,
      action,
      resource_type: resourceType,
      resource_id: resourceId,
      ip_address: req?.ip ?? null,
      user_agent: userAgent,
      metadata,
    });
    if (error) {
      logger.warn('Access log insert failed', { action, resourceType, resourceId, reason: error.message });
    }
  } catch (err) {
    logger.warn('Access log threw unexpectedly', {
      action,
      resourceType,
      reason: err instanceof Error ? err.message : String(err),
    });
  }
}
