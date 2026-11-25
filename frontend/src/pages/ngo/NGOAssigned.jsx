import ModalPortal from "@/components/ModalPortal";
import React, { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { toast } from "sonner";
import {
    Handshake,
    ArrowRight,
    CheckCircle2,
    Circle,
    Loader2,
    Building2,
    ShieldAlert,
    Radar,
    ClipboardCheck,
    Users,
    UserPlus,
    UserCheck,
    RefreshCw,
    User,
    X,
    AlertCircle,
    History,
} from "lucide-react";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { PageHeader, SectionHeader } from "@/components/SectionHeader";
import { ToneBadge } from "@/components/StatusBadge";
import PrivacyNote from "@/components/PrivacyNote";
import EmptyState from "@/components/EmptyState";
import { NGO_ASSIGNED, NGO_STAGES, NGO_ORG } from "@/lib/l3NgoData";
import {
    api,
    assignProfessional,
    getAccessToken,
    getOrganizationsMine,
    getOrgCaseAssignments,
    getOrgProfessionals,
    reassignProfessional,
    recordFollowup,
    recordIntervention,
    requestClosure,
} from "@/lib/api";
import {
    filterAssignableProfessionals,
    normalizeProfessionalRecord,
    validateReassignmentForm,
} from "@/lib/l3Management";
import { useRealtimeDomain } from "@/lib/realtime";
import { cn } from "@/lib/utils";

const PRIORITY_TONE = {
    urgent: "emergency",
    high: "pending",
    medium: "info",
    low: "muted",
};

function StageIcon({ state }) {
    if (state === "complete")
        return (
            <span className="grid place-items-center h-7 w-7 rounded-full bg-verified/10 text-verified border border-verified/25">
                <CheckCircle2 className="h-3.5 w-3.5" />
            </span>
        );
    if (state === "current")
        return (
            <span className="grid place-items-center h-7 w-7 rounded-full bg-soft-teal text-primary border border-primary/30">
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
            </span>
        );
    return (
        <span className="grid place-items-center h-7 w-7 rounded-full bg-accent text-muted border border-border">
            <Circle className="h-2.5 w-2.5" />
        </span>
    );
}

function PendingAssignmentCard({ item, onAssignClick }) {
    return (
        <div
            data-testid={`ngo-pending-${item.id}`}
            className="rounded-2xl border border-pending/30 bg-card p-5 space-y-4"
        >
            <div className="flex items-start justify-between gap-3">
                <div>
                    <div className="flex items-center gap-2">
                        <span className="text-[11px] uppercase tracking-wider text-muted font-semibold">
                            Case {item.id}
                        </span>
                        <span className="inline-flex items-center gap-1 text-[10px] font-bold uppercase tracking-wider text-pending bg-pending/10 border border-pending/25 px-2 py-0.5 rounded-full">
                            <AlertCircle className="h-2.5 w-2.5" /> Unassigned
                        </span>
                    </div>
                    <h3 className="font-display text-lg font-semibold text-foreground mt-1">
                        {item.concern}
                    </h3>
                    <div className="text-sm text-secondary mt-1">
                        {item.area} · Responder{" "}
                        <span className="text-foreground font-medium">{item.responder}</span>
                    </div>
                </div>
                <ToneBadge tone={PRIORITY_TONE[item.priority]}>{item.priority}</ToneBadge>
            </div>

            <div className="rounded-xl border border-border bg-background p-4 text-sm text-secondary">
                {item.note}
            </div>

            {Array.isArray(item.assignmentHistory) && item.assignmentHistory.length > 0 && (
                <div className="rounded-xl border border-border bg-accent/30 p-3 text-xs text-secondary space-y-1">
                    <div className="font-semibold text-foreground flex items-center gap-1.5">
                        <History className="h-3.5 w-3.5 text-primary" /> Prior assignment history
                    </div>
                    {item.assignmentHistory.slice(0, 2).map((h) => (
                        <div key={h.id}>
                            {h.action}: {h.previous_professional_name || "Professional"}{" "}
                            {h.reason ? `(${h.reason})` : ""} ·{" "}
                            {new Date(h.created_at).toLocaleString("en-IN")}
                        </div>
                    ))}
                </div>
            )}

            <button
                type="button"
                onClick={() => onAssignClick(item, "assign")}
                data-testid={`ngo-assign-btn-${item.id}`}
                className="w-full inline-flex items-center justify-center gap-2 rounded-full bg-primary hover:bg-primary-hover text-primary-foreground py-2.5 text-sm font-medium transition-colors"
            >
                <UserPlus className="h-4 w-4" /> Assign Authorized L3 Professional
            </button>
        </div>
    );
}

function AssignedCard({ item, onReassignClick, onUpdateCase, onFollowupCase, onIntervention, onComplete }) {
    const currentIndex = NGO_STAGES.findIndex((s) => s.key === item.stage);
    const [showHistory, setShowHistory] = useState(false);

    return (
        <div
            data-testid={`ngo-assigned-${item.id}`}
            className="rounded-2xl border border-border bg-card p-5 space-y-4"
        >
            <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                    <div className="text-[11px] uppercase tracking-wider text-muted font-semibold">
                        Case {item.id} · Authorized NGO access
                    </div>
                    <h3 className="font-display text-lg font-semibold text-foreground mt-1">
                        {item.concern}
                    </h3>
                    <div className="text-sm text-secondary mt-1 flex flex-wrap items-center gap-x-2 gap-y-1">
                        <span>
                            {item.area} · Responder{" "}
                            <span className="text-foreground font-medium">{item.responder}</span>
                        </span>
                        {item.professional ? (
                            <span className="inline-flex items-center gap-1 rounded-full border border-verified/30 bg-verified/10 px-2.5 py-0.5 text-xs font-medium text-verified">
                                <UserCheck className="h-3 w-3" /> Assigned: {item.professional}
                            </span>
                        ) : (
                            <ToneBadge tone="pending">No L3 professional assigned yet</ToneBadge>
                        )}
                    </div>
                </div>
                <div className="flex items-center gap-2">
                    <ToneBadge tone={PRIORITY_TONE[item.priority]}>{item.priority}</ToneBadge>
                    {item.assignmentId ? (
                        <button
                            type="button"
                            onClick={() => onReassignClick(item, "reassign")}
                            data-testid={`ngo-reassign-btn-${item.id}`}
                            className="inline-flex items-center gap-1 rounded-full border border-border bg-background hover:bg-accent px-3 py-1 text-xs font-medium text-foreground"
                        >
                            <RefreshCw className="h-3 w-3" /> Reassign L3
                        </button>
                    ) : (
                        <button
                            type="button"
                            onClick={() => onReassignClick(item, "assign")}
                            className="inline-flex items-center gap-1 rounded-full bg-primary text-primary-foreground px-3 py-1 text-xs font-medium"
                        >
                            <UserPlus className="h-3 w-3" /> Assign L3
                        </button>
                    )}
                </div>
            </div>

            {/* Stage flow */}
            <ol className="flex flex-wrap items-center gap-2">
                {NGO_STAGES.map((step, i) => {
                    const state =
                        i < currentIndex
                            ? "complete"
                            : i === currentIndex
                              ? "current"
                              : "pending";
                    return (
                        <li key={step.key} className="flex items-center gap-2">
                            <StageIcon state={state} />
                            <span
                                className={cn(
                                    "text-xs",
                                    state === "current"
                                        ? "text-primary font-medium"
                                        : state === "complete"
                                          ? "text-foreground"
                                          : "text-muted",
                                )}
                            >
                                {step.label}
                            </span>
                            {i < NGO_STAGES.length - 1 && (
                                <ArrowRight className="h-3 w-3 text-muted" />
                            )}
                        </li>
                    );
                })}
            </ol>

            <div className="rounded-xl border border-border bg-background p-4 text-sm text-secondary">
                {item.note}
            </div>

            {Array.isArray(item.assignmentHistory) && item.assignmentHistory.length > 0 && (
                <div>
                    <button
                        type="button"
                        onClick={() => setShowHistory((s) => !s)}
                        className="inline-flex items-center gap-1.5 text-xs font-medium text-primary hover:underline"
                    >
                        <History className="h-3.5 w-3.5" />
                        {showHistory
                            ? "Hide L3 assignment history"
                            : `View L3 assignment history (${item.assignmentHistory.length})`}
                    </button>
                    {showHistory && (
                        <ul className="mt-2 rounded-xl border border-border bg-background divide-y divide-border text-xs">
                            {item.assignmentHistory.map((h) => (
                                <li key={h.id} className="p-3 flex flex-wrap justify-between gap-2">
                                    <span>
                                        <strong className="text-foreground">{h.action}</strong>{" "}
                                        {h.previous_professional_name ? `from ${h.previous_professional_name} ` : ""}
                                        {h.new_professional_name ? `to ${h.new_professional_name}` : ""}
                                        {h.reason ? ` — ${h.reason}` : ""}
                                    </span>
                                    <span className="text-muted">
                                        By {h.changed_by_name} · {new Date(h.created_at).toLocaleString("en-IN")}
                                    </span>
                                </li>
                            ))}
                        </ul>
                    )}
                </div>
            )}

            {/* Actions */}
            <div className="grid grid-cols-2 md:grid-cols-4 gap-2">
                <ActionBtn
                    icon={Radar}
                    onClick={() => onUpdateCase(item)}
                    testId={`ngo-update-${item.id}`}
                >
                    Update case
                </ActionBtn>
                <ActionBtn
                    icon={Users}
                    onClick={() => onFollowupCase(item)}
                    testId={`ngo-safe-${item.id}`}
                >
                    Add safe update
                </ActionBtn>
                <ActionBtn
                    icon={Building2}
                    onClick={() => toast.info("Coordinator notifications are synced on this case.")}
                    testId={`ngo-coord-${item.id}`}
                >
                    Coordinate
                </ActionBtn>
                <ActionBtn
                    icon={ShieldAlert}
                    onClick={() => onIntervention(item)}
                    testId={`ngo-request-prof-${item.id}`}
                >
                    Start intervention
                </ActionBtn>
            </div>

            <div className="border-t border-border pt-4 flex items-center justify-between gap-3">
                <div className="flex items-center gap-2 text-xs text-muted">
                    <ClipboardCheck className="h-3.5 w-3.5" />
                    Case closure is reviewed after intervention &amp; follow-up.
                </div>
                <button
                    type="button"
                    data-testid={`ngo-complete-${item.id}`}
                    onClick={() => onComplete(item)}
                    className="inline-flex items-center gap-1.5 rounded-full bg-verified/10 text-verified hover:bg-verified/15 px-3 py-1.5 text-xs font-medium"
                >
                    <CheckCircle2 className="h-4 w-4" /> Mark intervention complete
                </button>
            </div>
        </div>
    );
}

function ActionBtn({ children, onClick, testId, icon: Icon }) {
    return (
        <button
            type="button"
            data-testid={testId}
            onClick={onClick}
            className="rounded-lg border border-border bg-background hover:bg-accent text-foreground px-3 py-2 text-xs font-medium inline-flex items-center gap-1.5 justify-center transition-colors"
        >
            {Icon && <Icon className="h-3.5 w-3.5" />}
            {children}
        </button>
    );
}

function AssignProfessionalModal({ caseItem, mode, members, onAssign, onClose }) {
    const [selected, setSelected] = useState(null);
    const [notes, setNotes] = useState("");
    const [reason, setReason] = useState("");
    const [submitting, setSubmitting] = useState(false);

    const eligible = members.filter((m) =>
        mode === "reassign" ? m.user_id !== caseItem.professionalUserId : true,
    );

    const handleSubmit = async () => {
        if (!selected) return;
        if (mode === "reassign") {
            const check = validateReassignmentForm({
                currentUserId: caseItem.professionalUserId,
                nextUserId: selected.user_id,
                reason,
            });
            if (!check.valid) {
                toast.error(check.error);
                return;
            }
        }
        setSubmitting(true);
        try {
            await onAssign(caseItem, selected, { notes: notes.trim(), reason: reason.trim(), mode });
        } finally {
            setSubmitting(false);
        }
    };

    return (
        <ModalPortal>
            <div className="fixed inset-0 z-[1000] bg-background/80 backdrop-blur-sm flex items-center justify-center p-4">
                <div
                    data-testid="ngo-assign-professional-modal"
                    className="bg-card border border-border rounded-2xl w-full max-w-md p-6 shadow-xl space-y-4 animate-in fade-in zoom-in-95 duration-200"
                >
                    <div className="flex items-start justify-between gap-3">
                        <div className="flex items-center gap-3">
                            <span className="grid place-items-center h-10 w-10 rounded-xl bg-soft-teal text-primary shrink-0">
                                <User className="h-5 w-5" />
                            </span>
                            <div>
                                <h3 className="font-display text-lg font-semibold text-foreground">
                                    {mode === "reassign" ? "Reassign Level 3 Professional" : "Assign Authorized L3 Professional"}
                                </h3>
                                <p className="text-xs text-muted mt-0.5">
                                    {caseItem.id} · {caseItem.concern}
                                </p>
                            </div>
                        </div>
                        <button
                            type="button"
                            onClick={onClose}
                            className="grid place-items-center h-8 w-8 rounded-full hover:bg-accent text-muted shrink-0"
                        >
                            <X className="h-4 w-4" />
                        </button>
                    </div>

                    {eligible.length === 0 ? (
                        <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-4 text-xs text-amber-800 dark:text-amber-200 space-y-2">
                            <p>
                                No active, NGO-authorized Level 3 professionals are available in your NGO right now.
                            </p>
                            <Link
                                to="/ngo/professionals"
                                className="inline-block font-semibold underline text-primary"
                            >
                                Invite or authorize Level 3 professionals
                            </Link>
                        </div>
                    ) : (
                        <div className="space-y-3">
                            <p className="text-xs text-secondary">
                                Only active professionals authorized by your Partner NGO appear below:
                            </p>
                            <ul className="space-y-2 max-h-56 overflow-y-auto pr-1">
                                {eligible.map((m) => (
                                    <li key={m.user_id || m.name}>
                                        <button
                                            type="button"
                                            onClick={() => setSelected(m)}
                                            data-testid={`ngo-pick-prof-${m.user_id || m.name}`}
                                            className={`w-full flex items-center gap-3 rounded-xl border p-3 text-left transition-all ${
                                                (selected?.user_id || selected?.name) === (m.user_id || m.name)
                                                    ? "border-primary bg-soft-teal"
                                                    : "border-border bg-background hover:bg-accent/50"
                                            }`}
                                        >
                                            <span className="grid place-items-center h-9 w-9 rounded-full bg-primary/10 text-primary font-semibold text-xs shrink-0">
                                                {(m.name || "P").split(" ").map((s) => s[0]).join("").slice(0, 2)}
                                            </span>
                                            <div className="flex-1 min-w-0">
                                                <div className="text-sm font-medium text-foreground">{m.name}</div>
                                                <div className="text-xs text-muted">
                                                    {m.role}
                                                    {m.specialization ? ` · ${m.specialization}` : ""}
                                                </div>
                                            </div>
                                            {(selected?.user_id || selected?.name) === (m.user_id || m.name) && (
                                                <CheckCircle2 className="h-4 w-4 text-primary shrink-0" />
                                            )}
                                        </button>
                                    </li>
                                ))}
                            </ul>

                            {mode === "reassign" ? (
                                <label className="block text-xs">
                                    <span className="font-medium text-secondary">
                                        Reassignment Reason (Required for Audit) *
                                    </span>
                                    <input
                                        type="text"
                                        value={reason}
                                        onChange={(e) => setReason(e.target.value)}
                                        placeholder="e.g., Primary caseworker unavailable for urgent visit"
                                        data-testid="ngo-reassign-reason"
                                        className="mt-1 w-full rounded-xl border border-border bg-background px-3 py-2 text-sm"
                                    />
                                </label>
                            ) : (
                                <label className="block text-xs">
                                    <span className="font-medium text-secondary">Assignment Notes (Optional)</span>
                                    <input
                                        type="text"
                                        value={notes}
                                        onChange={(e) => setNotes(e.target.value)}
                                        placeholder="Guidance for the assigned professional"
                                        data-testid="ngo-assign-notes"
                                        className="mt-1 w-full rounded-xl border border-border bg-background px-3 py-2 text-sm"
                                    />
                                </label>
                            )}
                        </div>
                    )}

                    <div className="flex gap-2 pt-1">
                        <button
                            type="button"
                            onClick={onClose}
                            className="flex-1 rounded-full border border-border bg-card hover:bg-accent text-foreground py-2.5 text-sm font-medium transition-colors"
                        >
                            Cancel
                        </button>
                        <button
                            type="button"
                            disabled={!selected || submitting}
                            onClick={handleSubmit}
                            data-testid="ngo-confirm-assign-submit"
                            className="flex-1 rounded-full bg-primary hover:bg-primary-hover disabled:opacity-40 disabled:cursor-not-allowed text-primary-foreground py-2.5 text-sm font-medium transition-colors"
                        >
                            {submitting
                                ? "Saving…"
                                : mode === "reassign"
                                  ? "Confirm Reassignment"
                                  : "Confirm Assignment"}
                        </button>
                    </div>
                </div>
            </div>
        </ModalPortal>
    );
}

export default function NGOAssigned() {
    const online = Boolean(getAccessToken());
    const [items, setItems] = useState(online ? [] : NGO_ASSIGNED);
    const [activeTab, setActiveTab] = useState("active");
    const [modalState, setModalState] = useState(null); // { caseItem, mode: "assign" | "reassign" }
    const [orgId, setOrgId] = useState(null);
    const [members, setMembers] = useState(() =>
        online
            ? []
            : NGO_ORG.members.filter((m) => m.verification !== "Pending" && m.active !== false),
    );

    const loadAssignedData = useCallback(async () => {
        if (!online) return;
        try {
            const [queue, orgs] = await Promise.all([
                api("/responders/queue").catch(() => []),
                getOrganizationsMine().catch(() => []),
            ]);

            const myOrgId =
                Array.isArray(orgs) && orgs.length > 0 ? orgs[0].organization_id || orgs[0].id : null;

            const activeAssignmentByCase = new Map();
            const historyByCase = new Map();

            if (myOrgId) {
                setOrgId(myOrgId);
                const [profs, assignmentData] = await Promise.all([
                    getOrgProfessionals(myOrgId, { includeAll: true }).catch(() => []),
                    getOrgCaseAssignments(myOrgId).catch(() => ({ assignments: [], history: [] })),
                ]);

                if (Array.isArray(profs)) {
                    setMembers(
                        filterAssignableProfessionals(profs)
                            .map(normalizeProfessionalRecord)
                            .filter(Boolean),
                    );
                }

                for (const a of assignmentData?.assignments || []) {
                    if (a.status === "ACTIVE" && !activeAssignmentByCase.has(a.case_id)) {
                        activeAssignmentByCase.set(a.case_id, a);
                    }
                }
                for (const h of assignmentData?.history || []) {
                    const list = historyByCase.get(h.case_id) || [];
                    list.push(h);
                    historyByCase.set(h.case_id, list);
                }
            }

            const acceptedRows = (Array.isArray(queue) ? queue : []).filter(
                (row) => row.status === "ACCEPTED" && row.assistance_type === "NGO",
            );
            const mapped = acceptedRows
                .map((row) => {
                    const c = Array.isArray(row.cases) ? row.cases[0] : row.cases;
                    if (!c) return null;
                    const urgent = c.emergency_level === "IMMEDIATE";
                    const st = (c.status || "ORG_PENDING").toUpperCase();
                    const activeAssign = activeAssignmentByCase.get(row.case_id) || null;
                    const stage =
                        st === "FOLLOW_UP"
                            ? "follow_up"
                            : st === "INTERVENTION"
                              ? "intervention"
                              : activeAssign
                                ? "assigned"
                                : "accepted";

                    return {
                        id: c.case_code || row.case_id,
                        backendCaseId: row.case_id,
                        concern: (c.child_description || "Verified NGO case").split(/[.!?]/)[0],
                        area: c.location_label || "Area shared",
                        responder: "PCRN Verified",
                        assignmentId: activeAssign?.id || null,
                        professionalUserId: activeAssign?.professional_user_id || null,
                        professional: activeAssign
                            ? `${activeAssign.professional_name} (${activeAssign.professional_title})`
                            : null,
                        assignmentHistory: historyByCase.get(row.case_id) || [],
                        priority: urgent
                            ? "urgent"
                            : c.emergency_level === "URGENT"
                              ? "high"
                              : "medium",
                        stage,
                        note:
                            activeAssign?.notes ||
                            c.child_description ||
                            "Intervention details recorded on case file.",
                    };
                })
                .filter(Boolean);
            setItems(mapped);
        } catch (err) {
            toast.error(err?.message || "Unable to load NGO assigned cases.");
        }
    }, [online]);

    useEffect(() => {
        loadAssignedData();
    }, [loadAssignedData]);

    useRealtimeDomain(["ngo_referrals", "l3_assignments", "cases", "notifications"], loadAssignedData, {
        enabled: online,
    });

    const pending = items.filter((i) => !i.professional);
    const active = items.filter((i) => !!i.professional || online);

    const handleAssignOrReassign = async (caseItem, professional, { notes, reason, mode }) => {
        if (online && caseItem.backendCaseId && orgId && professional?.user_id) {
            try {
                if (mode === "reassign" && caseItem.assignmentId) {
                    await reassignProfessional(caseItem.backendCaseId, caseItem.assignmentId, {
                        professional_user_id: professional.user_id,
                        reason,
                    });
                    toast.success(`Case ${caseItem.id} reassigned to ${professional.name}.`);
                } else {
                    await assignProfessional(
                        caseItem.backendCaseId,
                        orgId,
                        professional.user_id,
                        notes || undefined,
                    );
                    toast.success(`${professional.name} assigned to case ${caseItem.id}.`);
                }
                setModalState(null);
                await loadAssignedData();
                return;
            } catch (error) {
                toast.error(error?.message || "Unable to save professional assignment.");
                return;
            }
        }
        setItems((prev) =>
            prev.map((c) =>
                c.id === caseItem.id
                    ? { ...c, professional: `${professional.name} (${professional.role})` }
                    : c,
            ),
        );
        setModalState(null);
        toast.success(`${professional.name} assigned to case ${caseItem.id}.`);
    };

    const handleUpdateCase = async (item) => {
        if (online && item.backendCaseId) {
            try {
                await recordIntervention(
                    item.backendCaseId,
                    "NGO case update logged by assigned team.",
                    "In Progress",
                );
            } catch (error) {
                toast.error(error?.message || "Unable to record case update");
                return;
            }
        }
        setItems((prev) =>
            prev.map((c) => (c.id === item.id ? { ...c, stage: "intervention" } : c)),
        );
        toast.success("Case update posted.");
    };

    const handleFollowupCase = async (item) => {
        if (online && item.backendCaseId) {
            try {
                await recordFollowup(
                    item.backendCaseId,
                    "Safe progress follow-up logged by NGO team.",
                );
            } catch (error) {
                toast.error(error?.message || "Record an initial intervention update first.");
                return;
            }
        }
        setItems((prev) =>
            prev.map((c) => (c.id === item.id ? { ...c, stage: "follow_up" } : c)),
        );
        toast.success("Safe follow-up logged.");
    };

    const complete = async (item) => {
        if (online && item.backendCaseId) {
            try {
                await requestClosure(
                    item.backendCaseId,
                    "NGO intervention completed; requesting human closure review.",
                );
                toast.success(`Closure review requested for case ${item.id}.`);
            } catch (error) {
                toast.error(error?.message || "Unable to request case closure");
                return;
            }
        } else {
            toast.success(`Case ${item.id} marked as intervention-complete.`);
        }
        setItems((prev) => prev.filter((c) => c.id !== item.id));
    };

    return (
        <div className="max-w-5xl mx-auto px-4 sm:px-6 lg:px-10 py-6 lg:py-10 space-y-8">
            <PageHeader
                eyebrow="NGO"
                title="Assigned Cases"
                description="Cases accepted by your Partner NGO. Assign or reassign an authorized Level 3 professional directly from your NGO team."
            />

            <Tabs value={activeTab} onValueChange={setActiveTab}>
                <TabsList data-testid="ngo-assigned-tabs">
                    <TabsTrigger value="active" data-testid="tab-active-cases">
                        Active Cases ({active.length})
                    </TabsTrigger>
                    <TabsTrigger
                        value="pending"
                        data-testid="tab-pending-assignment"
                        className="relative flex items-center gap-1.5"
                    >
                        Pending L3 Assignment ({pending.length})
                        {pending.length > 0 && (
                            <span className="h-2 w-2 rounded-full bg-pending animate-pulse" />
                        )}
                    </TabsTrigger>
                </TabsList>

                <TabsContent value="active" className="space-y-6 mt-6">
                    <SectionHeader eyebrow="In progress" title="Active Cases" />
                    {active.length ? (
                        <div className="grid grid-cols-1 gap-4">
                            {active.map((item) => (
                                <AssignedCard
                                    key={item.id}
                                    item={item}
                                    onReassignClick={(caseItem, mode) => setModalState({ caseItem, mode })}
                                    onUpdateCase={handleUpdateCase}
                                    onFollowupCase={handleFollowupCase}
                                    onIntervention={handleUpdateCase}
                                    onComplete={complete}
                                />
                            ))}
                        </div>
                    ) : (
                        <EmptyState
                            icon={Handshake}
                            title="No active cases"
                            description="Cases your NGO has accepted will appear here."
                        />
                    )}
                </TabsContent>

                <TabsContent value="pending" className="space-y-6 mt-6">
                    <SectionHeader
                        eyebrow={`${pending.length} case${pending.length === 1 ? "" : "s"} awaiting L3 assignment`}
                        title="Pending Assignment"
                    />
                    {pending.length ? (
                        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                            {pending.map((item) => (
                                <PendingAssignmentCard
                                    key={item.id}
                                    item={item}
                                    onAssignClick={(caseItem, mode) => setModalState({ caseItem, mode })}
                                />
                            ))}
                        </div>
                    ) : (
                        <EmptyState
                            icon={UserPlus}
                            title="No pending assignments"
                            description="All accepted cases currently have an authorized Level 3 professional assigned."
                        />
                    )}
                </TabsContent>
            </Tabs>

            <section>
                <SectionHeader
                    className="!mb-2"
                    eyebrow="Case flow"
                    title="How intervention progresses"
                />
                <div className="rounded-2xl border border-border bg-card p-5 flex flex-wrap items-center gap-3 text-sm">
                    {NGO_STAGES.map((s, i) => (
                        <React.Fragment key={s.key}>
                            <span className="text-foreground font-medium">{s.label}</span>
                            {i < NGO_STAGES.length - 1 && (
                                <ArrowRight className="h-4 w-4 text-muted" />
                            )}
                        </React.Fragment>
                    ))}
                </div>
            </section>

            <PrivacyNote>
                Even after acceptance, only intervention-relevant information is visible. Child and
                reporter identities remain protected.
            </PrivacyNote>

            {modalState && (
                <AssignProfessionalModal
                    caseItem={modalState.caseItem}
                    mode={modalState.mode}
                    members={members}
                    onAssign={handleAssignOrReassign}
                    onClose={() => setModalState(null)}
                />
            )}
        </div>
    );
}
