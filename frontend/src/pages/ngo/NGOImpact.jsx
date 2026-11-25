import React, { useCallback, useEffect, useRef, useState } from "react";
import {
    ResponsiveContainer,
    BarChart,
    Bar,
    XAxis,
    YAxis,
    Tooltip,
    CartesianGrid,
    AreaChart,
    Area,
    Legend,
} from "recharts";
import {
    ClipboardList,
    CheckCircle2,
    Clock3,
    MapPin,
    Users,
    Sparkles,
    Handshake,
    Inbox,
    RefreshCw,
    Loader2,
    AlertTriangle,
    ShieldCheck,
    XCircle,
} from "lucide-react";
import { PageHeader, SectionHeader } from "@/components/SectionHeader";
import StatCard from "@/components/StatCard";
import PrivacyNote from "@/components/PrivacyNote";
import { ToneBadge } from "@/components/StatusBadge";
import { getAccessToken, getOrganizationsMine, getOrgImpact } from "@/lib/api";
import { normalizeNgoImpactData } from "@/lib/profileHelpers";
import { useRole } from "@/lib/role";
import { useRealtimeDomain } from "@/lib/realtime";

export default function NGOImpact() {
    const { profile, authStatus } = useRole();
    const online = Boolean(getAccessToken());

    const [windowDays, setWindowDays] = useState(180);
    const [dataSource, setDataSource] = useState("AUTO");
    const [loading, setLoading] = useState(online);
    const [loadError, setLoadError] = useState("");
    const [impact, setImpact] = useState(null);
    const abortRef = useRef(null);

    const loadImpact = useCallback(async () => {
        if (!online) {
            setImpact(null);
            setLoadError("");
            setLoading(false);
            return;
        }
        if (abortRef.current) abortRef.current.abort();
        const controller = new AbortController();
        abortRef.current = controller;

        setLoading(true);
        setLoadError("");
        try {
            const orgs = await getOrganizationsMine();
            if (controller.signal.aborted) return;
            const firstOrg = Array.isArray(orgs) && orgs.length > 0 ? orgs[0] : null;
            const orgId = firstOrg?.id || firstOrg?.organization_id;
            if (!orgId) {
                setImpact(null);
                setLoadError("No approved Partner NGO organization is linked to your account.");
                return;
            }

            const qs = new URLSearchParams({
                window_days: String(windowDays),
                data_source: dataSource,
            }).toString();
            const { data, meta } = await getOrgImpact(orgId, qs, { signal: controller.signal });
            if (controller.signal.aborted) return;
            setImpact(normalizeNgoImpactData(data, meta));
        } catch (err) {
            if (err?.name === "AbortError") return;
            setLoadError(err?.message || "Unable to load organization impact metrics.");
            setImpact(null);
        } finally {
            if (!controller.signal.aborted) setLoading(false);
        }
    }, [online, windowDays, dataSource]);

    useEffect(() => {
        setImpact(null);
        if (authStatus === "loading") return;
        loadImpact();
        return () => abortRef.current?.abort();
    }, [authStatus, profile?.id, loadImpact]);

    useRealtimeDomain(["ngo_referrals", "l3_assignments", "cases", "notifications"], loadImpact, {
        enabled: online && authStatus !== "loading",
    });

    const originInfo = impact?.originInfo;
    const areaChartRows = (impact?.areaDistribution || [])
        .filter((a) => !a.suppressed && a.count != null)
        .map((a) => ({ area: a.area, count: a.count }));
    const suppressedAreaCount = (impact?.areaDistribution || []).filter((a) => a.suppressed).length;

    const dateRangeText =
        impact?.dateRange?.from && impact?.dateRange?.to
            ? `${new Date(impact.dateRange.from).toLocaleDateString("en-IN")} – ${new Date(impact.dateRange.to).toLocaleDateString("en-IN")}`
            : `Last ${windowDays} days`;

    return (
        <div className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-10 py-6 lg:py-10 space-y-8">
            <PageHeader
                eyebrow="Aggregated · organization-scoped"
                title={impact?.organization?.name ? `${impact.organization.name} · Impact` : "Organization Impact"}
                description={`Organization-level referral, response, and follow-up outcomes (${dateRangeText}). Strictly scoped to your approved organization.`}
                right={
                    originInfo ? (
                        <ToneBadge tone={originInfo.tone}>{originInfo.badgeText}</ToneBadge>
                    ) : null
                }
            />

            {!online && (
                <div className="rounded-2xl border border-amber-500/30 bg-amber-500/10 p-5 text-sm text-amber-900 dark:text-amber-200">
                    Sign in with an approved Partner NGO account to view your organization&apos;s authorized referral, intervention, and follow-up impact metrics.
                </div>
            )}

            {online && (
                <>
                    {/* Controls & Data Origin Banner */}
                    <div className="rounded-2xl border border-border bg-card p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
                        <div className="space-y-1">
                            {originInfo && (
                                <div className="flex flex-wrap items-center gap-2">
                                    <ToneBadge tone={originInfo.tone}>{originInfo.badgeText}</ToneBadge>
                                    <span className="text-xs text-muted">
                                        {originInfo.demoCount} synthetic · {originInfo.liveCount} live records · {dateRangeText}
                                    </span>
                                </div>
                            )}
                            <p className="text-xs text-secondary max-w-2xl">
                                {originInfo?.description ||
                                    "Metrics reflect authorized records belonging strictly to your organization. Case closure alone is separated from partner-confirmed child-welfare outcomes."}
                            </p>
                        </div>

                        <div className="flex flex-wrap items-center gap-2 shrink-0">
                            <select
                                aria-label="Time window"
                                data-testid="ngo-impact-window-select"
                                value={windowDays}
                                onChange={(e) => setWindowDays(Number(e.target.value))}
                                className="rounded-lg border border-border bg-background px-2.5 py-1.5 text-xs text-foreground"
                            >
                                <option value={30}>Last 30 days</option>
                                <option value={90}>Last 90 days</option>
                                <option value={180}>Last 180 days</option>
                                <option value={365}>Last 365 days</option>
                            </select>

                            <select
                                aria-label="Data source"
                                data-testid="ngo-impact-source-select"
                                value={dataSource}
                                onChange={(e) => setDataSource(e.target.value)}
                                className="rounded-lg border border-border bg-background px-2.5 py-1.5 text-xs text-foreground"
                            >
                                <option value="AUTO">Auto (Live First, Else Demo)</option>
                                <option value="DEMO">Synthetic Demo Corpus</option>
                                <option value="LIVE">Live Pilot Only</option>
                            </select>

                            <button
                                type="button"
                                onClick={loadImpact}
                                disabled={loading}
                                className="inline-flex items-center gap-1 rounded-lg border border-border bg-background px-3 py-1.5 text-xs font-medium hover:bg-accent"
                            >
                                <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
                                Refresh
                            </button>
                        </div>
                    </div>

                    {loadError && (
                        <div
                            data-testid="ngo-impact-error"
                            className="rounded-2xl border border-emergency/30 bg-emergency/10 p-4 flex items-center justify-between gap-3 text-sm text-emergency"
                        >
                            <span className="flex items-center gap-2">
                                <AlertTriangle className="h-4 w-4 shrink-0" /> {loadError}
                            </span>
                            <button
                                type="button"
                                onClick={loadImpact}
                                className="rounded-full border border-emergency/40 px-3 py-1 text-xs font-semibold"
                            >
                                Retry
                            </button>
                        </div>
                    )}

                    {loading ? (
                        <div className="rounded-2xl border border-border bg-card p-10 flex items-center justify-center gap-2 text-sm text-secondary">
                            <Loader2 className="h-4 w-4 animate-spin text-primary" /> Loading organization impact data…
                        </div>
                    ) : impact ? (
                        <>
                            {!originInfo?.hasData && originInfo?.origin === "NO_LIVE_DATA" && (
                                <div className="rounded-2xl border border-border bg-secondary/40 p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs">
                                    <div>
                                        <div className="font-semibold text-foreground text-sm">No Live Pilot Observations Yet</div>
                                        <p className="text-muted mt-0.5">
                                            No non-synthetic cases exist for your organization in this date range. Switch to Synthetic Demo to inspect seeded activity patterns.
                                        </p>
                                    </div>
                                    <button
                                        type="button"
                                        onClick={() => setDataSource("DEMO")}
                                        className="shrink-0 rounded-full border border-border bg-card px-4 py-2 text-xs font-semibold hover:bg-accent"
                                    >
                                        View Synthetic Demo
                                    </button>
                                </div>
                            )}

                            {/* Referrals & Operations */}
                            <section>
                                <SectionHeader eyebrow="Referrals" title="Intake &amp; Response Performance" />
                                <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
                                    <StatCard label="Referrals received" value={impact.referrals.received} icon={Inbox} tone="primary" />
                                    <StatCard label="Referrals accepted" value={impact.referrals.accepted} icon={Handshake} tone="verified" />
                                    <StatCard label="Referrals declined" value={impact.referrals.declined} icon={XCircle} tone="muted" />
                                    <StatCard label="Avg response time" value={impact.referrals.avgResponseLabel} icon={Clock3} tone="resolved" />
                                </div>
                            </section>

                            {/* Team & Case Scope */}
                            <section className="grid grid-cols-1 md:grid-cols-3 gap-4">
                                <StatCard label="Authorized L3 professionals" value={impact.team.authorizedL3Active} icon={Users} tone="primary" />
                                <StatCard label="Active cases assigned to L3" value={impact.team.assignedCasesToL3} icon={ClipboardList} tone="info" />
                                <StatCard label="Configured service areas" value={impact.areasServed.length} icon={MapPin} tone="info" />
                            </section>

                            {/* Outcome Distinction */}
                            <section className="space-y-3">
                                <SectionHeader
                                    eyebrow="Outcomes"
                                    title="Interventions, Follow-Ups &amp; Confirmed Outcomes"
                                    description="Case closure alone does not imply successful child welfare outcome; confirmed outcomes require non-pending partner or follow-up confirmation."
                                />
                                <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
                                    <StatCard label="Interventions recorded" value={impact.outcomes.interventionsRecorded} icon={ClipboardList} tone="primary" />
                                    <StatCard label="Follow-ups completed" value={impact.outcomes.followupsCompleted} icon={CheckCircle2} tone="info" />
                                    <StatCard
                                        label="Partner-confirmed outcomes"
                                        value={
                                            impact.outcomes.confirmedOutcomeRatePct != null
                                                ? `${impact.outcomes.partnerConfirmedOutcomes} (${impact.outcomes.confirmedOutcomeRatePct}%)`
                                                : impact.outcomes.partnerConfirmedOutcomes
                                        }
                                        icon={ShieldCheck}
                                        tone="verified"
                                    />
                                    <StatCard
                                        label="Closed without confirmed outcome"
                                        value={impact.outcomes.closedWithoutConfirmedOutcome}
                                        icon={AlertTriangle}
                                        tone="pending"
                                    />
                                </div>
                            </section>

                            {/* Charts */}
                            <section className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                                <div className="rounded-2xl border border-border bg-card p-5">
                                    <div className="text-sm font-medium text-foreground">Monthly referral &amp; intervention trend</div>
                                    <p className="text-xs text-muted mt-0.5">Derived strictly from authorized organization timestamps.</p>
                                    {impact.monthlyActivity.length > 0 ? (
                                        <div className="h-64 mt-4">
                                            <ResponsiveContainer width="100%" height="100%">
                                                <AreaChart data={impact.monthlyActivity}>
                                                    <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--divider))" />
                                                    <XAxis dataKey="label" stroke="hsl(var(--muted-foreground))" fontSize={11} />
                                                    <YAxis stroke="hsl(var(--muted-foreground))" fontSize={11} />
                                                    <Tooltip />
                                                    <Legend />
                                                    <Area type="monotone" dataKey="received" name="Received" stroke="#0ea5e9" fill="#0ea5e9" fillOpacity={0.18} />
                                                    <Area type="monotone" dataKey="interventions" name="Interventions" stroke="#10b981" fill="#10b981" fillOpacity={0.22} />
                                                </AreaChart>
                                            </ResponsiveContainer>
                                        </div>
                                    ) : (
                                        <div className="h-64 mt-4 rounded-xl border border-dashed border-border flex items-center justify-center text-xs text-muted">
                                            No monthly referral or intervention timestamps recorded in this window.
                                        </div>
                                    )}
                                </div>

                                <div className="rounded-2xl border border-border bg-card p-5">
                                    <div className="text-sm font-medium text-foreground">Area distribution (k ≥ 5 privacy threshold)</div>
                                    <p className="text-xs text-muted mt-0.5">
                                        {suppressedAreaCount > 0
                                            ? `${suppressedAreaCount} area(s) with < 5 cases suppressed for privacy.`
                                            : "Aggregated by area label with privacy suppression."}
                                    </p>
                                    {areaChartRows.length > 0 ? (
                                        <div className="h-64 mt-4">
                                            <ResponsiveContainer width="100%" height="100%">
                                                <BarChart data={areaChartRows} layout="vertical" margin={{ left: 16 }}>
                                                    <CartesianGrid horizontal={false} stroke="hsl(var(--divider))" />
                                                    <XAxis type="number" stroke="hsl(var(--muted-foreground))" fontSize={11} />
                                                    <YAxis dataKey="area" type="category" width={110} stroke="hsl(var(--muted-foreground))" fontSize={11} />
                                                    <Tooltip />
                                                    <Bar dataKey="count" name="Cases" fill="hsl(var(--primary))" radius={[0, 6, 6, 0]} />
                                                </BarChart>
                                            </ResponsiveContainer>
                                        </div>
                                    ) : (
                                        <div className="h-64 mt-4 rounded-xl border border-dashed border-border flex items-center justify-center text-xs text-muted text-center px-4">
                                            {suppressedAreaCount > 0
                                                ? `${suppressedAreaCount} area(s) have fewer than 5 cases and are suppressed to protect child privacy.`
                                                : "No area distribution records in this window."}
                                        </div>
                                    )}
                                </div>
                            </section>

                            <section>
                                <SectionHeader eyebrow="Areas served" title="Configured Coverage" />
                                <div className="rounded-2xl border border-border bg-card p-5 flex flex-wrap gap-2">
                                    {impact.areasServed.length > 0 ? (
                                        impact.areasServed.map((a) => (
                                            <ToneBadge key={a.id || a.area_name} tone="info">
                                                <MapPin className="h-3 w-3" /> {a.area_name}
                                                {a.radius_km ? ` (${a.radius_km} km)` : ""}
                                            </ToneBadge>
                                        ))
                                    ) : (
                                        <span className="text-xs text-muted">
                                            No explicit service-area filters configured yet.
                                        </span>
                                    )}
                                    <div className="basis-full text-xs text-muted mt-2 flex items-center gap-1.5">
                                        <Sparkles className="h-3 w-3 text-primary" /> Manage service areas and routing eligibility from NGO Profile.
                                    </div>
                                </div>
                            </section>
                        </>
                    ) : null}
                </>
            )}

            <PrivacyNote>
                {impact?.methodology ||
                    "All impact metrics are scoped strictly to your organization. No child identity, reporter identity, or exact coordinates are exposed."}
            </PrivacyNote>
        </div>
    );
}
