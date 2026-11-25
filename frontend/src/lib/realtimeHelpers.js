export const REALTIME_DOMAINS = [
    "notifications",
    "cases",
    "dispatch",
    "escalations",
    "ngo_referrals",
    "l3_assignments",
    "chat",
];

const TABLE_TO_DOMAINS = {
    notifications: ["notifications", "cases", "dispatch", "escalations", "ngo_referrals", "l3_assignments"],
    cases: ["cases", "l3_assignments", "ngo_referrals", "escalations"],
    dispatch_offers: ["dispatch"],
    dispatch_requests: ["dispatch", "escalations"],
    case_assignments: ["dispatch", "ngo_referrals", "cases"],
    case_escalations: ["escalations", "cases"],
    ngo_professional_assignments: ["l3_assignments", "ngo_referrals", "cases"],
    chat_messages: ["chat"],
    verification_evidence: ["cases", "escalations"],
};

export function mapTableToDomains(tableName) {
    return TABLE_TO_DOMAINS[tableName] || [];
}

/**
 * Builds role-scoped Postgres Change subscription specs bound to the signed-in user ID
 * and approved organization IDs. Never uses unscoped wildcard subscriptions on sensitive tables
 * unless RLS limits visibility on the server side (e.g., open L2 escalations / involved cases).
 */
export function buildRoleChannelSpecs({ userId, roles = [], orgIds = [] } = {}) {
    if (!userId) return [];

    const normalizedRoles = Array.isArray(roles) ? roles : [];
    const normalizedOrgs = [...new Set((Array.isArray(orgIds) ? orgIds : []).filter(Boolean))];
    const specs = [
        {
            channelName: `nr:notifications:${userId}`,
            domain: "notifications",
            bindings: [
                {
                    event: "*",
                    schema: "public",
                    table: "notifications",
                    filter: `user_id=eq.${userId}`,
                },
            ],
        },
        {
            channelName: `nr:cases-self:${userId}`,
            domain: "cases",
            bindings: [
                {
                    event: "*",
                    schema: "public",
                    table: "cases",
                    filter: `reported_by=eq.${userId}`,
                },
            ],
        },
    ];

    if (normalizedRoles.some((r) => ["pcrn_l1", "pcrn_l2", "pcrn_l3", "admin"].includes(r))) {
        specs.push({
            channelName: `nr:dispatch:${userId}`,
            domain: "dispatch",
            bindings: [
                {
                    event: "*",
                    schema: "public",
                    table: "dispatch_offers",
                    filter: `responder_id=eq.${userId}`,
                },
                {
                    event: "*",
                    schema: "public",
                    table: "case_assignments",
                    filter: `responder_id=eq.${userId}`,
                },
            ],
        });
    }

    if (normalizedRoles.some((r) => ["pcrn_l2", "admin"].includes(r))) {
        // RLS policy escalations_l2 restricts L2 SELECT strictly to OPEN escalations or handled_by = auth.uid()
        specs.push({
            channelName: `nr:escalations:${userId}`,
            domain: "escalations",
            bindings: [
                {
                    event: "*",
                    schema: "public",
                    table: "case_escalations",
                },
                {
                    event: "*",
                    schema: "public",
                    table: "dispatch_requests",
                },
            ],
        });
    }

    if (normalizedRoles.some((r) => ["ngo", "hospital", "police"].includes(r))) {
        const bindings = [
            {
                event: "*",
                schema: "public",
                table: "case_assignments",
                filter: `responder_id=eq.${userId}`,
            },
        ];
        for (const orgId of normalizedOrgs) {
            bindings.push(
                {
                    event: "*",
                    schema: "public",
                    table: "case_assignments",
                    filter: `organization_id=eq.${orgId}`,
                },
                {
                    event: "*",
                    schema: "public",
                    table: "ngo_professional_assignments",
                    filter: `organization_id=eq.${orgId}`,
                },
            );
        }
        specs.push({
            channelName: `nr:ngo:${userId}`,
            domain: "ngo_referrals",
            bindings,
        });
    }

    if (normalizedRoles.some((r) => ["pcrn_l3", "admin"].includes(r))) {
        // RLS cases_involved_read restricts cases events to strictly assigned active L3 cases
        specs.push({
            channelName: `nr:l3:${userId}`,
            domain: "l3_assignments",
            bindings: [
                {
                    event: "*",
                    schema: "public",
                    table: "ngo_professional_assignments",
                    filter: `professional_user_id=eq.${userId}`,
                },
                {
                    event: "*",
                    schema: "public",
                    table: "cases",
                },
            ],
        });
    }

    return specs;
}

/**
 * Merges incoming notification rows by ID without duplicates and sorts newest-first.
 */
export function mergeNotificationsDeduplicated(existing = [], incoming = []) {
    const byId = new Map();
    for (const item of existing) {
        if (item?.id) byId.set(item.id, item);
    }
    for (const item of incoming) {
        if (!item?.id) continue;
        const prev = byId.get(item.id);
        byId.set(item.id, prev ? { ...prev, ...item } : item);
    }
    return Array.from(byId.values()).sort((a, b) => {
        const ta = new Date(a.created_at || 0).getTime();
        const tb = new Date(b.created_at || 0).getTime();
        return tb - ta;
    });
}

export function computeBackoffDelayMs(attempt = 1, baseMs = 2000, maxMs = 30000) {
    const safeAttempt = Math.max(1, Number(attempt) || 1);
    return Math.min(maxMs, baseMs * 2 ** (safeAttempt - 1));
}

export function classifyRealtimeStatus(states = []) {
    if (!Array.isArray(states) || states.length === 0) return "offline";
    if (states.some((s) => s === "CHANNEL_ERROR" || s === "TIMED_OUT")) return "fallback";
    if (states.every((s) => s === "SUBSCRIBED")) return "connected";
    if (states.some((s) => s === "CLOSED")) return "reconnecting";
    return "connecting";
}
