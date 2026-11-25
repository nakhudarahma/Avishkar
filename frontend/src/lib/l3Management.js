/**
 * Pure domain helpers for Partner NGO-controlled Level 3 professional registration,
 * authorization, invitation status formatting, case assignment filtering, and
 * strict identity/authorization/assignment separation.
 */

export const PROFESSIONAL_ROLE_OPTIONS = [
    "Child-Welfare Professional",
    "Case Lead",
    "Field Coordinator",
    "Program Head",
    "Medical Professional",
    "Legal Advisor",
    "Psychologist",
    "Social Worker",
];

export const IDENTITY_STATUS_META = {
    UNVERIFIED: {
        label: "Identity Unverified",
        tone: "muted",
        detail: "Identity verification has not been completed yet.",
    },
    SIMULATED_DIGILOCKER: {
        label: "Simulated DigiLocker (Prototype)",
        tone: "pending",
        detail: "Prototype simulation only — NOT a live government or DigiLocker identity check.",
    },
    VERIFIED: {
        label: "Identity Verified",
        tone: "verified",
        detail: "Verified identity on record.",
    },
};

export const AUTHORIZATION_STATUS_META = {
    PENDING_AUTHORIZATION: {
        label: "Pending NGO Authorization",
        tone: "pending",
        detail: "Accepted invitation; waiting for Partner NGO authorization before L3 access activates.",
    },
    APPROVED: {
        label: "NGO Authorized",
        tone: "verified",
        detail: "Authorized by Partner NGO to act as a Level 3 professional.",
    },
    REJECTED: {
        label: "Not Approved by NGO",
        tone: "emergency",
        detail: "Application declined by Partner NGO.",
    },
    REVOKED: {
        label: "Authorization Revoked",
        tone: "emergency",
        detail: "Partner NGO revoked Level 3 authorization; active case access removed.",
    },
};

export const INVITATION_STATUS_META = {
    PENDING: { label: "Pending Acceptance", tone: "pending" },
    ACCEPTED: { label: "Accepted", tone: "info" },
    DECLINED: { label: "Declined", tone: "muted" },
    REVOKED: { label: "Revoked", tone: "emergency" },
    EXPIRED: { label: "Expired", tone: "muted" },
};

export function getIdentityStatusMeta(status) {
    return IDENTITY_STATUS_META[status] || IDENTITY_STATUS_META.UNVERIFIED;
}

export function getAuthorizationStatusMeta(status) {
    return AUTHORIZATION_STATUS_META[status] || AUTHORIZATION_STATUS_META.PENDING_AUTHORIZATION;
}

export function getInvitationStatusMeta(status) {
    return INVITATION_STATUS_META[status] || INVITATION_STATUS_META.PENDING;
}

/**
 * Only active, NGO-authorized `pcrn_l3` professionals belonging to this Partner NGO
 * may be assigned or reassigned to accepted child-welfare cases.
 */
export function filterAssignableProfessionals(professionals) {
    if (!Array.isArray(professionals)) return [];
    return professionals.filter(
        (p) =>
            p &&
            p.approved === true &&
            p.authorization_status === "APPROVED" &&
            p.is_active === true &&
            p.is_l3_authorized === true &&
            p.member_role === "pcrn_l3",
    );
}

export function normalizeProfessionalRecord(raw) {
    if (!raw || typeof raw !== "object") return null;
    const nestedProf = Array.isArray(raw.profiles) ? raw.profiles[0] : raw.profiles;
    const name = raw.full_name || nestedProf?.full_name || raw.email || "Team Professional";
    const initials = name
        .split(/\s+/)
        .filter(Boolean)
        .map((s) => s[0])
        .join("")
        .slice(0, 2)
        .toUpperCase() || "?";

    return {
        user_id: raw.user_id,
        name,
        initials,
        email: raw.email || "",
        mobile: raw.mobile_number || nestedProf?.mobile_number || "",
        city: raw.city_district || nestedProf?.city_district || "",
        state: raw.state || nestedProf?.state || "",
        role: raw.member_title || "Child-Welfare Professional",
        member_role: raw.member_role || "pcrn_l3",
        specialization: raw.specialization || "",
        credentials_summary: raw.credentials_summary || "",
        approved: Boolean(raw.approved),
        authorization_status: raw.authorization_status || (raw.approved ? "APPROVED" : "PENDING_AUTHORIZATION"),
        is_active: raw.is_active !== false,
        is_l3_authorized: Boolean(raw.is_l3_authorized),
        identity_verification_status: raw.identity_verification_status || "UNVERIFIED",
        active_cases_count: Number(raw.active_cases_count || 0),
        authorized_at: raw.authorized_at || null,
        revoked_at: raw.revoked_at || null,
        revocation_reason: raw.revocation_reason || "",
        created_at: raw.created_at || null,
        organization_id: raw.organization_id || null,
        organization_name: raw.organization_name || "Partner NGO",
    };
}

export function filterTeamMembers(members, { query = "", filter = "all" } = {}) {
    if (!Array.isArray(members)) return [];
    const q = query.trim().toLowerCase();

    return members.filter((m) => {
        if (!m) return false;
        if (filter === "authorized" && !(m.authorization_status === "APPROVED" && m.is_active && m.is_l3_authorized)) {
            return false;
        }
        if (filter === "pending_auth" && m.authorization_status !== "PENDING_AUTHORIZATION") {
            return false;
        }
        if (filter === "inactive_revoked" && !(m.authorization_status === "REVOKED" || m.authorization_status === "REJECTED" || (m.authorization_status === "APPROVED" && !m.is_active))) {
            return false;
        }
        if (!q) return true;
        const haystack = [m.name, m.email, m.role, m.specialization, m.city]
            .filter(Boolean)
            .join(" ")
            .toLowerCase();
        return haystack.includes(q);
    });
}

export function validateInviteForm({ fullName, email, memberTitle }) {
    const name = String(fullName || "").trim();
    const mail = String(email || "").trim().toLowerCase();
    const title = String(memberTitle || "").trim();
    if (name.length < 2) return { valid: false, error: "Full name (at least 2 characters) is required." };
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(mail)) {
        return { valid: false, error: "A valid email address is required." };
    }
    if (title.length < 2) return { valid: false, error: "Role title is required." };
    return { valid: true, normalized: { full_name: name, email: mail, member_title: title } };
}

export function validateReassignmentForm({ currentUserId, nextUserId, reason }) {
    const cleanNext = String(nextUserId || "").trim();
    const cleanReason = String(reason || "").trim();
    if (!cleanNext) return { valid: false, error: "Select a replacement authorized Level 3 professional." };
    if (currentUserId && cleanNext === currentUserId) {
        return { valid: false, error: "Select a different professional to reassign this case." };
    }
    if (cleanReason.length < 3) {
        return { valid: false, error: "Enter a brief reassignment reason (at least 3 characters) for audit history." };
    }
    return { valid: true };
}

export function classifyL3Cases(cases) {
    if (!Array.isArray(cases)) {
        return { assigned: [], active: [], completed: [], reported: [] };
    }
    const assignedCases = cases.filter((c) => c && (c.isAssignedL3 || !c.isReportedByMe));
    return {
        assigned: assignedCases.filter((c) => c.status !== "resolved"),
        active: assignedCases.filter((c) => c.status === "intervention"),
        completed: assignedCases.filter((c) => c.status === "resolved"),
        reported: cases.filter((c) => c && c.isReportedByMe),
    };
}
