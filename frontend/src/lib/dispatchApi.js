import { api, getAccessToken, respondAssignment } from "./api.js";

/**
 * Live Progressive PCRN Level 1 Dispatch API boundary.
 *
 * Connects to:
 * - GET /api/dispatch/config
 * - GET /api/dispatch/offers
 * - POST /api/dispatch/offers/:offerId/accept
 * - POST /api/dispatch/offers/:offerId/decline
 * - GET /api/dispatch/cases/:caseId
 * - PUT /api/responders/location
 * - GET /api/responders/availability
 * - GET /api/responders/queue
 * - GET /api/escalations/queue & /api/escalations/mine
 */
export function getProgressiveDispatchApiStatus() {
    return {
        connected: true,
        phase: "Progressive Dispatch Live",
        message:
            "Connected to progressive radius dispatch endpoints (/dispatch/offers, /dispatch/cases, worker auto-expansion across 1 -> 2 -> 5 -> 10 km, and automatic L2 exhaustion escalation).",
    };
}

export async function getDispatchConfig() {
    if (!getAccessToken()) return [];
    const data = await api("/dispatch/config");
    return Array.isArray(data) ? data : [];
}

export async function listDispatchOffers(status = "OFFERED") {
    if (!getAccessToken()) return [];
    const qs = status ? `?status=${encodeURIComponent(status)}` : "";
    const data = await api(`/dispatch/offers${qs}`);
    return Array.isArray(data) ? data : [];
}

export async function acceptDispatchOffer(offerId) {
    return api(`/dispatch/offers/${encodeURIComponent(offerId)}/accept`, {
        method: "POST",
        body: JSON.stringify({}),
    });
}

export async function declineDispatchOffer(offerId, reason) {
    return api(`/dispatch/offers/${encodeURIComponent(offerId)}/decline`, {
        method: "POST",
        body: JSON.stringify(reason ? { reason } : {}),
    });
}

export async function getCaseDispatch(caseId) {
    if (!getAccessToken() || !caseId) return null;
    return api(`/dispatch/cases/${encodeURIComponent(caseId)}`);
}

export async function fetchResponderQueue() {
    if (!getAccessToken()) return [];
    const data = await api("/responders/queue");
    return Array.isArray(data) ? data : [];
}

export async function fetchResponderAvailability() {
    if (!getAccessToken()) return [];
    const data = await api("/responders/availability");
    return Array.isArray(data) ? data : [];
}

export async function fetchResponderLocation() {
    if (!getAccessToken()) return null;
    try {
        const data = await api("/responders/location");
        return data && typeof data === "object" ? data : null;
    } catch {
        return null;
    }
}

export async function updateResponderLocation(latitude, longitude, extra = {}) {
    const rawAccuracy =
        extra.accuracyM !== undefined ? extra.accuracyM : extra.accuracy_m;
    let accuracyM;
    if (rawAccuracy !== undefined) {
        if (rawAccuracy === null) {
            accuracyM = null;
        } else {
            const num = Number(rawAccuracy);
            accuracyM = Number.isFinite(num) && num >= 0 ? Math.min(Math.round(num), 100000) : null;
        }
    }

    const payload = {
        latitude,
        longitude,
        ...(accuracyM !== undefined ? { accuracy_m: accuracyM } : {}),
        ...(extra.source ? { location_source: extra.source } : {}),
        ...(extra.location_source ? { location_source: extra.location_source } : {}),
    };
    return api("/responders/location", {
        method: "PUT",
        body: JSON.stringify(payload),
    });
}

export async function fetchAuthorizedCaseDetails(caseId) {
    return api(`/cases/${encodeURIComponent(caseId)}`);
}

export async function acceptOrDeclineOffer(caseId, assignmentId, decision, reason) {
    return respondAssignment(caseId, assignmentId, decision, reason);
}

export async function fetchL2EscalationData() {
    if (!getAccessToken()) return { queue: [], mine: [] };
    const [queue, mine] = await Promise.all([
        api("/escalations/queue"),
        api("/escalations/mine"),
    ]);
    return {
        queue: Array.isArray(queue) ? queue : [],
        mine: Array.isArray(mine) ? mine : [],
    };
}
