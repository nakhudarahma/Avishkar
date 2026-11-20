import { L1_ACTIVE_ASSIST, L2_ACTIVE_CASES } from "@/lib/roleData";
import { L3_ACTIVE_CASES } from "@/lib/l3NgoData";

export const MOCK_L2_RESOLVED_CASE = {
    id: "NRK-2026-0988",
    area: "Thane West, Teen Hath Naka",
    concern: "Child appears unattended",
    priority: "medium",
    organization: "Nirikshan Demo Child Support",
    childPresent: "Yes",
    status: "outcome_confirmed",
    resolvedByL3: true,
    verdict: "Child safe",
    outcomeNote: "Child reunited with guardian and referred for follow-up support.",
    outcomeBy: "Dr. Aparna Iyer (Level 3)",
    outcomeAt: "12 Aug 2026, 4:10 PM",
    l1Responder: { name: "Ravi Deshmukh", phone: "+91 90000 00001" },
    timeline: [
        { source: "l1", actor: "Ravi (L1)", at: "3:05 PM", text: "Arrived and confirmed child present, awaiting guardian." },
        { actor: "Dr. Aparna Iyer (Level 3)", at: "4:10 PM", text: "Outcome confirmed: Child safe — Child reunited with guardian and referred for follow-up support." },
    ],
    stepInfo: {
        accepted: { by: "Meera (L2)", at: "3:12 PM" },
        on_scene: { by: "Meera (L2)", at: "3:25 PM" },
        ngo_alerted: { by: "Meera (L2)", at: "3:32 PM" },
        assigned: { by: "Dr. Aparna Iyer (L3)", at: "3:45 PM" },
        outcome_confirmed: { by: "Dr. Aparna Iyer (Level 3)", at: "4:10 PM" },
    },
};

function clone(value) {
    return value == null ? value : JSON.parse(JSON.stringify(value));
}

export function createInitialDemoState() {
    return {
        drafts: [],
        citizenRecentUpdates: [],
        l1: {
            active: [{ ...clone(L1_ACTIVE_ASSIST), current: "accepted" }],
            assisted: [],
        },
        l2: {
            patches: {},
            removed: [],
            added: [],
        },
        l3: {
            patches: {},
            removed: [],
            added: [],
        },
        onboarding: {
            // Demo Citizen (Anaya) is pre-onboarded so Citizen/report flows and demo/role-switcher usage don't hit onboarding.
            complete: true,
            demoSkipped: false,
            profile: { name: "Anaya Sharma", phone: "9876543210", state: "Maharashtra", district: "Thane" },
        },
        l1Signup: {
            availability: [],
            travelRange: "",
            emergencyContact: { name: "", relationship: "", phone: "" },
            codeOfConductAgreed: false,
        },
        l2Signup: {
            availability: [],
            travelRange: "",
            emergencyContact: { name: "", relationship: "", phone: "" },
            training: {
                hasCertification: null,
                certificateVerified: false,
                watchedVideoIds: [],
                assessmentPassed: false,
                assessmentScore: null,
            },
            codeOfConductAgreed: false,
        },
        ngoSignup: {
            ngoName: "",
            registrationNumber: "",
            state: "",
            district: "",
            authorizedName: "",
            designation: "",
            phone: "",
            phoneVerified: false,
            registrationProof: null,
            servicesProvided: [],
            coverageState: "",
            coverageDistricts: [],
            responseRadius: "",
            safeguardingAgreed: false,
        },
    };
}

export { L2_ACTIVE_CASES, L3_ACTIVE_CASES };
