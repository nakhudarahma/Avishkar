import React, {
    createContext,
    useCallback,
    useContext,
    useEffect,
    useMemo,
    useRef,
    useState,
} from "react";
import {
    getAccessToken,
    getOrganizationsMine,
    listNotifications,
    markAllNotificationsRead,
    markNotificationRead,
} from "@/lib/api";
import { getOrInitRealtimeClient, syncRealtimeToken, teardownRealtimeClient } from "@/lib/realtimeClient";
import {
    buildRoleChannelSpecs,
    classifyRealtimeStatus,
    computeBackoffDelayMs,
    mapTableToDomains,
    mergeNotificationsDeduplicated,
} from "@/lib/realtimeHelpers";
import { useRole } from "@/lib/role";

const FALLBACK_POLL_MS = 20_000;

const RealtimeContext = createContext({
    connectionStatus: "offline",
    notifications: [],
    unreadCount: 0,
    notificationsLoading: false,
    notificationsError: "",
    lastEventAt: null,
    refreshNotifications: async () => {},
    markRead: async () => {},
    markAllRead: async () => {},
    triggerDomainRefresh: () => {},
    subscribeDomain: () => () => {},
});

export function RealtimeProvider({ children }) {
    const { authStatus, profile, role } = useRole();
    const [connectionStatus, setConnectionStatus] = useState("offline");
    const [notifications, setNotifications] = useState([]);
    const [notificationsLoading, setNotificationsLoading] = useState(false);
    const [notificationsError, setNotificationsError] = useState("");
    const [lastEventAt, setLastEventAt] = useState(null);
    const [reconnectSeq, setReconnectSeq] = useState(0);

    const domainListenersRef = useRef(new Map());
    const channelsRef = useRef([]);
    const channelStatesRef = useRef(new Map());
    const hadErrorRef = useRef(false);
    const retryAttemptRef = useRef(0);
    const reconnectTimerRef = useRef(null);

    const userId = profile?.id || null;
    const isAuthenticated = authStatus === "authenticated" && Boolean(userId) && Boolean(getAccessToken());
    const effectiveRolesKey = useMemo(() => {
        const list = Array.isArray(profile?.roles) && profile.roles.length > 0
            ? profile.roles
            : [profile?.role || role || "citizen"];
        return [...new Set(list)].sort().join(",");
    }, [profile?.roles, profile?.role, role]);

    const emitDomains = useCallback((domains, payload = null) => {
        const domainSet = new Set(domains);
        for (const entry of domainListenersRef.current.values()) {
            const matches = entry.domains.some((d) => domainSet.has(d));
            if (matches) {
                try {
                    entry.fn(payload);
                } catch {
                    // Isolate individual listener errors
                }
            }
        }
    }, []);

    const subscribeDomain = useCallback((domains, fn) => {
        const id = Symbol("rt-listener");
        domainListenersRef.current.set(id, {
            domains: Array.isArray(domains) ? domains : [domains],
            fn,
        });
        return () => {
            domainListenersRef.current.delete(id);
        };
    }, []);

    const triggerDomainRefresh = useCallback(
        (domains = ["cases", "dispatch", "escalations", "ngo_referrals", "l3_assignments", "notifications"]) => {
            emitDomains(domains, { reason: "manual_or_reconnect" });
        },
        [emitDomains],
    );

    const refreshNotifications = useCallback(async () => {
        if (!getAccessToken() || !userId) {
            setNotifications([]);
            setNotificationsError("");
            setNotificationsLoading(false);
            return;
        }
        setNotificationsLoading(true);
        setNotificationsError("");
        try {
            const rows = await listNotifications();
            setNotifications((prev) => mergeNotificationsDeduplicated([], rows.length ? rows : prev.filter(() => false)));
        } catch (err) {
            setNotificationsError(err?.message || "Unable to load notifications.");
        } finally {
            setNotificationsLoading(false);
        }
    }, [userId]);

    const markRead = useCallback(async (id) => {
        if (!id || !getAccessToken()) return;
        setNotifications((prev) =>
            prev.map((n) => (n.id === id && !n.read_at ? { ...n, read_at: new Date().toISOString() } : n)),
        );
        try {
            await markNotificationRead(id);
        } catch {
            // Re-sync from server if optimistic update failed
            refreshNotifications();
        }
    }, [refreshNotifications]);

    const markAllRead = useCallback(async () => {
        if (!getAccessToken()) return;
        const nowIso = new Date().toISOString();
        setNotifications((prev) => prev.map((n) => (n.read_at ? n : { ...n, read_at: nowIso })));
        try {
            await markAllNotificationsRead();
        } catch {
            refreshNotifications();
        }
    }, [refreshNotifications]);

    // Sync rotated JWTs seamlessly & tear down immediately when session clears
    useEffect(() => {
        const onTokenUpdated = (e) => {
            const nextToken = e?.detail?.accessToken || getAccessToken();
            if (nextToken) syncRealtimeToken(nextToken);
        };
        const onSessionCleared = () => {
            if (reconnectTimerRef.current) {
                window.clearTimeout(reconnectTimerRef.current);
                reconnectTimerRef.current = null;
            }
            channelsRef.current = [];
            channelStatesRef.current.clear();
            setNotifications([]);
            setNotificationsError("");
            setConnectionStatus("offline");
            teardownRealtimeClient();
        };
        window.addEventListener("nirikshan:token-updated", onTokenUpdated);
        window.addEventListener("nirikshan:session-cleared", onSessionCleared);
        window.addEventListener("nirikshan:auth-expired", onSessionCleared);
        return () => {
            window.removeEventListener("nirikshan:token-updated", onTokenUpdated);
            window.removeEventListener("nirikshan:session-cleared", onSessionCleared);
            window.removeEventListener("nirikshan:auth-expired", onSessionCleared);
        };
    }, []);

    useEffect(() => {
        if (!isAuthenticated) return undefined;
        const onLocationSynced = () => {
            refreshNotifications();
        };
        window.addEventListener("nirikshan:responder-location-synced", onLocationSynced);
        return () => window.removeEventListener("nirikshan:responder-location-synced", onLocationSynced);
    }, [isAuthenticated, refreshNotifications]);

    // Primary user-scoped Realtime subscription lifecycle
    useEffect(() => {
        let active = true;
        if (reconnectTimerRef.current) {
            window.clearTimeout(reconnectTimerRef.current);
            reconnectTimerRef.current = null;
        }

        const cleanupChannels = async (client) => {
            const current = channelsRef.current;
            channelsRef.current = [];
            channelStatesRef.current.clear();
            if (client && current.length > 0) {
                for (const ch of current) {
                    try {
                        await client.removeChannel(ch);
                    } catch {
                        // ignore removal error
                    }
                }
            }
        };

        if (!isAuthenticated || !userId) {
            setNotifications([]);
            setNotificationsError("");
            setConnectionStatus("offline");
            teardownRealtimeClient();
            return () => {
                active = false;
            };
        }

        let boundClient = null;
        setConnectionStatus("connecting");
        refreshNotifications();

        (async () => {
            const token = getAccessToken();
            if (!token) {
                if (active) setConnectionStatus("offline");
                return;
            }
            const rolesList = effectiveRolesKey.split(",").filter(Boolean);
            let orgIds = [];
            if (rolesList.some((r) => ["ngo", "hospital", "police"].includes(r))) {
                try {
                    const orgs = await getOrganizationsMine();
                    orgIds = (Array.isArray(orgs) ? orgs : [])
                        .map((o) => o.id || o.organization_id)
                        .filter(Boolean);
                } catch {
                    orgIds = [];
                }
            }
            if (!active) return;

            boundClient = await getOrInitRealtimeClient(token);
            if (!active) return;

            if (!boundClient) {
                setConnectionStatus("fallback");
                return;
            }

            // Ensure no orphaned channels remain before subscribing for this user
            await cleanupChannels(boundClient);
            if (!active) return;

            const specs = buildRoleChannelSpecs({ userId, roles: rolesList, orgIds });
            const createdChannels = [];

            for (const spec of specs) {
                const channel = boundClient.channel(spec.channelName);
                channelStatesRef.current.set(spec.channelName, "CONNECTING");

                for (const binding of spec.bindings) {
                    channel.on("postgres_changes", binding, (payload) => {
                        if (!active) return;
                        setLastEventAt(Date.now());
                        if (binding.table === "notifications" && payload?.new?.id) {
                            if (payload.eventType === "DELETE" && payload.old?.id) {
                                setNotifications((prev) => prev.filter((n) => n.id !== payload.old.id));
                            } else {
                                setNotifications((prev) => mergeNotificationsDeduplicated(prev, [payload.new]));
                            }
                        }
                        emitDomains(mapTableToDomains(binding.table), {
                            table: binding.table,
                            eventType: payload?.eventType,
                            record: payload?.new || payload?.old || null,
                        });
                    });
                }

                channel.subscribe((status) => {
                    if (!active) return;
                    channelStatesRef.current.set(spec.channelName, status);
                    const overall = classifyRealtimeStatus(Array.from(channelStatesRef.current.values()));
                    setConnectionStatus(overall);

                    if (status === "SUBSCRIBED") {
                        retryAttemptRef.current = 0;
                        if (hadErrorRef.current) {
                            hadErrorRef.current = false;
                            refreshNotifications();
                            triggerDomainRefresh();
                        }
                    } else if (status === "CHANNEL_ERROR" || status === "TIMED_OUT") {
                        hadErrorRef.current = true;
                        if (!reconnectTimerRef.current) {
                            retryAttemptRef.current += 1;
                            const delay = computeBackoffDelayMs(retryAttemptRef.current);
                            reconnectTimerRef.current = window.setTimeout(() => {
                                reconnectTimerRef.current = null;
                                if (active) setReconnectSeq((n) => n + 1);
                            }, delay);
                        }
                    }
                });

                createdChannels.push(channel);
            }
            channelsRef.current = createdChannels;
        })();

        return () => {
            active = false;
            if (reconnectTimerRef.current) {
                window.clearTimeout(reconnectTimerRef.current);
                reconnectTimerRef.current = null;
            }
            cleanupChannels(boundClient);
        };
    }, [isAuthenticated, userId, effectiveRolesKey, reconnectSeq, emitDomains, refreshNotifications, triggerDomainRefresh]);

    // Controlled polling fallback ONLY when authenticated and Realtime is degraded/unavailable
    useEffect(() => {
        if (!isAuthenticated || (connectionStatus !== "fallback" && connectionStatus !== "reconnecting")) {
            return undefined;
        }
        const timer = window.setInterval(() => {
            if (typeof document !== "undefined" && document.visibilityState !== "visible") return;
            refreshNotifications();
            triggerDomainRefresh();
        }, FALLBACK_POLL_MS);
        return () => window.clearInterval(timer);
    }, [isAuthenticated, connectionStatus, refreshNotifications, triggerDomainRefresh]);

    // Reconcile notifications & domain data when browser returns online or tab regains focus
    useEffect(() => {
        if (!isAuthenticated) return undefined;
        const onOnline = () => {
            refreshNotifications();
            triggerDomainRefresh();
            if (connectionStatus === "fallback" || connectionStatus === "reconnecting") {
                setReconnectSeq((n) => n + 1);
            }
        };
        window.addEventListener("online", onOnline);
        return () => window.removeEventListener("online", onOnline);
    }, [isAuthenticated, connectionStatus, refreshNotifications, triggerDomainRefresh]);

    const unreadCount = useMemo(
        () => notifications.filter((n) => !n.read_at).length,
        [notifications],
    );

    const value = useMemo(
        () => ({
            connectionStatus,
            notifications,
            unreadCount,
            notificationsLoading,
            notificationsError,
            lastEventAt,
            refreshNotifications,
            markRead,
            markAllRead,
            triggerDomainRefresh,
            subscribeDomain,
        }),
        [
            connectionStatus,
            notifications,
            unreadCount,
            notificationsLoading,
            notificationsError,
            lastEventAt,
            refreshNotifications,
            markRead,
            markAllRead,
            triggerDomainRefresh,
            subscribeDomain,
        ],
    );

    return <RealtimeContext.Provider value={value}>{children}</RealtimeContext.Provider>;
}

export function useRealtime() {
    return useContext(RealtimeContext);
}

/**
 * Registers a debounced callback for one or more Realtime domains and automatically
 * cleans up on unmount without opening extra WebSocket channels.
 */
export function useRealtimeDomain(domains, callback, { enabled = true, debounceMs = 250 } = {}) {
    const { subscribeDomain } = useRealtime();
    const cbRef = useRef(callback);
    cbRef.current = callback;
    const domainsKey = Array.isArray(domains) ? domains.join(",") : String(domains || "");

    useEffect(() => {
        if (!enabled) return undefined;
        let debounceTimer = null;
        const domainList = domainsKey.split(",").filter(Boolean);
        const unsubscribe = subscribeDomain(domainList, () => {
            if (debounceTimer) window.clearTimeout(debounceTimer);
            debounceTimer = window.setTimeout(() => {
                debounceTimer = null;
                cbRef.current?.();
            }, debounceMs);
        });
        return () => {
            if (debounceTimer) window.clearTimeout(debounceTimer);
            unsubscribe();
        };
    }, [enabled, domainsKey, debounceMs, subscribeDomain]);
}
