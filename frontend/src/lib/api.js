import {
    clearPendingOtpChallenge,
    savePendingOtpChallenge,
} from "./otpHelpers.js";

const API_BASE = (process.env.REACT_APP_API_URL || "").replace(/\/$/, "");
const TOKEN_KEY = "nirikshan_access_token";
const REFRESH_KEY = "nirikshan_refresh_token";

export function getAccessToken() {
    try { return window.sessionStorage.getItem(TOKEN_KEY); } catch { return null; }
}

export function getRefreshToken() {
    try { return window.sessionStorage.getItem(REFRESH_KEY); } catch { return null; }
}

export function saveSession(session) {
    window.sessionStorage.setItem(TOKEN_KEY, session.access_token);
    if (session.refresh_token) window.sessionStorage.setItem(REFRESH_KEY, session.refresh_token);
    if (typeof window !== "undefined" && session?.access_token) {
        window.dispatchEvent(
            new CustomEvent("nirikshan:token-updated", {
                detail: { accessToken: session.access_token },
            }),
        );
    }
}

export function clearSession(options = {}) {
    try {
        window.sessionStorage.removeItem(TOKEN_KEY);
        window.sessionStorage.removeItem(REFRESH_KEY);
        window.sessionStorage.removeItem("nirikshan_profile");
        window.sessionStorage.removeItem("nirikshan_active_role");
    } catch { /* storage can be disabled */ }
    clearPendingOtpChallenge();
    if (typeof window !== "undefined") {
        window.dispatchEvent(new CustomEvent("nirikshan:session-cleared"));
        if (options.expired) {
            window.dispatchEvent(new CustomEvent("nirikshan:auth-expired"));
        }
    }
}

async function fetchApiResponse(path, options = {}) {
    const headers = new Headers(options.headers || {});
    const token = getAccessToken();
    if (token) headers.set("Authorization", `Bearer ${token}`);
    if (options.body && !(options.body instanceof FormData)) headers.set("Content-Type", "application/json");
    const response = await fetch(`${API_BASE}/api${path}`, { ...options, headers });

    if (
        response.status === 401 &&
        !options._retried &&
        !path.startsWith("/auth/google") &&
        !path.startsWith("/auth/otp/") &&
        !path.startsWith("/auth/demo-login") &&
        !path.startsWith("/auth/refresh")
    ) {
        const refreshToken = getRefreshToken();
        if (refreshToken) {
            try {
                const refreshRes = await fetch(`${API_BASE}/api/auth/refresh`, {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ refresh_token: refreshToken }),
                });
                if (refreshRes.ok) {
                    const refreshed = await refreshRes.json().catch(() => null);
                    if (refreshed?.access_token) {
                        saveSession(refreshed);
                        return fetchApiResponse(path, { ...options, _retried: true });
                    }
                }
            } catch {
                // fall through and clear session
            }
            clearSession({ expired: true });
        } else if (token) {
            clearSession({ expired: true });
        }
    }

    if (response.status === 204) return { response, payload: null };
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) {
        const err = new Error(payload.error || `Request failed (${response.status})`);
        err.status = response.status;
        throw err;
    }
    return { response, payload };
}

export async function api(path, options = {}) {
    const { payload } = await fetchApiResponse(path, options);
    return payload;
}

export async function apiWithMeta(path, options = {}) {
    const { response, payload } = await fetchApiResponse(path, options);
    return {
        data: payload,
        meta: {
            origin: response.headers.get("X-Data-Origin") || payload?.dataOrigin || payload?.data_origin || null,
            demoCount: Number(response.headers.get("X-Demo-Count") ?? payload?.demoSampleSize ?? payload?.demo_count ?? 0),
            liveCount: Number(response.headers.get("X-Live-Count") ?? payload?.liveSampleSize ?? payload?.live_count ?? 0),
            suppressionK: Number(response.headers.get("X-Suppression-K") ?? payload?.suppression?.k ?? 5),
            totalCount: Number(response.headers.get("X-Total-Count") ?? (Array.isArray(payload) ? payload.length : 0)),
            hasMore: response.headers.get("X-Has-More") === "true",
            dateFrom: response.headers.get("X-Date-Range-From") || null,
            dateTo: response.headers.get("X-Date-Range-To") || null,
        },
    };
}

export async function restoreSession() {
    let token = getAccessToken();
    const refreshToken = getRefreshToken();
    if (!token && !refreshToken) return null;

    if (!token && refreshToken) {
        try {
            const refreshRes = await fetch(`${API_BASE}/api/auth/refresh`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ refresh_token: refreshToken }),
            });
            if (!refreshRes.ok) {
                clearSession({ expired: true });
                return null;
            }
            const refreshed = await refreshRes.json().catch(() => null);
            if (!refreshed?.access_token) {
                clearSession({ expired: true });
                return null;
            }
            saveSession(refreshed);
            token = refreshed.access_token;
        } catch {
            clearSession({ expired: true });
            return null;
        }
    }

    try {
        const profile = await api("/profile");
        window.sessionStorage.setItem("nirikshan_profile", JSON.stringify(profile));
        return profile;
    } catch {
        clearSession({ expired: true });
        return null;
    }
}

export async function signInWithGoogle(idToken, nonce) {
    const res = await api("/auth/google", {
        method: "POST",
        body: JSON.stringify({ id_token: idToken, ...(nonce ? { nonce } : {}) }),
    });
    if (res?.otp_required && res?.challenge_token) {
        savePendingOtpChallenge(res);
        return res;
    }
    saveSession(res);
    try {
        const profile = await api("/profile");
        window.sessionStorage.setItem("nirikshan_profile", JSON.stringify(profile));
        return { ...res, profile };
    } catch (error) {
        clearSession();
        throw error;
    }
}

export async function verifyEmailOtp(challengeToken, otp) {
    const session = await api("/auth/otp/verify", {
        method: "POST",
        body: JSON.stringify({ challenge_token: challengeToken, otp }),
    });
    saveSession(session);
    clearPendingOtpChallenge();
    try {
        const profile = await api("/profile");
        window.sessionStorage.setItem("nirikshan_profile", JSON.stringify(profile));
        return { ...session, profile };
    } catch (error) {
        clearSession();
        throw error;
    }
}

export async function resendEmailOtp(challengeToken) {
    const updated = await api("/auth/otp/resend", {
        method: "POST",
        body: JSON.stringify({ challenge_token: challengeToken }),
    });
    savePendingOtpChallenge(updated);
    return updated;
}

export async function cancelEmailOtp(challengeToken) {
    clearPendingOtpChallenge();
    if (!challengeToken) return;
    await api("/auth/otp/cancel", {
        method: "POST",
        body: JSON.stringify({ challenge_token: challengeToken }),
    }).catch(() => {});
}

export async function signInDemoRole(role) {
    const session = await api("/auth/demo-login", {
        method: "POST",
        body: JSON.stringify({ role }),
    });
    saveSession(session);
    try {
        window.sessionStorage.setItem("nirikshan_active_role", role);
        const profile = await api("/profile");
        window.sessionStorage.setItem("nirikshan_profile", JSON.stringify(profile));
        return { ...session, profile, demo_role: role };
    } catch (error) {
        clearSession();
        throw error;
    }
}

export function mapApiCase(row) {
    const statusMap = {
        PENDING_ROUTING: "under_review", SUBMITTED: "under_review", ROUTING: "under_review",
        ASSIGNED: "assigned", ACCEPTED: "assigned", VERIFICATION: "under_review",
        VERIFIED: "verified", NOT_VERIFIED: "resolved", NEEDS_SUPPORT: "response_initiated",
        ORG_PENDING: "response_initiated", INTERVENTION: "intervention", FOLLOW_UP: "intervention", CLOSED: "resolved", CANCELLED: "cancelled",
    };
    const when = row.created_at ? new Date(row.created_at) : new Date();
    const location = row.location_label || "Location withheld";
    const caseCode = row.case_code || row.id;
    const history = row.case_status_history || [];
    const reportDetails = row.report_details || {};
    const stillPresent = reportDetails.still_present === "Not sure"
        ? "not_sure"
        : (reportDetails.still_present || "Yes").toLowerCase();
    const timeline = history.map((event) => ({
        text: event.note || event.status.replaceAll("_", " "),
        step: event.status.replaceAll("_", " "),
        state: "complete",
        at: event.created_at ? new Date(event.created_at).toLocaleString("en-IN") : "",
        actor: "",
        source: event.note?.startsWith("[L3") ? "l3" : "backend",
    }));
    const notes = history.map((event) => event.note || "").join(" ");
    const profAssign = row.professional_assignment || null;
    return {
        id: caseCode,
        uuid: row.id,
        concern: (row.child_description || "Child welfare concern").split(/[.!?]/)[0].slice(0, 80),
        area: location,
        locationLabel: location,
        latitude: Number.isFinite(Number(row.latitude)) ? Number(row.latitude) : null,
        longitude: Number.isFinite(Number(row.longitude)) ? Number(row.longitude) : null,
        emergencyLevel: row.emergency_level || "STANDARD",
        date: when.toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" }),
        submittedAt: when.toLocaleString("en-IN"),
        status: statusMap[row.status] || "under_review",
        priority: row.emergency_level === "IMMEDIATE" ? "urgent" : row.emergency_level === "URGENT" ? "high" : "medium",
        observation: row.child_description || "",
        isReportedByMe: Boolean(row.is_reported_by_me),
        isAssignedL3: Boolean(row.is_assigned_l3 || profAssign),
        professionalAssignment: profAssign,
        organization: profAssign?.organization_name || "Assigned Partner NGO",
        organizationContact: profAssign
            ? {
                  name: profAssign.organization_name,
                  phone: profAssign.organization_phone || null,
                  email: profAssign.organization_email || null,
              }
            : null,
        note: profAssign?.notes || "",
        childInfo: {
            ageBand: reportDetails.age_band || "Unknown",
            count: reportDetails.child_count || "Unknown",
            stillPresent,
            childPresent: stillPresent,
            observation: (row.report_categories || []).join(", ") || row.child_description || "",
        },
        categories: row.report_categories || [],
        assistanceRequested: (row.case_assistance || []).some((item) => item.assistance_type !== "PCRN"),
        emergency: row.emergency_level === "IMMEDIATE",
        reportState: reportDetails.state || null,
        reportDistrict: reportDetails.district || null,
        timeline,
        current: "l3",
        l3Reviewed: notes.includes("[L3 REVIEWED]"),
        l3InterventionStarted: notes.includes("[L3 INTERVENTION_STARTED]"),
        resolvedByL3: row.status === "CLOSED" && notes.includes("L3 outcome"),
        cannotCallEmergency: Boolean(row.cannot_call_emergency),
        sensitive: {
            childProfile: row.child_description || "No additional child profile details were submitted.",
            reporterContext: "Reporter identity is protected and is not included in this professional view.",
            evidence: "Use reveal to load the case evidence securely.",
        },
        outcomeNote: (row.case_interventions || []).at?.(-1)?.notes,
        verdict: (row.case_interventions || []).at?.(-1)?.outcome,
        outcomeAt: (row.case_interventions || []).at?.(-1)?.created_at ? new Date((row.case_interventions || []).at(-1).created_at).toLocaleString("en-IN") : "",
    };
}

export async function listCases() {
    const data = await api("/cases");
    return Array.isArray(data) ? data.map(mapApiCase) : [];
}

export async function createCaseReport(payload, idempotencyKey) {
    return api("/cases", {
        method: "POST",
        headers: idempotencyKey ? { "Idempotency-Key": idempotencyKey } : undefined,
        body: JSON.stringify(payload),
    });
}

export async function uploadCaseEvidence(caseId, file, idempotencyKey) {
    const body = new FormData();
    body.append("file", file);
    return api(`/cases/${encodeURIComponent(caseId)}/evidence`, {
        method: "POST",
        headers: idempotencyKey ? { "Idempotency-Key": idempotencyKey } : undefined,
        body,
    });
}

export async function getCaseEvidence(caseId) {
    const data = await api(`/cases/${encodeURIComponent(caseId)}/evidence`);
    return Array.isArray(data) ? data : [];
}

export async function getCase(caseCode) {
    return mapApiCase(await api(`/cases/${encodeURIComponent(caseCode)}`));
}

export async function logoutSession() {
    try {
        if (getAccessToken()) {
            await api("/auth/logout", { method: "POST" });
        }
    } catch {
        // Ignore network/expired errors when logging out locally
    } finally {
        clearSession();
    }
}

export async function verifyCase(caseId, status, notes) {
    return api(`/cases/${encodeURIComponent(caseId)}/verification`, {
        method: "POST",
        body: JSON.stringify({ status, notes }),
    });
}

export async function escalateCase(caseId, reason) {
    return api(`/cases/${encodeURIComponent(caseId)}/escalations`, {
        method: "POST",
        body: JSON.stringify({ reason }),
    });
}

export async function respondAssignment(caseId, assignmentId, decision, reason) {
    return api(`/cases/${encodeURIComponent(caseId)}/assignments/respond`, {
        method: "POST",
        body: JSON.stringify({
            assignment_id: assignmentId,
            decision,
            ...(reason ? { reason } : {}),
        }),
    });
}

export async function recordIntervention(caseId, notes, outcome) {
    return api(`/cases/${encodeURIComponent(caseId)}/intervention`, {
        method: "POST",
        body: JSON.stringify({ notes, ...(outcome ? { outcome } : {}) }),
    });
}

export async function recordFollowup(caseId, notes, scheduledFor, outcome) {
    return api(`/cases/${encodeURIComponent(caseId)}/followup`, {
        method: "POST",
        body: JSON.stringify({
            notes,
            ...(scheduledFor ? { scheduled_for: scheduledFor } : {}),
            ...(outcome ? { outcome } : {}),
        }),
    });
}

export async function updateFollowupOutcome(caseId, followupId, outcome, notes) {
    return api(
        `/cases/${encodeURIComponent(caseId)}/followup/${encodeURIComponent(followupId)}`,
        {
            method: "PATCH",
            body: JSON.stringify({
                outcome,
                ...(notes ? { notes } : {}),
            }),
        },
    );
}

export async function requestClosure(caseId, note) {
    return api(`/cases/${encodeURIComponent(caseId)}/complete`, {
        method: "POST",
        body: JSON.stringify({ note }),
    });
}

export async function flagEmergency(caseId) {
    return api(`/cases/${encodeURIComponent(caseId)}/emergency-flag`, {
        method: "POST",
        body: JSON.stringify({}),
    });
}

export async function getEmergencyContacts({ state, district } = {}, options = {}) {
    const params = new URLSearchParams();
    if (typeof state === "string" && state.trim()) params.set("state", state.trim());
    if (typeof district === "string" && district.trim()) params.set("district", district.trim());
    const qs = params.toString();
    return api(`/emergency/contacts${qs ? `?${qs}` : ""}`, options);
}

export async function getAnalyticsSummary(queryString = "", options = {}) {
    const suffix = queryString ? `?${queryString}` : "";
    return api(`/analytics/summary${suffix}`, options);
}

export async function getVulnerabilityBaseline(queryString = "", options = {}) {
    const suffix = queryString ? `?${queryString}` : "";
    return apiWithMeta(`/analytics/vulnerability-baseline${suffix}`, options);
}

export async function getSpatiotemporalPatterns(queryString = "", options = {}) {
    const suffix = queryString ? `?${queryString}` : "";
    return apiWithMeta(`/analytics/spatiotemporal-patterns${suffix}`, options);
}

export async function getCorroboration(queryString = "", options = {}) {
    const suffix = queryString ? `?${queryString}` : "";
    return apiWithMeta(`/analytics/corroboration${suffix}`, options);
}

export async function getVulnerabilityMap(queryString = "", options = {}) {
    const suffix = queryString ? `?${queryString}` : "";
    return apiWithMeta(`/analytics/vulnerability-map${suffix}`, options);
}

export async function getBlindSpots(queryString = "", options = {}) {
    const suffix = queryString ? `?${queryString}` : "";
    return apiWithMeta(`/analytics/blind-spots${suffix}`, options);
}

export async function getResponseTimes(queryString = "", options = {}) {
    const suffix = queryString ? `?${queryString}` : "";
    return apiWithMeta(`/analytics/response-times${suffix}`, options);
}

export async function getInterventionEffectiveness(queryString = "", options = {}) {
    const suffix = queryString ? `?${queryString}` : "";
    return apiWithMeta(`/analytics/intervention-effectiveness${suffix}`, options);
}

export async function getInterventionDisplacement(queryString = "", options = {}) {
    const suffix = queryString ? `?${queryString}` : "";
    return apiWithMeta(`/analytics/intervention-displacement${suffix}`, options);
}

export async function getDashboard(rolePath) {
    return api(`/dashboard/${encodeURIComponent(rolePath)}`);
}

export async function getOrganizationsMine() {
    return api("/organizations/mine");
}

export async function getOrgProfessionals(orgId, options = {}) {
    const qs = options.includeAll ? "?include_all=true" : "";
    const data = await api(`/organizations/${encodeURIComponent(orgId)}/professionals${qs}`);
    return Array.isArray(data) ? data : [];
}

export async function inviteOrgProfessional(orgId, payload) {
    return api(`/organizations/${encodeURIComponent(orgId)}/professionals`, {
        method: "POST",
        body: JSON.stringify(payload),
    });
}

export async function getOrgInvitations(orgId) {
    const data = await api(`/organizations/${encodeURIComponent(orgId)}/invitations`);
    return Array.isArray(data) ? data : [];
}

export async function revokeOrgInvitation(orgId, invitationId, reason) {
    return api(
        `/organizations/${encodeURIComponent(orgId)}/invitations/${encodeURIComponent(invitationId)}/revoke`,
        {
            method: "POST",
            body: JSON.stringify(reason ? { reason } : {}),
        },
    );
}

export async function updateOrgProfessional(orgId, userId, payload) {
    return api(
        `/organizations/${encodeURIComponent(orgId)}/professionals/${encodeURIComponent(userId)}`,
        {
            method: "PATCH",
            body: JSON.stringify(payload),
        },
    );
}

export async function getOrgCaseAssignments(orgId) {
    return api(`/organizations/${encodeURIComponent(orgId)}/case-assignments`);
}

export async function assignProfessional(caseId, organizationId, professionalUserId, notes) {
    return api(`/cases/${encodeURIComponent(caseId)}/assign-professional`, {
        method: "POST",
        body: JSON.stringify({
            organization_id: organizationId,
            professional_user_id: professionalUserId,
            ...(notes ? { notes } : {}),
        }),
    });
}

export async function reassignProfessional(caseId, assignmentId, payload) {
    return api(
        `/cases/${encodeURIComponent(caseId)}/assign-professional/${encodeURIComponent(assignmentId)}`,
        {
            method: "PATCH",
            body: JSON.stringify(payload),
        },
    );
}

export async function previewL3Invitation(token) {
    return api(`/l3/invitations/preview?token=${encodeURIComponent(token)}`);
}

export async function getMyL3Invitations() {
    return api("/l3/invitations/mine");
}

export async function acceptL3Invitation(payload) {
    return api("/l3/invitations/accept", {
        method: "POST",
        body: JSON.stringify(payload),
    });
}

export async function declineL3Invitation(payload) {
    return api("/l3/invitations/decline", {
        method: "POST",
        body: JSON.stringify(payload),
    });
}

export async function getCaseFollowups(caseId) {
    const data = await api(`/cases/${encodeURIComponent(caseId)}/followups`);
    return Array.isArray(data) ? data : [];
}

export async function getCaseChat(caseId) {
    const data = await api(`/cases/${encodeURIComponent(caseId)}/chat`);
    return Array.isArray(data) ? data : [];
}

export async function sendCaseChat(caseId, text) {
    return api(`/cases/${encodeURIComponent(caseId)}/chat`, {
        method: "POST",
        body: JSON.stringify({ text }),
    });
}

export async function getNotificationPreferences() {
    return api("/notifications/preferences");
}

export async function saveNotificationPreferences(preferences) {
    return api("/notifications/preferences", {
        method: "POST",
        body: JSON.stringify({ preferences }),
    });
}

export async function getServiceCatalog() {
    const data = await api("/organizations/services/catalog");
    return Array.isArray(data) ? data : [];
}

export async function getOrgRoutingProfile(orgId) {
    return api(`/organizations/${encodeURIComponent(orgId)}/routing-profile`);
}

export async function submitOrgService(orgId, payload) {
    return api(`/organizations/${encodeURIComponent(orgId)}/services`, {
        method: "POST",
        body: JSON.stringify(payload),
    });
}

export async function updateOrgServiceAvailability(orgId, serviceId, payload) {
    return api(`/organizations/${encodeURIComponent(orgId)}/services/${encodeURIComponent(serviceId)}`, {
        method: "PATCH",
        body: JSON.stringify(payload),
    });
}

export async function updateOrgOperationalAvailability(orgId, payload) {
    return api(`/organizations/${encodeURIComponent(orgId)}/availability`, {
        method: "PATCH",
        body: JSON.stringify(payload),
    });
}

export async function getNgoAreas() {
    const data = await api("/ngo/areas");
    return Array.isArray(data) ? data : [];
}

export async function addNgoArea(payload) {
    return api("/ngo/areas", {
        method: "POST",
        body: JSON.stringify(payload),
    });
}

export async function deleteNgoArea(areaId) {
    return api(`/ngo/areas/${encodeURIComponent(areaId)}`, {
        method: "DELETE",
    });
}

export async function getResponderAvailability() {
    const data = await api("/responders/availability");
    return Array.isArray(data) ? data : [];
}

export async function setResponderAvailability(payload) {
    return api("/responders/availability", {
        method: "PUT",
        body: JSON.stringify(payload),
    });
}

export async function updateMyProfile(payload) {
    return api("/profile", {
        method: "PATCH",
        body: JSON.stringify(payload),
    });
}

export async function getMyCredentials() {
    const data = await api("/credentials");
    return Array.isArray(data) ? data : [];
}

export async function getTrainingModules() {
    const data = await api("/training/modules");
    return Array.isArray(data) ? data : [];
}

export async function getTrainingProgress() {
    const data = await api("/training/progress");
    return Array.isArray(data) ? data : [];
}

export async function getOrgImpact(orgId, queryString = "", options = {}) {
    const suffix = queryString ? `?${queryString}` : "";
    return apiWithMeta(`/organizations/${encodeURIComponent(orgId)}/impact${suffix}`, options);
}

export async function getRealtimeConfig() {
    return api("/realtime/config");
}

export async function listNotifications() {
    const data = await api("/notifications");
    return Array.isArray(data) ? data : [];
}

export async function markNotificationRead(id) {
    return api(`/notifications/${encodeURIComponent(id)}/read`, { method: "PATCH" });
}

export async function markAllNotificationsRead() {
    return api("/notifications/read-all", { method: "PATCH" });
}
