import { createHash } from 'node:crypto';
import { logger } from '../utils/logger.js';
import { admin } from '../utils/supabase.js';

export const IDEMPOTENCY_TTL_SECONDS = 86_400; // 24 hours
const CONCURRENT_POLL_ATTEMPTS = 16;
const CONCURRENT_POLL_INTERVAL_MS = 250;

export interface IdempotencyBeginProceed {
  outcome: 'PROCEED';
  recordId: string;
}

export interface IdempotencyBeginReplay {
  outcome: 'REPLAY';
  statusCode: number;
  body: unknown;
}

export interface IdempotencyBeginConflict {
  outcome: 'CONFLICT';
  statusCode: 409;
  error: string;
}

export type IdempotencyBeginResult =
  | IdempotencyBeginProceed
  | IdempotencyBeginReplay
  | IdempotencyBeginConflict;

interface StoredIdempotencyPayload {
  __meta?: {
    state?: 'IN_PROGRESS' | 'COMPLETED';
    request_hash?: string;
  };
  data?: unknown;
}

const KEY_PATTERN = /^[A-Za-z0-9._:-]{8,128}$/;

export function validateIdempotencyKey(raw: string | undefined): {
  key: string | null;
  error?: string;
} {
  if (raw === undefined || raw === null) {
    return { key: null };
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    return { key: null };
  }
  if (!KEY_PATTERN.test(trimmed)) {
    return {
      key: null,
      error:
        'Invalid Idempotency-Key header: expected 8-128 alphanumeric, hyphen, underscore, dot, or colon characters',
    };
  }
  return { key: trimmed };
}

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => canonicalize(item));
  }
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(value as Record<string, unknown>).sort()) {
      const v = (value as Record<string, unknown>)[k];
      if (v !== undefined) {
        out[k] = canonicalize(v);
      }
    }
    return out;
  }
  return value;
}

export function computeRequestHash(payload: unknown): string {
  const canonical = JSON.stringify(canonicalize(payload));
  return createHash('sha256').update(canonical).digest('hex');
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isPgUniqueViolation(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  return (err as { code?: string }).code === '23505';
}

async function tryInsertInProgressRow(params: {
  scope: string;
  key: string;
  requestHash: string;
  ttlSeconds: number;
}): Promise<{ id: string | null; error: unknown | null }> {
  const expiresAtIso = new Date(Date.now() + Math.max(5, params.ttlSeconds) * 1000).toISOString();
  const placeholderBody: StoredIdempotencyPayload = {
    __meta: {
      state: 'IN_PROGRESS',
      request_hash: params.requestHash,
    },
  };

  const { data, error } = await admin
    .from('idempotency_keys')
    .insert({
      scope: params.scope,
      key: params.key,
      status_code: null,
      response_body: placeholderBody,
      expires_at: expiresAtIso,
    })
    .select('id')
    .single();

  if (error || !data) {
    return { id: null, error };
  }
  return { id: String(data.id), error: null };
}

/**
 * Claims an idempotency slot in `public.idempotency_keys` (`UNIQUE (scope, key)`).
 * - Guarantees concurrent duplicate requests cannot execute twice.
 * - Returns cached response on identical retry (`REPLAY`).
 * - Rejects key reuse across different payloads or stuck conflicts (`CONFLICT` / 409).
 */
export async function beginIdempotentRequest(params: {
  scope: string;
  key: string;
  requestHash: string;
  ttlSeconds?: number;
}): Promise<IdempotencyBeginResult> {
  const ttlSeconds = params.ttlSeconds ?? IDEMPOTENCY_TTL_SECONDS;
  const nowIso = new Date().toISOString();

  // Opportunistically clear any already-expired entry for this exact (scope, key)
  await admin
    .from('idempotency_keys')
    .delete()
    .eq('scope', params.scope)
    .eq('key', params.key)
    .lte('expires_at', nowIso);

  const initial = await tryInsertInProgressRow({
    scope: params.scope,
    key: params.key,
    requestHash: params.requestHash,
    ttlSeconds,
  });

  if (initial.id) {
    return { outcome: 'PROCEED', recordId: initial.id };
  }

  if (!isPgUniqueViolation(initial.error)) {
    const msg =
      initial.error && typeof initial.error === 'object' && 'message' in initial.error
        ? String((initial.error as { message: unknown }).message)
        : 'Unknown idempotency persistence error';
    throw new Error(`Unable to initialize idempotency record: ${msg}`);
  }

  // Another request already inserted (scope, key); poll briefly in case it is currently IN_PROGRESS
  for (let attempt = 0; attempt < CONCURRENT_POLL_ATTEMPTS; attempt += 1) {
    const { data: existing, error: selErr } = await admin
      .from('idempotency_keys')
      .select('id,status_code,response_body,expires_at')
      .eq('scope', params.scope)
      .eq('key', params.key)
      .maybeSingle();

    if (selErr) {
      throw new Error(`Unable to check existing idempotency record: ${selErr.message}`);
    }

    if (!existing) {
      // Previous in-flight request failed and released its lock; attempt one reclaim
      const reclaimed = await tryInsertInProgressRow({
        scope: params.scope,
        key: params.key,
        requestHash: params.requestHash,
        ttlSeconds,
      });
      if (reclaimed.id) {
        return { outcome: 'PROCEED', recordId: reclaimed.id };
      }
      if (!isPgUniqueViolation(reclaimed.error)) {
        return {
          outcome: 'CONFLICT',
          statusCode: 409,
          error: 'Concurrent submission conflict; please retry.',
        };
      }
      await sleep(CONCURRENT_POLL_INTERVAL_MS);
      continue;
    }

    if (new Date(existing.expires_at as string).getTime() <= Date.now()) {
      await admin
        .from('idempotency_keys')
        .delete()
        .eq('id', existing.id)
        .lte('expires_at', new Date().toISOString());

      const reclaimedExpired = await tryInsertInProgressRow({
        scope: params.scope,
        key: params.key,
        requestHash: params.requestHash,
        ttlSeconds,
      });
      if (reclaimedExpired.id) {
        return { outcome: 'PROCEED', recordId: reclaimedExpired.id };
      }
      await sleep(CONCURRENT_POLL_INTERVAL_MS);
      continue;
    }

    const stored = (existing.response_body ?? {}) as StoredIdempotencyPayload;
    const storedHash = stored.__meta?.request_hash;
    if (storedHash && storedHash !== params.requestHash) {
      return {
        outcome: 'CONFLICT',
        statusCode: 409,
        error: 'Idempotency-Key was already used with a different request payload',
      };
    }

    if (existing.status_code !== null && stored.__meta?.state === 'COMPLETED') {
      return {
        outcome: 'REPLAY',
        statusCode: Number(existing.status_code),
        body: stored.data ?? {},
      };
    }

    await sleep(CONCURRENT_POLL_INTERVAL_MS);
  }

  return {
    outcome: 'CONFLICT',
    statusCode: 409,
    error: 'A submission with this Idempotency-Key is already in progress. Retry in a moment.',
  };
}

export async function completeIdempotentRequest(
  recordId: string,
  requestHash: string,
  statusCode: number,
  body: unknown,
): Promise<void> {
  const payload: StoredIdempotencyPayload = {
    __meta: {
      state: 'COMPLETED',
      request_hash: requestHash,
    },
    data: body,
  };

  const { error } = await admin
    .from('idempotency_keys')
    .update({
      status_code: statusCode,
      response_body: payload,
    })
    .eq('id', recordId);

  if (error) {
    logger.error('Failed to persist completed idempotency response', {
      recordId,
      statusCode,
      reason: error.message,
    });
  }
}

export async function releaseIdempotentRequest(recordId: string): Promise<void> {
  const { error } = await admin
    .from('idempotency_keys')
    .delete()
    .eq('id', recordId)
    .is('status_code', null);

  if (error) {
    logger.warn('Failed to release incomplete idempotency lock', {
      recordId,
      reason: error.message,
    });
  }
}
