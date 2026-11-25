import { admin } from '../utils/supabase.js';

export async function pingDb(): Promise<boolean> {
  try {
    const { error } = await admin.from('cases').select('id', { count: 'exact', head: true }).limit(1);
    return !error;
  } catch {
    return false;
  }
}

export async function checkDatabaseHealth(): Promise<{
  ok: boolean;
  status: 'connected' | 'disconnected';
  latencyMs: number;
}> {
  const start = Date.now();
  const ok = await pingDb();
  return {
    ok,
    status: ok ? 'connected' : 'disconnected',
    latencyMs: Date.now() - start,
  };
}
