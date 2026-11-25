import { z } from 'zod';
import { env } from './env.js';
import type { DispatchConfig } from '../types/dispatch.js';

function parsePositiveIntCsv(raw: string, fieldName: string): number[] {
  const parts = raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  if (parts.length === 0) {
    throw new Error(`${fieldName} must contain at least one positive integer`);
  }
  return parts.map((p) => {
    const n = Number(p);
    if (!Number.isInteger(n) || n <= 0) {
      throw new Error(`${fieldName} contains invalid positive integer: "${p}"`);
    }
    return n;
  });
}

export const dispatchConfigInputSchema = z
  .object({
    id: z.string().min(1).default('pcrn_l1_default'),
    radiiMeters: z.array(z.number().int().positive().max(100_000)).min(1),
    stageTimeoutsSeconds: z.array(z.number().int().positive().max(86_400)).min(1),
    locationFreshnessSeconds: z.number().int().min(30).max(86_400),
    maxOffersPerStage: z.number().int().min(1).max(100),
  })
  .superRefine((val, ctx) => {
    if (val.radiiMeters.length !== val.stageTimeoutsSeconds.length) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'radiiMeters and stageTimeoutsSeconds must have the same length',
      });
    }
    for (let i = 1; i < val.radiiMeters.length; i++) {
      if (val.radiiMeters[i]! <= val.radiiMeters[i - 1]!) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'radiiMeters must be strictly increasing',
        });
        break;
      }
    }
  });

export function parseDispatchConfig(
  input: {
    id?: string;
    radiiCsv: string;
    timeoutsCsv: string;
    locationFreshnessSeconds: number;
    maxOffersPerStage: number;
  },
): DispatchConfig {
  const radiiMeters = parsePositiveIntCsv(input.radiiCsv, 'DISPATCH_RADII_METERS');
  const stageTimeoutsSeconds = parsePositiveIntCsv(
    input.timeoutsCsv,
    'DISPATCH_STAGE_TIMEOUTS_SECONDS',
  );

  return dispatchConfigInputSchema.parse({
    id: input.id ?? 'pcrn_l1_default',
    radiiMeters,
    stageTimeoutsSeconds,
    locationFreshnessSeconds: input.locationFreshnessSeconds,
    maxOffersPerStage: input.maxOffersPerStage,
  });
}

export function getDispatchConfig(): DispatchConfig {
  return parseDispatchConfig({
    id: 'pcrn_l1_default',
    radiiCsv: env.DISPATCH_RADII_METERS,
    timeoutsCsv: env.DISPATCH_STAGE_TIMEOUTS_SECONDS,
    locationFreshnessSeconds: env.DISPATCH_LOCATION_FRESHNESS_SECONDS,
    maxOffersPerStage: env.DISPATCH_MAX_OFFERS_PER_STAGE,
  });
}
