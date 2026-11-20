// TODO: BACKEND: replace in-memory demo store with server-backed shared assistance state.
// TODO: BACKEND: only the Level 3 professional / NGO can resolve a case. Level 1 can never mark a case Completed or Closed.
export {
    L1_ASSIST_UPDATED_EVENT,
    getL1ActiveAssists,
    getL1AssistedHandedOff,
    setL1ActiveAssists,
    addL1ActiveAssist,
    patchL1ActiveAssist,
    removeL1ActiveAssist,
    handOffL1Assist,
    resolveL1AssistsByCaseId,
} from "@/lib/demoStore";
