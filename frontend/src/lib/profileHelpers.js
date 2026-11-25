import { describeDataOrigin } from "./analyticsHelpers.js";

const ROLE_LABELS = {
    citizen: "Citizen",
    pcrn_l1: "Level 1 · Verified Citizen",
    pcrn_l2: "Level 2 · Certified Community Responder",
    pcrn_l3: "Level 3 · Child Protection Professional",
    ngo: "Partner NGO",
    admin: "Administrator",
};

/**
 * Computes uppercase initials from a full name without falling back to mock identities.
 */
export function computeInitials(name, fallback = "U") {
    const parts = String(name || "")
        .trim()
        .split(/\s+/)
        .filter(Boolean);
    if (parts.length === 0) return fallback;
    return parts
        .slice(0, 2)
        .map((p) => p[0])
        .join("")
        .toUpperCase();
}

/**
 * Formats an ISO timestamp as "Month Year" or returns a neutral placeholder if missing.
 */
export function formatMemberSince(isoDate) {
    if (!isoDate) return "Member";
    const parsed = new Date(isoDate);
    if (Number.isNaN(parsed.getTime())) return "Member";
    return parsed.toLocaleDateString("en-IN", { month: "long", year: "numeric" });
}

export function formatLocation(city, state) {
    const joined = [city, state]
        .map((v) => String(v || "").trim())
        .filter(Boolean)
        .join(", ");
    return joined || "Location not set";
}

export function formatResponseMinutes(minutes, emptyText = "—") {
    if (minutes === null || minutes === undefined || Number.isNaN(Number(minutes))) {
        return emptyText;
    }
    const mins = Math.round(Number(minutes));
    if (mins < 60) return `${mins} min`;
    const hours = Math.floor(mins / 60);
    const rem = mins % 60;
    return rem > 0 ? `${hours}h ${rem}m` : `${hours}h`;
}

/**
 * Resolves a user's approval status for a target role using server-returned role_statuses.
 */
export function getRoleApprovalMeta(profile, targetRole) {
    const statuses = Array.isArray(profile?.role_statuses) ? profile.role_statuses : [];
    const match = statuses.find((r) => r.role === targetRole);
    const hasActiveRole = Array.isArray(profile?.roles) && profile.roles.includes(targetRole);
    const approval = match?.approval_status || (hasActiveRole ? "APPROVED" : "NOT_APPLIED");

    switch (approval) {
        case "APPROVED":
            return {
                status: "APPROVED",
                isActive: match ? Boolean(match.is_active) : true,
                label: match && !match.is_active ? "Approved (Inactive)" : "Approved",
                tone: match && !match.is_active ? "muted" : "verified",
            };
        case "PENDING":
            return {
                status: "PENDING",
                isActive: false,
                label: "Pending Review",
                tone: "pending",
            };
        case "REJECTED":
            return {
                status: "REJECTED",
                isActive: false,
                label: "Rejected",
                tone: "emergency",
            };
        default:
            return {
                status: "NOT_APPLIED",
                isActive: false,
                label: "Not Applied",
                tone: "muted",
            };
    }
}

/**
 * Builds the view model for an authenticated user's profile strictly from backend data.
 */
export function deriveProfileIdentityView(profile, fallbackLabel = "Authenticated User") {
    if (!profile) {
        return {
            name: fallbackLabel,
            initials: computeInitials(fallbackLabel, "U"),
            email: "",
            mobile: "",
            city: "",
            state: "",
            location: "Location not set",
            joinedLabel: "Member",
            roleLabel: fallbackLabel,
            isComplete: false,
            missingFields: ["name", "mobile", "location"],
        };
    }

    const name = String(profile.name || "").trim() || fallbackLabel;
    const missingFields = [];
    if (!String(profile.name || "").trim()) missingFields.push("name");
    if (!String(profile.mobile || "").trim()) missingFields.push("mobile");
    if (!String(profile.city || "").trim()) missingFields.push("location");

    return {
        name,
        initials: String(profile.initials || "").trim() || computeInitials(name, "U"),
        email: String(profile.email || "").trim(),
        mobile: String(profile.mobile || "").trim(),
        city: String(profile.city || "").trim(),
        state: String(profile.state || "").trim(),
        location: formatLocation(profile.city, profile.state),
        joinedLabel: formatMemberSince(profile.joined),
        roleLabel: ROLE_LABELS[profile.role] || profile.role || fallbackLabel,
        isComplete: missingFields.length === 0,
        missingFields,
    };
}

/**
 * Normalizes GET /api/organizations/:orgId/impact responses into UI-safe fields
 * with explicit data-origin attribution and honest nulls.
 */
export function normalizeNgoImpactData(payload, meta = null) {
    const referrals = payload?.referrals ?? {};
    const team = payload?.team ?? {};
    const outcomes = payload?.outcomes ?? {};
    const origin = payload?.data_origin || meta?.origin || "NO_DATA";
    const originInfo = describeDataOrigin(origin, {
        demoCount: payload?.demo_count ?? meta?.demoCount ?? 0,
        liveCount: payload?.live_count ?? meta?.liveCount ?? 0,
    });

    return {
        organization: payload?.organization || null,
        dateRange: payload?.date_range || null,
        originInfo,
        referrals: {
            received: Number(referrals.received ?? 0),
            accepted: Number(referrals.accepted ?? 0),
            declined: Number(referrals.declined ?? 0),
            pendingOffer: Number(referrals.pending_offer ?? 0),
            avgResponseLabel: formatResponseMinutes(referrals.avg_response_minutes, "Insufficient data"),
            avgResponseMinutes: referrals.avg_response_minutes ?? null,
        },
        team: {
            totalMembers: Number(team.total_members ?? 0),
            authorizedL3Active: Number(team.authorized_l3_active ?? 0),
            assignedCasesToL3: Number(team.assigned_cases_to_l3 ?? 0),
        },
        outcomes: {
            interventionsRecorded: Number(outcomes.interventions_recorded ?? 0),
            followupsTotal: Number(outcomes.followups_total ?? 0),
            followupsCompleted: Number(outcomes.followups_completed ?? 0),
            followupsPending: Number(outcomes.followups_pending ?? 0),
            partnerConfirmedOutcomes: Number(outcomes.partner_confirmed_outcomes ?? 0),
            closedCases: Number(outcomes.closed_cases ?? 0),
            closedWithoutConfirmedOutcome: Number(outcomes.closed_without_confirmed_outcome ?? 0),
            activeCases: Number(outcomes.active_cases ?? 0),
            confirmedOutcomeRatePct: outcomes.confirmed_outcome_rate_pct ?? null,
        },
        monthlyActivity: Array.isArray(payload?.monthly_activity) ? payload.monthly_activity : [],
        areaDistribution: Array.isArray(payload?.area_distribution) ? payload.area_distribution : [],
        areasServed: Array.isArray(payload?.areas_served) ? payload.areas_served : [],
        methodology: payload?.methodology || "",
        limitations: payload?.limitations || "",
    };
}
