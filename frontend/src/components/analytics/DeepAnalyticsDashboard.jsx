import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
    ResponsiveContainer,
    BarChart,
    Bar,
    XAxis,
    YAxis,
    Tooltip,
    CartesianGrid,
    Legend,
} from "recharts";
import {
    AlertTriangle,
    Clock,
    Download,
    EyeOff,
    Filter,
    Loader2,
    MapPinOff,
    Printer,
    RefreshCw,
    RotateCcw,
    ShieldCheck,
    Users,
    Activity,
    ArrowLeftRight,
} from "lucide-react";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { SectionHeader } from "@/components/SectionHeader";
import { ToneBadge } from "@/components/StatusBadge";
import { AnalyticsGridMap } from "@/components/analytics/AnalyticsGridMap";
import {
    getBlindSpots,
    getCorroboration,
    getInterventionDisplacement,
    getInterventionEffectiveness,
    getResponseTimes,
    getSpatiotemporalPatterns,
    getVulnerabilityBaseline,
    getVulnerabilityMap,
} from "@/lib/api";
import {
    DEFAULT_ANALYTICS_FILTERS,
    buildAnalyticsQuery,
    buildPrivacySafeCsv,
    describeDataOrigin,
    formatCountOrSuppressed,
    formatMinutes,
    summarizeInterventions,
    summarizeResponseStages,
} from "@/lib/analyticsHelpers";

const DEFAULT_META = {
    origin: null,
    demoCount: 0,
    liveCount: 0,
    suppressionK: 5,
    totalCount: 0,
    hasMore: false,
};

function unwrapSettled(result, fallbackValue) {
    if (result.status === "fulfilled") {
        return {
            data: result.value?.data ?? fallbackValue,
            meta: result.value?.meta ?? DEFAULT_META,
            error: null,
        };
    }
    if (result.reason?.name === "AbortError") {
        return { data: fallbackValue, meta: DEFAULT_META, error: null };
    }
    return {
        data: fallbackValue,
        meta: DEFAULT_META,
        error: result.reason?.message || "Failed to load panel data",
    };
}

function PanelError({ message, onRetry }) {
    if (!message) return null;
    return (
        <div className="rounded-xl border border-emergency/30 bg-emergency/5 p-4 flex flex-wrap items-center justify-between gap-3 text-sm">
            <span className="text-emergency font-medium">{message}</span>
            <button
                type="button"
                onClick={onRetry}
                className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-card px-3 py-1.5 text-xs font-medium text-foreground hover:bg-secondary/60"
            >
                <RefreshCw className="h-3.5 w-3.5" /> Retry
            </button>
        </div>
    );
}

export function DeepAnalyticsDashboard({ summaryMeta = null }) {
    const [draftFilters, setDraftFilters] = useState(DEFAULT_ANALYTICS_FILTERS);
    const [appliedFilters, setAppliedFilters] = useState(DEFAULT_ANALYTICS_FILTERS);
    const [activeTab, setActiveTab] = useState("overview");
    const [loading, setLoading] = useState(true);
    const [reloadTick, setReloadTick] = useState(0);

    const [datasets, setDatasets] = useState({
        baseline: { data: [], meta: DEFAULT_META, error: null },
        patterns: { data: [], meta: DEFAULT_META, error: null },
        corroboration: { data: [], meta: DEFAULT_META, error: null },
        map: { data: [], meta: DEFAULT_META, error: null },
        blindSpots: { data: [], meta: DEFAULT_META, error: null },
        responseTimes: { data: null, meta: DEFAULT_META, error: null },
        interventions: { data: [], meta: DEFAULT_META, error: null },
        displacement: { data: [], meta: DEFAULT_META, error: null },
    });

    const abortRef = useRef(null);

    const loadAllPanels = useCallback(async (filters) => {
        if (abortRef.current) abortRef.current.abort();
        const controller = new AbortController();
        abortRef.current = controller;
        const opts = { signal: controller.signal };
        const qs = buildAnalyticsQuery({ ...filters, limit: 150 });

        setLoading(true);
        try {
            const settled = await Promise.allSettled([
                getVulnerabilityBaseline(qs, opts),
                getSpatiotemporalPatterns(qs, opts),
                getCorroboration(qs, opts),
                getVulnerabilityMap(qs, opts),
                getBlindSpots(qs, opts),
                getResponseTimes(qs, opts),
                getInterventionEffectiveness(qs, opts),
                getInterventionDisplacement(qs, opts),
            ]);
            if (controller.signal.aborted) return;

            setDatasets({
                baseline: unwrapSettled(settled[0], []),
                patterns: unwrapSettled(settled[1], []),
                corroboration: unwrapSettled(settled[2], []),
                map: unwrapSettled(settled[3], []),
                blindSpots: unwrapSettled(settled[4], []),
                responseTimes: unwrapSettled(settled[5], null),
                interventions: unwrapSettled(settled[6], []),
                displacement: unwrapSettled(settled[7], []),
            });
        } finally {
            if (!controller.signal.aborted) setLoading(false);
        }
    }, []);

    useEffect(() => {
        loadAllPanels(appliedFilters);
        return () => abortRef.current?.abort();
    }, [appliedFilters, reloadTick, loadAllPanels]);

    const activeMeta = useMemo(() => {
        const candidates = [
            datasets.responseTimes.meta,
            datasets.map.meta,
            datasets.baseline.meta,
            datasets.corroboration.meta,
            summaryMeta,
        ];
        return candidates.find((m) => m && m.origin) || DEFAULT_META;
    }, [datasets, summaryMeta]);

    const originInfo = useMemo(
        () => describeDataOrigin(activeMeta.origin, activeMeta),
        [activeMeta],
    );

    const responseSummary = useMemo(
        () => summarizeResponseStages(datasets.responseTimes.data),
        [datasets.responseTimes.data],
    );

    const interventionSummary = useMemo(
        () => summarizeInterventions(datasets.interventions.data || []),
        [datasets.interventions.data],
    );

    const corroboratedHighCount = useMemo(
        () =>
            (datasets.corroboration.data || []).filter(
                (c) => !c.suppressed && (c.independent_corroboration_count ?? 0) >= 3,
            ).length,
        [datasets.corroboration.data],
    );

    const baselineChartData = useMemo(
        () =>
            (datasets.baseline.data || [])
                .filter((row) => !row.suppressed)
                .slice(0, 10)
                .map((row) => ({
                    area: row.area_label || "Aggregated",
                    Baseline: row.historical_baseline ?? 0,
                    Current: row.current_observation_count ?? 0,
                })),
        [datasets.baseline.data],
    );

    const stageChartData = useMemo(
        () =>
            responseSummary.stages
                .filter((s) => s.key !== "total_lifecycle")
                .map((s) => ({
                    stage: s.label.replace("Organization", "Org").replace("Acknowledgement", "Ack"),
                    Avg: s.avg_minutes ?? 0,
                    Median: s.median_minutes ?? 0,
                    sampleSize: s.sample_size,
                })),
        [responseSummary.stages],
    );

    const handleApplyFilters = (e) => {
        e?.preventDefault?.();
        setAppliedFilters({ ...draftFilters });
    };

    const handleResetFilters = () => {
        setDraftFilters(DEFAULT_ANALYTICS_FILTERS);
        setAppliedFilters(DEFAULT_ANALYTICS_FILTERS);
    };

    const handleExportCsv = () => {
        let exportConfig;
        if (activeTab === "map") {
            exportConfig = {
                sectionTitle: "Aggregated Vulnerability Grid",
                columns: [
                    { key: "area_label", label: "Area" },
                    { key: "area_center_latitude", label: "Grid Center Lat" },
                    { key: "area_center_longitude", label: "Grid Center Lon" },
                    { key: "cell_size", label: "Cell Size (deg)" },
                    { key: "vulnerability_indicator", label: "Indicator" },
                    { key: "evidence_confidence", label: "Evidence Confidence" },
                    {
                        key: "observation_count",
                        label: "Observations",
                        format: (v, r) => formatCountOrSuppressed(v, r.suppressed),
                    },
                    {
                        key: "verified_count",
                        label: "Human Verified",
                        format: (v, r) => formatCountOrSuppressed(v, r.suppressed),
                    },
                ],
                rows: datasets.map.data || [],
            };
        } else if (activeTab === "corroboration") {
            exportConfig = {
                sectionTitle: "Multi-Reporter Corroboration (Requires Human Review)",
                columns: [
                    { key: "area_label", label: "Area" },
                    {
                        key: "total_observations",
                        label: "Observations",
                        format: (v, r) => formatCountOrSuppressed(v, r.suppressed),
                    },
                    {
                        key: "unique_reporters",
                        label: "Unique Reporters",
                        format: (v, r) => formatCountOrSuppressed(v, r.suppressed),
                    },
                    {
                        key: "pending_human_review_count",
                        label: "Pending Human Review",
                        format: (v, r) => formatCountOrSuppressed(v, r.suppressed),
                    },
                    { key: "corroboration_indicator", label: "Corroboration Level" },
                    { key: "requires_human_review", label: "Requires Human Review" },
                ],
                rows: datasets.corroboration.data || [],
            };
        } else if (activeTab === "performance") {
            exportConfig = {
                sectionTitle: "Response Stage Latency & Backlog",
                columns: [
                    { key: "label", label: "Workflow Stage" },
                    { key: "avg_minutes", label: "Avg Minutes", format: (v) => formatMinutes(v) },
                    { key: "median_minutes", label: "Median Minutes", format: (v) => formatMinutes(v) },
                    { key: "sample_size", label: "Completed Sample" },
                    { key: "pending_count", label: "Pending Cases" },
                ],
                rows: responseSummary.stages,
            };
        } else if (activeTab === "interventions") {
            exportConfig = {
                sectionTitle: "Intervention Outcomes & Follow-Up Tracking",
                columns: [
                    { key: "area_label", label: "Area" },
                    { key: "organization_name", label: "Partner Organization" },
                    { key: "case_status", label: "Case Status" },
                    { key: "outcome_status", label: "Outcome Classification" },
                    { key: "intervention_outcome", label: "Recorded Outcome" },
                    { key: "confirmed_followup_outcomes", label: "Confirmed Follow-Ups" },
                    { key: "pending_followup_count", label: "Pending Follow-Ups" },
                ],
                rows: datasets.interventions.data || [],
            };
        } else if (activeTab === "blindspots") {
            exportConfig = {
                sectionTitle: "Observation Blind Spots (Insufficient Data != Safe)",
                columns: [
                    { key: "area_label", label: "Area" },
                    { key: "coverage_label", label: "Coverage Status" },
                    { key: "historical_reporting_coverage", label: "Prior Baseline Reports" },
                    {
                        key: "recent_observation_coverage",
                        label: "Recent Observations",
                        format: (v, r) => (r.suppressed_recent ? "Suppressed (<5)" : v),
                    },
                    { key: "note", label: "Interpretation Guardrail" },
                ],
                rows: datasets.blindSpots.data || [],
            };
        } else {
            exportConfig = {
                sectionTitle: "Baseline vs Current Period Comparison",
                columns: [
                    { key: "area_label", label: "Area" },
                    { key: "historical_baseline", label: "Normalized Prior Baseline" },
                    {
                        key: "current_observation_count",
                        label: "Current Observations",
                        format: (v, r) => formatCountOrSuppressed(v, r.suppressed),
                    },
                    { key: "deviation", label: "Deviation" },
                    { key: "confidence_status", label: "Baseline Confidence" },
                ],
                rows: datasets.baseline.data || [],
            };
        }

        const csv = buildPrivacySafeCsv({
            ...exportConfig,
            originMeta: originInfo,
            filters: appliedFilters,
        });
        const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
        const url = URL.createObjectURL(blob);
        const link = document.createElement("a");
        link.href = url;
        link.download = `nirikshan-analytics-${activeTab}-${new Date().toISOString().slice(0, 10)}.csv`;
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
        URL.revokeObjectURL(url);
    };

    return (
        <section className="space-y-6 pt-4 border-t border-border">
            <SectionHeader
                eyebrow="Authorized L3 Intelligence"
                title="Deep Pattern & Response Analytics"
                description="Coordination intelligence across baseline deviation, grid aggregation, blind spots, stage bottlenecks, and follow-up outcomes."
                action={
                    <div className="flex flex-wrap items-center gap-2 print:hidden">
                        <button
                            type="button"
                            onClick={handleExportCsv}
                            className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-card px-3 py-1.5 text-xs font-medium text-foreground hover:bg-secondary/60"
                        >
                            <Download className="h-3.5 w-3.5" /> Export CSV
                        </button>
                        <button
                            type="button"
                            onClick={() => window.print()}
                            className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-card px-3 py-1.5 text-xs font-medium text-foreground hover:bg-secondary/60"
                        >
                            <Printer className="h-3.5 w-3.5" /> Print Summary
                        </button>
                    </div>
                }
            />

            {/* Provenance & Synthetic/Live Banner */}
            <div
                className={`rounded-2xl border p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 ${
                    originInfo.isSynthetic
                        ? "border-amber-400/50 bg-amber-50/70 text-amber-950"
                        : originInfo.hasData
                          ? "border-emerald-400/50 bg-emerald-50/60 text-emerald-950"
                          : "border-border bg-secondary/50 text-foreground"
                }`}
            >
                <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                        <ToneBadge tone={originInfo.tone}>{originInfo.badgeText}</ToneBadge>
                        <span className="text-xs font-medium text-muted-foreground">
                            Privacy floor: k ≥ {activeMeta.suppressionK || 5} · Min cell{" "}
                            {appliedFilters.cell_size}° · Human review mandatory
                        </span>
                    </div>
                    <p className="text-sm font-semibold">{originInfo.title}</p>
                    <p className="text-xs opacity-90 max-w-3xl leading-relaxed">
                        {originInfo.description} NIRIKSHAN does not perform automated individual child risk prediction or autonomous case verification.
                    </p>
                </div>
                {originInfo.origin === "NO_LIVE_DATA" && (
                    <button
                        type="button"
                        onClick={() => {
                            const next = { ...draftFilters, data_source: "DEMO" };
                            setDraftFilters(next);
                            setAppliedFilters(next);
                        }}
                        className="shrink-0 rounded-lg border border-border bg-card px-3.5 py-2 text-xs font-semibold text-foreground hover:bg-secondary/70"
                    >
                        View Synthetic Demo Dataset
                    </button>
                )}
            </div>

            {/* Filter Bar */}
            <form
                onSubmit={handleApplyFilters}
                className="rounded-2xl border border-border bg-card p-4 space-y-3 print:hidden"
            >
                <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                        <Filter className="h-3.5 w-3.5" /> Analytics Filters
                    </span>
                    <div className="flex items-center gap-2">
                        <button
                            type="button"
                            onClick={handleResetFilters}
                            className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs text-muted-foreground hover:text-foreground"
                        >
                            <RotateCcw className="h-3 w-3" /> Reset
                        </button>
                        <button
                            type="button"
                            onClick={() => setReloadTick((t) => t + 1)}
                            disabled={loading}
                            className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs text-muted-foreground hover:text-foreground disabled:opacity-50"
                        >
                            <RefreshCw className={`h-3 w-3 ${loading ? "animate-spin" : ""}`} /> Refresh
                        </button>
                    </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
                    <label className="space-y-1">
                        <span className="font-medium text-muted-foreground block">Data Source</span>
                        <select
                            value={draftFilters.data_source}
                            onChange={(e) => {
                                const next = { ...draftFilters, data_source: e.target.value };
                                setDraftFilters(next);
                                setAppliedFilters(next);
                            }}
                            className="w-full rounded-lg border border-border bg-background px-2.5 py-2 text-xs text-foreground"
                        >
                            <option value="AUTO">Auto (Live First, Else Demo)</option>
                            <option value="DEMO">Synthetic Demo Corpus</option>
                            <option value="LIVE">Live Pilot Only (No Synthetic)</option>
                            <option value="ALL">All Combined (Explicit)</option>
                        </select>
                    </label>

                    <label className="space-y-1">
                        <span className="font-medium text-muted-foreground block">Window</span>
                        <select
                            value={draftFilters.window_days}
                            onChange={(e) => {
                                const next = { ...draftFilters, window_days: Number(e.target.value) };
                                setDraftFilters(next);
                                setAppliedFilters(next);
                            }}
                            className="w-full rounded-lg border border-border bg-background px-2.5 py-2 text-xs text-foreground"
                        >
                            <option value={30}>Last 30 days</option>
                            <option value={90}>Last 90 days</option>
                            <option value={180}>Last 180 days</option>
                            <option value={365}>Last 365 days</option>
                        </select>
                    </label>

                    <label className="space-y-1">
                        <span className="font-medium text-muted-foreground block">Grid Granularity</span>
                        <select
                            value={draftFilters.cell_size}
                            onChange={(e) => {
                                const next = { ...draftFilters, cell_size: Number(e.target.value) };
                                setDraftFilters(next);
                                setAppliedFilters(next);
                            }}
                            className="w-full rounded-lg border border-border bg-background px-2.5 py-2 text-xs text-foreground"
                        >
                            <option value={0.02}>~2.2 km (0.02° Privacy Floor)</option>
                            <option value={0.05}>~5.5 km (0.05° Standard)</option>
                            <option value={0.1}>~11 km (0.10° Broad Zone)</option>
                        </select>
                    </label>

                    <label className="space-y-1">
                        <span className="font-medium text-muted-foreground block">Assistance Type</span>
                        <select
                            value={draftFilters.assistance_type}
                            onChange={(e) => {
                                const next = { ...draftFilters, assistance_type: e.target.value };
                                setDraftFilters(next);
                                setAppliedFilters(next);
                            }}
                            className="w-full rounded-lg border border-border bg-background px-2.5 py-2 text-xs text-foreground"
                        >
                            <option value="">All Assistance Types</option>
                            <option value="PCRN">PCRN Responder</option>
                            <option value="NGO">Partner NGO</option>
                            <option value="HOSPITAL">Medical / Hospital</option>
                            <option value="POLICE">Police / Childline</option>
                        </select>
                    </label>

                    <label className="space-y-1">
                        <span className="font-medium text-muted-foreground block">Case Status</span>
                        <select
                            value={draftFilters.case_status}
                            onChange={(e) => {
                                const next = { ...draftFilters, case_status: e.target.value };
                                setDraftFilters(next);
                                setAppliedFilters(next);
                            }}
                            className="w-full rounded-lg border border-border bg-background px-2.5 py-2 text-xs text-foreground"
                        >
                            <option value="">All Workflow Statuses</option>
                            <option value="SUBMITTED">Submitted</option>
                            <option value="VERIFIED">Verified</option>
                            <option value="ORG_PENDING">Org Pending</option>
                            <option value="INTERVENTION">Intervention</option>
                            <option value="FOLLOW_UP">Follow-Up</option>
                            <option value="CLOSED">Closed</option>
                        </select>
                    </label>

                    <label className="space-y-1">
                        <span className="font-medium text-muted-foreground block">From Date (UTC)</span>
                        <input
                            type="date"
                            value={draftFilters.date_from}
                            onChange={(e) =>
                                setDraftFilters({ ...draftFilters, date_from: e.target.value })
                            }
                            className="w-full rounded-lg border border-border bg-background px-2.5 py-1.5 text-xs text-foreground"
                        />
                    </label>

                    <label className="space-y-1">
                        <span className="font-medium text-muted-foreground block">To Date (UTC)</span>
                        <input
                            type="date"
                            value={draftFilters.date_to}
                            onChange={(e) =>
                                setDraftFilters({ ...draftFilters, date_to: e.target.value })
                            }
                            className="w-full rounded-lg border border-border bg-background px-2.5 py-1.5 text-xs text-foreground"
                        />
                    </label>

                    <label className="space-y-1">
                        <span className="font-medium text-muted-foreground block">Area Search</span>
                        <div className="flex gap-1.5">
                            <input
                                type="text"
                                placeholder="e.g. Dadar, Kalyan"
                                value={draftFilters.area}
                                onChange={(e) =>
                                    setDraftFilters({ ...draftFilters, area: e.target.value })
                                }
                                className="w-full rounded-lg border border-border bg-background px-2.5 py-1.5 text-xs text-foreground"
                            />
                            <button
                                type="submit"
                                className="rounded-lg bg-primary px-3 py-1.5 text-xs font-semibold text-primary-foreground hover:opacity-90"
                            >
                                Apply
                            </button>
                        </div>
                    </label>
                </div>
            </form>

            {/* KPI Strip */}
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
                <div className="rounded-2xl border border-border bg-card p-4 space-y-1">
                    <div className="flex items-center justify-between text-xs text-muted-foreground">
                        <span>Window Sample</span>
                        <Activity className="h-4 w-4 text-primary" />
                    </div>
                    <div className="font-display text-2xl font-semibold text-foreground">
                        {responseSummary.sampleSize}
                    </div>
                    <p className="text-[11px] text-muted-foreground">
                        {activeMeta.demoCount} demo · {activeMeta.liveCount} live records
                    </p>
                </div>

                <div className="rounded-2xl border border-border bg-card p-4 space-y-1">
                    <div className="flex items-center justify-between text-xs text-muted-foreground">
                        <span>Corroborated (≥3 Reporters)</span>
                        <Users className="h-4 w-4 text-emerald-600" />
                    </div>
                    <div className="font-display text-2xl font-semibold text-foreground">
                        {corroboratedHighCount}
                    </div>
                    <p className="text-[11px] text-muted-foreground">
                        Cells requiring human review
                    </p>
                </div>

                <div className="rounded-2xl border border-border bg-card p-4 space-y-1">
                    <div className="flex items-center justify-between text-xs text-muted-foreground">
                        <span>Blind-Spot Cells</span>
                        <EyeOff className="h-4 w-4 text-indigo-600" />
                    </div>
                    <div className="font-display text-2xl font-semibold text-foreground">
                        {(datasets.blindSpots.data || []).length}
                    </div>
                    <p className="text-[11px] text-muted-foreground">
                        Sharp reporting drops ≠ safety
                    </p>
                </div>

                <div className="rounded-2xl border border-border bg-card p-4 space-y-1">
                    <div className="flex items-center justify-between text-xs text-muted-foreground">
                        <span>Partner Outcomes Confirmed</span>
                        <ShieldCheck className="h-4 w-4 text-verified" />
                    </div>
                    <div className="font-display text-2xl font-semibold text-foreground">
                        {interventionSummary.confirmedOutcomes}/{interventionSummary.total}
                    </div>
                    <p className="text-[11px] text-muted-foreground">
                        {interventionSummary.closedWithoutOutcome} closed awaiting outcome confirmation
                    </p>
                </div>
            </div>

            {loading && (
                <div className="flex items-center gap-2 rounded-xl border border-border bg-card px-4 py-3 text-xs text-muted-foreground">
                    <Loader2 className="h-4 w-4 animate-spin text-primary" />
                    Synchronizing deep analytics panels…
                </div>
            )}

            {/* Main 6-Tab Workspace Covering All 8 Deep Endpoints */}
            <Tabs value={activeTab} onValueChange={setActiveTab} className="space-y-4">
                <TabsList className="flex flex-wrap h-auto gap-1 bg-secondary/70 p-1.5 rounded-xl">
                    <TabsTrigger value="overview">Baseline &amp; Patterns</TabsTrigger>
                    <TabsTrigger value="map">Geographic Grid</TabsTrigger>
                    <TabsTrigger value="corroboration">Corroboration</TabsTrigger>
                    <TabsTrigger value="performance">Response Latency</TabsTrigger>
                    <TabsTrigger value="interventions">Interventions &amp; Outcomes</TabsTrigger>
                    <TabsTrigger value="blindspots">Blind Spots &amp; Displacement</TabsTrigger>
                </TabsList>

                {/* TAB 1: BASELINE + SPATIOTEMPORAL */}
                <TabsContent value="overview" className="space-y-6">
                    <PanelError
                        message={datasets.baseline.error || datasets.patterns.error}
                        onRetry={() => setReloadTick((t) => t + 1)}
                    />

                    <div className="rounded-2xl border border-border bg-card p-5 space-y-4">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                            <div>
                                <h3 className="font-display text-lg font-semibold text-foreground">
                                    Baseline vs Current Observation Comparison
                                </h3>
                                <p className="text-xs text-muted-foreground">
                                    Compares active window counts against normalized prior {appliedFilters.comparison_window_days}-day baselines without population adjustment. Cells &lt;5 observations are suppressed.
                                </p>
                            </div>
                        </div>

                        {baselineChartData.length > 0 ? (
                            <div className="h-64 w-full">
                                <ResponsiveContainer width="100%" height="100%">
                                    <BarChart data={baselineChartData}>
                                        <CartesianGrid strokeDasharray="3 3" vertical={false} />
                                        <XAxis dataKey="area" tick={{ fontSize: 11 }} />
                                        <YAxis tick={{ fontSize: 11 }} />
                                        <Tooltip />
                                        <Legend />
                                        <Bar dataKey="Baseline" fill="#94a3b8" radius={[4, 4, 0, 0]} />
                                        <Bar dataKey="Current" fill="#0ea5e9" radius={[4, 4, 0, 0]} />
                                    </BarChart>
                                </ResponsiveContainer>
                            </div>
                        ) : (
                            <div className="rounded-xl border border-dashed border-border p-6 text-center text-xs text-muted-foreground">
                                No unsuppressed areas meet baseline comparison criteria in this filter window.
                            </div>
                        )}

                        <div className="overflow-x-auto">
                            <table className="w-full text-left text-xs">
                                <thead className="border-b border-border text-muted-foreground">
                                    <tr>
                                        <th className="py-2 pr-3 font-medium">Area</th>
                                        <th className="py-2 pr-3 font-medium">Prior Baseline</th>
                                        <th className="py-2 pr-3 font-medium">Current Obs</th>
                                        <th className="py-2 pr-3 font-medium">Deviation</th>
                                        <th className="py-2 font-medium">Baseline Status</th>
                                    </tr>
                                </thead>
                                <tbody className="divide-y divide-border/60">
                                    {(datasets.baseline.data || []).slice(0, 15).map((row, i) => (
                                        <tr key={`base-${i}`}>
                                            <td className="py-2 pr-3 font-medium text-foreground">
                                                {row.area_label}
                                            </td>
                                            <td className="py-2 pr-3">
                                                {row.historical_baseline === null
                                                    ? "Suppressed (<5)"
                                                    : row.historical_baseline}
                                            </td>
                                            <td className="py-2 pr-3">
                                                {formatCountOrSuppressed(
                                                    row.current_observation_count,
                                                    row.suppressed,
                                                )}
                                            </td>
                                            <td className="py-2 pr-3">
                                                {row.deviation === null
                                                    ? "Insufficient data"
                                                    : `${row.deviation >= 0 ? "+" : ""}${row.deviation}`}
                                            </td>
                                            <td className="py-2">
                                                <ToneBadge
                                                    tone={
                                                        row.confidence_status === "SUFFICIENT"
                                                            ? "verified"
                                                            : "muted"
                                                    }
                                                >
                                                    {row.confidence_status}
                                                </ToneBadge>
                                            </td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>
                    </div>

                    {/* Spatiotemporal Clusters */}
                    <div className="rounded-2xl border border-border bg-card p-5 space-y-4">
                        <div>
                            <h3 className="font-display text-lg font-semibold text-foreground">
                                Spatiotemporal Recurring Clusters (n ≥ 5)
                            </h3>
                            <p className="text-xs text-muted-foreground">
                                Descriptive clustering of reporting day, UTC hour, and requested assistance type. Reflects reporting patterns only — does not establish causation.
                            </p>
                        </div>
                        {(datasets.patterns.data || []).length === 0 ? (
                            <p className="text-xs text-muted-foreground">
                                No cells reached the k ≥ 5 recurrence threshold in this window.
                            </p>
                        ) : (
                            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
                                {(datasets.patterns.data || []).slice(0, 12).map((p, idx) => (
                                    <div
                                        key={`pat-${idx}`}
                                        className="rounded-xl border border-border bg-background p-4 space-y-2"
                                    >
                                        <div className="flex items-center justify-between gap-2">
                                            <span className="font-semibold text-sm text-foreground">
                                                {p.area_label}
                                            </span>
                                            <ToneBadge tone="pending">
                                                {p.total_recurrence} obs
                                            </ToneBadge>
                                        </div>
                                        <div className="text-xs text-muted-foreground space-y-1">
                                            <div>
                                                Peak Window:{" "}
                                                <span className="font-medium text-foreground">
                                                    {p.recurring_day_of_week} ·{" "}
                                                    {String(p.recurring_time_window_utc_hour).padStart(
                                                        2,
                                                        "0",
                                                    )}
                                                    :00 UTC
                                                </span>
                                            </div>
                                            <div>
                                                Dominant Need:{" "}
                                                <span className="font-medium text-foreground">
                                                    {p.recurring_concern_type || "Mixed"}
                                                </span>
                                            </div>
                                        </div>
                                    </div>
                                ))}
                            </div>
                        )}
                    </div>
                </TabsContent>

                {/* TAB 2: GEOGRAPHIC GRID */}
                <TabsContent value="map" className="space-y-4">
                    <PanelError
                        message={datasets.map.error}
                        onRetry={() => setReloadTick((t) => t + 1)}
                    />
                    <div className="rounded-2xl border border-border bg-card p-5 space-y-4">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                            <div>
                                <h3 className="font-display text-lg font-semibold text-foreground">
                                    Privacy-Enforced Geographic Grid Map
                                </h3>
                                <p className="text-xs text-muted-foreground">
                                    Aggregated cells (minimum {appliedFilters.cell_size}° grid). Exact child locations are never plotted; cells below 5 observations are suppressed.
                                </p>
                            </div>
                        </div>

                        <AnalyticsGridMap
                            cells={datasets.map.data || []}
                            blindSpots={datasets.blindSpots.data || []}
                            cellSize={appliedFilters.cell_size}
                        />

                        <div className="overflow-x-auto pt-2">
                            <table className="w-full text-left text-xs">
                                <thead className="border-b border-border text-muted-foreground">
                                    <tr>
                                        <th className="py-2 pr-3 font-medium">Area</th>
                                        <th className="py-2 pr-3 font-medium">Indicator</th>
                                        <th className="py-2 pr-3 font-medium">Confidence</th>
                                        <th className="py-2 pr-3 font-medium">Observations</th>
                                        <th className="py-2 font-medium">Verified</th>
                                    </tr>
                                </thead>
                                <tbody className="divide-y divide-border/60">
                                    {(datasets.map.data || []).slice(0, 20).map((cell, idx) => (
                                        <tr key={`map-row-${idx}`}>
                                            <td className="py-2 pr-3 font-medium">{cell.area_label}</td>
                                            <td className="py-2 pr-3">{cell.vulnerability_indicator}</td>
                                            <td className="py-2 pr-3">{cell.evidence_confidence}</td>
                                            <td className="py-2 pr-3">
                                                {formatCountOrSuppressed(
                                                    cell.observation_count,
                                                    cell.suppressed,
                                                )}
                                            </td>
                                            <td className="py-2">
                                                {formatCountOrSuppressed(
                                                    cell.verified_count,
                                                    cell.suppressed,
                                                )}
                                            </td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>
                    </div>
                </TabsContent>

                {/* TAB 3: CORROBORATION */}
                <TabsContent value="corroboration" className="space-y-4">
                    <PanelError
                        message={datasets.corroboration.error}
                        onRetry={() => setReloadTick((t) => t + 1)}
                    />
                    <div className="rounded-2xl border border-border bg-card p-5 space-y-4">
                        <div className="rounded-xl border border-sky-300/60 bg-sky-50/70 p-3.5 text-xs text-sky-950">
                            <b>Human Verification Gate Active:</b> Corroboration measures unique independent reporters vs repeated reports in an aggregated cell. Repeated reports never auto-verify cases or initiate automated dispatch.
                        </div>
                        <div className="overflow-x-auto">
                            <table className="w-full text-left text-xs">
                                <thead className="border-b border-border text-muted-foreground">
                                    <tr>
                                        <th className="py-2 pr-3 font-medium">Area</th>
                                        <th className="py-2 pr-3 font-medium">Observations</th>
                                        <th className="py-2 pr-3 font-medium">Unique Reporters</th>
                                        <th className="py-2 pr-3 font-medium">Repeated Same</th>
                                        <th className="py-2 pr-3 font-medium">Pending Human Review</th>
                                        <th className="py-2 pr-3 font-medium">Level</th>
                                        <th className="py-2 font-medium">Review Gate</th>
                                    </tr>
                                </thead>
                                <tbody className="divide-y divide-border/60">
                                    {(datasets.corroboration.data || []).slice(0, 20).map((row, idx) => (
                                        <tr key={`corr-${idx}`}>
                                            <td className="py-2 pr-3 font-medium">{row.area_label}</td>
                                            <td className="py-2 pr-3">
                                                {formatCountOrSuppressed(
                                                    row.total_observations,
                                                    row.suppressed,
                                                )}
                                            </td>
                                            <td className="py-2 pr-3">
                                                {formatCountOrSuppressed(
                                                    row.unique_reporters,
                                                    row.suppressed,
                                                )}
                                            </td>
                                            <td className="py-2 pr-3">
                                                {formatCountOrSuppressed(
                                                    row.repeated_reports_from_same,
                                                    row.suppressed,
                                                )}
                                            </td>
                                            <td className="py-2 pr-3">
                                                {formatCountOrSuppressed(
                                                    row.pending_human_review_count,
                                                    row.suppressed,
                                                )}
                                            </td>
                                            <td className="py-2 pr-3">
                                                <ToneBadge
                                                    tone={
                                                        row.corroboration_indicator === "HIGH"
                                                            ? "verified"
                                                            : row.corroboration_indicator === "MEDIUM"
                                                              ? "pending"
                                                              : "muted"
                                                    }
                                                >
                                                    {row.corroboration_indicator}
                                                </ToneBadge>
                                            </td>
                                            <td className="py-2">Human Review Required</td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>
                    </div>
                </TabsContent>

                {/* TAB 4: RESPONSE TIMES & BOTTLENECKS */}
                <TabsContent value="performance" className="space-y-4">
                    <PanelError
                        message={datasets.responseTimes.error}
                        onRetry={() => setReloadTick((t) => t + 1)}
                    />
                    <div className="rounded-2xl border border-border bg-card p-5 space-y-5">
                        <div className="flex flex-wrap items-center justify-between gap-3">
                            <div>
                                <h3 className="font-display text-lg font-semibold text-foreground">
                                    End-to-End Stage Latency &amp; Workflow Bottlenecks
                                </h3>
                                <p className="text-xs text-muted-foreground">
                                    Averages &amp; medians include completed transitions only. Incomplete milestones appear under Pending Backlog so gaps are never hidden as 0m.
                                </p>
                            </div>
                            {responseSummary.bottleneck && (
                                <div className="rounded-xl border border-amber-400/50 bg-amber-50/70 px-3.5 py-2 text-xs text-amber-950 flex items-center gap-2">
                                    <Clock className="h-4 w-4 text-amber-700" />
                                    <span>
                                        Primary Bottleneck:{" "}
                                        <b>{responseSummary.bottleneck.label}</b> (
                                        {formatMinutes(responseSummary.bottleneck.avg_minutes)} avg)
                                    </span>
                                </div>
                            )}
                        </div>

                        {stageChartData.some((s) => s.sampleSize > 0) && (
                            <div className="h-72 w-full">
                                <ResponsiveContainer width="100%" height="100%">
                                    <BarChart data={stageChartData} layout="vertical" margin={{ left: 30 }}>
                                        <CartesianGrid strokeDasharray="3 3" horizontal={false} />
                                        <XAxis type="number" tick={{ fontSize: 11 }} unit="m" />
                                        <YAxis
                                            type="category"
                                            dataKey="stage"
                                            width={175}
                                            tick={{ fontSize: 11 }}
                                        />
                                        <Tooltip />
                                        <Legend />
                                        <Bar dataKey="Avg" fill="#0ea5e9" radius={[0, 4, 4, 0]} />
                                        <Bar dataKey="Median" fill="#6366f1" radius={[0, 4, 4, 0]} />
                                    </BarChart>
                                </ResponsiveContainer>
                            </div>
                        )}

                        <div className="overflow-x-auto">
                            <table className="w-full text-left text-xs">
                                <thead className="border-b border-border text-muted-foreground">
                                    <tr>
                                        <th className="py-2 pr-3 font-medium">Stage</th>
                                        <th className="py-2 pr-3 font-medium">Average</th>
                                        <th className="py-2 pr-3 font-medium">Median</th>
                                        <th className="py-2 pr-3 font-medium">Completed n</th>
                                        <th className="py-2 font-medium">Pending Backlog</th>
                                    </tr>
                                </thead>
                                <tbody className="divide-y divide-border/60">
                                    {responseSummary.stages.map((st) => (
                                        <tr key={st.key}>
                                            <td className="py-2.5 pr-3">
                                                <div className="font-medium text-foreground">{st.label}</div>
                                                <div className="text-[11px] text-muted-foreground">
                                                    {st.description}
                                                </div>
                                            </td>
                                            <td className="py-2.5 pr-3 font-medium">
                                                {formatMinutes(st.avg_minutes)}
                                            </td>
                                            <td className="py-2.5 pr-3">
                                                {formatMinutes(st.median_minutes)}
                                            </td>
                                            <td className="py-2.5 pr-3">{st.sample_size}</td>
                                            <td className="py-2.5">
                                                <ToneBadge tone={st.pending_count > 0 ? "pending" : "muted"}>
                                                    {st.pending_count} pending
                                                </ToneBadge>
                                            </td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>
                    </div>
                </TabsContent>

                {/* TAB 5: INTERVENTIONS & FOLLOW-UP OUTCOMES */}
                <TabsContent value="interventions" className="space-y-4">
                    <PanelError
                        message={datasets.interventions.error}
                        onRetry={() => setReloadTick((t) => t + 1)}
                    />
                    <div className="rounded-2xl border border-border bg-card p-5 space-y-4">
                        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
                            <div className="rounded-xl border border-border bg-background p-3">
                                <div className="text-muted-foreground">Partner Confirmed</div>
                                <div className="font-display text-2xl font-semibold text-verified">
                                    {interventionSummary.confirmedOutcomes}
                                </div>
                            </div>
                            <div className="rounded-xl border border-border bg-background p-3">
                                <div className="text-muted-foreground">Closed (Unconfirmed)</div>
                                <div className="font-display text-2xl font-semibold text-amber-700">
                                    {interventionSummary.closedWithoutOutcome}
                                </div>
                            </div>
                            <div className="rounded-xl border border-border bg-background p-3">
                                <div className="text-muted-foreground">Follow-Up Active</div>
                                <div className="font-display text-2xl font-semibold text-foreground">
                                    {interventionSummary.followupInProgress}
                                </div>
                            </div>
                            <div className="rounded-xl border border-border bg-background p-3">
                                <div className="text-muted-foreground">Pending Follow-Ups</div>
                                <div className="font-display text-2xl font-semibold text-muted-foreground">
                                    {interventionSummary.pendingFollowupsTotal}
                                </div>
                            </div>
                        </div>

                        <div className="overflow-x-auto">
                            <table className="w-full text-left text-xs">
                                <thead className="border-b border-border text-muted-foreground">
                                    <tr>
                                        <th className="py-2 pr-3 font-medium">Area</th>
                                        <th className="py-2 pr-3 font-medium">Partner Org</th>
                                        <th className="py-2 pr-3 font-medium">Case Status</th>
                                        <th className="py-2 pr-3 font-medium">Outcome Classification</th>
                                        <th className="py-2 pr-3 font-medium">Follow-Ups</th>
                                        <th className="py-2 font-medium">Recorded Note</th>
                                    </tr>
                                </thead>
                                <tbody className="divide-y divide-border/60">
                                    {(datasets.interventions.data || []).slice(0, 25).map((inv, idx) => (
                                        <tr key={`inv-${inv.intervention_case_id}-${idx}`}>
                                            <td className="py-2 pr-3 font-medium">{inv.area_label}</td>
                                            <td className="py-2 pr-3">
                                                {inv.organization_name || "Unassigned / Direct"}
                                            </td>
                                            <td className="py-2 pr-3">{inv.case_status}</td>
                                            <td className="py-2 pr-3">
                                                <ToneBadge
                                                    tone={
                                                        inv.partner_outcome_confirmed
                                                            ? "verified"
                                                            : inv.outcome_status ===
                                                                "CLOSED_WITHOUT_CONFIRMED_OUTCOME"
                                                              ? "emergency"
                                                              : "pending"
                                                    }
                                                >
                                                    {inv.outcome_status}
                                                </ToneBadge>
                                            </td>
                                            <td className="py-2 pr-3">
                                                {inv.confirmed_followup_outcomes} confirmed /{" "}
                                                {inv.pending_followup_count} pending
                                            </td>
                                            <td className="py-2 max-w-[220px] truncate text-muted-foreground">
                                                {inv.intervention_outcome || "No recorded outcome yet"}
                                            </td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>
                    </div>
                </TabsContent>

                {/* TAB 6: BLIND SPOTS & DISPLACEMENT */}
                <TabsContent value="blindspots" className="space-y-4">
                    <PanelError
                        message={datasets.blindSpots.error || datasets.displacement.error}
                        onRetry={() => setReloadTick((t) => t + 1)}
                    />
                    <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                        <div className="rounded-2xl border border-border bg-card p-5 space-y-3">
                            <div className="flex items-center gap-2">
                                <MapPinOff className="h-4 w-4 text-indigo-600" />
                                <h3 className="font-display text-base font-semibold text-foreground">
                                    Observation Blind Spots
                                </h3>
                            </div>
                            <p className="text-xs text-muted-foreground">
                                Zones with substantial prior reports that dropped below 2 recent observations. <b>Zero reports does NOT mean safe</b> — outreach checks may be needed.
                            </p>
                            {(datasets.blindSpots.data || []).length === 0 ? (
                                <p className="text-xs text-muted-foreground py-4">
                                    No sudden coverage drops detected in this window.
                                </p>
                            ) : (
                                <div className="space-y-2">
                                    {(datasets.blindSpots.data || []).map((b, i) => (
                                        <div
                                            key={`bs-${i}`}
                                            className="rounded-xl border border-indigo-200 bg-indigo-50/40 p-3 text-xs space-y-1"
                                        >
                                            <div className="flex items-center justify-between">
                                                <span className="font-semibold text-foreground">
                                                    {b.area_label}
                                                </span>
                                                <ToneBadge tone="muted">{b.status}</ToneBadge>
                                            </div>
                                            <div className="text-muted-foreground">
                                                Historical baseline: <b>{b.historical_reporting_coverage}</b> → Recent:{" "}
                                                <b>
                                                    {b.suppressed_recent
                                                        ? "Suppressed (<5)"
                                                        : b.recent_observation_coverage}
                                                </b>
                                            </div>
                                            <p className="text-[11px] text-indigo-950/80">{b.note}</p>
                                        </div>
                                    ))}
                                </div>
                            )}
                        </div>

                        <div className="rounded-2xl border border-border bg-card p-5 space-y-3">
                            <div className="flex items-center gap-2">
                                <ArrowLeftRight className="h-4 w-4 text-amber-700" />
                                <h3 className="font-display text-base font-semibold text-foreground">
                                    Exploratory Displacement Watch (±30d)
                                </h3>
                            </div>
                            <div className="rounded-lg border border-amber-300/60 bg-amber-50/70 p-2.5 text-[11px] text-amber-950 flex items-start gap-2">
                                <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5 text-amber-700" />
                                <span>
                                    <b>Exploratory Only · Non-Causal:</b> Compares 3×3 grid observation counts before vs after an intervention. External reporting shifts or seasonal changes are uncontrolled.
                                </span>
                            </div>
                            {(datasets.displacement.data || []).length === 0 ? (
                                <p className="text-xs text-muted-foreground py-4">
                                    No interventions in this window to compare spatial shifts.
                                </p>
                            ) : (
                                <div className="space-y-2 max-h-[380px] overflow-y-auto pr-1">
                                    {(datasets.displacement.data || []).slice(0, 15).map((d, i) => (
                                        <div
                                            key={`disp-${i}`}
                                            className="rounded-xl border border-border bg-background p-3 text-xs space-y-1"
                                        >
                                            <div className="flex items-center justify-between gap-2">
                                                <span className="font-semibold text-foreground">
                                                    {d.area_label}
                                                </span>
                                                <ToneBadge
                                                    tone={
                                                        d.suppressed
                                                            ? "muted"
                                                            : d.possible_displacement_indicator
                                                              ? "pending"
                                                              : "verified"
                                                    }
                                                >
                                                    {d.suppressed
                                                        ? "Suppressed (<5)"
                                                        : d.possible_displacement_indicator
                                                          ? "Shift Flag (Hypothesis)"
                                                          : "No Shift Pattern"}
                                                </ToneBadge>
                                            </div>
                                            <div className="text-muted-foreground">
                                                Target cell Δ:{" "}
                                                <b>
                                                    {d.suppressed
                                                        ? "Suppressed"
                                                        : `${d.intervention_area_change >= 0 ? "+" : ""}${d.intervention_area_change}`}
                                                </b>{" "}
                                                · Adjacent 8 cells Δ:{" "}
                                                <b>
                                                    {d.suppressed
                                                        ? "Suppressed"
                                                        : `${d.nearby_area_change >= 0 ? "+" : ""}${d.nearby_area_change}`}
                                                </b>
                                            </div>
                                        </div>
                                    ))}
                                </div>
                            )}
                        </div>
                    </div>
                </TabsContent>
            </Tabs>
        </section>
    );
}
