import ModalPortal from "@/components/ModalPortal";
import React, { useCallback, useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { toast } from "sonner";
import {
    Activity,
    ArrowRight,
    CheckCircle2,
    Circle,
    PhoneCall,
    Loader2,
    AlertOctagon,
    XCircle,
    BadgeCheck,
    Copy,
    Clock,
    AlertTriangle,
    ChevronDown,
    ChevronRight,
    MapPin,
    Radio,
} from "lucide-react";
import { PageHeader, SectionHeader } from "@/components/SectionHeader";
import { ToneBadge } from "@/components/StatusBadge";
import PrivacyNote from "@/components/PrivacyNote";
import EmptyState from "@/components/EmptyState";
import DispatchMap from "@/components/dispatch/DispatchMap";
import { L2_REQUESTS, L2_USER } from "@/lib/roleData";
import { scheduleMockAssignment } from "@/lib/mockAssignmentStore";
import { getL2ActiveCases, getL2ResolvedCases, patchL2Case, addL2Case, removeL2Case } from "@/lib/l2ActiveCasesStore";
import { cn } from "@/lib/utils";
import { api, getAccessToken } from "@/lib/api";
import { useRealtime, useRealtimeDomain } from "@/lib/realtime";
import { useRole } from "@/lib/role";
import { fetchL2EscalationData, getProgressiveDispatchApiStatus } from "@/lib/dispatchApi";
import { parseCoordinate, isValidCoordinates, formatCoordinates } from "@/lib/geo";

const PRIORITY_TONE = {
    urgent: "emergency",
    high: "pending",
    medium: "info",
    low: "muted",
};

const FLOW = [
    { key: "accepted", label: "Accepted" },
    { key: "on_scene", label: "On Scene" },
    { key: "ngo_alerted", label: "NGO Alerted" },
    { key: "assigned", label: "Level 3" },
    { key: "outcome_confirmed", label: "Outcome Confirmed" },
];

const PRIORITY_RANK = { urgent: 0, high: 1, medium: 2, low: 3 };

function mapEscalation(row) {
    const c = Array.isArray(row.cases) ? row.cases[0] : row.cases;
    if (!c) return null;
    const summary = row.dispatch_summary || null;
    const emergency = c.emergency_level === "IMMEDIATE";
    const status = row.status === "IN_PROGRESS" ? "accepted" : row.status === "RESOLVED" ? "returned" : "offered";
    return {
        id: c.case_code || row.case_id,
        backendCaseId: row.case_id,
        escalationId: row.id,
        dispatchId: summary?.dispatch_id || row.dispatch_request_id || null,
        area: c.location_label || "Location withheld",
        latitude: parseCoordinate(c.latitude),
        longitude: parseCoordinate(c.longitude),
        caseStatus: c.status || "ESCALATED",
        escalationStatus: row.status || "OPEN",
        escalationReason: row.reason || "Escalated to PCRN Level 2",
        escalationSource:
            summary?.escalation_source ||
            row.escalation_source ||
            (row.dispatch_request_id ? "Progressive L1 Dispatch Exhaustion" : "PCRN L1 / Escalation queue"),
        dispatchStatus: summary?.status || row.dispatch_status || "ESCALATED_L2",
        currentRadiusM: summary?.current_radius_m ?? null,
        maxRadiusM: summary?.max_radius_m ?? null,
        previousDispatchAttempts: Array.isArray(summary?.attempts)
            ? summary.attempts
            : Array.isArray(row.previous_dispatch_attempts)
              ? row.previous_dispatch_attempts
              : [],
        note: row.reason || "",
        createdAt: row.created_at,
        concern: (c.child_description || row.reason || "Child welfare concern").split(/[.!?]/)[0],
        priority: emergency ? "urgent" : c.emergency_level === "URGENT" ? "high" : "medium",
        emergency,
        status: status === "offered" ? "accepted" : status,
        l2AssistanceCompleted: status === "returned",
        organization: "Pending professional routing",
        childPresent: "Unknown",
        ngoAlertedByL1: false,
        l2Confirmed: false,
        waitingMinutes: Math.max(0, Math.floor((Date.now() - new Date(row.created_at).getTime()) / 60000)),
        lastActivityMinutesAgo: 0,
        stepInfo: {},
        timeline: [
            ...(row.reason ? [{ source: "l1", actor: "Level 1 responder", at: new Date(row.created_at).toLocaleString("en-IN"), text: row.reason }] : []),
            ...(c.case_status_history || []).map((event) => ({ source: "backend", actor: "Responder", at: new Date(event.created_at).toLocaleString("en-IN"), text: event.note || event.status })),
        ],
    };
}

function formatWaiting(minutes) {
    const m = Number.isFinite(minutes) ? Math.max(0, minutes) : 0;
    if (m >= 60) {
        const h = Math.floor(m / 60);
        const rem = m % 60;
        return rem ? `Waiting ${h}h ${rem}m` : `Waiting ${h}h`;
    }
    return `Waiting ${m}m`;
}

function sortCases(list) {
    // TODO: BACKEND: sort server-side by priority then longest waiting.
    return [...list].sort((a, b) => {
        const pa = PRIORITY_RANK[a.priority] ?? 9;
        const pb = PRIORITY_RANK[b.priority] ?? 9;
        if (pa !== pb) return pa - pb;
        return (b.waitingMinutes || 0) - (a.waitingMinutes || 0);
    });
}

function FlowIcon({ state }) {
    if (state === "complete")
        return (
            <span className="grid place-items-center h-7 w-7 rounded-full bg-verified/10 text-verified border border-verified/25">
                <CheckCircle2 className="h-3.5 w-3.5" />
            </span>
        );
    if (state === "current")
        return (
            <span className="grid place-items-center h-7 w-7 rounded-full bg-primary/10 text-primary border border-primary/30">
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
            </span>
        );
    return (
        <span className="grid place-items-center h-7 w-7 rounded-full bg-muted/30 text-muted border border-border">
            <Circle className="h-2.5 w-2.5" />
        </span>
    );
}

function ActionBtn({ children, onClick, testId, variant = "default" }) {
    const isLocked = variant === "locked";
    const isCompleted = variant === "completed";
    const disabled = isLocked || isCompleted;
    return (
        <button
            type="button"
            data-testid={testId}
            disabled={disabled}
            aria-disabled={disabled || undefined}
            onClick={onClick}
            className={cn(
                "rounded-lg border px-3 py-2 text-xs font-medium transition-colors inline-flex items-center justify-center gap-1.5",
                isCompleted && "action-completed cursor-not-allowed",
                isLocked &&
                    "border-border bg-background text-muted opacity-50 cursor-not-allowed",
                !disabled &&
                    "border-border bg-background text-foreground hover:bg-muted/50"
            )}
        >
            {isCompleted && <CheckCircle2 className="h-3.5 w-3.5" />}
            {children}
        </button>
    );
}

function IncomingRequestCard({ request, onAccept, onDecline }) {
    const isEmergency = request.priority === "urgent" || request.emergency;

    return (
        <div
            data-testid={`l2-incoming-${request.id}`}
            className={cn(
                "rounded-2xl border bg-card p-5 space-y-4 transition-all",
                isEmergency
                    ? "border-emergency/40 ring-1 ring-emergency/20"
                    : "border-border"
            )}
        >
            <div className="flex items-start justify-between gap-3">
                <div>
                    <div className="flex items-center gap-2">
                        <span className="text-[11px] uppercase tracking-wider text-muted font-semibold">
                            Escalated Request · {request.id}
                        </span>
                        {isEmergency && (
                            <span className="inline-flex items-center gap-1 text-[10px] font-bold uppercase tracking-wider text-emergency bg-emergency/10 border border-emergency/20 px-2 py-0.5 rounded-full">
                                <AlertOctagon className="h-3 w-3" /> Emergency
                            </span>
                        )}
                    </div>
                    <h3 className="font-display text-lg font-semibold text-foreground mt-1">
                        {request.concern}
                    </h3>
                    <div className="text-xs text-secondary mt-0.5">
                        {request.area} · Organization: {request.organization}
                    </div>
                </div>
                <ToneBadge tone={PRIORITY_TONE[request.priority]}>
                    {request.priority}
                </ToneBadge>
            </div>

            <div className="rounded-xl border border-border bg-background p-3 text-xs text-secondary">
                {request.note}
            </div>

            <div className="flex flex-col sm:flex-row gap-2">
                <button
                    type="button"
                    onClick={() => onAccept(request)}
                    className={cn(
                        "flex-1 inline-flex items-center justify-center gap-2 rounded-full py-2.5 text-sm font-medium transition-colors",
                        isEmergency
                            ? "bg-emergency hover:bg-emergency/90 text-white"
                            : "bg-primary hover:bg-primary-hover text-primary-foreground"
                    )}
                >
                    <CheckCircle2 className="h-4 w-4" />{" "}
                    {isEmergency ? "Accept Emergency Escalation" : "Accept Escalation"}
                </button>
                <button
                    type="button"
                    onClick={() => onDecline(request)}
                    className="flex-1 inline-flex items-center justify-center gap-2 rounded-full border border-border bg-card hover:bg-accent text-foreground py-2.5 text-sm font-medium"
                >
                    <XCircle className="h-4 w-4" /> Decline
                </button>
            </div>
        </div>
    );
}

function CaseRow({ item, onUpdate, onComplete, onCancel }) {
    const { profile } = useRole();
    const online = Boolean(getAccessToken());
    const [confirmOpen, setConfirmOpen] = useState(false);
    const [situationOpen, setSituationOpen] = useState(false);
    const [contactOpen, setContactOpen] = useState(false);
    const [completeOpen, setCompleteOpen] = useState(false);
    const [confirmChoice, setConfirmChoice] = useState(null);
    const [confirmNote, setConfirmNote] = useState("");
    const [situationNote, setSituationNote] = useState("");
    const [outcomeNote, setOutcomeNote] = useState("");

    // TODO: BACKEND: derive case state and permissions from server.
    const status = item.status || "accepted"; // single status variable per case
    const ngoAlerted = status === "ngo_alerted" || status === "assigned" || status === "outcome_confirmed" || !!item.ngoAlertedByL1;
    const ngoAlertedByL1 = !!item.ngoAlertedByL1;
    const l2Confirmed = !!item.l2Confirmed;
    const outcomeConfirmed = status === "outcome_confirmed";
    const assignedProfessional = item.assignedProfessional || null;

    const currentIndex = Math.max(0, FLOW.findIndex((f) => f.key === status));

    const arrivedDone = status !== "accepted";
    const confirmDone = l2Confirmed || status === "ngo_alerted" || status === "assigned" || status === "outcome_confirmed";

    const l1Responder = item.l1Responder || null;
    const waitingLabel = formatWaiting(item.waitingMinutes);
    const needsAttention = (item.lastActivityMinutesAgo ?? 0) > 30;
    const l1Events = (item.timeline || []).filter((e) => e.source === "l1" || (!e.source && e.actor && e.actor.includes("L1")));

    const stepMeta = (key) => {
        // TODO: BACKEND: return actor/time per step from server event history.
        const info = (item.stepInfo && item.stepInfo[key]) || null;
        if (key === "accepted") {
            const base = info?.by || info?.at ? `${info.by || ""}${info.by && info.at ? " · " : ""}${info.at || ""}`.trim() : null;
            const left = info?.leftAt ? `L2 left · ${info.leftAt}` : null;
            if (base && left) return `${base}\n${left}`;
            return base || left;
        }
        if (key === "assigned") {
            if (info?.by || info?.at) return `${info.by || "Level 3"}${info.at ? ` · ${info.at}` : ""}`;
            return assignedProfessional ? assignedProfessional.name : "Waiting for professional";
        }
        if (info?.by || info?.at) return `${info.by || ""}${info.by && info.at ? " · " : ""}${info.at || ""}`.trim();
        return null;
    };

    useEffect(() => {
        if (getAccessToken() || status !== "ngo_alerted" || assignedProfessional) return;
        // TODO: BACKEND: replace mock timer with real assignment event/API poll.
        return scheduleMockAssignment((professional) => {
            onUpdate(item.id, {
                status: "assigned",
                assignedProfessional: professional,
            });
            toast.success("A professional has been assigned.");
        });
    }, [status, assignedProfessional, item.id, onUpdate]);

    const markArrived = () => {
        // TODO: BACKEND: POST /l2/cases/:id/status { status: "on_scene" }
        onUpdate(item.id, { status: "on_scene" });
        toast.success("Marked as arrived.");
    };

    const submitConfirm = () => {
        if (confirmChoice === "yes") {
            const ngoAlreadyAlerted = ngoAlertedByL1 || (ngoAlerted && status !== "on_scene") || (ngoAlertedByL1 && status === "on_scene");
            if (ngoAlreadyAlerted) {
                // TODO: BACKEND: POST /l2/cases/:id/l2-confirmation (log only, no NGO alert)
                onUpdate(item.id, {
                    l2Confirmed: true,
                    timeline: [
                        ...(item.timeline || []),
                        { text: `Level 2 confirmation logged${confirmNote.trim() ? `: ${confirmNote.trim()}` : ""}`, at: "Just now" },
                    ],
                });
                toast.success("Confirmation logged.");
            } else {
                // TODO: BACKEND: POST /l2/cases/:id/confirm-situation { childPresent: "yes", note: confirmNote }
                // TODO: BACKEND: alert NGO / start professional assignment
                onUpdate(item.id, {
                    status: "ngo_alerted",
                    l2Confirmed: true,
                    ngoAlertedByL2: true,
                });
                toast.success("NGO notified.");
            }
            setConfirmOpen(false);
        } else if (confirmChoice === "no") {
            if (!confirmNote.trim()) return;
            // TODO: BACKEND: POST /l2/cases/:id/situation-update { childPresent: "no", note: confirmNote }
            // TODO: BACKEND: append to case timeline/log (case remains open, no NGO alert)
            onUpdate(item.id, {
                timeline: [
                    ...(item.timeline || []),
                    { text: `Child not found: ${confirmNote.trim()}`, at: "Just now" },
                ],
            });
            toast.success("Update submitted.");
            setConfirmOpen(false);
        }
        setConfirmChoice(null);
        setConfirmNote("");
    };

    const submitSituationChanged = () => {
        if (!situationNote.trim()) return;
        // TODO: BACKEND: POST /l2/cases/:id/timeline { note: situationNote }
        onUpdate(item.id, {
            timeline: [
                ...(item.timeline || []),
                { text: `Situation changed: ${situationNote.trim()}`, at: "Just now" },
            ],
        });
        toast.success("Update sent.");
        setSituationOpen(false);
        setSituationNote("");
    };

    const copyPhone = async (phone) => {
        if (!phone) return;
        // TODO: BACKEND: phone number should come from assigned professional record.
        try {
            await navigator.clipboard.writeText(phone);
            toast.success("Number copied.");
        } catch {
            toast.error("Could not copy number.");
        }
    };

    const submitComplete = () => {
        if (!outcomeNote.trim()) return;
        const now = new Date().toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
        const handoverNote = outcomeNote.trim();
        const l2Name = online ? profile?.name || "Level 2 responder" : L2_USER?.name || "Level 2 responder";
        const timeline = [
            ...(item.timeline || []),
            { text: `${l2Name} (L2) completed their assistance · ${now} — ${handoverNote}`, at: now, actor: `${l2Name} (L2)` },
        ];
        const stepInfo = {
            ...(item.stepInfo || {}),
            on_scene: item.stepInfo?.on_scene || { by: `${l2Name} (L2)`, at: now },
            accepted: {
                ...(item.stepInfo?.accepted || {}),
                leftAt: now,
            },
        };
        const patch = {
            // TODO: BACKEND: only the Level 3 professional / NGO can resolve the case.
            l2AssistanceCompleted: true,
            l2CompletedBy: l2Name,
            l2CompletedAt: now,
            l2HandoverNote: handoverNote,
            timeline,
            stepInfo,
            ...(ngoAlerted ? {} : { needsAttention: true, needsReassignment: true }),
        };
        // TODO: BACKEND: POST /l2/cases/:id/l2-complete-assistance { handoverNote, ngoAlerted }
        onComplete(item, patch);
        toast.success("You've left this case. It remains open with the NGO.");
        setCompleteOpen(false);
        setOutcomeNote("");
    };

    const ngoAlertedForModal = ngoAlertedByL1 || (ngoAlerted && status !== "on_scene") || (ngoAlertedByL1);

    return (
        <div
            data-testid={`l2-case-${item.id}`}
            className="rounded-2xl border border-border bg-card p-5 space-y-4"
        >
            <div className="flex items-start justify-between gap-3">
                <div>
                    <div className="text-[11px] uppercase tracking-wider text-muted font-semibold flex items-center gap-1.5">
                        Case {item.id} · Authorized access
                    </div>
                    <h3 className="font-display text-lg font-semibold text-foreground mt-1">
                        {item.concern}
                    </h3>
                    <div className="text-sm text-secondary mt-1">
                        {item.area} · Assigned to{" "}
                        <span className="text-foreground font-medium">
                            {item.organization}
                        </span>
                    </div>
                    {l1Responder && (
                        <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-secondary">
                            <span>
                                Level 1 responder:{" "}
                                <span className="font-medium text-foreground">{l1Responder.name}</span>
                            </span>
                            <a
                                href={`tel:${String(l1Responder.phone || "").replace(/\s/g, "")}`}
                                className="inline-flex items-center gap-1 text-primary hover:underline font-medium"
                            >
                                <PhoneCall className="h-3 w-3" /> {l1Responder.phone} (Call)
                            </a>
                        </div>
                    )}
                </div>
                <div className="flex flex-col items-end gap-2">
                    <div className="flex flex-wrap justify-end gap-1.5">
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full border border-border bg-muted/30 text-[11px] text-secondary">
                            <Clock className="h-3 w-3" /> {waitingLabel}
                        </span>
                        {needsAttention && (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full border border-amber-500/30 bg-amber-500/10 text-[11px] font-medium text-amber-700">
                                <AlertTriangle className="h-3 w-3" /> Needs attention
                            </span>
                        )}
                    </div>
                    <ToneBadge tone={PRIORITY_TONE[item.priority]}>
                        {item.priority}
                    </ToneBadge>
                    <span className="text-[11px] text-muted">
                        Child present: {item.childPresent}
                    </span>
                </div>
            </div>

            {/* Status flow */}
            <ol className="flex flex-wrap items-start gap-x-2 gap-y-3">
                {FLOW.map((step, i) => {
                    const state =
                        i < currentIndex
                            ? "complete"
                            : i === currentIndex
                              ? status === "outcome_confirmed"
                                  ? "complete"
                                  : "current"
                              : "pending";
                    const meta = stepMeta(step.key);
                    return (
                        <li key={step.key} className="flex items-start gap-2">
                            <FlowIcon state={state} />
                            <div className="min-w-0">
                                <div
                                    className={cn(
                                        "text-xs",
                                        state === "current"
                                            ? "text-primary font-medium"
                                            : state === "complete"
                                              ? "text-foreground"
                                              : "text-muted"
                                    )}
                                >
                                    {step.label}
                                </div>
                                {meta && (
                                    <div className="text-[11px] text-muted leading-snug mt-0.5 whitespace-pre-line">
                                        {meta}
                                    </div>
                                )}
                            </div>
                            {i < FLOW.length - 1 && (
                                <ArrowRight className="h-3 w-3 text-muted mt-2" />
                            )}
                        </li>
                    );
                })}
            </ol>

            <div className="rounded-xl border border-border bg-background p-4 space-y-2">
                <div className="text-[11px] uppercase tracking-wider text-muted font-semibold">
                    Level 1 updates
                </div>
                {l1Events.length ? (
                    <ol className="space-y-2">
                        {l1Events.map((e, idx) => (
                            <li key={idx} className="text-xs text-secondary flex gap-2">
                                <span className="shrink-0 text-muted tabular-nums">{e.at || "—"}</span>
                                <span>
                                    <span className="font-medium text-foreground">{e.actor || "Level 1"}</span>
                                    {" · "}
                                    {e.text}
                                </span>
                            </li>
                        ))}
                    </ol>
                ) : (
                    <p className="text-xs text-muted">No Level 1 updates yet.</p>
                )}
            </div>

            {/* Actions */}
            <div className="grid grid-cols-2 gap-2">
                <ActionBtn
                    variant={arrivedDone ? "completed" : "default"}
                    onClick={markArrived}
                    testId={`l2-arrived-${item.id}`}
                >
                    I've arrived
                </ActionBtn>
                <ActionBtn
                    variant={confirmDone ? "completed" : arrivedDone ? "default" : "locked"}
                    onClick={() => {
                        setConfirmChoice(null);
                        setConfirmNote("");
                        setConfirmOpen(true);
                    }}
                    testId={`l2-confirm-${item.id}`}
                >
                    Confirm situation
                </ActionBtn>
                <ActionBtn
                    variant={arrivedDone ? "default" : "locked"}
                    onClick={() => {
                        setSituationNote("");
                        setSituationOpen(true);
                    }}
                    testId={`l2-situation-changed-${item.id}`}
                >
                    Situation changed
                </ActionBtn>
                <ActionBtn
                    variant="default"
                    onClick={() => setContactOpen(true)}
                    testId={`l2-contact-${item.id}`}
                >
                    Contact organization
                </ActionBtn>
            </div>

            {/* Cancel / Complete */}
            <div className="border-t border-border pt-4 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3">
                <span className="text-xs text-muted">
                    Cancelling reissues the request to nearby responders.
                </span>
                <div className="flex items-center gap-3 self-end sm:self-auto">
                    <button
                        type="button"
                        data-testid={`l2-cancel-assist-${item.id}`}
                        onClick={() => onCancel(item)}
                        disabled={arrivedDone}
                        aria-disabled={arrivedDone || undefined}
                        className={cn(
                            "inline-flex items-center gap-1.5 text-sm font-medium transition-colors",
                            arrivedDone
                                ? "text-emergency/50 opacity-50 cursor-not-allowed"
                                : "text-emergency hover:text-emergency/80"
                        )}
                    >
                        <XCircle className="h-4 w-4" /> Cancel assistance
                    </button>
                    <button
                        type="button"
                        data-testid={`l2-complete-${item.id}`}
                        onClick={() => setCompleteOpen(true)}
                        disabled={!arrivedDone}
                        aria-disabled={!arrivedDone || undefined}
                        className={cn(
                            "inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-medium transition-colors",
                            arrivedDone
                                ? "bg-verified/10 text-verified hover:bg-verified/15 border border-verified/30"
                                : "border border-border bg-background text-muted opacity-50 cursor-not-allowed"
                        )}
                    >
                        <CheckCircle2 className="h-4 w-4" /> Complete my assistance
                    </button>
                </div>
            </div>

            {/* Confirm situation modal */}
            {confirmOpen && (
                <ModalPortal><div className="fixed inset-0 z-[1000] bg-background/80 backdrop-blur-sm flex items-center justify-center p-4">
                    <div className="bg-card border border-border rounded-2xl w-full max-w-md p-6 shadow-xl space-y-4">
                        <h3 className="font-display text-lg font-semibold text-foreground">
                            Confirm situation
                        </h3>
                        {ngoAlertedForModal && (
                            <div className="text-xs text-secondary rounded-lg border border-border bg-background px-3 py-2">
                                NGO already alerted by Level 1.
                            </div>
                        )}
                        <div>
                            <div className="text-xs font-medium text-secondary mb-2">
                                Child present?
                            </div>
                            <div className="grid grid-cols-2 gap-2">
                                <button
                                    type="button"
                                    onClick={() => setConfirmChoice("yes")}
                                    className={cn(
                                        "rounded-lg border px-3 py-2 text-sm font-medium transition-colors",
                                        confirmChoice === "yes"
                                            ? "border-primary bg-soft-teal text-primary"
                                            : "border-border bg-background text-foreground hover:bg-accent"
                                    )}
                                >
                                    Yes
                                </button>
                                <button
                                    type="button"
                                    onClick={() => setConfirmChoice("no")}
                                    className={cn(
                                        "rounded-lg border px-3 py-2 text-sm font-medium transition-colors",
                                        confirmChoice === "no"
                                            ? "border-primary bg-soft-teal text-primary"
                                            : "border-border bg-background text-foreground hover:bg-accent"
                                    )}
                                >
                                    No
                                </button>
                            </div>
                        </div>
                        <label className="block">
                            <span className="text-xs font-medium text-secondary">
                                {confirmChoice === "no" ? "Note (required)" : "Note (optional)"}
                            </span>
                            <textarea
                                value={confirmNote}
                                onChange={(e) => setConfirmNote(e.target.value)}
                                rows={3}
                                className="mt-1.5 w-full rounded-xl border border-border bg-background px-3 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-primary/40 resize-none"
                                placeholder={confirmChoice === "no" ? "Add a short note (required)" : "Add a short note (optional)"}
                            />
                        </label>
                        <div className="flex flex-col sm:flex-row gap-2 pt-1">
                            <button
                                type="button"
                                onClick={submitConfirm}
                                disabled={
                                    !confirmChoice ||
                                    (confirmChoice === "no" && !confirmNote.trim())
                                }
                                className={cn(
                                    "flex-1 inline-flex items-center justify-center gap-2 rounded-full px-4 py-2.5 text-sm font-medium transition-colors",
                                    !confirmChoice || (confirmChoice === "no" && !confirmNote.trim())
                                        ? "bg-muted text-muted-foreground cursor-not-allowed"
                                        : "bg-primary hover:bg-primary-hover text-primary-foreground"
                                )}
                            >
                                {confirmChoice === "no"
                                    ? "Submit update"
                                    : ngoAlertedForModal
                                      ? "Confirm"
                                      : "Notify NGO"}
                            </button>
                            <button
                                type="button"
                                onClick={() => setConfirmOpen(false)}
                                className="flex-1 inline-flex items-center justify-center rounded-full border border-border bg-card hover:bg-accent text-foreground px-4 py-2.5 text-sm font-medium"
                            >
                                Cancel
                            </button>
                        </div>
                    </div>
                </div></ModalPortal>
            )}

            {/* Situation changed modal */}
            {situationOpen && (
                <ModalPortal><div className="fixed inset-0 z-[1000] bg-background/80 backdrop-blur-sm flex items-center justify-center p-4">
                    <div className="bg-card border border-border rounded-2xl w-full max-w-md p-6 shadow-xl space-y-4">
                        <h3 className="font-display text-lg font-semibold text-foreground">
                            Situation changed
                        </h3>
                        <label className="block">
                            <span className="text-xs font-medium text-secondary">
                                What has changed?
                            </span>
                            <textarea
                                value={situationNote}
                                onChange={(e) => setSituationNote(e.target.value)}
                                rows={4}
                                className="mt-1.5 w-full rounded-xl border border-border bg-background px-3 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-primary/40 resize-none"
                                placeholder="What has changed? (required)"
                            />
                        </label>
                        <div className="flex flex-col sm:flex-row gap-2 pt-1">
                            <button
                                type="button"
                                onClick={submitSituationChanged}
                                disabled={!situationNote.trim()}
                                className={cn(
                                    "flex-1 inline-flex items-center justify-center gap-2 rounded-full px-4 py-2.5 text-sm font-medium transition-colors",
                                    situationNote.trim()
                                        ? "bg-primary hover:bg-primary-hover text-primary-foreground"
                                        : "bg-muted text-muted-foreground cursor-not-allowed"
                                )}
                            >
                                Send update
                            </button>
                            <button
                                type="button"
                                onClick={() => setSituationOpen(false)}
                                className="flex-1 inline-flex items-center justify-center rounded-full border border-border bg-card hover:bg-accent text-foreground px-4 py-2.5 text-sm font-medium"
                            >
                                Cancel
                            </button>
                        </div>
                    </div>
                </div></ModalPortal>
            )}

            {/* Contact organization modal */}
            {contactOpen && (
                <ModalPortal><div className="fixed inset-0 z-[1000] bg-background/80 backdrop-blur-sm flex items-center justify-center p-4">
                    <div className="bg-card border border-border rounded-2xl w-full max-w-md p-6 shadow-xl space-y-4">
                        <div className="flex items-center justify-between gap-3">
                            <h3 className="font-display text-lg font-semibold text-foreground">
                                Contact organization
                            </h3>
                            <button
                                type="button"
                                onClick={() => setContactOpen(false)}
                                className="grid place-items-center h-8 w-8 rounded-full hover:bg-accent text-muted"
                                aria-label="Close"
                            >
                                <XCircle className="h-4 w-4" />
                            </button>
                        </div>

                        {assignedProfessional ? (
                            <div className="rounded-xl border border-border bg-background p-4 space-y-4">
                                <div className="flex items-center gap-3">
                                    <span className="grid place-items-center h-12 w-12 rounded-full bg-soft-teal text-primary font-semibold shrink-0">
                                        {assignedProfessional.initials}
                                    </span>
                                    <div className="min-w-0 flex-1">
                                        <div className="text-sm font-semibold text-foreground">
                                            {assignedProfessional.name}
                                        </div>
                                        <div className="text-xs text-secondary">
                                            {assignedProfessional.role}
                                        </div>
                                        <div className="text-xs text-muted">
                                            {assignedProfessional.organization}
                                        </div>
                                    </div>
                                    <ToneBadge tone="verified">
                                        <BadgeCheck className="h-3 w-3" /> Verified
                                    </ToneBadge>
                                </div>
                                <div className="rounded-lg border border-border bg-card px-3 py-2 text-sm text-foreground">
                                    {assignedProfessional.phone}
                                </div>
                                <div className="flex flex-col sm:flex-row gap-2">
                                    <a
                                        href={`tel:${assignedProfessional.phone.replace(/\s/g, "")}`}
                                        className="flex-1 inline-flex items-center justify-center gap-2 rounded-full bg-primary hover:bg-primary-hover text-primary-foreground px-4 py-2.5 text-sm font-medium"
                                    >
                                        <PhoneCall className="h-4 w-4" /> Call now
                                    </a>
                                    <button
                                        type="button"
                                        onClick={() => copyPhone(assignedProfessional.phone)}
                                        className="flex-1 inline-flex items-center justify-center gap-2 rounded-full border border-border bg-card hover:bg-accent text-foreground px-4 py-2.5 text-sm font-medium"
                                    >
                                        <Copy className="h-4 w-4" /> Copy number
                                    </button>
                                </div>
                            </div>
                        ) : ngoAlerted ? (
                            <p className="text-sm text-secondary leading-relaxed">
                                No professional assigned yet.
                            </p>
                        ) : (
                            <p className="text-sm text-secondary leading-relaxed">
                                The NGO hasn't been alerted yet.
                            </p>
                        )}

                        <button
                            type="button"
                            onClick={() => setContactOpen(false)}
                            className="w-full inline-flex items-center justify-center rounded-full border border-border bg-card hover:bg-accent text-foreground px-4 py-2.5 text-sm font-medium"
                        >
                            Close
                        </button>
                    </div>
                </div></ModalPortal>
            )}

            {/* Complete assistance modal */}
            {completeOpen && (
                <ModalPortal><div
                    className="fixed inset-0 z-[1000] bg-background/80 backdrop-blur-sm flex items-center justify-center p-4"
                    onClick={() => { setCompleteOpen(false); setOutcomeNote(""); }}
                >
                    <div
                        className="bg-card border border-border rounded-2xl w-full max-w-md p-6 shadow-xl space-y-4"
                        onClick={(e) => e.stopPropagation()}
                    >
                        <h3 className="font-display text-lg font-semibold text-foreground">
                            Complete my assistance
                        </h3>
                        {!ngoAlerted && (
                            <div className="text-xs text-amber-700 bg-amber-500/10 border border-amber-500/30 rounded-lg px-3 py-2">
                                The NGO hasn't been alerted yet. Leaving now will flag this case as Needs attention.
                            </div>
                        )}
                        <label className="block">
                            <span className="text-xs font-medium text-secondary">
                                Handover note (required)
                            </span>
                            <textarea
                                value={outcomeNote}
                                onChange={(e) => setOutcomeNote(e.target.value)}
                                rows={4}
                                className="mt-1.5 w-full rounded-xl border border-border bg-background px-3 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-primary/40 resize-none"
                                placeholder="Handover note (required)"
                            />
                        </label>
                        <div className="flex flex-col sm:flex-row gap-2 pt-1">
                            <button
                                type="button"
                                onClick={submitComplete}
                                disabled={!outcomeNote.trim()}
                                className={cn(
                                    "flex-1 inline-flex items-center justify-center gap-2 rounded-full px-4 py-2.5 text-sm font-medium transition-colors",
                                    outcomeNote.trim()
                                        ? "bg-primary hover:bg-primary-hover text-primary-foreground"
                                        : "bg-muted text-muted-foreground cursor-not-allowed"
                                )}
                            >
                                Confirm & leave
                            </button>
                            <button
                                type="button"
                                onClick={() => { setCompleteOpen(false); setOutcomeNote(""); }}
                                className="flex-1 inline-flex items-center justify-center rounded-full border border-border bg-card hover:bg-accent text-foreground px-4 py-2.5 text-sm font-medium"
                            >
                                Cancel
                            </button>
                        </div>
                    </div>
                </div></ModalPortal>
            )}
        </div>
    );
}

function CompletedCaseRow({ item }) {
    const [open, setOpen] = useState(false);
    const status = item.status || "accepted";
    const outcomeConfirmed = status === "outcome_confirmed";
    const assignedProfessional = item.assignedProfessional || null;
    const currentIndex = Math.max(0, FLOW.findIndex((f) => f.key === status));
    const l1Responder = item.l1Responder || null;
    const l1Events = (item.timeline || []).filter((e) => e.source === "l1" || (!e.source && e.actor && String(e.actor).includes("L1")));

    const stepMeta = (key) => {
        const info = (item.stepInfo && item.stepInfo[key]) || null;
        if (key === "accepted") {
            const base = info?.by || info?.at ? `${info.by || ""}${info.by && info.at ? " · " : ""}${info.at || ""}`.trim() : null;
            const left = info?.leftAt ? `L2 left · ${info.leftAt}` : null;
            if (base && left) return `${base}\n${left}`;
            return base || left;
        }
        if (key === "assigned") {
            if (info?.by || info?.at) return `${info.by || "Level 3"}${info.at ? ` · ${info.at}` : ""}`;
            return assignedProfessional ? assignedProfessional.name : "Waiting for professional";
        }
        if (info?.by || info?.at) return `${info.by || ""}${info.by && info.at ? " · " : ""}${info.at || ""}`.trim();
        return null;
    };

    return (
        <div className="rounded-2xl border border-border bg-card overflow-hidden">
            <button
                type="button"
                onClick={() => setOpen((v) => !v)}
                className="w-full flex items-center justify-between gap-3 p-4 text-left hover:bg-accent/30 transition-colors"
            >
                <div className="min-w-0">
                    <div className="text-[11px] uppercase tracking-wider text-muted font-semibold">
                        Case {item.id} · Read only
                    </div>
                    <div className="font-display text-base font-semibold text-foreground mt-0.5 truncate">
                        {item.concern}
                    </div>
                    <div className="text-xs text-secondary mt-0.5">
                        {item.area} · {item.l2CompletedAt ? `Left ${item.l2CompletedAt}` : "Assistance completed"}
                    </div>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                    {item.needsAttention && (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full border border-amber-500/30 bg-amber-500/10 text-[11px] font-medium text-amber-700">
                            Needs attention
                        </span>
                    )}
                    {open ? <ChevronDown className="h-4 w-4 text-muted" /> : <ChevronRight className="h-4 w-4 text-muted" />}
                </div>
            </button>
            {open && (
                <div className="border-t border-border p-5 space-y-4">
                    {l1Responder && (
                        <div className="text-xs text-secondary">
                            Level 1 responder: <span className="font-medium text-foreground">{l1Responder.name}</span> · {l1Responder.phone}
                        </div>
                    )}
                    <ol className="flex flex-wrap items-start gap-x-2 gap-y-3">
                        {FLOW.map((step, i) => {
                            const state =
                                i < currentIndex
                                    ? "complete"
                                    : i === currentIndex
                                      ? status === "outcome_confirmed"
                                          ? "complete"
                                          : "current"
                                      : "pending";
                            const meta = stepMeta(step.key);
                            return (
                                <li key={step.key} className="flex items-start gap-2">
                                    <FlowIcon state={state} />
                                    <div className="min-w-0">
                                        <div
                                            className={cn(
                                                "text-xs",
                                                state === "current"
                                                    ? "text-primary font-medium"
                                                    : state === "complete"
                                                      ? "text-foreground"
                                                      : "text-muted"
                                            )}
                                        >
                                            {step.label}
                                        </div>
                                        {meta && (
                                            <div className="text-[11px] text-muted leading-snug mt-0.5 whitespace-pre-line">
                                                {meta}
                                            </div>
                                        )}
                                    </div>
                                    {i < FLOW.length - 1 && (
                                        <ArrowRight className="h-3 w-3 text-muted mt-2" />
                                    )}
                                </li>
                            );
                        })}
                    </ol>
                    <div className="rounded-xl border border-border bg-background p-4 space-y-2">
                        <div className="text-[11px] uppercase tracking-wider text-muted font-semibold">Timeline</div>
                        {(item.timeline || []).length ? (
                            <ol className="space-y-2">
                                {(item.timeline || []).map((e, idx) => (
                                    <li key={idx} className="text-xs text-secondary flex gap-2">
                                        <span className="shrink-0 text-muted tabular-nums">{e.at || "—"}</span>
                                        <span>
                                            {e.actor ? <><span className="font-medium text-foreground">{e.actor}</span>{" · "}</> : null}
                                            {e.text}
                                        </span>
                                    </li>
                                ))}
                            </ol>
                        ) : (
                            <p className="text-xs text-muted">No updates yet.</p>
                        )}
                    </div>
                    {item.l2HandoverNote && (
                        <div className="text-xs text-secondary">
                            <span className="font-medium text-foreground">Handover note: </span>
                            {item.l2HandoverNote}
                        </div>
                    )}
                </div>
            )}
        </div>
    );
}

export default function L2Assistance() {
    const [searchParams] = useSearchParams();
    const focusCaseId = searchParams.get("caseId") || "";
    const online = Boolean(getAccessToken());
    const [cases, setCases] = useState(() => online ? [] : getL2ActiveCases());
    const [incomingRequests, setIncomingRequests] = useState(() => online ? [] : L2_REQUESTS);
    const [emergencyPending, setEmergencyPending] = useState(null);
    const [selectedEscalationId, setSelectedEscalationId] = useState("");
    const activeCases = useMemo(() => cases.filter((c) => !c.l2AssistanceCompleted), [cases]);
    const completedByMe = useMemo(() => cases.filter((c) => c.l2AssistanceCompleted), [cases]);
    const sortedCases = useMemo(() => sortCases(activeCases), [activeCases]);
    const escalationOverviewItems = useMemo(() => {
        const seen = new Set();
        const combined = [];
        for (const item of [...incomingRequests, ...activeCases]) {
            if (!item || seen.has(item.id)) continue;
            seen.add(item.id);
            combined.push(item);
        }
        return combined;
    }, [incomingRequests, activeCases]);
    const selectedEscalation = useMemo(
        () =>
            escalationOverviewItems.find((item) => item.id === selectedEscalationId) ||
            escalationOverviewItems[0] ||
            null,
        [escalationOverviewItems, selectedEscalationId],
    );
    const isSelectedIncoming = Boolean(
        selectedEscalation && incomingRequests.some((item) => item.id === selectedEscalation.id),
    );
    const dispatchApiStatus = useMemo(() => getProgressiveDispatchApiStatus(), []);

    const syncCases = useCallback(() => {
        if (online) {
            fetchL2EscalationData().then(({ mine, queue }) => {
                const mappedMine = mine.map(mapEscalation).filter(Boolean);
                setCases(mappedMine);
                setIncomingRequests(queue.map(mapEscalation).filter(Boolean));
            }).catch(() => { setCases([]); setIncomingRequests([]); });
            return;
        }
        setCases(getL2ActiveCases());
        // If verdict arrives before L2 has handed off, toast on the active card context and move case straight to Completed.
        // TODO: BACKEND: subscribe to outcome-confirmed events from server instead of in-memory demo events.
        const resolved = getL2ResolvedCases();
        resolved.forEach((c) => {
            if (c.outcomeToastPending && !c.l2AssistanceCompleted) {
                toast.info("The professional confirmed the outcome");
                patchL2Case(c.id, { outcomeToastPending: false });
            }
        });
    }, [online]);

    useEffect(() => {
        syncCases();
        const onUpdate = () => syncCases();
        window.addEventListener("nirikshan:l2-cases-updated", onUpdate);
        return () => {
            window.removeEventListener("nirikshan:l2-cases-updated", onUpdate);
        };
    }, [syncCases]);

    const { connectionStatus, refreshNotifications } = useRealtime();
    useRealtimeDomain(["escalations", "dispatch", "cases", "notifications"], syncCases, {
        enabled: online,
    });

    useEffect(() => {
        if (!focusCaseId || escalationOverviewItems.length === 0) return;
        const match = escalationOverviewItems.find(
            (item) => item.backendCaseId === focusCaseId || item.id === focusCaseId,
        );
        if (match) {
            setSelectedEscalationId(match.id);
        }
    }, [focusCaseId, escalationOverviewItems]);

    const handleAcceptRequest = (r) => {
        const isEmergency = r.priority === "urgent" || r.emergency;
        if (isEmergency) {
            setEmergencyPending(r);
        } else {
            executeAccept(r);
        }
    };

    const executeAccept = (r) => {
        if (online) {
            api(`/escalations/${encodeURIComponent(r.escalationId)}/claim`, { method: "POST", body: JSON.stringify({}) })
                .then(() => Promise.all([syncCases(), refreshNotifications()]))
                .then(() => toast.success(`Accepted escalation for ${r.id}.`))
                .catch((error) => toast.error(error.message || "Unable to claim escalation"));
            return;
        }
        const newCase = {
            // TODO: BACKEND: map accepted escalation to case payload from server.
            id: r.id,
            area: r.area,
            concern: r.concern,
            priority: r.priority,
            emergency: r.priority === "urgent" || r.emergency,
            status: "accepted",
            organization: r.organization || "Nirikshan Partner NGO",
            childPresent: r.childPresent || "Yes",
            ngoAlertedByL1: false,
            l2Confirmed: false,
            l1Responder: r.l1Responder || { name: "Level 1 responder", phone: "+91 90000 00000" },
            waitingMinutes: 0,
            lastActivityMinutesAgo: 0,
            stepInfo: { accepted: { by: "Meera (L2)", at: "Just now" } },
            timeline: r.note
                ? [{ source: "l1", actor: "Level 1 responder", at: "Earlier", text: r.note }]
                : [],
        };
        addL2Case(newCase);
        setCases(getL2ActiveCases());
        setIncomingRequests((prev) => prev.filter((x) => x.id !== r.id));
        toast.success(`Accepted escalation for ${r.id}.`);
    };

    const confirmEmergencyAccept = () => {
        if (!emergencyPending) return;
        executeAccept(emergencyPending);
        toast.success(`🚨 Emergency escalation accepted!`);
        setEmergencyPending(null);
    };

    const declineEmergencyAccept = () => {
        if (!emergencyPending) return;
        if (online) {
            handleDeclineRequest(emergencyPending);
            setEmergencyPending(null);
            return;
        }
        setIncomingRequests((prev) => prev.filter((x) => x.id !== emergencyPending.id));
        toast.error(`Request declined. Emergency cases require immediate dispatch and have been re-routed.`);
        setEmergencyPending(null);
    };

    const handleDeclineRequest = (r) => {
        if (online) {
            api(`/escalations/${encodeURIComponent(r.escalationId)}/decline`, { method: "POST", body: JSON.stringify({}) })
                .then(() => {
                    setIncomingRequests((prev) => prev.filter((x) => x.id !== r.id));
                    refreshNotifications();
                    toast.info(`Escalation ${r.id} hidden from your queue. Other coordinators can still claim it.`);
                })
                .catch((error) => toast.error(error.message || "Unable to decline escalation"));
            return;
        }
        setIncomingRequests((prev) => prev.filter((x) => x.id !== r.id));
        toast.info(`Escalation request ${r.id} declined.`);
    };

    const handleUpdateCase = useCallback((id, patch) => {
        if (online) {
            const item = cases.find((entry) => entry.id === id);
            const note = patch.timeline?.at?.(-1)?.text || `Level 2 status update: ${patch.status || "updated"}`;
            api(`/escalations/${encodeURIComponent(item?.escalationId)}/update`, { method: "POST", body: JSON.stringify({ notes: note }) })
                .then(() => setCases((prev) => prev.map((entry) => entry.id === id ? { ...entry, ...patch } : entry)))
                .catch((error) => toast.error(error.message || "Unable to save update"));
            return;
        }
        patchL2Case(id, patch);
        setCases(getL2ActiveCases());
    }, [online, cases]);

    const handleComplete = (item, patch) => {
        if (online) {
            const resolution = item.l2Confirmed ? "VERIFIED" : "RETURNED_TO_L1";
            api(`/escalations/${encodeURIComponent(item.escalationId)}/resolve`, {
                method: "POST", body: JSON.stringify({ resolution, notes: patch.l2HandoverNote || "Level 2 handover complete." }),
            }).then(() => syncCases()).then(() => toast.success("Escalation handed off."))
                .catch((error) => toast.error(error.message || "Unable to hand off escalation"));
            return;
        }
        patchL2Case(item.id, patch);
        setCases(getL2ActiveCases());
    };

    const handleCancelCase = (item) => {
        if (online) {
            api(`/escalations/${encodeURIComponent(item.escalationId)}/resolve`, {
                method: "POST", body: JSON.stringify({ resolution: "RETURNED_TO_L1", notes: "Level 2 returned the escalation for further Level 1 review." }),
            }).then(() => syncCases()).catch((error) => toast.error(error.message || "Unable to return escalation"));
            return;
        }
        // TODO: BACKEND: POST /l2/cases/:id/cancel-assistance and reissue escalation to nearby Level 2 responders.
        removeL2Case(item.id);
        setCases(getL2ActiveCases());
        const reissued = {
            id: item.id,
            area: item.area,
            concern: item.concern,
            priority: item.priority,
            emergency: item.priority === "urgent" || item.emergency,
            organization: item.organization || "Nirikshan Partner NGO",
            childPresent: item.childPresent || "Yes",
            note: item.note || "Escalation reissued to nearby Level 2 responders.",
            l1Responder: item.l1Responder,
        };
        setIncomingRequests((prev) => [reissued, ...prev.filter((r) => r.id !== item.id)]);
        toast.warning("Assistance request cancelled and reissued to nearby responders.");
    };

    return (
        <div className="max-w-5xl mx-auto px-4 sm:px-6 lg:px-10 py-6 lg:py-10 space-y-8">
            <PageHeader
                eyebrow="Level 2"
                title="Active Assistance"
                description="Cases escalated to you by Level 1 responders. You can accept multiple requests at a time. Emergency cases require immediate availability."
                right={
                    online ? (
                        <ToneBadge
                            tone={
                                connectionStatus === "connected"
                                    ? "verified"
                                    : connectionStatus === "fallback_polling"
                                      ? "pending"
                                      : "muted"
                            }
                            data-testid="l2-realtime-status"
                        >
                            {connectionStatus === "connected"
                                ? "Live"
                                : connectionStatus === "fallback_polling"
                                  ? "Auto-refresh fallback"
                                  : "Syncing…"}
                        </ToneBadge>
                    ) : null
                }
            />

            {/* Escalated Dispatch Overview & Interactive Map */}
            <section
                data-testid="l2-dispatch-overview"
                className="rounded-2xl border border-border bg-card p-5 sm:p-6 space-y-5"
            >
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div>
                        <div className="inline-flex items-center gap-2 text-[11px] font-semibold uppercase tracking-wider text-primary">
                            <Radio className="h-3.5 w-3.5" />
                            <span>Escalated Dispatch Map</span>
                        </div>
                        <h2 className="font-display text-lg font-semibold text-foreground mt-1">
                            Escalation Location & L1 Handover Context
                        </h2>
                        <p className="text-xs text-muted mt-0.5">
                            {dispatchApiStatus.message}
                        </p>
                    </div>
                    {escalationOverviewItems.length > 0 && (
                        <div className="shrink-0">
                            <label htmlFor="l2-escalation-select" className="sr-only">
                                Select escalated case
                            </label>
                            <select
                                id="l2-escalation-select"
                                data-testid="l2-escalation-select"
                                value={selectedEscalation?.id || ""}
                                onChange={(e) => setSelectedEscalationId(e.target.value)}
                                className="h-9 rounded-xl border border-border bg-background px-3 text-xs font-medium text-foreground focus:outline-none focus:ring-2 focus:ring-primary/30"
                            >
                                {escalationOverviewItems.map((item) => (
                                    <option key={item.id} value={item.id}>
                                        {item.id} · {item.area}
                                    </option>
                                ))}
                            </select>
                        </div>
                    )}
                </div>

                <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
                    <div className="lg:col-span-7">
                        <DispatchMap
                            caseLocation={
                                selectedEscalation &&
                                isValidCoordinates(selectedEscalation.latitude, selectedEscalation.longitude)
                                    ? {
                                          latitude: selectedEscalation.latitude,
                                          longitude: selectedEscalation.longitude,
                                          caseCode: selectedEscalation.id,
                                          area: selectedEscalation.area,
                                          status: selectedEscalation.caseStatus || selectedEscalation.status,
                                          source: online ? "GPS" : "DEMO",
                                      }
                                    : null
                            }
                            dispatchStatus={
                                selectedEscalation
                                    ? selectedEscalation.dispatchStatus || "ESCALATED_L2"
                                    : null
                            }
                            heightClass="h-[340px] sm:h-[400px]"
                            emptyMessage={
                                selectedEscalation
                                    ? "No geographic coordinates are present on this escalation payload yet. Valid latitude/longitude coordinates plot here automatically."
                                    : "No open or active escalations available to plot."
                            }
                        />
                    </div>

                    <div className="lg:col-span-5 space-y-4">
                        {selectedEscalation ? (
                            <div className="rounded-xl border border-border bg-background p-4 space-y-3">
                                <div className="flex items-start justify-between gap-2">
                                    <div>
                                        <div className="font-mono text-xs font-semibold text-foreground">
                                            {selectedEscalation.id}
                                        </div>
                                        <div className="text-sm font-medium text-foreground mt-0.5">
                                            {selectedEscalation.concern}
                                        </div>
                                    </div>
                                    <div className="flex items-center gap-1.5 flex-wrap justify-end">
                                        <ToneBadge tone={PRIORITY_TONE[selectedEscalation.priority] || "info"}>
                                            {selectedEscalation.priority}
                                        </ToneBadge>
                                        <ToneBadge tone={isSelectedIncoming ? "pending" : "verified"}>
                                            {isSelectedIncoming
                                                ? "Incoming Escalation"
                                                : selectedEscalation.escalationStatus || "Claimed"}
                                        </ToneBadge>
                                    </div>
                                </div>

                                <div className="grid grid-cols-2 gap-2.5 text-xs pt-1 border-t border-border">
                                    <div>
                                        <div className="text-muted">Area</div>
                                        <div className="font-medium text-foreground">{selectedEscalation.area}</div>
                                    </div>
                                    <div>
                                        <div className="text-muted">Coordinates</div>
                                        <div className="font-mono text-[11px] text-foreground flex items-center gap-1">
                                            <MapPin className="h-3 w-3 text-primary shrink-0" />
                                            <span>
                                                {formatCoordinates(
                                                    selectedEscalation.latitude,
                                                    selectedEscalation.longitude,
                                                )}
                                            </span>
                                        </div>
                                    </div>
                                    <div>
                                        <div className="text-muted">Escalation source</div>
                                        <div className="font-medium text-foreground">
                                            {selectedEscalation.escalationSource || "PCRN L1 / Escalation queue"}
                                        </div>
                                    </div>
                                    <div>
                                        <div className="text-muted">Case status</div>
                                        <div className="font-medium text-foreground">
                                            {selectedEscalation.caseStatus || selectedEscalation.status || "ESCALATED"}
                                        </div>
                                    </div>
                                </div>

                                <div className="rounded-lg bg-muted/40 p-2.5 text-xs">
                                    <div className="text-[11px] font-semibold uppercase tracking-wider text-muted mb-1">
                                        Escalation reason
                                    </div>
                                    <div className="text-foreground">
                                        {selectedEscalation.escalationReason ||
                                            selectedEscalation.note ||
                                            "Escalated to Level 2 for senior coordination."}
                                    </div>
                                </div>

                                <div className="space-y-1.5 pt-1 border-t border-border">
                                    <div className="text-[11px] font-semibold uppercase tracking-wider text-muted">
                                        Previous L1 dispatch attempts
                                    </div>
                                    {Array.isArray(selectedEscalation.previousDispatchAttempts) &&
                                    selectedEscalation.previousDispatchAttempts.length > 0 ? (
                                        <ul className="space-y-1 text-xs">
                                            {selectedEscalation.previousDispatchAttempts.map((attempt, idx) => (
                                                <li
                                                    key={attempt.id || idx}
                                                    className="flex items-center justify-between gap-2 rounded-md border border-border px-2.5 py-1.5"
                                                >
                                                    <span className="font-medium text-foreground">
                                                        Stage {attempt.stage ?? idx + 1} ({attempt.radiusM ?? "—"} m)
                                                    </span>
                                                    <span className="text-muted">{attempt.status || "EXPIRED"}</span>
                                                </li>
                                            ))}
                                        </ul>
                                    ) : (
                                        <p className="text-xs text-muted">
                                            No progressive L1 attempt log rows included in the current escalation payload yet.
                                        </p>
                                    )}
                                </div>

                                <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-border">
                                    {isSelectedIncoming ? (
                                        <>
                                            <button
                                                type="button"
                                                data-testid="l2-overview-claim-btn"
                                                onClick={() => handleAcceptRequest(selectedEscalation)}
                                                className="inline-flex items-center gap-1.5 rounded-full bg-primary hover:bg-primary-hover text-primary-foreground px-3.5 py-1.5 text-xs font-medium transition-colors"
                                            >
                                                Claim escalation <ArrowRight className="h-3.5 w-3.5" />
                                            </button>
                                            <button
                                                type="button"
                                                data-testid="l2-overview-decline-btn"
                                                onClick={() => handleDeclineRequest(selectedEscalation)}
                                                className="inline-flex items-center gap-1.5 rounded-full border border-border hover:bg-muted/50 text-foreground px-3.5 py-1.5 text-xs font-medium transition-colors"
                                            >
                                                Decline
                                            </button>
                                        </>
                                    ) : (
                                        <span className="text-xs font-medium text-primary">
                                            Claimed in your active caseload — update intervention steps below.
                                        </span>
                                    )}
                                </div>
                            </div>
                        ) : (
                            <div className="rounded-xl border border-dashed border-border bg-background p-5 text-xs text-muted">
                                No incoming or active escalations in your queue. Escalated cases will appear here with location context when routed to Level 2.
                            </div>
                        )}
                    </div>
                </div>
            </section>

            {/* Incoming Escalations */}
            {incomingRequests.length > 0 && (
                <section className="space-y-4">
                    <SectionHeader
                        eyebrow="Incoming"
                        title={`Escalation Requests (${incomingRequests.length})`}
                    />
                    <div className="grid grid-cols-1 gap-4">
                        {incomingRequests.map((r) => (
                            <IncomingRequestCard
                                key={r.id}
                                request={r}
                                onAccept={handleAcceptRequest}
                                onDecline={handleDeclineRequest}
                            />
                        ))}
                    </div>
                </section>
            )}

            {/* Active Cases */}
            <section className="space-y-4">
                <SectionHeader
                    eyebrow="Active"
                    title={`Active Assistance Cases (${activeCases.length})`}
                />
                {sortedCases.length ? (
                    <div className="grid grid-cols-1 gap-4">
                        {sortedCases.map((item) => (
                            <CaseRow
                                key={item.id}
                                item={item}
                                onUpdate={handleUpdateCase}
                                onComplete={handleComplete}
                                onCancel={handleCancelCase}
                            />
                        ))}
                    </div>
                ) : (
                    <EmptyState
                        icon={Activity}
                        title="No active assistance"
                        description="You’ll see cases here when Level 1 responders escalate a case for additional community support."
                    />
                )}
            </section>

            {completedByMe.length > 0 && (
                <section className="space-y-4">
                    <SectionHeader
                        eyebrow="History"
                        title={`Completed by you (${completedByMe.length})`}
                    />
                    <div className="space-y-3">
                        {completedByMe.map((item) => (
                            <CompletedCaseRow key={item.id} item={item} />
                        ))}
                    </div>
                </section>
            )}

            <SectionHeader
                className="!mb-2"
                eyebrow="Coordination flow"
                title="How escalation works"
            />
            <div className="rounded-2xl border border-border bg-card p-5 flex flex-wrap items-center gap-3 text-sm">
                <span className="text-foreground font-medium">Level 1</span>
                <ArrowRight className="h-4 w-4 text-muted" />
                <span className="text-foreground font-medium">Level 2</span>
                <ArrowRight className="h-4 w-4 text-muted" />
                <span className="text-foreground font-medium">Level 3 Professional</span>
                <span className="text-xs text-muted ml-auto">
                    Requests only reach Level 2 when additional community support
                    is needed.
                </span>
            </div>

            <PrivacyNote>
                Even at Level 2, only information required to coordinate is
                visible. Child identity and reporter identity remain protected.
            </PrivacyNote>

            {/* EMERGENCY CONFIRMATION MODAL */}
            {emergencyPending && (
                <ModalPortal><div className="fixed inset-0 z-[1000] bg-background/80 backdrop-blur-sm flex items-center justify-center p-4">
                    <div className="bg-card border border-emergency/40 rounded-2xl w-full max-w-lg p-6 shadow-2xl space-y-5 animate-in fade-in zoom-in-95 duration-200">
                        <div className="flex items-start gap-4">
                            <span className="grid place-items-center h-12 w-12 rounded-2xl bg-emergency text-white shrink-0 shadow-lg shadow-emergency/20">
                                <AlertOctagon className="h-6 w-6 animate-pulse" />
                            </span>
                            <div className="flex-1 min-w-0">
                                <span className="inline-flex items-center gap-1 text-[11px] font-bold uppercase tracking-wider text-emergency bg-emergency/10 border border-emergency/25 px-2.5 py-0.5 rounded-full mb-1">
                                    🚨 Emergency Case Confirmation
                                </span>
                                <h3 className="font-display text-xl font-semibold text-foreground">
                                    {emergencyPending.concern}
                                </h3>
                                <p className="text-xs text-muted mt-0.5">
                                    {emergencyPending.id} · {emergencyPending.area}
                                </p>
                            </div>
                        </div>

                        <div className="rounded-xl border border-emergency/30 bg-emergency/10 p-4 space-y-2 text-xs">
                            <p className="font-semibold text-emergency text-sm">
                                Immediate Response Required
                            </p>
                            <p className="text-secondary leading-relaxed">
                                This case is classified as an <strong>Emergency</strong>. Responding to emergency requests requires immediate on-scene dispatch to safeguard the child.
                            </p>
                            <p className="font-medium text-foreground text-sm pt-1">
                                Can you go to the location right now?
                            </p>
                        </div>

                        <div className="flex flex-col sm:flex-row gap-3 pt-2">
                            <button
                                type="button"
                                onClick={confirmEmergencyAccept}
                                className="flex-1 inline-flex items-center justify-center gap-2 rounded-full bg-emergency hover:bg-emergency/90 text-white px-5 py-2.5 text-sm font-medium shadow-md transition-all"
                            >
                                <CheckCircle2 className="h-4 w-4" /> Yes, I can go right now
                            </button>
                            <button
                                type="button"
                                onClick={declineEmergencyAccept}
                                className="flex-1 inline-flex items-center justify-center gap-2 rounded-full border border-border bg-card hover:bg-accent text-foreground px-5 py-2.5 text-sm font-medium transition-colors"
                            >
                                <XCircle className="h-4 w-4 text-emergency" /> No, decline request
                            </button>
                        </div>
                    </div>
                </div></ModalPortal>
            )}
        </div>
    );
}
