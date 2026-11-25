import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { env } from '../config/env.js';

/**
 * Service-role client for administrative operations, SECURITY DEFINER RPCs,
 * and Storage management. Never call `.auth.signIn*` or `.auth.setSession` on this client;
 * doing so overwrites its Authorization header for the rest of the process.
 */
export const admin: SupabaseClient = createClient(
  env.SUPABASE_URL,
  env.SUPABASE_SERVICE_ROLE_KEY,
  { auth: { autoRefreshToken: false, persistSession: false } },
);

/**
 * Per-request public auth client factory for user sign-in, session refresh,
 * password resets, and OAuth. Returning a fresh instance guarantees concurrent
 * auth requests cannot overwrite each other's in-memory session state.
 */
export const createAuthClient = (): SupabaseClient =>
  createClient(env.SUPABASE_URL, env.SUPABASE_PUBLISHABLE_KEY, {
    auth: { autoRefreshToken: false, persistSession: false },
  });

/**
 * User-scoped client with the caller's Bearer JWT for RLS-enforced queries.
 */
export const clientForToken = (token: string): SupabaseClient =>
  createClient(env.SUPABASE_URL, env.SUPABASE_PUBLISHABLE_KEY, {
    auth: { autoRefreshToken: false, persistSession: false },
    global: { headers: { Authorization: `Bearer ${token}` } },
  });
