export const EMERGENCY_DISCLAIMER =
    "NIRIKSHAN is a community coordination platform and does not replace ERSS-112, Child Helpline 1098, or statutory child-protection authorities.";

export const VERIFIED_NATIONAL_FALLBACK_CONTACTS = [
    {
        id: "national-erss-112",
        contact_name: "Emergency Response Support System (ERSS-112)",
        phone_number: "112",
        agency_type: "UNIFIED_EMERGENCY",
        service_category: "UNIFIED_EMERGENCY",
        scope: "NATIONAL",
        state: null,
        district: null,
        priority: 1,
        is_primary: true,
        description:
            "India primary unified emergency helpline coordinating police, medical, fire, and rescue services.",
        source_url: "https://www.mha.gov.in/emergency-response-support-system-erss",
        verification_status: "VERIFIED",
        is_active: true,
    },
    {
        id: "national-childline-1098",
        contact_name: "Child Helpline 1098 (Mission Vatsalya)",
        phone_number: "1098",
        agency_type: "CHILD_HELPLINE",
        service_category: "CHILD_HELPLINE",
        scope: "NATIONAL",
        state: null,
        district: null,
        priority: 2,
        is_primary: true,
        description:
            "24x7 national child protection helpline under Mission Vatsalya, integrated with ERSS-112.",
        source_url: "https://www.wcd.gov.in/child/child-helpline",
        verification_status: "VERIFIED",
        is_active: true,
    },
    {
        id: "national-police-100",
        contact_name: "Police Helpline (Legacy Compatibility)",
        phone_number: "100",
        agency_type: "POLICE",
        service_category: "POLICE",
        scope: "NATIONAL",
        state: null,
        district: null,
        priority: 10,
        is_primary: false,
        description:
            "Legacy police helpline retained for compatibility. Prefer ERSS-112 as India primary unified emergency number.",
        source_url: "https://www.india.gov.in/directory/helpline",
        verification_status: "VERIFIED",
        is_active: true,
    },
];

export function buildTelHref(phoneNumber) {
    const cleaned = String(phoneNumber || "").replace(/[^+0-9]/g, "");
    return cleaned ? `tel:${cleaned}` : null;
}

export function filterDisplayableVerifiedContacts(list, nowMs = Date.now()) {
    if (!Array.isArray(list)) return [];
    return list.filter((item) => {
        if (!item || item.is_active === false) return false;
        if (item.verification_status !== "VERIFIED") return false;
        if (item.expires_at) {
            const expMs = new Date(item.expires_at).getTime();
            if (Number.isFinite(expMs) && expMs <= nowMs) return false;
        }
        return Boolean(buildTelHref(item.phone_number));
    });
}

export function normalizeEmergencyContactsPayload(payload, nowMs = Date.now()) {
    const nationalFromApi = filterDisplayableVerifiedContacts(payload?.national_contacts, nowMs);
    const regionalFromApi = filterDisplayableVerifiedContacts(payload?.regional_contacts, nowMs);

    const nationalContacts =
        nationalFromApi.length > 0 ? nationalFromApi : VERIFIED_NATIONAL_FALLBACK_CONTACTS;

    const regionalContacts = regionalFromApi.filter((c) => c.scope !== "NATIONAL");

    return {
        disclaimer: payload?.disclaimer || EMERGENCY_DISCLAIMER,
        regionalCoverage:
            regionalContacts.length > 0 ? "VERIFIED_REGIONAL_AVAILABLE" : "NATIONAL_FALLBACK_ONLY",
        nationalContacts,
        regionalContacts,
        primaryContacts: nationalContacts.filter(
            (c) => c.is_primary || c.phone_number === "112" || c.phone_number === "1098",
        ),
        compatibilityContacts: nationalContacts.filter(
            (c) => c.phone_number === "100" && !c.is_primary,
        ),
    };
}
