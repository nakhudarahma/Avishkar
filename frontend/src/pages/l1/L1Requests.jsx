import ModalPortal from "@/components/ModalPortal";
import React, { useCallback, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import {
    Inbox,
    Clock,
    MapPin,
    Lock,
    CheckCircle2,
    XCircle,
    ArrowRight,
    ShieldAlert,
    Building2,
    Circle,
    Loader2,
    AlertOctagon,
    PhoneCall,
    BadgeCheck,
    Copy,
} from "lucide-react";
import { PageHeader, SectionHeader } from "@/components/SectionHeader";
import { ToneBadge } from "@/components/StatusBadge";
import PrivacyNote from "@/components/PrivacyNote";
import EmptyState from "@/components/EmptyState";
import { L1_REQUESTS, L1_USER } from "@/lib/roleData";
import { api, getAccessToken } from "@/lib/api";
import { acceptDispatchOffer, declineDispatchOffer } from "@/lib/dispatchApi";
import { useRole } from "@/lib/role";
import { useRealtime, useRealtimeDomain } from "@/lib/realtime";
import { addCitizenRecentUpdate } from "@/lib/recentUpdatesStore";
import { getL1ActiveAssists, addL1ActiveAssist, patchL1ActiveAssist, removeL1ActiveAssist, handOffL1Assist } from "@/lib/l1AssistanceStore";
import {
    scheduleMockAssignment,
    scheduleMockLevel2Acceptance,
} from "@/lib/mockAssignmentStore";
import { cn } from "@/lib/utils";

const PRIORITY_TONE = {
    urgent: "emergency",
    high: "pending",
    medium: "info",
    low: "muted",
};

const LIFECYCLE = [
    { key: "sent", label: "Request Sent" },
    { key: "accepted", label: "Accepted" },
    { key: "enroute", label: "En Route" },
    { key: "on_scene", label: "On Scene" },
    { key: "ngo_alerted", label: "NGO Alerted" },
    { key: "assigned", label: "Professional Assigned" },
    { key: "completed", label: "Completed" },
];

function LifecycleIcon({ state }) {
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

function RequestCard({ request, onAccept, onDecline, onToggleEmergency }) {
    const isEmergency = request.priority === "urgent" || request.emergency;

    return (
        <div
            data-testid={`l1-request-${request.id}`}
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
                            Assistance request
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
                </div>
                <ToneBadge tone={PRIORITY_TONE[request.priority]}>
                    {request.priority}
                </ToneBadge>
            </div>

            <div className="grid grid-cols-2 gap-3 text-sm">
                <MetaItem icon={MapPin} label="Area">
                    {request.area}
                </MetaItem>
                <MetaItem icon={ArrowRight} label="Distance">
                    ≈ {request.distanceKm.toFixed(1)} km
                </MetaItem>
                <MetaItem icon={Inbox} label="Type">
                    Community assistance
                </MetaItem>
                <MetaItem icon={Clock} label="Received">
                    {request.time}
                </MetaItem>
            </div>

            <div className="rounded-lg border border-dashed border-border bg-accent/40 p-3 flex items-center justify-between gap-2 text-xs text-secondary">
                <span className="flex items-center gap-2">
                    <Lock className="h-3.5 w-3.5 shrink-0" />
                    Limited info until acceptance.
                </span>
                <button
                    type="button"
                    onClick={() => onToggleEmergency(request.id)}
                    className="text-[11px] text-muted hover:text-emergency transition-colors underline"
                >
                    {isEmergency ? "Unmark emergency" : "Mark as emergency"}
                </button>
            </div>

            <div className="flex flex-col sm:flex-row gap-2">
                <button
                    type="button"
                    data-testid={`l1-request-accept-${request.id}`}
                    onClick={() => onAccept(request)}
                    className={cn(
                        "flex-1 inline-flex items-center justify-center gap-2 rounded-full py-2.5 text-sm font-medium transition-colors",
                        isEmergency
                            ? "bg-emergency hover:bg-emergency/90 text-white"
                            : "bg-primary hover:bg-primary-hover text-primary-foreground"
                    )}
                >
                    <CheckCircle2 className="h-4 w-4" />{" "}
                    {isEmergency ? "Accept Emergency" : "Accept"}
                </button>
                <button
                    type="button"
                    data-testid={`l1-request-decline-${request.id}`}
                    onClick={() => onDecline(request)}
                    className="flex-1 inline-flex items-center justify-center gap-2 rounded-full border border-border bg-card hover:bg-accent text-foreground py-2.5 text-sm font-medium"
                >
                    <XCircle className="h-4 w-4" /> Decline
                </button>
            </div>
        </div>
    );
}

function MetaItem({ icon: Icon, label, children }) {
    return (
        <div className="rounded-lg bg-background border border-border p-3">
            <div className="text-[11px] uppercase tracking-wider text-muted font-semibold flex items-center gap-1.5">
                <Icon className="h-3 w-3" />
                {label}
            </div>
            <div className="text-sm text-foreground mt-1 font-medium">
                {children}
            </div>
        </div>
    );
}

function ActiveAssistItem({ active, onUpdate, onCancel, onComplete }) {
    const { profile } = useRole();
    const { refreshNotifications } = useRealtime();
    const online = Boolean(getAccessToken());
    const [confirmOpen, setConfirmOpen] = useState(false);
    const [differentOpen, setDifferentOpen] = useState(false);
    const [contactOpen, setContactOpen] = useState(false);
    const [completeOpen, setCompleteOpen] = useState(false);
    const [confirmChildPresent, setConfirmChildPresent] = useState(null);
    const [confirmNote, setConfirmNote] = useState("");
    const [differentNote, setDifferentNote] = useState("");
    const [handoverNote, setHandoverNote] = useState("");

    // TODO: BACKEND: only Level 2 / NGO can resolve a case.
    const status = active.current || "accepted"; // single status variable
    const assignedProfessional = status === "assigned" ? active.assignedProfessional : null;
    const additionalSupportStatus = active.additionalSupportStatus || null;
    const level2Responder =
        additionalSupportStatus === "accepted" ? active.level2Responder : null;
    const isDifferent = status === "situation_different";
    const flowKey = isDifferent ? "on_scene" : status;
    const currentIndex = Math.max(
        0,
        LIFECYCLE.findIndex((s) => s.key === flowKey)
    );

    const onMyWayDone =
        status === "enroute" ||
        status === "on_scene" ||
        status === "ngo_alerted" ||
        status === "assigned" ||
        isDifferent;
    const arrivedDone =
        status === "on_scene" ||
        status === "ngo_alerted" ||
        status === "assigned" ||
        isDifferent;
    const situationDone =
        status === "ngo_alerted" || status === "assigned" || isDifferent;

    useEffect(() => {
        if (online || status !== "ngo_alerted" || active.assignedProfessional) return;
        return scheduleMockAssignment((professional) => {
            onUpdate(active.id, {
                current: "assigned",
                assignedProfessional: professional,
            });
            toast.success("A professional has been assigned.");
        });
    }, [online, status, active.assignedProfessional, active.id, onUpdate]);

    useEffect(() => {
        if (online || additionalSupportStatus !== "requested" || active.level2Responder) return;
        return scheduleMockLevel2Acceptance((responder) => {
            onUpdate(active.id, {
                additionalSupportStatus: "accepted",
                level2Responder: responder,
            });
            toast.success("A Level 2 member accepted your request.");
        });
    }, [online, additionalSupportStatus, active.level2Responder, active.id, onUpdate]);

    const onMyWay = () => {
        // TODO: BACKEND: POST /assistance/:id/status { status: "enroute" }
        onUpdate(active.id, { current: "enroute" });
        toast.success("Status updated to “En Route”.");
    };

    const arrived = () => {
        // TODO: BACKEND: POST /assistance/:id/status { status: "on_scene" }
        onUpdate(active.id, { current: "on_scene" });
        toast.success("Status updated to “On Scene”.");
    };

    const submitConfirm = async () => {
        const isOnline = Boolean(getAccessToken()) && Boolean(active.backendCaseId);
        if (confirmChildPresent === "yes") {
            const rawNote = confirmNote.trim();
            const noteText =
                rawNote.length >= 10
                    ? rawNote
                    : rawNote
                      ? `Confirmed on scene: ${rawNote}`.padEnd(10, ".")
                      : "Verified on scene by PCRN Level 1 responder.";
            if (isOnline) {
                try {
                    await api(`/cases/${encodeURIComponent(active.backendCaseId)}/verification`, {
                        method: "POST",
                        body: JSON.stringify({ status: "VERIFIED", notes: noteText }),
                    });
                } catch (error) {
                    toast.error(error?.message || "Unable to verify case");
                    return;
                }
            }
            onUpdate(active.id, { current: "ngo_alerted" });
            if (!isOnline) {
                addCitizenRecentUpdate({
                    id: `ngo-alert-${active.id}-${Date.now()}`,
                    title: "NGO alerted by responder",
                    body: "A responder confirmed the situation and alerted an NGO.",
                    time: "Just now",
                    read: false,
                    caseId: active.caseId,
                });
            }
            toast.success("Case verified. Post-verification routing initiated.");
            setConfirmOpen(false);
        } else if (confirmChildPresent === "no") {
            const rawNote = confirmNote.trim();
            if (!rawNote) return;
            const noteText =
                rawNote.length >= 10
                    ? rawNote
                    : `Child not found at location: ${rawNote}`;
            if (isOnline) {
                try {
                    await api(`/cases/${encodeURIComponent(active.backendCaseId)}/verification`, {
                        method: "POST",
                        body: JSON.stringify({ status: "NOT_VERIFIED", notes: noteText }),
                    });
                } catch (error) {
                    toast.error(error?.message || "Unable to submit verification update");
                    return;
                }
            }
            onUpdate(active.id, {
                childNotFoundReported: true,
                timeline: [
                    ...(active.timeline || []),
                    {
                        text: `Child not found: ${rawNote}`,
                        at: "Just now",
                    },
                ],
            });
            if (!isOnline) {
                addCitizenRecentUpdate({
                    id: `child-not-found-${active.id}-${Date.now()}`,
                    title: "Responder update",
                    body: "The responder couldn't find the child at the reported location. The case remains open.",
                    time: "Just now",
                    read: false,
                    caseId: active.caseId,
                });
            }
            toast.success("Update submitted.");
            setConfirmOpen(false);
        }
        setConfirmNote("");
        setConfirmChildPresent(null);
    };

    const submitDifferent = () => {
        if (!differentNote.trim()) return;
        onUpdate(active.id, { current: "situation_different" });
        toast.success("Update submitted.");
        setDifferentOpen(false);
        setDifferentNote("");
    };

    const requestAdditional = async () => {
        if (additionalSupportStatus) return;
        const isOnline = Boolean(getAccessToken()) && Boolean(active.backendCaseId);
        if (isOnline) {
            try {
                await api(`/cases/${encodeURIComponent(active.backendCaseId)}/escalations`, {
                    method: "POST",
                    body: JSON.stringify({
                        reason: "Level 1 responder requested Level 2 coordinator support at scene.",
                    }),
                });
                refreshNotifications();
            } catch (error) {
                toast.error(error?.message || "Unable to escalate case");
                return;
            }
        }
        onUpdate(active.id, { additionalSupportStatus: "requested" });
        toast.success("Additional help requested from Level 2.");
    };

    const copyPhone = async (phone) => {
        if (!phone) return;
        // TODO: BACKEND: phone number should come from the assigned responder record.
        try {
            await navigator.clipboard.writeText(phone);
            toast.success("Number copied.");
        } catch {
            toast.error("Could not copy number.");
        }
    };

    const ngoAlerted = status === "ngo_alerted" || status === "assigned";
    const stepMeta = (key) => {
        // TODO: BACKEND: return actor/time per step from server event history.
        const info = active.flowMeta?.[key] || null;
        if (!info) return null;
        if (key === "accepted" && info.leftAt) return `L1 left · ${info.leftAt}`;
        return info.text || null;
    };

    const submitComplete = () => {
        if (!handoverNote.trim()) return;
        const now = new Date().toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
        const name = online ? profile?.name || "Level 1 responder" : L1_USER?.name || "Level 1 responder";
        const note = handoverNote.trim();
        const timeline = [
            ...(active.timeline || []),
            { text: `${name} (L1) completed their assistance · ${now} — ${note}`, at: now, actor: `${name} (L1)` },
        ];
        const flowMeta = {
            ...(active.flowMeta || {}),
            accepted: { ...(active.flowMeta?.accepted || {}), leftAt: now },
        };
        const patch = {
            // TODO: BACKEND: only the Level 3 professional / NGO can resolve a case.
            l1HandedOff: true,
            l1CompletedBy: name,
            l1CompletedAt: now,
            l1HandoverNote: note,
            timeline,
            flowMeta,
            current: status, // one shared status variable for lifecycle/case state
            ...(ngoAlerted ? {} : { needsAttention: true, needsReassignment: true }),
        };
        // TODO: BACKEND: POST /assistance/:id/l1-complete-assistance
        if (onComplete) onComplete(active, patch, ngoAlerted);
        setCompleteOpen(false);
        setHandoverNote("");
    };

    const organizationText = assignedProfessional ? (
        <>
            Assigned: {assignedProfessional.name} ·{" "}
            <button
                type="button"
                onClick={() => setContactOpen(true)}
                className="text-primary hover:underline"
            >
                View profile
            </button>
        </>
    ) : status === "ngo_alerted" ? (
        "NGO alerted. Waiting for a professional to be assigned."
    ) : (
        "The NGO has not been alerted yet."
    );

    return (
        <div
            data-testid={`l1-active-panel-${active.id}`}
            className="rounded-2xl border border-primary/20 bg-card p-6 space-y-5"
        >
            <div className="flex items-start justify-between gap-3">
                <div>
                    <div className="text-[11px] uppercase tracking-wider text-primary font-semibold flex items-center gap-1.5">
                        Active · Authorized access
                        {active.emergency && (
                            <span className="text-emergency font-bold">
                                · 🚨 Emergency
                            </span>
                        )}
                    </div>
                    <h2 className="font-display text-2xl font-semibold text-foreground mt-1">
                        {active.concern}
                    </h2>
                    <div className="text-sm text-secondary mt-1">
                        Case {active.caseId} · {active.area}
                    </div>
                </div>
                <ToneBadge tone={PRIORITY_TONE[active.priority]}>
                    {active.priority}
                </ToneBadge>
            </div>

            {/* Revealed information */}
            <div className="rounded-xl border border-border bg-background p-4 space-y-3">
                <div className="flex items-center gap-2 text-xs text-secondary">
                    <ShieldAlert className="h-3.5 w-3.5 text-primary" />
                    Information revealed after acceptance:
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-sm">
                    <MetaItem icon={MapPin} label="Where">
                        {active.area}
                    </MetaItem>
                    <MetaItem icon={CheckCircle2} label="Child presence">
                        {active.childInfo?.childPresent || "Yes"}
                    </MetaItem>
                </div>
                {active.childInfo?.observation && (
                    <div className="rounded-lg bg-soft-teal/50 p-3 text-sm text-secondary">
                        <span className="text-foreground font-medium">
                            Observation:
                        </span>{" "}
                        {active.childInfo.observation}
                    </div>
                )}
                {active.organization && (
                    <div className="rounded-lg border border-border bg-background p-3 flex items-center gap-3">
                        <span className="grid place-items-center h-8 w-8 rounded-lg bg-soft-teal text-primary">
                            <Building2 className="h-4 w-4" />
                        </span>
                        <div>
                            <div className="text-sm font-medium text-foreground">
                                {active.organization.name}
                            </div>
                            <div className="text-xs text-muted">
                                {organizationText}
                            </div>
                        </div>
                    </div>
                )}
            </div>

            {/* Lifecycle */}
            <div>
                <div className="text-xs uppercase tracking-wider text-muted font-semibold mb-3">
                    Status flow
                </div>
                <ol className="flex flex-wrap items-start gap-x-2 gap-y-3">
                    {LIFECYCLE.map((step, i) => {
                        const state =
                            i < currentIndex
                                ? "complete"
                                : i === currentIndex
                                  ? "current"
                                  : "pending";
                        const meta = stepMeta(step.key);
                        return (
                            <li key={step.key} className="flex items-start gap-2">
                                <LifecycleIcon state={state} />
                                <div className="min-w-0">
                                    <span
                                        className={cn(
                                            "text-xs block",
                                            state === "current"
                                                ? "text-primary font-medium"
                                                : state === "complete"
                                                  ? "text-foreground"
                                                  : "text-muted"
                                        )}
                                    >
                                        {step.label}
                                    </span>
                                    {meta && (
                                        <span className="block text-[11px] text-muted mt-0.5">{meta}</span>
                                    )}
                                </div>
                                {i < LIFECYCLE.length - 1 && (
                                    <ArrowRight className="h-3 w-3 text-muted mt-2" />
                                )}
                            </li>
                        );
                    })}
                </ol>
            </div>

            {/* Actions */}
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                <ActionBtn
                    variant={onMyWayDone ? "completed" : status === "accepted" ? "default" : "locked"}
                    onClick={onMyWay}
                    testId={`l1-on-my-way-${active.id}`}
                >
                    I'm on my way
                </ActionBtn>
                <ActionBtn
                    variant={arrivedDone ? "completed" : onMyWayDone ? "default" : "locked"}
                    onClick={arrived}
                    testId={`l1-arrived-${active.id}`}
                >
                    I've arrived
                </ActionBtn>
                <ActionBtn
                    variant={situationDone ? "completed" : arrivedDone ? "default" : "locked"}
                    onClick={() => {
                        setConfirmChildPresent(null);
                        setConfirmNote("");
                        setConfirmOpen(true);
                    }}
                    testId={`l1-confirm-situation-${active.id}`}
                >
                    Confirm situation
                </ActionBtn>
                <ActionBtn
                    variant={situationDone ? "completed" : arrivedDone ? "default" : "locked"}
                    onClick={() => setDifferentOpen(true)}
                    testId={`l1-situation-different-${active.id}`}
                >
                            Situation different
                </ActionBtn>
                <ActionBtn
                    variant={additionalSupportStatus ? "completed" : "default"}
                    onClick={requestAdditional}
                    testId={`l1-additional-${active.id}`}
                >
                    {additionalSupportStatus ? "Help requested" : "Request additional"}
                </ActionBtn>
                <ActionBtn
                    variant="default"
                    onClick={() => setContactOpen(true)}
                    testId={`l1-contact-org-${active.id}`}
                >
                    Contact organization
                </ActionBtn>
            </div>

            <a
                href="tel:112"
                data-testid={`l1-emergency-call-${active.id}`}
                className="inline-flex items-center justify-center gap-2 w-full rounded-full border border-emergency text-emergency hover:bg-emergency/10 px-4 py-2.5 text-sm font-medium transition-colors"
            >
                <PhoneCall className="h-4 w-4" /> Emergency: call 112 / Childline 1098
            </a>

            <AdditionalSupportBlock
                status={additionalSupportStatus}
                responder={level2Responder}
                onCopy={copyPhone}
            />

            {status === "on_scene" && active.childNotFoundReported && (
                <div className="rounded-lg border border-border bg-background p-3 text-xs text-secondary">
                    Case remains open. You can send updates or request additional help.
                </div>
            )}

            <div className="border-t border-border pt-4 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3">
                <span className="text-xs text-muted">
                    Cancelling reissues the request to nearby responders.
                </span>
                <div className="flex items-center gap-3 self-end sm:self-auto">
                    <button
                        type="button"
                        data-testid={`l1-cancel-assist-${active.id}`}
                        onClick={() => onCancel(active.id)}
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
                        data-testid={`l1-complete-assist-${active.id}`}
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

            {confirmOpen && (
                <ModalPortal><div className="fixed inset-0 z-[1000] bg-background/80 backdrop-blur-sm flex items-center justify-center p-4">
                    <div className="bg-card border border-border rounded-2xl w-full max-w-md p-6 shadow-xl space-y-4">
                        <h3 className="font-display text-lg font-semibold text-foreground">
                            Confirm situation
                        </h3>
                        <div>
                            <div className="text-xs font-medium text-secondary mb-2">
                                Child present?
                            </div>
                            <div className="grid grid-cols-2 gap-2">
                                <button
                                    type="button"
                                    onClick={() => setConfirmChildPresent("yes")}
                                    className={cn(
                                        "rounded-lg border px-3 py-2 text-sm font-medium transition-colors",
                                        confirmChildPresent === "yes"
                                            ? "border-primary bg-soft-teal text-primary"
                                            : "border-border bg-background text-foreground hover:bg-accent"
                                    )}
                                >
                                    Yes
                                </button>
                                <button
                                    type="button"
                                    onClick={() => setConfirmChildPresent("no")}
                                    className={cn(
                                        "rounded-lg border px-3 py-2 text-sm font-medium transition-colors",
                                        confirmChildPresent === "no"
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
                                {confirmChildPresent === "no"
                                    ? "What did you see?"
                                    : "Note (optional)"}
                            </span>
                            <textarea
                                value={confirmNote}
                                onChange={(e) => setConfirmNote(e.target.value)}
                                rows={3}
                                className="mt-1.5 w-full rounded-xl border border-border bg-background px-3 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-primary/40 resize-none"
                                placeholder={
                                    confirmChildPresent === "no"
                                        ? "What did you see?"
                                        : "Add a short note (optional)"
                                }
                            />
                        </label>
                        <div className="flex flex-col sm:flex-row gap-2 pt-1">
                            <button
                                type="button"
                                onClick={submitConfirm}
                                disabled={
                                    !confirmChildPresent ||
                                    (confirmChildPresent === "no" && !confirmNote.trim())
                                }
                                className={cn(
                                    "flex-1 inline-flex items-center justify-center gap-2 rounded-full px-4 py-2.5 text-sm font-medium transition-colors",
                                    !confirmChildPresent ||
                                        (confirmChildPresent === "no" && !confirmNote.trim())
                                        ? "bg-muted text-muted-foreground cursor-not-allowed"
                                        : "bg-primary hover:bg-primary-hover text-primary-foreground"
                                )}
                            >
                                {confirmChildPresent === "no" ? "Submit update" : "Notify NGO"}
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

            {differentOpen && (
                <ModalPortal><div className="fixed inset-0 z-[1000] bg-background/80 backdrop-blur-sm flex items-center justify-center p-4">
                    <div className="bg-card border border-border rounded-2xl w-full max-w-md p-6 shadow-xl space-y-4">
                        <h3 className="font-display text-lg font-semibold text-foreground">
                    Situation different
                        </h3>
                        <label className="block">
                            <span className="text-xs font-medium text-secondary">
                                Short note (required)
                            </span>
                            <textarea
                                value={differentNote}
                                onChange={(e) => setDifferentNote(e.target.value)}
                                rows={4}
                                className="mt-1.5 w-full rounded-xl border border-border bg-background px-3 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-primary/40 resize-none"
                                placeholder="Describe what you found (required)"
                            />
                        </label>
                        <div className="flex flex-col sm:flex-row gap-2 pt-1">
                            <button
                                type="button"
                                onClick={submitDifferent}
                                disabled={!differentNote.trim()}
                                className={cn(
                                    "flex-1 inline-flex items-center justify-center gap-2 rounded-full px-4 py-2.5 text-sm font-medium transition-colors",
                                    differentNote.trim()
                                        ? "bg-primary hover:bg-primary-hover text-primary-foreground"
                                        : "bg-muted text-muted-foreground cursor-not-allowed"
                                )}
                            >
                                Submit update
                            </button>
                            <button
                                type="button"
                                onClick={() => setDifferentOpen(false)}
                                className="flex-1 inline-flex items-center justify-center rounded-full border border-border bg-card hover:bg-accent text-foreground px-4 py-2.5 text-sm font-medium"
                            >
                                Cancel
                            </button>
                        </div>
                    </div>
                </div></ModalPortal>
            )}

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
                        ) : status === "ngo_alerted" ? (
                            <p className="text-sm text-secondary leading-relaxed">
                                {"No professional has been assigned yet. You'll be notified here as soon as someone is."}
                            </p>
                        ) : (
                            <p className="text-sm text-secondary leading-relaxed">
                                The NGO has not been alerted yet.
                            </p>
                        )}

                        <AdditionalSupportBlock
                            status={additionalSupportStatus}
                            responder={level2Responder}
                            onCopy={copyPhone}
                        />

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

            {completeOpen && (
                <ModalPortal><div
                    className="fixed inset-0 z-[1000] bg-background/80 backdrop-blur-sm flex items-center justify-center p-4"
                    onClick={() => { setCompleteOpen(false); setHandoverNote(""); }}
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
                                value={handoverNote}
                                onChange={(e) => setHandoverNote(e.target.value)}
                                rows={4}
                                className="mt-1.5 w-full rounded-xl border border-border bg-background px-3 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-primary/40 resize-none"
                                placeholder="Handover note (required)"
                            />
                        </label>
                        <div className="flex flex-col sm:flex-row gap-2 pt-1">
                            <button
                                type="button"
                                onClick={submitComplete}
                                disabled={!handoverNote.trim()}
                                className={cn(
                                    "flex-1 inline-flex items-center justify-center gap-2 rounded-full px-4 py-2.5 text-sm font-medium transition-colors",
                                    handoverNote.trim()
                                        ? "bg-primary hover:bg-primary-hover text-primary-foreground"
                                        : "bg-muted text-muted-foreground cursor-not-allowed"
                                )}
                            >
                                Confirm & leave
                            </button>
                            <button
                                type="button"
                                onClick={() => { setCompleteOpen(false); setHandoverNote(""); }}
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

function AdditionalSupportBlock({ status, responder, onCopy }) {
    if (!status) return null;

    return (
        <div
            data-testid="l1-additional-support"
            className="rounded-xl border border-border bg-background p-4 space-y-3"
        >
            <div className="text-xs uppercase tracking-wider text-muted font-semibold">
                Additional support
            </div>
            {responder ? (
                <div className="rounded-xl border border-border bg-card p-4 space-y-3">
                    <div className="flex items-center gap-3">
                        <span className="grid place-items-center h-10 w-10 rounded-full bg-soft-teal text-primary font-semibold shrink-0">
                            {responder.initials}
                        </span>
                        <div className="min-w-0 flex-1">
                            <div className="text-sm font-semibold text-foreground">
                                {responder.name}
                            </div>
                            <div className="text-xs text-secondary">
                                Level 2 responder
                            </div>
                        </div>
                        <ToneBadge tone="verified">
                            <BadgeCheck className="h-3 w-3" /> Verified
                        </ToneBadge>
                    </div>
                    <div className="rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground">
                        {responder.phone}
                    </div>
                    <div className="flex flex-col sm:flex-row gap-2">
                        <a
                            href={`tel:${responder.phone.replace(/\s/g, "")}`}
                            className="flex-1 inline-flex items-center justify-center gap-2 rounded-full bg-primary hover:bg-primary-hover text-primary-foreground px-4 py-2.5 text-sm font-medium"
                        >
                            <PhoneCall className="h-4 w-4" /> Call now
                        </a>
                        <button
                            type="button"
                            onClick={() => onCopy(responder.phone)}
                            className="flex-1 inline-flex items-center justify-center gap-2 rounded-full border border-border bg-card hover:bg-accent text-foreground px-4 py-2.5 text-sm font-medium"
                        >
                            <Copy className="h-4 w-4" /> Copy number
                        </button>
                    </div>
                </div>
            ) : (
                <p className="text-sm text-secondary leading-relaxed">
                    Waiting for a Level 2 member to accept your request.
                </p>
            )}
        </div>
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

export default function L1Requests() {
    const online = Boolean(getAccessToken());
    const [activeList, setActiveList] = useState(() => (online ? [] : getL1ActiveAssists()));
    const [requests, setRequests] = useState(() => online ? [] : L1_REQUESTS);
    const [emergencyPending, setEmergencyPending] = useState(null);

    const loadRequests = useCallback(() => {
        if (!online) {
            setRequests(L1_REQUESTS);
            return;
        }
        api("/responders/queue").then((rows) => {
            const assignmentRows = rows.map((row) => {
                const c = Array.isArray(row.cases) ? row.cases[0] : row.cases;
                if (!c) return null;
                const urgent = c.emergency_level === "IMMEDIATE";
                const caseStatus = String(c.status || "").toUpperCase();
                return {
                    id: row.id,
                    offerId: row.offer_id || null,
                    assignmentId: row.id,
                    backendCaseId: row.case_id,
                    source: row.source || "CASE_ASSIGNMENT",
                    caseStatus,
                    additionalSupportStatus: caseStatus === "NEEDS_SUPPORT" ? "requested" : undefined,
                    caseId: c.case_code || row.case_id, area: c.location_label || "Location withheld",
                    concern: (c.child_description || "Child welfare concern").split(/[.!?]/)[0],
                    priority: urgent ? "urgent" : c.emergency_level === "URGENT" ? "high" : "medium",
                    emergency: urgent, status: row.status.toLowerCase(), distanceKm: Number(row.distance_km ?? 0),
                    childInfo: { observation: c.child_description || "", childPresent: "Unknown" },
                };
            }).filter(Boolean);
            setRequests(assignmentRows.filter((row) => row.status === "offered"));
            setActiveList((prev) => {
                const prevById = new Map(prev.map((item) => [item.id, item]));
                return assignmentRows
                    .filter((row) => row.status === "accepted")
                    .map((row) => {
                        const existing = prevById.get(row.id);
                        return {
                            ...row,
                            current: existing?.current || "accepted",
                            additionalSupportStatus:
                                row.additionalSupportStatus || existing?.additionalSupportStatus,
                            childNotFoundReported: existing?.childNotFoundReported,
                            timeline: existing?.timeline,
                        };
                    });
            });
        }).catch(() => setRequests([]));
    }, [online]);

    useEffect(() => {
        loadRequests();
    }, [loadRequests]);

    useRealtimeDomain(["dispatch", "cases", "notifications"], loadRequests, { enabled: online });

    useEffect(() => {
        if (!online) return undefined;
        const onSynced = () => loadRequests();
        window.addEventListener("nirikshan:responder-location-synced", onSynced);
        return () => window.removeEventListener("nirikshan:responder-location-synced", onSynced);
    }, [online, loadRequests]);

    const list = useMemo(() => requests.filter((r) => r.status === "offered"), [requests]);

    const handleAcceptClick = (r) => {
        const isEmergency = r.priority === "urgent" || r.emergency;
        if (isEmergency) {
            setEmergencyPending(r);
        } else {
            executeAccept(r);
        }
    };

    const executeAccept = async (r) => {
        if (online) {
            try {
                if (r.source === "PROGRESSIVE_DISPATCH" && r.offerId) {
                    await acceptDispatchOffer(r.offerId);
                } else {
                    await api(`/cases/${encodeURIComponent(r.backendCaseId)}/assignments/respond`, {
                        method: "POST", body: JSON.stringify({ assignment_id: r.assignmentId, decision: "ACCEPTED" }),
                    });
                }
            } catch (error) { toast.error(error.message || "Unable to accept this request"); return; }
        }
        const newAssist = {
            id: r.id,
            assignmentId: r.assignmentId,
            backendCaseId: r.backendCaseId,
            caseId: r.caseId || `NRK-2026-${Math.floor(1000 + Math.random() * 900)}`,
            concern: r.concern,
            area: r.area,
            priority: r.priority,
            emergency: r.priority === "urgent" || r.emergency,
            childInfo: r.childInfo || { childPresent: "Yes", observation: "User reported concern." },
            organization: r.organization || { name: "Nirikshan Partner Organization" },
            current: "accepted",
        };
        if (!online) addL1ActiveAssist(newAssist);
        setActiveList((prev) => [newAssist, ...prev]);
        setRequests((prev) => prev.filter((x) => x.id !== r.id));
        if (online) loadRequests();
        toast.success(`Accepted ${r.caseId || r.id}. Case information revealed.`);
    };

    const confirmEmergencyAccept = () => {
        if (!emergencyPending) return;
        executeAccept(emergencyPending);
        toast.success(`🚨 Emergency response confirmed! En route to ${emergencyPending.area}.`);
        setEmergencyPending(null);
    };

    const declineEmergencyAccept = async () => {
        if (!emergencyPending) return;
        if (online) await handleDeclineClick(emergencyPending);
        setRequests((prev) => prev.filter((x) => x.id !== emergencyPending.id));
        toast.error(`Request declined. Emergency requests require immediate availability and have been re-routed.`);
        setEmergencyPending(null);
    };

    const handleDeclineClick = async (r) => {
        if (online) {
            try {
                if (r.source === "PROGRESSIVE_DISPATCH" && r.offerId) {
                    await declineDispatchOffer(r.offerId, "Responder unavailable");
                } else {
                    await api(`/cases/${encodeURIComponent(r.backendCaseId)}/assignments/respond`, {
                        method: "POST", body: JSON.stringify({ assignment_id: r.assignmentId, decision: "DECLINED" }),
                    });
                }
            } catch (error) { toast.error(error.message || "Unable to decline this request"); return; }
        }
        setRequests((prev) => prev.filter((x) => x.id !== r.id));
        if (online) loadRequests();
        toast.info("Declined. Nirikshan will offer this to another responder.");
    };

    const handleToggleEmergency = (id) => {
        setRequests((prev) =>
            prev.map((r) =>
                r.id === id
                    ? {
                          ...r,
                          emergency: !r.emergency,
                          priority: !r.emergency ? "urgent" : "high",
                      }
                    : r
            )
        );
        toast.info("Request emergency status updated.");
    };

    const handleUpdateActive = useCallback((id, patch) => {
        if (online) {
            setActiveList((prev) =>
                prev.map((item) => (item.id === id ? { ...item, ...patch } : item)),
            );
            return;
        }
        // TODO: BACKEND: PATCH /assistance/:id
        patchL1ActiveAssist(id, patch);
        setActiveList(getL1ActiveAssists());
    }, [online]);

    const handleCancelActive = (id) => {
        // TODO: BACKEND: POST /assistance/:id/cancel
        removeL1ActiveAssist(id);
        setActiveList(getL1ActiveAssists());
        toast.warning("Assistance request cancelled and reissued to nearby responders.");
    };

    const handleCompleteActive = useCallback((item, patch, ngoAlerted) => {
        // TODO: BACKEND: only the Level 3 professional / NGO can resolve a case.
        handOffL1Assist(item.id, patch);
        setActiveList(getL1ActiveAssists());
        // TODO: BACKEND: create citizen recent update from server event
        addCitizenRecentUpdate({
            id: `l1-handoff-${item.id}-${Date.now()}`,
            title: ngoAlerted ? "Responder update" : "Case reassignment",
            body: ngoAlerted
                ? "Your responder has completed their part. The case remains open with the NGO."
                : "Your case is being reassigned to another responder.",
            time: "Just now",
            read: false,
            caseId: item.caseId,
        });
        toast.success("You've left this case. It remains open.");
    }, []);

    return (
        <div className="max-w-5xl mx-auto px-4 sm:px-6 lg:px-10 py-6 lg:py-10 space-y-8">
            <PageHeader
                eyebrow="Community assistance"
                title="Requests"
                description="Nearby citizens have asked for community assistance. You can accept multiple requests at a time. Emergency cases require immediate availability."
            />

            {/* Active assists list */}
            {activeList.length > 0 && (
                <section className="space-y-4">
                    <SectionHeader
                        eyebrow="Active"
                        title={`Your active assistance (${activeList.length})`}
                    />
                    <div className="space-y-4">
                        {activeList.map((active) => (
                            <ActiveAssistItem
                                key={active.id}
                                active={active}
                                onUpdate={handleUpdateActive}
                                onCancel={handleCancelActive}
                                onComplete={handleCompleteActive}
                            />
                        ))}
                    </div>
                </section>
            )}

            {/* Offered requests */}
            <section className="space-y-4">
                <SectionHeader eyebrow="Available" title="Nearby requests" />
                {list.length ? (
                    <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                        {list.map((r) => (
                            <RequestCard
                                key={r.id}
                                request={r}
                                onAccept={handleAcceptClick}
                                onDecline={handleDeclineClick}
                                onToggleEmergency={handleToggleEmergency}
                            />
                        ))}
                    </div>
                ) : (
                    <EmptyState
                        icon={Inbox}
                        title="No requests near you"
                        description="You will be notified when a nearby citizen requests community assistance."
                    />
                )}
            </section>

            <PrivacyNote>
                Nirikshan uses a progressive-information model. Even after
                acceptance, only the information required for your role is
                revealed. Reporter identity is never shared with community
                responders.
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
