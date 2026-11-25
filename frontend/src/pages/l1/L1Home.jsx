import React, { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import {
    ArrowRight,
    CheckCircle2,
    Inbox,
    ShieldCheck,
    Clock3,
    HeartHandshake,
    Activity,
    ChevronRight,
    Radio,
} from "lucide-react";
import { PageHeader, SectionHeader } from "@/components/SectionHeader";
import StatCard from "@/components/StatCard";
import PrivacyNote from "@/components/PrivacyNote";
import { ToneBadge } from "@/components/StatusBadge";
import { L1_USER, L1_STATS, L1_REQUESTS, L1_ACTIVE_ASSIST } from "@/lib/roleData";
import { api, getAccessToken, getDashboard } from "@/lib/api";
import { useRole } from "@/lib/role";
import { useRealtimeDomain } from "@/lib/realtime";

export default function L1Home() {
    const navigate = useNavigate();
    const { profile, authStatus } = useRole();
    const online = Boolean(getAccessToken());
    const [stats, setStats] = useState(
        online ? { accepted: 0, successful: 0, activeNearby: 0, responseTime: "—" } : L1_STATS,
    );
    const [requests, setRequests] = useState(online ? [] : L1_REQUESTS);
    const [activeAssist, setActiveAssist] = useState(online ? null : L1_ACTIVE_ASSIST);

    const loadL1Home = React.useCallback(() => {
        if (!online) return;
        Promise.all([getDashboard("l1"), api("/responders/queue").catch(() => [])])
            .then(([dash, queue]) => {
                const rows = Array.isArray(queue) ? queue : [];
                const offered = rows
                    .filter((r) => r.status === "OFFERED")
                    .map((row) => {
                        const c = Array.isArray(row.cases) ? row.cases[0] : row.cases;
                        if (!c) return null;
                        const urgent = c.emergency_level === "IMMEDIATE";
                        return {
                            id: c.case_code || row.case_id,
                            concern: (c.child_description || "Assistance request").split(/[.!?]/)[0],
                            area: c.location_label || "Location withheld",
                            distanceKm: Number(row.distance_km ?? 0),
                            time: row.offered_at ? new Date(row.offered_at).toLocaleDateString("en-IN") : "Recently",
                            priority: urgent ? "urgent" : c.emergency_level === "URGENT" ? "high" : "medium",
                        };
                    })
                    .filter(Boolean);
                const acceptedRow = rows.find((r) => r.status === "ACCEPTED");
                const acceptedCase = acceptedRow
                    ? Array.isArray(acceptedRow.cases)
                        ? acceptedRow.cases[0]
                        : acceptedRow.cases
                    : null;

                setRequests(offered);
                setActiveAssist(
                    acceptedCase
                        ? {
                              concern: (acceptedCase.child_description || "Active assistance").split(/[.!?]/)[0],
                              area: acceptedCase.location_label || "Location withheld",
                              caseId: acceptedCase.case_code || acceptedRow.case_id,
                          }
                        : null,
                );
                setStats({
                    accepted: dash?.accepted ?? 0,
                    successful: dash?.active ?? 0,
                    activeNearby: offered.length,
                    responseTime: dash?.avgResponseMinutes != null ? `${dash.avgResponseMinutes} min` : "—",
                });
            })
            .catch(() => {
                // Retain empty live defaults if backend fails
            });
    }, [online]);

    useEffect(() => {
        if (!online) {
            setStats(L1_STATS);
            setRequests(L1_REQUESTS);
            setActiveAssist(L1_ACTIVE_ASSIST);
            return undefined;
        }
        setStats({ accepted: 0, successful: 0, activeNearby: 0, responseTime: "—" });
        setRequests([]);
        setActiveAssist(null);
        if (authStatus === "loading") return undefined;
        loadL1Home();
        return undefined;
    }, [online, authStatus, profile?.id, loadL1Home]);

    useRealtimeDomain(["dispatch", "cases", "notifications"], loadL1Home, { enabled: online });

    useEffect(() => {
        if (!online) return undefined;
        const onSynced = () => loadL1Home();
        window.addEventListener("nirikshan:responder-location-synced", onSynced);
        return () => window.removeEventListener("nirikshan:responder-location-synced", onSynced);
    }, [online, loadL1Home]);

    const firstName = (online ? profile?.name || "Responder" : L1_USER.name).split(" ")[0];

    return (
        <div className="max-w-5xl mx-auto px-4 sm:px-6 lg:px-10 py-4 sm:py-6 lg:py-10 space-y-6 sm:space-y-10">
            <div>
                <PageHeader
                    eyebrow={
                        <span className="inline-flex items-center gap-2">
                            <ShieldCheck className="h-3 w-3" /> Level 1 · Verified
                            Citizen
                        </span>
                    }
                    title={
                        <span>
                            Hello,{" "}
                            <span className="text-primary">
                                {firstName}
                            </span>
                        </span>
                    }
                    description="Nearby assistance requests are prioritized by proximity. Only accept if you can safely respond."
                />
            </div>

            {/* Active assistance banner */}
            {activeAssist && (
                <section
                    data-testid="l1-active-banner"
                    className="relative overflow-hidden rounded-2xl border border-primary/20 bg-soft-teal/60 p-6 sm:p-8"
                >
                    <div className="flex flex-col sm:flex-row items-start sm:items-center gap-4 sm:gap-6">
                        <span className="grid place-items-center h-12 w-12 rounded-xl bg-primary text-primary-foreground shrink-0">
                            <Activity className="h-5 w-5" />
                        </span>
                        <div className="flex-1 min-w-0">
                            <div className="text-[11px] uppercase tracking-wider text-primary font-semibold">
                                Active assistance
                            </div>
                            <h2 className="font-display text-xl sm:text-2xl font-semibold text-foreground mt-1">
                                {activeAssist.concern} · {activeAssist.area}
                            </h2>
                            <div className="text-sm text-secondary mt-1">
                                Currently{" "}
                                <span className="font-medium text-foreground">
                                    Active
                                </span>{" "}
                                · Case {activeAssist.caseId}
                            </div>
                        </div>
                        <button
                            type="button"
                            onClick={() => navigate("/l1/requests")}
                            data-testid="l1-open-active"
                            className="inline-flex items-center gap-2 rounded-full bg-primary hover:bg-primary-hover text-primary-foreground px-4 py-2 text-sm font-medium"
                        >
                            Open <ArrowRight className="h-4 w-4" />
                        </button>
                    </div>
                </section>
            )}

            {/* Nearby requests */}
            <section>
                <SectionHeader
                    eyebrow="Nearby"
                    title="Assistance requests"
                    action={
                        <div className="flex items-center gap-4">
                            <Link
                                to="/l1/dispatch"
                                data-testid="l1-open-dispatch-map"
                                className="text-sm font-medium text-primary hover:text-primary-hover inline-flex items-center gap-1.5"
                            >
                                <Radio className="h-3.5 w-3.5" /> Dispatch Map
                            </Link>
                            <Link
                                to="/l1/requests"
                                data-testid="l1-view-all-requests"
                                className="text-sm font-medium text-primary hover:text-primary-hover inline-flex items-center gap-1"
                            >
                                View all <ChevronRight className="h-3.5 w-3.5" />
                            </Link>
                        </div>
                    }
                />
                <div className="rounded-2xl border border-border bg-card divide-y divide-border overflow-hidden">
                    {requests.length > 0 ? (
                        requests.slice(0, 3).map((r) => (
                            <Link
                                to="/l1/requests"
                                key={r.id}
                                data-testid={`l1-request-preview-${r.id}`}
                                className="flex items-center gap-4 p-4 hover:bg-accent/40 transition-colors"
                            >
                                <span className="grid place-items-center h-10 w-10 rounded-xl bg-soft-teal text-primary shrink-0">
                                    <Inbox className="h-4 w-4" />
                                </span>
                                <div className="min-w-0 flex-1">
                                    <div className="text-sm font-medium text-foreground truncate">
                                        {r.concern}
                                    </div>
                                    <div className="text-xs text-muted mt-0.5 flex items-center gap-2 flex-wrap">
                                        <span>{r.area}</span>
                                        <span>·</span>
                                        <span>{r.distanceKm.toFixed(1)} km away</span>
                                        <span>·</span>
                                        <span>{r.time}</span>
                                    </div>
                                </div>
                                <ToneBadge
                                    tone={
                                        r.priority === "high"
                                            ? "pending"
                                            : r.priority === "urgent"
                                              ? "emergency"
                                              : "info"
                                    }
                                >
                                    {r.priority}
                                </ToneBadge>
                            </Link>
                        ))
                    ) : (
                        <div className="p-6 text-sm text-muted">
                            No pending nearby requests right now.
                        </div>
                    )}
                </div>
                <PrivacyNote className="mt-4">
                    Requests show minimum information before you accept. Child
                    and reporter identity are protected until an authorized
                    responder takes the case.
                </PrivacyNote>
            </section>

            {/* Response history */}
            <section>
                <SectionHeader eyebrow="Your record" title="Response history" />
                <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
                    <StatCard
                        label="Requests accepted"
                        value={stats.accepted}
                        icon={Inbox}
                        tone="primary"
                    />
                    <StatCard
                        label="Active assists"
                        value={stats.successful}
                        icon={CheckCircle2}
                        tone="verified"
                    />
                    <StatCard
                        label="Nearby now"
                        value={stats.activeNearby}
                        icon={HeartHandshake}
                        tone="info"
                    />
                    <StatCard
                        label="Avg response"
                        value={stats.responseTime}
                        icon={Clock3}
                        tone="resolved"
                    />
                </div>
            </section>

            {/* Quick actions */}
            <section className="rounded-2xl border border-border bg-card p-5 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
                <div>
                    <div className="text-sm font-medium text-foreground">
                        Notice a new concern yourself?
                    </div>
                    <div className="text-xs text-muted mt-0.5">
                        You can still file a citizen report — Nirikshan will route
                        it to the right responder.
                    </div>
                </div>
                <Link
                    to="/report"
                    data-testid="l1-report-btn"
                    className="inline-flex items-center gap-2 rounded-full bg-primary hover:bg-primary-hover text-primary-foreground px-4 py-2 text-sm font-medium"
                >
                    Report a Case <ArrowRight className="h-4 w-4" />
                </Link>
            </section>

            {/* Safety reminder */}
            <section>
                <PrivacyNote>
                    <div className="text-foreground font-medium mb-1">
                        Observe. Report. Step back.
                    </div>
                    Your safety comes first. Do not intervene, investigate, or
                    confront anyone — trained professionals take it from here.
                </PrivacyNote>
            </section>
        </div>
    );
}
