import 'dotenv/config';
import { z } from 'zod';

const boolish = z
  .string()
  .optional()
  .transform((v) => v === undefined || (v !== '' && v !== 'false' && v !== '0'));

export const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(4000),
  CORS_ORIGIN: z.string().default('*'),
  ALLOW_DEMO_LOGIN: z
    .string()
    .optional()
    .transform((v) => {
      if (v === undefined || v === '') return undefined;
      return v !== 'false' && v !== '0';
    }),
  GOOGLE_CLIENT_ID: z.string().min(1).optional(),
  RESEND_API_KEY: z.string().min(1).optional(),
  OTP_FROM_EMAIL: z.string().min(1).optional(),
  OTP_TTL_SECONDS: z.coerce.number().int().min(60).max(900).default(300),
  OTP_RESEND_COOLDOWN_SECONDS: z.coerce.number().int().min(15).max(300).default(60),
  OTP_MAX_ATTEMPTS: z.coerce.number().int().min(1).max(10).default(5),
  OTP_MAX_RESENDS: z.coerce.number().int().min(1).max(10).default(3),
  OTP_HASH_SECRET: z.string().min(16).optional(),
  SUPABASE_URL: z.string().url('SUPABASE_URL must be a valid URL'),
  SUPABASE_PUBLISHABLE_KEY: z.string().min(1, 'SUPABASE_PUBLISHABLE_KEY is required'),
  SUPABASE_SERVICE_ROLE_KEY: z.string().min(1, 'SUPABASE_SERVICE_ROLE_KEY is required'),
  STORAGE_BUCKET: z.string().default('case-evidence'),
  VERIFICATION_STORAGE_BUCKET: z.string().default('verification-evidence'),
  SIGNED_URL_TTL_SECONDS: z.coerce.number().int().positive().default(300),
  MAX_UPLOAD_BYTES: z.coerce.number().int().positive().default(10_485_760),
  DATABASE_URL: z.string().optional(),
  DIRECT_URL: z.string().optional(),
  HEALTH_DB_CHECK: boolish,
  DISPATCH_RADII_METERS: z.string().default('1000,2000,5000,10000'),
  DISPATCH_STAGE_TIMEOUTS_SECONDS: z.string().default('60,90,120,180'),
  DISPATCH_LOCATION_FRESHNESS_SECONDS: z.coerce.number().int().min(30).max(86400).default(900),
  DISPATCH_MAX_OFFERS_PER_STAGE: z.coerce.number().int().min(1).max(100).default(10),
  DISPATCH_WORKER_ENABLED: boolish,
  DISPATCH_WORKER_INTERVAL_MS: z.coerce.number().int().min(500).max(60_000).default(5000),
  DISPATCH_WORKER_LEASE_SECONDS: z.coerce.number().int().min(5).max(300).default(30),
  DISPATCH_WORKER_BATCH_SIZE: z.coerce.number().int().min(1).max(100).default(10),
});

export type Env = z.infer<typeof envSchema>;

const parsed = envSchema.safeParse(process.env);

if (!parsed.success) {
  const issues = parsed.error.issues.map((i) => `  - ${i.path.join('.')}: ${i.message}`).join('\n');
  console.error(`FATAL: invalid environment configuration:\n${issues}`);
  if (process.env.NODE_ENV !== 'test') {
    process.exit(1);
  }
}

export const env: Env = parsed.success
  ? parsed.data
  : envSchema.parse({
      NODE_ENV: 'test',
      SUPABASE_URL: 'https://placeholder.supabase.co',
      SUPABASE_PUBLISHABLE_KEY: 'placeholder-publishable-key',
      SUPABASE_SERVICE_ROLE_KEY: 'placeholder-service-role-key',
    });
