// TODO: BACKEND: replace in-memory demo store with server-backed shared case state.
// TODO: BACKEND: a case moves to My Cases → Completed only when the Level 3 professional/NGO submits "Confirm outcome" with a verdict and a required outcome note. Level 1 and Level 2 can never move a case to Completed or resolve it.
export {
    L2_CASES_UPDATED_EVENT,
    getL2ActiveCases,
    getL2ResolvedCases,
    patchL2Case,
    addL2Case,
    removeL2Case,
    confirmL2CaseOutcome,
} from "@/lib/demoStore";
