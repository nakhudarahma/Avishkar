import React, { useCallback, useEffect, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { toast } from "sonner";
import {
    ArrowLeft,
    MapPin,
    Calendar,
    Users,
    Eye,
    ShieldCheck,
    ShieldAlert,
    CheckCircle2,
    Loader2,
    Circle,
    FileImage,
    Lock,
    RefreshCw,
    ExternalLink,
    AlertTriangle,
} from "lucide-react";
import { SectionHeader } from "@/components/SectionHeader";
import StatusBadge, { ToneBadge } from "@/components/StatusBadge";
import PriorityBadge from "@/components/PriorityBadge";
import PrivacyNote from "@/components/PrivacyNote";
import EmptyState from "@/components/EmptyState";
import EmergencyGuidanceCard from "@/components/EmergencyGuidanceCard";
import { CASES } from "@/lib/mockData";
import { flagEmergency, getAccessToken, getCase, getCaseEvidence } from "@/lib/api";
import { useRealtimeDomain } from "@/lib/realtime";
import { isSignedUrlExpired } from "@/lib/reportLocation";
import { cn } from "@/lib/utils";

function TimelineIcon({ state }) {
    if (state === "complete")
        return (
            <span className="grid place-items-center h-8 w-8 rounded-full bg-verified/10 text-verified border border-verified/25">
                <CheckCircle2 className="h-4 w-4" />
            </span>
        );
    if (state === "current")
        return (
            <span className="grid place-items-center h-8 w-8 rounded-full bg-soft-teal text-primary border border-primary/30 animate-pulse">
                <Loader2 className="h-4 w-4 animate-spin" />
            </span>
        );
    return (
        <span className="grid place-items-center h-8 w-8 rounded-full bg-accent text-muted border border-border">
            <Circle className="h-3 w-3" />
        </span>
    );
}

export default function CaseDetails() {
    const { caseId } = useParams();
    const navigate = useNavigate();
    const [backendCase, setBackendCase] = useState(undefined);
    const [loadError, setLoadError] = useState(null);
    const [evidenceItems, setEvidenceItems] = useState([]);
    const [evidenceLoading, setEvidenceLoading] = useState(false);
    const [evidenceError, setEvidenceError] = useState(null);
    const [brokenEvidenceIds, setBrokenEvidenceIds] = useState({});
    const [nowMs, setNowMs] = useState(() => Date.now());
    const [flagSubmitting, setFlagSubmitting] = useState(false);
    const online = Boolean(getAccessToken());
    const reloadCase = useCallback(() => {
        if (!online) return;
        getCase(caseId)
            .then((row) => setBackendCase(row))
            .catch(() => {});
    }, [online, caseId]);

    useRealtimeDomain(["cases", "notifications", "l3_assignments"], reloadCase, { enabled: online });

    useEffect(() => {
        if (!online) {
            setBackendCase(undefined);
            setLoadError(null);
            setEvidenceItems([]);
            setEvidenceError(null);
            return;
        }
        let active = true;
        setLoadError(null);
        getCase(caseId)
            .then((row) => {
                if (active) setBackendCase(row);
            })
            .catch((err) => {
                if (active) {
                    setBackendCase(null);
                    setLoadError(err?.message || "Unable to load this case.");
                }
            });
        return () => { active = false; };
    }, [caseId, online]);

    const c = online ? backendCase : CASES.find((x) => x.id === caseId);
    const caseUuid = c?.uuid || null;

    const refreshEvidence = useCallback(async () => {
        if (!online || !caseUuid) {
            setEvidenceItems([]);
            setEvidenceError(null);
            return;
        }
        setEvidenceLoading(true);
        setEvidenceError(null);
        try {
            const items = await getCaseEvidence(caseUuid);
            setEvidenceItems(Array.isArray(items) ? items : []);
            setBrokenEvidenceIds({});
            setNowMs(Date.now());
        } catch (err) {
            setEvidenceError(err?.message || "Unable to load signed case evidence.");
        } finally {
            setEvidenceLoading(false);
        }
    }, [online, caseUuid]);

    useEffect(() => {
        refreshEvidence();
    }, [refreshEvidence]);

    useEffect(() => {
        if (!online || evidenceItems.length === 0) return;
        const timer = window.setInterval(() => setNowMs(Date.now()), 15_000);
        return () => window.clearInterval(timer);
    }, [online, evidenceItems.length]);

    if (online && c === undefined) {
        return <div className="max-w-3xl mx-auto px-4 py-10 text-sm text-secondary">Loading case…</div>;
    }

    if (!c) {
        return (
            <div className="max-w-3xl mx-auto px-4 sm:px-6 lg:px-10 py-10">
                <EmptyState
                    icon={ShieldCheck}
                    title={loadError ? "Unable to load case" : "Case not found"}
                    description={
                        loadError ||
                        "This case may have been resolved or is not available in the current view."
                    }
                    action={
                        <Link
                            to="/cases"
                            className="text-sm font-medium text-primary"
                        >
                            ← Back to My Cases
                        </Link>
                    }
                />
            </div>
        );
    }

    return (
        <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-10 py-4 sm:py-6 lg:py-10 space-y-6 sm:space-y-8">
            <button
                onClick={() => navigate(-1)}
                data-testid="case-back-btn"
                className="inline-flex items-center gap-1.5 text-sm text-secondary hover:text-foreground active:scale-[0.97] transition-all"
            >
                <ArrowLeft className="h-4 w-4" /> Back
            </button>

            {/* Header */}
            <div>
                <div className="text-[11px] uppercase tracking-wider text-muted font-semibold">
                    Case {c.id}
                </div>
                <div className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-3 sm:gap-4 mt-1">
                    <h1 className="font-display text-2xl sm:text-3xl lg:text-4xl font-semibold text-foreground leading-tight">
                        {c.concern}
                    </h1>
                    <div className="flex flex-wrap gap-2">
                        <StatusBadge status={c.status} />
                        <PriorityBadge priority={c.priority} />
                        {c.cannotCallEmergency && (
                            <ToneBadge tone="emergency" data-testid="cannot-call-emergency-badge">
                                Cannot Call 112/1098 Flagged
                            </ToneBadge>
                        )}
                    </div>
                </div>
            </div>

            {!["resolved", "cancelled"].includes(c.status) && (
                <div className="space-y-3" data-testid="case-emergency-guidance-block">
                    <EmergencyGuidanceCard
                        compact={c.priority !== "urgent" && !c.cannotCallEmergency}
                        state={c.reportState || ""}
                        district={c.reportDistrict || ""}
                    />
                    {online && c.isReportedByMe && !c.cannotCallEmergency && (
                        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-emergency/25 bg-card p-3.5">
                            <span className="text-xs text-secondary">
                                If you are unable to safely call ERSS-112 or Child Helpline 1098 directly, notify PCRN Level 2 coordinators immediately.
                            </span>
                            <button
                                type="button"
                                disabled={flagSubmitting}
                                data-testid="flag-cannot-call-btn"
                                onClick={async () => {
                                    if (!c.uuid || flagSubmitting) return;
                                    setFlagSubmitting(true);
                                    try {
                                        const res = await flagEmergency(c.uuid);
                                        setBackendCase((prev) =>
                                            prev ? { ...prev, cannotCallEmergency: true } : prev,
                                        );
                                        toast.success(
                                            res?.already_flagged
                                                ? "Emergency triage flag was already active."
                                                : "Emergency triage alert sent to PCRN coordinators.",
                                        );
                                    } catch (err) {
                                        toast.error(err?.message || "Unable to set emergency flag.");
                                    } finally {
                                        setFlagSubmitting(false);
                                    }
                                }}
                                className="inline-flex items-center gap-1.5 rounded-full bg-emergency hover:bg-emergency/90 text-white px-4 py-1.5 text-xs font-semibold disabled:opacity-50"
                            >
                                <ShieldAlert className="h-3.5 w-3.5" />
                                {flagSubmitting ? "Alerting…" : "I cannot call 112/1098 safely"}
                            </button>
                        </div>
                    )}
                </div>
            )}

            {/* What was reported */}
            <section className="rounded-2xl border border-border bg-card p-4 sm:p-6 space-y-4">
                <SectionHeader
                    className="!mb-1"
                    eyebrow="Reported observation"
                    title="What was reported"
                />
                <p className="text-secondary leading-relaxed">{c.observation}</p>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 pt-2 border-t border-border">
                    <MetaRow icon={MapPin} label="Area" value={c.area} />
                    <MetaRow icon={Calendar} label="Reported" value={c.submittedAt} />
                    <MetaRow
                        icon={Users}
                        label="Children observed"
                        value={`${c.childInfo.count} · ${c.childInfo.ageBand}`}
                    />
                    <MetaRow
                        icon={Eye}
                        label="Still present"
                        value={
                            {
                                yes: "Yes",
                                no: "No",
                                not_sure: "Not sure",
                            }[c.childInfo.stillPresent]
                        }
                    />
                </div>
            </section>

            {/* Supporting Evidence */}
            {online && (
                <section
                    data-testid="case-evidence-section"
                    className="rounded-2xl border border-border bg-card p-4 sm:p-6 space-y-4"
                >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                        <SectionHeader
                            className="!mb-0"
                            eyebrow="Private media"
                            title="Supporting Evidence"
                        />
                        <button
                            type="button"
                            onClick={refreshEvidence}
                            disabled={evidenceLoading}
                            data-testid="refresh-evidence-btn"
                            className="inline-flex items-center gap-1.5 rounded-full border border-border bg-background hover:bg-accent px-3 py-1.5 text-xs font-medium text-foreground disabled:opacity-50"
                        >
                            <RefreshCw className={`h-3.5 w-3.5 ${evidenceLoading ? "animate-spin" : ""}`} />
                            Refresh secure links
                        </button>
                    </div>

                    {evidenceLoading && evidenceItems.length === 0 ? (
                        <div className="text-xs text-secondary flex items-center gap-2">
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            Loading authorized case evidence…
                        </div>
                    ) : evidenceError ? (
                        <div
                            role="alert"
                            data-testid="case-evidence-error"
                            className="rounded-xl border border-emergency/30 bg-emergency/10 p-3 text-xs text-emergency flex items-center gap-2"
                        >
                            <AlertTriangle className="h-4 w-4 shrink-0" />
                            <span>{evidenceError}</span>
                        </div>
                    ) : evidenceItems.length === 0 ? (
                        <div
                            data-testid="case-evidence-empty"
                            className="rounded-xl border border-border bg-background p-4 text-xs text-muted flex items-center gap-2"
                        >
                            <FileImage className="h-4 w-4 shrink-0" />
                            <span>No supporting photo or video evidence was uploaded for this case.</span>
                        </div>
                    ) : (
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4" data-testid="case-evidence-list">
                            {evidenceItems.map((item) => {
                                const linkExpiredOrUnavailable =
                                    !item.signed_url ||
                                    Boolean(item.unavailable) ||
                                    isSignedUrlExpired(item.expires_at, nowMs) ||
                                    Boolean(brokenEvidenceIds[item.id]);
                                const isVideo = String(item.mime_type || "").startsWith("video/");
                                return (
                                    <div
                                        key={item.id}
                                        data-testid={`case-evidence-item-${item.id}`}
                                        className="rounded-xl border border-border bg-background overflow-hidden flex flex-col"
                                    >
                                        {linkExpiredOrUnavailable ? (
                                            <div
                                                data-testid={`case-evidence-expired-${item.id}`}
                                                className="p-5 flex-1 flex flex-col items-center justify-center text-center gap-2 bg-muted/30"
                                            >
                                                <Lock className="h-5 w-5 text-pending" />
                                                <div className="text-xs font-medium text-foreground">
                                                    Secure link expired or unavailable
                                                </div>
                                                <p className="text-[11px] text-muted">
                                                    Short-lived evidence URLs expire automatically for child privacy.
                                                </p>
                                                <button
                                                    type="button"
                                                    onClick={refreshEvidence}
                                                    data-testid={`refresh-expired-link-${item.id}`}
                                                    className="inline-flex items-center gap-1.5 rounded-full bg-primary hover:bg-primary-hover text-primary-foreground px-3.5 py-1.5 text-xs font-medium"
                                                >
                                                    <RefreshCw className="h-3 w-3" /> Refresh link
                                                </button>
                                            </div>
                                        ) : isVideo ? (
                                            <video
                                                controls
                                                src={item.signed_url}
                                                onError={() =>
                                                    setBrokenEvidenceIds((prev) => ({
                                                        ...prev,
                                                        [item.id]: true,
                                                    }))
                                                }
                                                className="w-full max-h-60 bg-black object-contain"
                                            />
                                        ) : (
                                            <img
                                                src={item.signed_url}
                                                alt={item.original_name || "Case evidence"}
                                                onError={() =>
                                                    setBrokenEvidenceIds((prev) => ({
                                                        ...prev,
                                                        [item.id]: true,
                                                    }))
                                                }
                                                className="w-full h-48 object-cover bg-muted/20"
                                            />
                                        )}
                                        <div className="p-3 border-t border-border flex items-center justify-between gap-2 text-xs">
                                            <div className="min-w-0">
                                                <div className="font-medium text-foreground truncate">
                                                    {item.original_name || "Evidence attachment"}
                                                </div>
                                                <div className="text-[11px] text-muted">
                                                    {item.mime_type || "media"}
                                                    {item.size_bytes != null
                                                        ? ` · ${Math.max(1, Math.round(Number(item.size_bytes) / 1024))} KB`
                                                        : ""}
                                                </div>
                                            </div>
                                            {!linkExpiredOrUnavailable && (
                                                <a
                                                    href={item.signed_url}
                                                    target="_blank"
                                                    rel="noreferrer"
                                                    className="inline-flex items-center gap-1 text-primary hover:underline shrink-0 font-medium"
                                                >
                                                    Open <ExternalLink className="h-3 w-3" />
                                                </a>
                                            )}
                                        </div>
                                    </div>
                                );
                            })}
                        </div>
                    )}

                    <PrivacyNote>
                        Evidence files are stored privately and accessed strictly via short-lived signed URLs for authorized case participants.
                    </PrivacyNote>
                </section>
            )}

            {/* Verification */}
            <section className="rounded-2xl border border-border bg-card p-4 sm:p-6 space-y-4">
                <SectionHeader
                    className="!mb-1"
                    eyebrow="Human verification"
                    title="Verification"
                />
                <div className="rounded-xl bg-soft-teal/60 border border-primary/20 p-4">
                    <div className="flex items-center gap-2 text-primary font-medium">
                        <ShieldCheck className="h-4 w-4" />
                        Possible child-welfare concern identified
                    </div>
                    <p className="text-sm text-secondary mt-1 leading-relaxed">
                        Your report has been categorized and is awaiting
                        professional verification. Human verification required.
                    </p>
                </div>
                <PrivacyNote>
                    <span className="text-foreground font-medium">
                        AI assists. Humans decide.
                    </span>{" "}
                    Nirikshan never labels a report as trafficking, abuse or
                    exploitation. Only trained human responders make those
                    determinations.
                </PrivacyNote>
            </section>

            {/* Timeline */}
            <section className="rounded-2xl border border-border bg-card p-4 sm:p-6">
                <SectionHeader
                    className="!mb-4"
                    eyebrow="Progress"
                    title="Case Timeline"
                />
                <ol className="relative border-l border-border ml-4 space-y-6 pl-6">
                    {c.timeline.map((t, i) => (
                        <li key={i} className="relative">
                            <span className="absolute -left-[42px] -top-1">
                                <TimelineIcon state={t.state} />
                            </span>
                            <div
                                className={cn(
                                    "flex flex-col sm:flex-row sm:items-baseline sm:justify-between gap-1",
                                    t.state === "pending" && "opacity-60"
                                )}
                            >
                                <span
                                    className={cn(
                                        "text-sm font-medium",
                                        t.state === "current"
                                            ? "text-primary"
                                            : t.state === "complete"
                                              ? "text-foreground"
                                              : "text-secondary"
                                    )}
                                >
                                    {t.step}
                                </span>
                                {t.at && (
                                    <span className="text-xs text-muted">
                                        {t.at}
                                    </span>
                                )}
                            </div>
                        </li>
                    ))}
                </ol>
            </section>

            {/* Privacy */}
            <section>
                <PrivacyNote>
                    <div className="text-foreground font-medium mb-0.5">
                        Privacy
                    </div>
                    Sensitive case information is protected and shared only with
                    authorized responders and organizations. Your identity as the
                    reporter is not exposed to community responders.
                </PrivacyNote>
            </section>
        </div>
    );
}

function MetaRow({ icon: Icon, label, value }) {
    return (
        <div>
            <div className="text-[11px] uppercase tracking-wider text-muted font-medium flex items-center gap-1.5">
                <Icon className="h-3 w-3" />
                {label}
            </div>
            <div className="text-sm text-foreground mt-1 font-medium">{value}</div>
        </div>
    );
}
