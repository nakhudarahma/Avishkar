import React, { useCallback, useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import {
    ArrowRight,
    Briefcase,
    ChevronRight,
    ShieldCheck,
    AlertCircle,
    CheckCircle2,
    Activity,
    Stethoscope,
} from "lucide-react";
import { PageHeader, SectionHeader } from "@/components/SectionHeader";
import StatCard from "@/components/StatCard";
import PrivacyNote from "@/components/PrivacyNote";
import { ToneBadge } from "@/components/StatusBadge";
import { L3_USER, L3_STATS, L3_ACTIVE_CASES } from "@/lib/l3NgoData";
import { getAccessToken, getDashboard, listCases } from "@/lib/api";
import { useRole } from "@/lib/role";
import { useRealtimeDomain } from "@/lib/realtime";

const PRIORITY_TONE = {
    urgent: "emergency",
    high: "pending",
    medium: "info",
    low: "muted",
};

export default function L3Home() {
    const navigate = useNavigate();
    const { profile } = useRole();
    const online = Boolean(getAccessToken());
    const [cases, setCases] = useState(() => (online ? [] : L3_ACTIVE_CASES));
    const [dashData, setDashData] = useState(null);

    const loadL3Home = useCallback(() => {
        if (!online) {
            setCases(L3_ACTIVE_CASES);
            return undefined;
        }
        let active = true;
        Promise.all([listCases().catch(() => []), getDashboard("l3").catch(() => null)]).then(
            ([rows, dash]) => {
                if (!active) return;
                const assignedActive = (rows || []).filter(
                    (row) => row.isAssignedL3 && row.status !== "resolved",
                );
                setCases(assignedActive);
                if (dash) setDashData(dash);
            },
        );
        return () => {
            active = false;
        };
    }, [online]);

    useEffect(() => loadL3Home(), [loadL3Home]);

    useRealtimeDomain(["l3_assignments", "cases", "notifications"], loadL3Home, {
        enabled: online,
    });

    const affiliations = online
        ? dashData?.affiliations || profile?.professional_affiliations || []
        : [];
    const primaryOrg =
        affiliations.find((a) => a.is_l3_authorized)?.organization_name ||
        affiliations[0]?.organization_name ||
        (online ? "Authorized Partner NGO" : L3_USER.department);

    const displayName = online ? profile?.name || "Professional" : L3_USER.name;
    const attentionCount = online ? (dashData?.active ?? cases.length) : L3_STATS.requiringAttention;

    return (
        <div className="max-w-5xl mx-auto px-4 sm:px-6 lg:px-10 py-4 sm:py-6 lg:py-10 space-y-6 sm:space-y-10">
            <PageHeader
                eyebrow={
                    <span className="inline-flex items-center gap-2">
                        <Stethoscope className="h-3 w-3" /> Level 3 · Authorized Professional
                    </span>
                }
                title={
                    <span>
                        Hello,{" "}
                        <span className="text-primary">
                            {displayName.split(" ").slice(-1)[0]}
                        </span>
                    </span>
                }
                description={`${primaryOrg}. Only verified cases explicitly assigned to you by your authorizing Partner NGO reach your workspace.`}
            />

            <section
                data-testid="l3-attention-banner"
                className="relative overflow-hidden rounded-2xl border border-pending/30 bg-pending/10 p-6 sm:p-8"
            >
                <div className="flex flex-col sm:flex-row items-start sm:items-center gap-4 sm:gap-6">
                    <span className="grid place-items-center h-12 w-12 rounded-xl bg-pending text-white shrink-0">
                        <AlertCircle className="h-5 w-5" />
                    </span>
                    <div className="flex-1 min-w-0">
                        <div className="text-[11px] uppercase tracking-wider text-pending font-semibold">
                            Assigned NGO Cases
                        </div>
                        <h2 className="font-display text-xl sm:text-2xl font-semibold text-foreground mt-1">
                            {attentionCount} assigned case
                            {attentionCount === 1 ? "" : "s"} awaiting your attention
                        </h2>
                        <div className="text-sm text-secondary mt-1">
                            Assigned directly by your Partner NGO after PCRN human verification.
                        </div>
                    </div>
                    <button
                        type="button"
                        onClick={() => navigate("/l3/cases")}
                        data-testid="l3-open-cases"
                        className="inline-flex items-center gap-2 rounded-full bg-primary hover:bg-primary-hover text-primary-foreground px-4 py-2 text-sm font-medium"
                    >
                        Open Assignments <ArrowRight className="h-4 w-4" />
                    </button>
                </div>
            </section>

            <section>
                <SectionHeader
                    eyebrow="Your Queue"
                    title="Assigned cases needing intervention"
                    action={
                        <Link
                            to="/l3/cases"
                            data-testid="l3-view-all-active"
                            className="text-sm font-medium text-primary hover:text-primary-hover inline-flex items-center gap-1"
                        >
                            View all <ChevronRight className="h-3.5 w-3.5" />
                        </Link>
                    }
                />
                {cases.length > 0 ? (
                    <div className="rounded-2xl border border-border bg-card divide-y divide-border overflow-hidden">
                        {cases.slice(0, 3).map((c) => (
                            <Link
                                key={c.id}
                                to="/l3/cases"
                                data-testid={`l3-active-preview-${c.id}`}
                                className="flex items-center gap-4 p-4 hover:bg-accent/40 transition-colors"
                            >
                                <span className="grid place-items-center h-10 w-10 rounded-xl bg-soft-teal text-primary shrink-0">
                                    <Briefcase className="h-4 w-4" />
                                </span>
                                <div className="min-w-0 flex-1">
                                    <div className="text-sm font-medium text-foreground truncate">
                                        {c.concern}
                                    </div>
                                    <div className="text-xs text-muted mt-0.5">
                                        {c.id} · {c.area} · Assigned by {c.organization || primaryOrg}
                                    </div>
                                </div>
                                <ToneBadge tone={PRIORITY_TONE[c.priority]}>{c.priority}</ToneBadge>
                            </Link>
                        ))}
                    </div>
                ) : (
                    <div className="rounded-2xl border border-border bg-card p-6 text-sm text-muted">
                        No cases are currently assigned to you by {primaryOrg}.
                    </div>
                )}
            </section>

            <section>
                <SectionHeader eyebrow="Your record" title="Recent activity" />
                <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
                    <StatCard
                        label="Active assigned"
                        value={online ? (dashData?.active ?? cases.length) : L3_STATS.activeInterventions}
                        icon={Activity}
                        tone="primary"
                    />
                    <StatCard
                        label="High priority"
                        value={
                            online
                                ? (dashData?.highPriority ??
                                  cases.filter((c) => c.priority === "urgent" || c.priority === "high").length)
                                : L3_STATS.highPriority
                        }
                        icon={AlertCircle}
                        tone="pending"
                    />
                    <StatCard
                        label="Completed"
                        value={online ? (dashData?.completed ?? 0) : L3_STATS.completed}
                        icon={CheckCircle2}
                        tone="verified"
                    />
                    <StatCard
                        label="Total assigned"
                        value={online ? (dashData?.total ?? cases.length) : L3_STATS.completed}
                        icon={Briefcase}
                        tone="resolved"
                    />
                </div>
            </section>

            <section className="rounded-2xl border border-border bg-card p-5 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
                <div>
                    <div className="text-sm font-medium text-foreground">
                        Notice something during a field visit?
                    </div>
                    <div className="text-xs text-muted mt-0.5">
                        You can still file a citizen report to open a new case.
                    </div>
                </div>
                <Link
                    to="/report"
                    data-testid="l3-report-btn"
                    className="inline-flex items-center gap-2 rounded-full bg-primary hover:bg-primary-hover text-primary-foreground px-4 py-2 text-sm font-medium"
                >
                    Report a Case <ArrowRight className="h-4 w-4" />
                </Link>
            </section>

            <PrivacyNote>
                <div className="text-foreground font-medium mb-1 flex items-center gap-1.5">
                    <ShieldCheck className="h-4 w-4 text-primary" /> Verify → Assess → Intervene → Document
                </div>
                Access only the information necessary for authorized intervention. Nirikshan enforces
                Partner NGO membership, authorization, and direct case-assignment restrictions on every endpoint.
            </PrivacyNote>
        </div>
    );
}
