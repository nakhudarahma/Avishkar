export const DECLINE_REASONS = [
    "At current active case capacity",
    "Required specialized service temporarily unavailable",
    "Case location outside active field coverage",
    "Designated caseworker team currently unavailable",
];

export const DEFAULT_SERVICE_LABELS = {
    MEDICAL_ASSISTANCE: "Medical assistance",
    EMERGENCY_HEALTHCARE: "Emergency healthcare",
    SHELTER_ACCOMMODATION: "Shelter and temporary accommodation",
    FOOD_SUPPLIES: "Food and essential supplies",
    LEGAL_ASSISTANCE: "Legal assistance",
    COUNSELLING_PSYCHOSOCIAL: "Counselling and psychosocial support",
    CHILD_PROTECTION_REHAB: "Child protection and rehabilitation",
    EDUCATION_DEVELOPMENT: "Education and child development",
    POLICE_PROTECTION: "Police protection and rescue",
};

export function formatServiceLabel(code, catalog = []) {
    if (!code) return "General support";
    const found = Array.isArray(catalog) ? catalog.find((item) => item.code === code) : null;
    if (found?.label) return found.label;
    if (DEFAULT_SERVICE_LABELS[code]) return DEFAULT_SERVICE_LABELS[code];
    return String(code)
        .toLowerCase()
        .replace(/_/g, " ")
        .replace(/\b\w/g, (ch) => ch.toUpperCase());
}

export function validateDeclineReason(reason) {
    const trimmed = typeof reason === "string" ? reason.trim() : "";
    if (trimmed.length < 3) {
        return {
            valid: false,
            trimmed,
            error: "Please select or enter a brief decline reason (minimum 3 characters) for audit records.",
        };
    }
    return { valid: true, trimmed, error: null };
}

export function mapQueueRowToReferral(row, catalog = []) {
    if (!row) return null;
    const c = Array.isArray(row.cases) ? row.cases[0] : row.cases;
    if (!c) return null;
    const meta = row.routing_metadata && typeof row.routing_metadata === "object"
        ? row.routing_metadata
        : {};
    const matchedCodes = Array.isArray(meta.matched_services) ? meta.matched_services : [];
    const requiredCodes = Array.isArray(meta.required_services) ? meta.required_services : [];
    const urgent = c.emergency_level === "IMMEDIATE";
    const receivedDate = row.offered_at
        ? new Date(row.offered_at).toLocaleDateString("en-IN", { day: "2-digit", month: "short" })
        : "Recently";

    return {
        id: c.case_code || row.case_id,
        caseId: c.case_code || row.case_id,
        backendCaseId: row.case_id,
        assignmentId: row.id,
        concern: (c.child_description || "Verified NGO referral").split(/[.!?]/)[0],
        area: c.location_label || "Approximate zone only",
        priority: urgent ? "urgent" : c.emergency_level === "URGENT" ? "high" : "medium",
        distanceKm: row.distance_km != null ? `${Number(row.distance_km).toFixed(1)} km` : "Nearby",
        time: receivedDate,
        receivedAt: receivedDate,
        source: "PCRN Verified",
        matchedServices: matchedCodes.map((code) => ({
            code,
            label: formatServiceLabel(code, catalog),
        })),
        requiredServices: requiredCodes.map((code) => ({
            code,
            label: formatServiceLabel(code, catalog),
        })),
        areaMatchType: meta.area_match_type || null,
        sensitive: {
            childProfile: c.child_description || "Refer to case file",
            context: "Approved NGO referral following PCRN human verification.",
        },
    };
}

export function summarizeRoutingEligibility(eligibility) {
    if (!eligibility || !Array.isArray(eligibility.checks)) {
        return {
            eligible: false,
            passedCount: 0,
            totalCount: 0,
            blockingReasons: ["Routing status not loaded"],
        };
    }
    const passedCount = eligibility.checks.filter((c) => c.passed).length;
    const blockingReasons = eligibility.checks
        .filter((c) => !c.passed)
        .map((c) => c.detail);
    return {
        eligible: Boolean(eligibility.eligible),
        passedCount,
        totalCount: eligibility.checks.length,
        blockingReasons,
    };
}
