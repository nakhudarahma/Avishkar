import ModalPortal from "@/components/ModalPortal";
import React, { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import {
    Briefcase,
    ArrowRight,
    CheckCircle2,
    Circle,
    Loader2,
    Lock,
    ShieldAlert,
    PhoneCall,
    Building2,
    Eye,
    EyeOff,
    ClipboardCheck,
    AlertTriangle,
    Copy,
    BadgeCheck,
    User,
    X,
} from "lucide-react";
import { PageHeader, SectionHeader } from "@/components/SectionHeader";
import { ToneBadge } from "@/components/StatusBadge";
import PrivacyNote from "@/components/PrivacyNote";
import EmptyState from "@/components/EmptyState";
import Modal from "@/components/Modal";
import { L3_USER } from "@/lib/l3NgoData";
import { getL3ActiveCases, patchL3Case, resolveCaseByL3, L3_CASES_UPDATED_EVENT } from "@/lib/demoStore";
import { cn } from "@/lib/utils";

const PRIORITY_TONE = {
    urgent: "emergency",
    high: "pending",
    medium: "info",
    low: "muted",
};

const FLOW = [
    { key: "l1", label: "Level 1" },
    { key: "l2", label: "Level 2" },
    { key: "l3", label: "Level 3" },
    { key: "resolved", label: "Resolved" },
];

const RESOLVE_VERDICTS = [
    "Child safe and supported",
    "Referred to CWC",
    "Medical care provided",
    "Other (note required)",
];

function formatNow() {
    return new Date().toLocaleString([], {
        day: "numeric",
        month: "short",
        year: "numeric",
        hour: "numeric",
        minute: "2-digit",
    });
}

function initialsOf(name = "") {
    return name
        .split(/\s+/)
        .filter(Boolean)
        .map((p) => p[0])
        .join("")
        .slice(0, 2)
        .toUpperCase() || "?";
}

function telHref(phone = "") {
    return `tel:${String(phone).replace(/[^\d+]/g, "")}`;
}

async function copyToClipboard(text, label = "Copied.") {
    try {
        await navigator.clipboard.writeText(text);
        toast.success(label);
    } catch {
        toast.error("Could not copy.");
    }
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

function Row1ActionBtn({ children, onClick, testId, icon: Icon, completed, locked }) {
    const isDisabled = locked || completed;
    return (
        <button
            type="button"
            data-testid={testId}
            onClick={onClick}
            disabled={isDisabled}
            className={cn(
                "rounded-lg border px-3 py-2 text-xs font-medium inline-flex items-center gap-1.5 justify-center transition-colors",
                completed && "action-completed cursor-default",
                !completed &&
                    locked &&
                    "border-border bg-accent/40 text-muted cursor-not-allowed opacity-50 pointer-events-none",
                !completed &&
                    !locked &&
                    "border-border bg-background hover:bg-accent text-foreground"
            )}
        >
            {completed ? <CheckCircle2 className="h-3.5 w-3.5" /> : Icon && <Icon className="h-3.5 w-3.5" />}
            {children}
        </button>
    );
}

function Row2ActionBtn({ children, onClick, testId, icon: Icon }) {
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

function SensitiveRow({ label, children }) {
    return (
        <div className="flex gap-3">
            <span className="text-[11px] uppercase tracking-wider text-muted font-semibold w-24 shrink-0 pt-0.5">
                {label}
            </span>
            <span className="text-foreground">{children}</span>
        </div>
    );
}

function ModalShell({ open, onClose, title, children, testId }) {
    return (
        <Modal open={open}>
            <ModalPortal><div
                className="fixed inset-0 z-[1000] bg-background/80 backdrop-blur-sm flex items-center justify-center p-4"
                onClick={(e) => {
                    if (e.target === e.currentTarget) onClose();
                }}
            >
                <div data-testid={testId} className="bg-card border border-border rounded-2xl w-full max-w-lg p-6 shadow-xl space-y-4">
                    <div className="flex items-start justify-between gap-3">
                        <h3 className="font-display text-lg font-semibold text-foreground">{title}</h3>
                        <button
                            type="button"
                            onClick={onClose}
                            className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-border bg-background hover:bg-accent text-muted"
                            aria-label="Close"
                        >
                            <X className="h-4 w-4" />
                        </button>
                    </div>
                    {children}
                </div>
            </div></ModalPortal>
        </Modal>
    );
}

function ResponderProfileCard({ responder }) {
    if (!responder) return null;
    const phone = responder.phone || "+91 90000 00000"; // TODO: BACKEND: fetch real responder contact via authorized channel.
    return (
        <div className="rounded-xl border border-border bg-background p-4 space-y-3">
            <div className="flex items-start gap-3">
                <span className="grid place-items-center h-10 w-10 rounded-full bg-soft-teal text-primary font-semibold text-sm shrink-0">
                    {initialsOf(responder.name)}
                </span>
                <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                        <div className="font-medium text-foreground">{responder.name || "Responder"}</div>
                        <span className="text-xs text-muted">{responder.level || "Responder"}</span>
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full border border-verified/30 bg-verified/10 text-verified text-[10px] font-medium">
                            <BadgeCheck className="h-3 w-3" /> Verified
                        </span>
                    </div>
                    <div className="text-sm text-secondary mt-1">{phone} <span className="text-[11px] text-muted">(demo)</span></div>
                </div>
            </div>
            <div className="flex flex-col sm:flex-row gap-2">
                <a
                    href={telHref(phone)}
                    className="flex-1 inline-flex items-center justify-center gap-2 rounded-full bg-primary hover:bg-primary-hover text-primary-foreground px-4 py-2 text-sm font-medium transition-colors"
                >
                    <PhoneCall className="h-4 w-4" /> Call now
                </a>
                <button
                    type="button"
                    onClick={() => copyToClipboard(phone, "Number copied.")}
                    className="flex-1 inline-flex items-center justify-center gap-2 rounded-full border border-border bg-card hover:bg-accent text-foreground px-4 py-2 text-sm font-medium transition-colors"
                >
                    <Copy className="h-4 w-4" /> Copy number
                </button>
            </div>
        </div>
    );
}

function SituationChangedModal({ open, value, onChange, onCancel, onSend }) {
    return (
        <Modal open={open}>
            <ModalPortal><div
                className="fixed inset-0 z-[1000] bg-background/80 backdrop-blur-sm flex items-center justify-center p-4"
                onClick={(e) => {
                    if (e.target === e.currentTarget) onCancel();
                }}
            >
                <div className="bg-card border border-border rounded-2xl w-full max-w-md p-6 shadow-xl space-y-4">
                    <h3 className="font-display text-lg font-semibold text-foreground">Situation changed</h3>
                    <p className="text-sm text-secondary">Share what has changed. This updates the timeline and does not change case status.</p>
                    <label className="block">
                        <span className="text-xs font-medium text-secondary">What has changed? <span className="text-destructive">*</span></span>
                        <textarea
                            value={value}
                            onChange={(e) => onChange(e.target.value)}
                            rows={4}
                            className="mt-1.5 w-full rounded-xl border border-border bg-background px-3 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-primary/40 resize-none"
                            placeholder="Describe what has changed"
                        />
                    </label>
                    <div className="flex flex-col sm:flex-row gap-2 pt-1">
                        <button
                            type="button"
                            onClick={onCancel}
                            className="flex-1 inline-flex items-center justify-center rounded-full border border-border bg-card hover:bg-accent text-foreground px-4 py-2.5 text-sm font-medium"
                        >
                            Cancel
                        </button>
                        <button
                            type="button"
                            onClick={onSend}
                            disabled={!value.trim()}
                            className={cn(
                                "flex-1 inline-flex items-center justify-center gap-2 rounded-full px-4 py-2.5 text-sm font-medium transition-colors",
                                value.trim()
                                    ? "bg-primary hover:bg-primary-hover text-primary-foreground"
                                    : "bg-muted text-muted-foreground cursor-not-allowed"
                            )}
                        >
                            Send update
                        </button>
                    </div>
                </div>
            </div></ModalPortal>
        </Modal>
    );
}

function ResolveCaseModal({ open, verdict, note, onVerdict, onNote, onCancel, onConfirm }) {
    const canConfirm = !!verdict && !!note.trim();
    return (
        <Modal open={open}>
            <ModalPortal><div
                className="fixed inset-0 z-[1000] bg-background/80 backdrop-blur-sm flex items-center justify-center p-4"
                onClick={(e) => {
                    if (e.target === e.currentTarget) onCancel();
                }}
            >
                <div className="bg-card border border-border rounded-2xl w-full max-w-md p-6 shadow-xl space-y-4">
                <h3 className="font-display text-lg font-semibold text-foreground">Resolve case</h3>
                <p className="text-sm text-secondary">Confirm the outcome to resolve this case. Only Level 3 professionals / NGOs can resolve cases.</p>
                <label className="block">
                    <span className="text-xs font-medium text-secondary">Verdict <span className="text-destructive">*</span></span>
                    <select
                        value={verdict}
                        onChange={(e) => onVerdict(e.target.value)}
                        className="mt-1.5 w-full rounded-xl border border-border bg-background px-3 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-primary/40"
                    >
                        <option value="">Select verdict</option>
                        {RESOLVE_VERDICTS.map((v) => (
                            <option key={v} value={v}>{v}</option>
                        ))}
                    </select>
                </label>
                <label className="block">
                    <span className="text-xs font-medium text-secondary">
                        Outcome note <span className="text-destructive">*</span>
                        {verdict === "Other (note required)" ? " (required for Other)" : ""}
                    </span>
                    <textarea
                        value={note}
                        onChange={(e) => onNote(e.target.value)}
                        rows={4}
                        className="mt-1.5 w-full rounded-xl border border-border bg-background px-3 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-primary/40 resize-none"
                        placeholder="Add outcome note (required)"
                    />
                </label>
                <div className="flex flex-col sm:flex-row gap-2 pt-1">
                    <button
                        type="button"
                        onClick={onCancel}
                        className="flex-1 inline-flex items-center justify-center rounded-full border border-border bg-card hover:bg-accent text-foreground px-4 py-2.5 text-sm font-medium"
                    >
                        Cancel
                    </button>
                    <button
                        type="button"
                        onClick={onConfirm}
                        disabled={!canConfirm}
                        className={cn(
                            "flex-1 inline-flex items-center justify-center gap-2 rounded-full px-4 py-2.5 text-sm font-medium transition-colors",
                            canConfirm
                                ? "bg-primary hover:bg-primary-hover text-primary-foreground"
                                : "bg-muted text-muted-foreground cursor-not-allowed"
                        )}
                    >
                        Confirm &amp; resolve
                    </button>
                </div>
            </div>
        </div></ModalPortal>
        </Modal>
    );
}

function CaseRow({ item }) {
    const [revealed, setRevealed] = useState(false);
    const [situationOpen, setSituationOpen] = useState(false);
    const [situationText, setSituationText] = useState("");
    const [resolveOpen, setResolveOpen] = useState(false);
    const [resolveVerdict, setResolveVerdict] = useState("");
    const [resolveNote, setResolveNote] = useState("");
    const [contactResponderOpen, setContactResponderOpen] = useState(false);
    const [contactOrgOpen, setContactOrgOpen] = useState(false);

    const reviewed = !!item.l3Reviewed;
    const interventionStarted = !!item.l3InterventionStarted;
    const resolved = item.resolvedByL3 || item.status === "resolved" || item.current === "resolved";

    // TODO: BACKEND: persist per-case Level 3 step/status in a single case status record.
    const currentIndex = useMemo(() => {
        if (resolved) return FLOW.length; // all complete including Resolved
        const idx = FLOW.findIndex((f) => f.key === item.current);
        return idx >= 0 ? idx : 2; // default to L3
    }, [item.current, resolved]);

    const timelineEntries = useMemo(() => {
        // TODO: BACKEND: fetch combined case timeline (L1/L2/L3 updates) ordered chronologically.
        const list = Array.isArray(item.timeline) ? [...item.timeline] : [];
        return list; // newest at bottom (append order)
    }, [item.timeline]);

    const stepMeta = (key) => {
        // TODO: BACKEND: derive per-step actor/time from authoritative event history.
        const info = (item.stepInfo && item.stepInfo[key]) || null;
        if (key === "l3") {
            if (resolved) {
                // if resolved, L3 step still shows professional name
                return info?.by || (L3_USER?.name ? `${L3_USER.name} (L3)` : "Level 3 professional");
            }
            return info?.by || (L3_USER?.name ? `${L3_USER.name} (L3)` : "Level 3 professional");
        }
        if (key === "resolved") {
            const at = item.outcomeAt || info?.at || null;
            return at ? at : null;
        }
        if (info?.by && info?.at) return `${info.by} · ${info.at}`;
        if (info?.by) return info.by;
        if (info?.at) return info.at;
        return null;
    };

    const appendTimeline = (text) => {
        const at = formatNow();
        const actor = L3_USER?.name ? `${L3_USER.name} (Level 3)` : "Level 3 professional";
        const timeline = [...(item.timeline || []), { text, at, actor, source: "l3" }];
        // TODO: BACKEND: POST /cases/:id/timeline (situation update). Must not change case status/locks.
        patchL3Case(item.id, { timeline });
    };

    const onReview = () => {
        if (reviewed) return;
        const at = formatNow();
        const actor = L3_USER?.name ? `${L3_USER.name} (Level 3)` : "Level 3 professional";
        const timeline = [...(item.timeline || []), { text: "Case reviewed.", at, actor, source: "l3" }];
        // TODO: BACKEND: persist L3 review step in shared case status.
        patchL3Case(item.id, { l3Reviewed: true, reviewedAt: at, timeline });
        toast.success("Case reviewed.");
    };

    const onIntervention = () => {
        if (!reviewed || interventionStarted) return;
        const at = formatNow();
        const actor = L3_USER?.name ? `${L3_USER.name} (Level 3)` : "Level 3 professional";
        const timeline = [...(item.timeline || []), { text: "Intervention started.", at, actor, source: "l3" }];
        // TODO: BACKEND: persist intervention-started step in shared case status.
        patchL3Case(item.id, { l3InterventionStarted: true, interventionStartedAt: at, status: "intervention", timeline });
        toast.success("Intervention marked as started.");
    };

    const openSituation = () => {
        setSituationText("");
        setSituationOpen(true);
    };
    const closeSituation = () => {
        setSituationOpen(false);
        setSituationText("");
    };
    const sendSituation = () => {
        const text = situationText.trim();
        if (!text) return;
        appendTimeline(`Situation changed: ${text}`);
        setSituationOpen(false);
        setSituationText("");
        toast.success("Update sent.");
    };

    const openResolve = () => {
        setResolveVerdict("");
        setResolveNote("");
        setResolveOpen(true);
    };
    const closeResolve = () => {
        setResolveOpen(false);
        setResolveVerdict("");
        setResolveNote("");
    };
    const confirmResolve = () => {
        const verdict = resolveVerdict;
        const outcomeNote = resolveNote.trim();
        if (!verdict || !outcomeNote) return;
        const by = L3_USER?.name ? `${L3_USER.name} (Level 3)` : "Level 3 professional";
        const at = formatNow();
        // TODO: BACKEND: only the Level 3 professional / NGO can resolve a case.
        resolveCaseByL3(item.id, { verdict, outcomeNote, by, at });
        setResolveOpen(false);
        setResolveVerdict("");
        setResolveNote("");
        toast.success("Case resolved.");
    };

    const l1Responder = item.l1Responder || null;
    const l2Responder = item.l2Responder || null;
    const orgContact = item.organizationContact || { name: item.organization || "Assigned organization", phone: "+91 90000 00999" }; // TODO: BACKEND

    return (
        <div
            data-testid={`l3-case-${item.id}`}
            className="rounded-2xl border border-border bg-card p-5 space-y-4"
        >
            <div className="flex items-start justify-between gap-3">
                <div>
                    <div className="text-[11px] uppercase tracking-wider text-muted font-semibold flex items-center gap-1.5">
                        <Lock className="h-3 w-3" /> Case {item.id} · Authorized
                        Professional Access
                    </div>
                    <div className="mt-1 flex flex-wrap items-center gap-2">
                        <h3 className="font-display text-lg font-semibold text-foreground">
                            {item.concern}
                        </h3>
                        <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full border border-[hsl(var(--action-completed-border))] bg-[hsl(var(--action-completed-bg))] text-[hsl(var(--action-completed-text))] text-[11px] font-medium">
                            Assigned to you
                        </span>
                    </div>
                    <div className="text-sm text-secondary mt-1">
                        {item.area} · Escalated from{" "}
                        <span className="text-foreground font-medium">
                            {item.source}
                        </span>{" "}
                        · Assigned NGO:{" "}
                        <span className="text-foreground font-medium">
                            {item.organization}
                        </span>
                    </div>
                </div>
                <div className="flex flex-col items-end gap-2">
                    <ToneBadge tone={PRIORITY_TONE[item.priority]}>
                        {item.priority}
                    </ToneBadge>
                    <span className="text-[11px] text-muted">
                        Child present: {item.childPresent}
                    </span>
                </div>
            </div>

            {/* Flow */}
            <ol className="flex flex-wrap items-start gap-2">
                {FLOW.map((step, i) => {
                    const state =
                        i < currentIndex
                            ? "complete"
                            : i === currentIndex
                              ? "current"
                              : "pending";
                    const meta = stepMeta(step.key);
                    return (
                        <li key={step.key} className="flex items-center gap-2">
                            <div className="flex flex-col items-start">
                                <div className="flex items-center gap-2">
                                    <FlowIcon state={state} />
                                    <span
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
                                    </span>
                                </div>
                                {meta ? (
                                    <div className="ml-9 mt-0.5 text-[10px] text-muted leading-tight max-w-[11rem]">
                                        {meta}
                                    </div>
                                ) : null}
                            </div>
                            {i < FLOW.length - 1 && (
                                <ArrowRight className="h-3 w-3 text-muted self-center" />
                            )}
                        </li>
                    );
                })}
            </ol>

            {/* Combined timeline (replaces single note) */}
            <div className="rounded-xl border border-border bg-background p-4 space-y-2">
                <div className="text-[11px] uppercase tracking-wider text-muted font-semibold">Case timeline</div>
                {timelineEntries.length ? (
                    <ol className="space-y-2">
                        {timelineEntries.map((e, idx) => (
                            <li key={idx} className="text-xs text-secondary flex gap-2">
                                <span className="shrink-0 text-muted tabular-nums min-w-[4.5rem]">{e.at || "—"}</span>
                                <span>
                                    {e.actor ? <span className="font-medium text-foreground">{e.actor}</span> : <span className="font-medium text-foreground">Update</span>}
                                    <span className="text-muted"> · </span>
                                    {e.text}
                                </span>
                            </li>
                        ))}
                    </ol>
                ) : (
                    <p className="text-sm text-secondary">{item.note || "No timeline updates yet."}</p>
                )}
            </div>

            {/* Sensitive information */}
            <div className="rounded-xl border border-border bg-background overflow-hidden">
                <button
                    type="button"
                    data-testid={`l3-reveal-${item.id}`}
                    onClick={() => setRevealed((v) => !v)}
                    className="w-full flex items-center gap-3 px-4 py-3 hover:bg-accent/40 transition-colors text-left"
                >
                    <span className="grid place-items-center h-8 w-8 rounded-lg bg-soft-teal text-primary shrink-0">
                        {revealed ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                    </span>
                    <div className="flex-1 min-w-0">
                        <div className="text-sm font-medium text-foreground">
                            {revealed ? "Hide sensitive evidence" : "Reveal sensitive evidence"}
                        </div>
                        <div className="text-[11px] text-muted">
                            Access is logged. Share only through authorized channels.
                        </div>
                    </div>
                    <ToneBadge tone={revealed ? "info" : "muted"}>
                        {revealed ? "Revealed" : "Protected"}
                    </ToneBadge>
                </button>
                {revealed && (
                    <div className="border-t border-border px-4 py-3 space-y-2 text-sm">
                        <SensitiveRow label="Child profile">
                            {item.sensitive.childProfile}
                        </SensitiveRow>
                        <SensitiveRow label="Reporter">
                            {item.sensitive.reporterContext}
                        </SensitiveRow>
                        <SensitiveRow label="Evidence">
                            {item.sensitive.evidence}
                        </SensitiveRow>
                    </div>
                )}
            </div>

            {/* Actions */}
            <div className="space-y-2">
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                    <Row1ActionBtn
                        icon={ClipboardCheck}
                        onClick={onReview}
                        completed={reviewed}
                        locked={false}
                        testId={`l3-review-${item.id}`}
                    >
                        Review case
                    </Row1ActionBtn>
                    <Row1ActionBtn
                        icon={ShieldAlert}
                        onClick={onIntervention}
                        completed={interventionStarted}
                        locked={!reviewed}
                        testId={`l3-intervene-${item.id}`}
                    >
                        Mark intervention started
                    </Row1ActionBtn>
                    <Row1ActionBtn
                        icon={CheckCircle2}
                        onClick={openResolve}
                        completed={false}
                        locked={!interventionStarted}
                        testId={`l3-resolve-${item.id}`}
                    >
                        Resolve case
                    </Row1ActionBtn>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                    <Row2ActionBtn
                        icon={AlertTriangle}
                        onClick={openSituation}
                        testId={`l3-situation-${item.id}`}
                    >
                        Situation changed
                    </Row2ActionBtn>
                    <Row2ActionBtn
                        icon={PhoneCall}
                        onClick={() => setContactResponderOpen(true)}
                        testId={`l3-call-responder-${item.id}`}
                    >
                        Contact responder
                    </Row2ActionBtn>
                    <Row2ActionBtn
                        icon={Building2}
                        onClick={() => setContactOrgOpen(true)}
                        testId={`l3-call-org-${item.id}`}
                    >
                        Contact organization
                    </Row2ActionBtn>
                </div>
            </div>

            <SituationChangedModal
                open={situationOpen}
                value={situationText}
                onChange={setSituationText}
                onCancel={closeSituation}
                onSend={sendSituation}
            />
            <ResolveCaseModal
                open={resolveOpen}
                verdict={resolveVerdict}
                note={resolveNote}
                onVerdict={setResolveVerdict}
                onNote={setResolveNote}
                onCancel={closeResolve}
                onConfirm={confirmResolve}
            />

            <ModalShell
                open={contactResponderOpen}
                onClose={() => setContactResponderOpen(false)}
                title="Contact responder"
                testId={`l3-contact-responder-modal-${item.id}`}
            >
                <p className="text-sm text-secondary">Reach the responder(s) involved in this case. Contact details shown are for demo purposes.</p>
                <div className="grid grid-cols-1 gap-3">
                    {l1Responder ? <ResponderProfileCard responder={l1Responder} /> : null}
                    {l2Responder ? <ResponderProfileCard responder={l2Responder} /> : (
                        <div className="rounded-xl border border-border bg-background p-4 text-sm text-muted flex items-center gap-2">
                            <User className="h-4 w-4" /> Level 2 responder not involved.
                        </div>
                    )}
                </div>
            </ModalShell>

            <ModalShell
                open={contactOrgOpen}
                onClose={() => setContactOrgOpen(false)}
                title="Contact organization"
                testId={`l3-contact-org-modal-${item.id}`}
            >
                <p className="text-sm text-secondary">Contact the assigned NGO for this case. Contact details shown are for demo purposes.</p>
                <div className="rounded-xl border border-border bg-background p-4 space-y-3">
                    <div>
                        <div className="text-[11px] uppercase tracking-wider text-muted font-semibold">Assigned NGO</div>
                        <div className="text-base font-medium text-foreground mt-0.5">{orgContact.name || item.organization}</div>
                        <div className="text-sm text-secondary mt-1">{orgContact.phone || "+91 90000 00999"} <span className="text-[11px] text-muted">(demo)</span></div>
                    </div>
                    <div className="flex flex-col sm:flex-row gap-2">
                        <a
                            href={telHref(orgContact.phone || "+91 90000 00999")}
                            className="flex-1 inline-flex items-center justify-center gap-2 rounded-full bg-primary hover:bg-primary-hover text-primary-foreground px-4 py-2 text-sm font-medium transition-colors"
                        >
                            <PhoneCall className="h-4 w-4" /> Call now
                        </a>
                        <button
                            type="button"
                            onClick={() => copyToClipboard(orgContact.phone || "+91 90000 00999", "Number copied.")}
                            className="flex-1 inline-flex items-center justify-center gap-2 rounded-full border border-border bg-card hover:bg-accent text-foreground px-4 py-2 text-sm font-medium transition-colors"
                        >
                            <Copy className="h-4 w-4" /> Copy number
                        </button>
                    </div>
                </div>
            </ModalShell>
        </div>
    );
}

export default function L3Cases() {
    const [cases, setCases] = useState(() => getL3ActiveCases());

    useEffect(() => {
        const sync = () => setCases(getL3ActiveCases());
        sync();
        window.addEventListener(L3_CASES_UPDATED_EVENT, sync);
        return () => window.removeEventListener(L3_CASES_UPDATED_EVENT, sync);
    }, []);

    return (
        <div className="max-w-5xl mx-auto px-4 sm:px-6 lg:px-10 py-6 lg:py-10 space-y-8">
            <PageHeader
                eyebrow="Level 3"
                title="Assignments"
                description="Cases escalated from Level 1/2. Sensitive evidence is protected by default and reveals only on your explicit request."
            />

            {cases.length ? (
                <div className="grid grid-cols-1 gap-4">
                    {cases.map((c) => (
                        <CaseRow
                            key={c.id}
                            item={c}
                        />
                    ))}
                </div>
            ) : (
                <EmptyState
                    icon={Briefcase}
                    title="No active cases"
                    description="Cases requiring your intervention will appear here."
                />
            )}

            <SectionHeader
                className="!mb-2"
                eyebrow="Escalation flow"
                title="How cases reach you"
            />
            <div className="rounded-2xl border border-border bg-card p-5 flex flex-wrap items-center gap-3 text-sm">
                <span className="text-foreground font-medium">Level 1</span>
                <ArrowRight className="h-4 w-4 text-muted" />
                <span className="text-foreground font-medium">Level 2</span>
                <ArrowRight className="h-4 w-4 text-muted" />
                <span className="text-primary font-semibold">Level 3</span>
                <ArrowRight className="h-4 w-4 text-muted" />
                <span className="text-foreground font-medium">Resolved</span>
            </div>

            <PrivacyNote>
                <span className="text-foreground font-medium">
                    Sensitive evidence stays sealed by default.
                </span>{" "}
                Reveal it only when required for authorized intervention. All
                access is logged.
            </PrivacyNote>
        </div>
    );
}
