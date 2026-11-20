import React, { createContext, useContext } from "react";
import { createInitialDemoState, MOCK_L2_RESOLVED_CASE, L2_ACTIVE_CASES, L3_ACTIVE_CASES } from "@/lib/demoSeed";

// TODO: BACKEND: replace the in-memory store with real API calls and a database.

export const L1_ASSIST_UPDATED_EVENT = "nirikshan:l1-assist-updated";
export const L2_CASES_UPDATED_EVENT = "nirikshan:l2-cases-updated";
export const L3_CASES_UPDATED_EVENT = "nirikshan:l3-cases-updated";

if (typeof window !== "undefined") {
    try {
        [window.localStorage, window.sessionStorage].forEach((storage) => {
            if (!storage) return;
            const toRemove = [];
            for (let i = 0; i < storage.length; i++) {
                const k = storage.key(i);
                if (k && k.startsWith("nirikshan")) toRemove.push(k);
            }
            toRemove.forEach((k) => storage.removeItem(k));
        });
        ["onboardingComplete", "onboardingName", "onboardingPhone", "onboardingState", "onboardingDistrict"].forEach((k) => {
            try { window.localStorage.removeItem(k); } catch {}
        });
    } catch {
        // ignore
    }
}

let state = createInitialDemoState();

function emit(eventName) {
    if (typeof window !== "undefined" && eventName) {
        try { window.dispatchEvent(new Event(eventName)); } catch {}
    }
}

function nowIso() {
    return new Date().toISOString();
}

/* ---------------- Drafts ---------------- */

export function getDrafts() {
    return Array.isArray(state.drafts) ? [...state.drafts] : [];
}

export function getDraft(id) {
    return getDrafts().find((d) => d.id === id) || null;
}

export function saveDraft(draft) {
    const drafts = getDrafts();
    const idx = drafts.findIndex((d) => d.id === draft.id);
    const next = { ...draft, updatedAt: nowIso() };
    if (idx >= 0) drafts[idx] = next;
    else drafts.unshift(next);
    state.drafts = drafts;
    return next;
}

export function deleteDraft(id) {
    state.drafts = getDrafts().filter((d) => d.id !== id);
}

export function createDraftId() {
    return `draft-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
}

/* ---------------- Citizen recent updates ---------------- */

export function getCitizenRecentUpdates() {
    return Array.isArray(state.citizenRecentUpdates) ? [...state.citizenRecentUpdates] : [];
}

export function addCitizenRecentUpdate(update) {
    const next = [update, ...getCitizenRecentUpdates()].slice(0, 20);
    state.citizenRecentUpdates = next;
}

/* ---------------- L1 assistance ---------------- */

export function getL1ActiveAssists() {
    const active = Array.isArray(state.l1?.active) ? state.l1.active : [];
    return active.filter((a) => !a.l1HandedOff && !a.resolvedByL3).map((a) => ({ ...a }));
}

export function getL1AssistedHandedOff() {
    const assisted = Array.isArray(state.l1?.assisted) ? state.l1.assisted : [];
    return assisted.filter((a) => a.l1HandedOff && !a.resolvedByL3).map((a) => ({ ...a }));
}

export function setL1ActiveAssists(nextActive) {
    state.l1 = { ...(state.l1 || {}), active: Array.isArray(nextActive) ? nextActive : [] };
    emit(L1_ASSIST_UPDATED_EVENT);
}

export function addL1ActiveAssist(item) {
    const current = Array.isArray(state.l1?.active) ? state.l1.active : [];
    state.l1 = { ...(state.l1 || {}), active: [item, ...current.filter((a) => a.id !== item.id)] };
    emit(L1_ASSIST_UPDATED_EVENT);
}

export function patchL1ActiveAssist(id, patch) {
    const active = (Array.isArray(state.l1?.active) ? state.l1.active : []).map((a) =>
        a.id === id ? { ...a, ...patch } : a
    );
    const assisted = (Array.isArray(state.l1?.assisted) ? state.l1.assisted : []).map((a) =>
        a.id === id ? { ...a, ...patch } : a
    );
    state.l1 = { ...(state.l1 || {}), active, assisted };
    emit(L1_ASSIST_UPDATED_EVENT);
}

export function removeL1ActiveAssist(id) {
    const active = (Array.isArray(state.l1?.active) ? state.l1.active : []).filter((a) => a.id !== id);
    state.l1 = { ...(state.l1 || {}), active };
    emit(L1_ASSIST_UPDATED_EVENT);
}

export function handOffL1Assist(id, patch) {
    const active = Array.isArray(state.l1?.active) ? state.l1.active : [];
    const assisted = Array.isArray(state.l1?.assisted) ? state.l1.assisted : [];
    const item = active.find((a) => a.id === id);
    const handed = { ...(item || {}), ...(patch || {}), l1HandedOff: true };
    state.l1 = {
        ...(state.l1 || {}),
        active: active.filter((a) => a.id !== id),
        assisted: [handed, ...assisted.filter((a) => a.id !== id)],
    };
    emit(L1_ASSIST_UPDATED_EVENT);
}

export function resolveL1AssistsByCaseId(caseIdOrId, meta = {}) {
    if (!caseIdOrId) return;
    const by = meta.by || "Level 3 professional";
    const at = meta.at || new Date().toLocaleString([], { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
    const verdict = meta.verdict || "Resolved";
    const outcomeNote = meta.outcomeNote || "";
    const mark = (a) => {
        if (a.id !== caseIdOrId && a.caseId !== caseIdOrId) return a;
        const timeline = [
            ...(a.timeline || []),
            { text: `Outcome confirmed: ${verdict}${outcomeNote ? ` — ${outcomeNote}` : ""}`, at, actor: by },
        ];
        return { ...a, resolvedByL3: true, verdict, outcomeNote, outcomeBy: by, outcomeAt: at, timeline };
    };
    const active = (Array.isArray(state.l1?.active) ? state.l1.active : []).map(mark);
    const assisted = (Array.isArray(state.l1?.assisted) ? state.l1.assisted : []).map(mark);
    state.l1 = { ...(state.l1 || {}), active, assisted };
    emit(L1_ASSIST_UPDATED_EVENT);
}

/* ---------------- L2 active/resolved cases ---------------- */

function getL2Store() {
    const l2 = state.l2 || {};
    return {
        patches: l2.patches && typeof l2.patches === "object" ? l2.patches : {},
        removed: Array.isArray(l2.removed) ? l2.removed : [],
        added: Array.isArray(l2.added) ? l2.added : [],
    };
}

function setL2Store(next) {
    state.l2 = next;
    emit(L2_CASES_UPDATED_EVENT);
}

function mergedL2Cases() {
    const { patches, removed, added } = getL2Store();
    const removedSet = new Set(removed);
    const base = L2_ACTIVE_CASES.filter((c) => !removedSet.has(c.id)).map((c) => ({
        ...c,
        ...(patches[c.id] || {}),
    }));
    const extras = added
        .filter((c) => c && !removedSet.has(c.id))
        .map((c) => ({ ...c, ...(patches[c.id] || {}) }));
    return [...extras, ...base];
}

export function getL2ActiveCases() {
    return mergedL2Cases().filter((c) => !c.resolvedByL3);
}

/* ---------------- L3 active/resolved cases ---------------- */

function getL3Store() {
    const l3 = state.l3 || {};
    return {
        patches: l3.patches && typeof l3.patches === "object" ? l3.patches : {},
        removed: Array.isArray(l3.removed) ? l3.removed : [],
        added: Array.isArray(l3.added) ? l3.added : [],
    };
}

function setL3Store(next) {
    state.l3 = next;
    emit(L3_CASES_UPDATED_EVENT);
}

function mergedL3Cases() {
    const { patches, removed, added } = getL3Store();
    const removedSet = new Set(removed);
    const base = L3_ACTIVE_CASES.filter((c) => !removedSet.has(c.id)).map((c) => ({
        ...c,
        ...(patches[c.id] || {}),
    }));
    const extras = added
        .filter((c) => c && !removedSet.has(c.id))
        .map((c) => ({ ...c, ...(patches[c.id] || {}) }));
    return [...extras, ...base];
}

export function getL3ActiveCases() {
    return mergedL3Cases().filter((c) => !c.resolvedByL3);
}

export function patchL3Case(id, patch) {
    if (!id) return;
    const data = getL3Store();
    data.patches = { ...data.patches, [id]: { ...(data.patches[id] || {}), ...(patch || {}) } };
    data.added = (data.added || []).map((c) => (c.id === id ? { ...c, ...(patch || {}) } : c));
    setL3Store(data);
}

export function removeL3Case(id) {
    if (!id) return;
    const data = getL3Store();
    if (!data.removed.includes(id)) data.removed = [...data.removed, id];
    data.added = (data.added || []).filter((c) => c.id !== id);
    const { [id]: _omit, ...rest } = data.patches || {};
    data.patches = rest;
    setL3Store(data);
}

export function getL3ResolvedCases() {
    return mergedL3Cases().filter((c) => c.resolvedByL3);
}

export function getL2ResolvedCases() {
    const byId = new Map();
    const push = (c) => {
        if (!c || !c.id || byId.has(c.id)) return;
        byId.set(c.id, c);
    };
    if (!byId.has(MOCK_L2_RESOLVED_CASE.id)) push({ ...MOCK_L2_RESOLVED_CASE });
    mergedL3Cases().filter((c) => c.resolvedByL3).forEach(push);
    mergedL2Cases().filter((c) => c.resolvedByL3).forEach(push);
    return Array.from(byId.values());
}

export function patchL2Case(id, patch) {
    if (!id) return;
    const data = getL2Store();
    data.patches = { ...data.patches, [id]: { ...(data.patches[id] || {}), ...(patch || {}) } };
    data.added = (data.added || []).map((c) => (c.id === id ? { ...c, ...(patch || {}) } : c));
    setL2Store(data);
}

export function addL2Case(caseItem) {
    if (!caseItem || !caseItem.id) return;
    const data = getL2Store();
    data.added = [caseItem, ...(data.added || []).filter((c) => c.id !== caseItem.id)];
    setL2Store(data);
}

export function removeL2Case(id) {
    if (!id) return;
    const data = getL2Store();
    if (!data.removed.includes(id)) data.removed = [...data.removed, id];
    data.added = (data.added || []).filter((c) => c.id !== id);
    const { [id]: _omit, ...rest } = data.patches || {};
    data.patches = rest;
    setL2Store(data);
}

export function confirmL2CaseOutcome(id, note, meta = {}) {
    if (!id) return;
    const current = mergedL2Cases().find((c) => c.id === id) || null;
    const by = meta.by || "Level 3 professional";
    const at = meta.at || new Date().toLocaleString([], { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
    const verdict = meta.verdict || "Resolved";
    const outcomeNote = note || "";
    const timeline = [
        ...((current && current.timeline) || []),
        { text: `Outcome confirmed: ${verdict}${outcomeNote ? ` — ${outcomeNote}` : ""}`, at, actor: by },
    ];
    const stepInfo = {
        ...((current && current.stepInfo) || {}),
        outcome_confirmed: { by, at },
    };
    // TODO: BACKEND: only the Level 3 professional / NGO can resolve/complete the case.
    patchL2Case(id, {
        status: "outcome_confirmed",
        resolvedByL3: true,
        verdict,
        outcomeNote,
        outcomeBy: by,
        outcomeAt: at,
        timeline,
        stepInfo,
        outcomeToastPending: current && !current.l2AssistanceCompleted ? true : false,
    });
    try {
        resolveL1AssistsByCaseId(id, { verdict, outcomeNote, by, at });
        resolveL1AssistsByCaseId(current?.caseId, { verdict, outcomeNote, by, at });
    } catch {
        // ignore
    }
}

export function resolveCaseByL3(id, { verdict, outcomeNote, by, at } = {}) {
    if (!id) return;
    const resolvedAt = at || new Date().toLocaleString([], { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
    const resolvedBy = by || "Level 3 professional";
    const resolvedVerdict = verdict || "Resolved";
    const resolvedNote = outcomeNote || "";

    const l3Current = mergedL3Cases().find((c) => c.id === id) || null;
    const l2Current = mergedL2Cases().find((c) => c.id === id) || null;
    const base = l3Current || l2Current || { id };

    const timeline = [
        ...((base.timeline) || []),
        { text: `Outcome confirmed: ${resolvedVerdict}${resolvedNote ? ` — ${resolvedNote}` : ""}`, at: resolvedAt, actor: resolvedBy },
    ];
    const stepInfo = {
        ...((base.stepInfo) || {}),
        outcome_confirmed: { by: resolvedBy, at: resolvedAt },
        resolved: { by: resolvedBy, at: resolvedAt },
    };

    const resolvedPatch = {
        status: "resolved",
        current: "resolved",
        resolvedByL3: true,
        verdict: resolvedVerdict,
        outcomeNote: resolvedNote,
        outcomeBy: resolvedBy,
        outcomeAt: resolvedAt,
        completedAt: resolvedAt,
        timeline,
        stepInfo,
    };

    // TODO: BACKEND: only the Level 3 professional / NGO can resolve a case.
    patchL3Case(id, resolvedPatch);

    // Ensure the resolved case is visible to L2/L1/Citizen completed views via shared resolved records.
    // TODO: BACKEND: persist case resolution and propagate to all roles/views.
    const l2Record = {
        ...(l2Current || {}),
        id,
        concern: base.concern || l2Current?.concern || "",
        area: base.area || l2Current?.area || "",
        priority: base.priority || l2Current?.priority || "medium",
        organization: base.organization || l2Current?.organization || "",
        l1Responder: base.l1Responder || l2Current?.l1Responder,
        ...resolvedPatch,
    };
    patchL2Case(id, l2Record);

    try {
        resolveL1AssistsByCaseId(id, { verdict: resolvedVerdict, outcomeNote: resolvedNote, by: resolvedBy, at: resolvedAt });
        resolveL1AssistsByCaseId(base.caseId, { verdict: resolvedVerdict, outcomeNote: resolvedNote, by: resolvedBy, at: resolvedAt });
    } catch {
        // ignore
    }

    try {
        addCitizenRecentUpdate({
            id: `resolved-${id}-${Date.now()}`,
            caseId: id,
            title: "Your case has been resolved.",
            body: `${resolvedVerdict}${resolvedNote ? ` — ${resolvedNote}` : ""}`,
            time: "Just now",
            read: false,
        });
    } catch {
        // ignore
    }
}

/* ---------------- Onboarding ---------------- */

export function getOnboardingComplete() {
    // Explicit flag: true | false | undefined
    return state.onboarding ? state.onboarding.complete : undefined;
}

export function isOnboardingDemoSkipped() {
    return !!(state.onboarding?.demoSkipped);
}

export function isOnboardingComplete() {
    return !!(state.onboarding?.complete || state.onboarding?.demoSkipped);
}

export function getOnboardingProfile() {
    const p = state.onboarding?.profile || {};
    return {
        name: p.name || "",
        phone: p.phone || "",
        state: p.state || "",
        district: p.district || "",
    };
}

export function saveOnboardingProfile({ name, phone, state: stateName, district }) {
    state.onboarding = {
        ...(state.onboarding || {}),
        complete: true,
        profile: { name: name || "", phone: phone || "", state: stateName || "", district: district || "" },
    };
    return true;
}

export function skipOnboardingForDemo() {
    state.onboarding = { ...(state.onboarding || {}), demoSkipped: true };
    return true;
}

export function resetOnboarding() {
    state.onboarding = {
        complete: false,
        demoSkipped: false,
        profile: { name: "", phone: "", state: "", district: "" },
    };
    return true;
}

export const clearOnboarding = resetOnboarding;

/* ---------------- L1 signup ---------------- */

export function getL1SignupData() {
    const d = state.l1Signup || {};
    return {
        availability: Array.isArray(d.availability) ? [...d.availability] : [],
        travelRange: d.travelRange || "",
        emergencyContact: {
            name: d.emergencyContact?.name || "",
            relationship: d.emergencyContact?.relationship || "",
            phone: d.emergencyContact?.phone || "",
        },
        codeOfConductAgreed: Boolean(d.codeOfConductAgreed),
    };
}

export function saveL1SignupData(patch) {
    // TODO: BACKEND: persist Level 1 sign-up availability and emergency contact to the server.
    const current = getL1SignupData();
    const next = {
        ...current,
        ...(patch || {}),
        emergencyContact: {
            ...current.emergencyContact,
            ...(patch?.emergencyContact || {}),
        },
    };
    if (patch && Array.isArray(patch.availability)) {
        next.availability = [...patch.availability];
    }
    if (patch && Object.prototype.hasOwnProperty.call(patch, "codeOfConductAgreed")) {
        next.codeOfConductAgreed = Boolean(patch.codeOfConductAgreed);
    }
    state.l1Signup = next;
    return next;
}

/* ---------------- L2 signup ---------------- */

export function getL2SignupData() {
    const d = state.l2Signup || {};
    const t = d.training || {};
    return {
        availability: Array.isArray(d.availability) ? [...d.availability] : [],
        travelRange: d.travelRange || "",
        emergencyContact: {
            name: d.emergencyContact?.name || "",
            relationship: d.emergencyContact?.relationship || "",
            phone: d.emergencyContact?.phone || "",
        },
        training: {
            hasCertification: t.hasCertification ?? null,
            certificateVerified: Boolean(t.certificateVerified),
            watchedVideoIds: Array.isArray(t.watchedVideoIds) ? [...t.watchedVideoIds] : [],
            assessmentPassed: Boolean(t.assessmentPassed),
            assessmentScore: typeof t.assessmentScore === "number" ? t.assessmentScore : null,
        },
        codeOfConductAgreed: Boolean(d.codeOfConductAgreed),
    };
}

export function saveL2SignupData(patch) {
    // TODO: BACKEND: persist Level 2 sign-up data (including training/certification) to the server.
    const current = getL2SignupData();
    const next = {
        ...current,
        ...(patch || {}),
        emergencyContact: {
            ...current.emergencyContact,
            ...(patch?.emergencyContact || {}),
        },
        training: {
            ...current.training,
            ...(patch?.training || {}),
        },
    };
    if (patch && Array.isArray(patch.availability)) {
        next.availability = [...patch.availability];
    }
    if (patch?.training && Array.isArray(patch.training.watchedVideoIds)) {
        next.training.watchedVideoIds = [...patch.training.watchedVideoIds];
    }
    if (patch && Object.prototype.hasOwnProperty.call(patch, "codeOfConductAgreed")) {
        next.codeOfConductAgreed = Boolean(patch.codeOfConductAgreed);
    }
    state.l2Signup = next;
    return next;
}

/* ---------------- NGO signup ---------------- */

export function getNgoSignupData() {
    const d = state.ngoSignup || {};
    return {
        ngoName: d.ngoName || "",
        registrationNumber: d.registrationNumber || "",
        state: d.state || "",
        district: d.district || "",
        authorizedName: d.authorizedName || "",
        designation: d.designation || "",
        phone: d.phone || "",
        phoneVerified: Boolean(d.phoneVerified),
        registrationProof: d.registrationProof || null,
        servicesProvided: Array.isArray(d.servicesProvided) ? [...d.servicesProvided] : [],
        coverageState: d.coverageState || "",
        coverageDistricts: Array.isArray(d.coverageDistricts) ? [...d.coverageDistricts] : [],
        responseRadius: d.responseRadius || "",
        safeguardingAgreed: Boolean(d.safeguardingAgreed),
    };
}

export function saveNgoSignupData(patch) {
    // TODO: BACKEND: persist NGO registration data to the server.
    const current = getNgoSignupData();
    const next = { ...current, ...(patch || {}) };
    if (patch && Array.isArray(patch.servicesProvided)) {
        next.servicesProvided = [...patch.servicesProvided];
    }
    if (patch && Array.isArray(patch.coverageDistricts)) {
        next.coverageDistricts = [...patch.coverageDistricts];
    }
    if (patch && Object.prototype.hasOwnProperty.call(patch, "registrationProof")) {
        next.registrationProof = patch.registrationProof || null;
    }
    if (patch && Object.prototype.hasOwnProperty.call(patch, "safeguardingAgreed")) {
        next.safeguardingAgreed = Boolean(patch.safeguardingAgreed);
    }
    state.ngoSignup = next;
    return next;
}

/* ---------------- Provider ---------------- */

const DemoStoreContext = createContext(null);

export function DemoStoreProvider({ children }) {
    return <DemoStoreContext.Provider value={state}>{children}</DemoStoreContext.Provider>;
}

export function useDemoStore() {
    return useContext(DemoStoreContext);
}
