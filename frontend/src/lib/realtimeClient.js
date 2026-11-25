import { createClient } from "@supabase/supabase-js";
import { getRealtimeConfig } from "./api";

let clientInstance = null;
let clientConfigKey = null;
let pendingInit = null;

function readEnvConfig() {
    const url = (process.env.REACT_APP_SUPABASE_URL || "").trim();
    const anonKey = (process.env.REACT_APP_SUPABASE_ANON_KEY || "").trim();
    if (!url || !anonKey || url.includes("placeholder") || anonKey.includes("placeholder")) {
        return null;
    }
    return { url, anonKey };
}

/**
 * Lazily initializes a singleton authenticated Supabase Realtime client using ONLY public
 * URL and anon/publishable keys (never service-role credentials).
 */
export async function getOrInitRealtimeClient(accessToken) {
    if (!accessToken) return null;

    let cfg = readEnvConfig();
    if (!cfg) {
        if (!pendingInit) {
            pendingInit = getRealtimeConfig()
                .then((res) => {
                    if (res?.enabled && res?.supabase_url && res?.supabase_anon_key) {
                        return { url: res.supabase_url, anonKey: res.supabase_anon_key };
                    }
                    return null;
                })
                .catch(() => null)
                .finally(() => {
                    pendingInit = null;
                });
        }
        cfg = await pendingInit;
    }
    if (!cfg) return null;

    const nextKey = `${cfg.url}|${cfg.anonKey}`;
    if (!clientInstance || clientConfigKey !== nextKey) {
        if (clientInstance) {
            try {
                clientInstance.removeAllChannels();
            } catch {
                // ignore cleanup errors
            }
        }
        clientConfigKey = nextKey;
        clientInstance = createClient(cfg.url, cfg.anonKey, {
            auth: {
                persistSession: false,
                autoRefreshToken: false,
                detectSessionInUrl: false,
            },
            realtime: {
                params: { eventsPerSecond: 10 },
            },
        });
    }

    clientInstance.realtime.setAuth(accessToken);
    return clientInstance;
}

export function syncRealtimeToken(accessToken) {
    if (clientInstance && accessToken) {
        clientInstance.realtime.setAuth(accessToken);
    }
}

export async function teardownRealtimeClient() {
    if (!clientInstance) return;
    const current = clientInstance;
    try {
        await current.removeAllChannels();
        current.realtime.disconnect();
    } catch {
        // Ignore teardown errors during logout/unmount
    }
}
