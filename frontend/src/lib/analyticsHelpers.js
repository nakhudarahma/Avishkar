export const K_ANONYMITY_THRESHOLD = 5;
export const MIN_CELL_SIZE_DEG = 0.02;

export const DEFAULT_ANALYTICS_FILTERS = {
    window_days: 90,
    comparison_window_days: 90,
    cell_size: 0.05,
    date_from: "",
    date_to: "",
    area: "",
    assistance_type: "",
    case_status: "",
    organization_id: "",
    data_source: "AUTO",
};

/**
 * Serializes analytics filters to URLSearchParams while clamping grid granularity
 * to the privacy floor (cell_size >= 0.02 deg) and dropping blank params.
 */
export function buildAnalyticsQuery(filters = {}) {
    const params = new URLSearchParams();
    const merged = { ...DEFAULT_ANALYTICS_FILTERS, ...filters };

    const cellNum = Number(merged.cell_size);
    const safeCellSize =
        Number.isFinite(cellNum) && cellNum > 0
            ? Math.max(MIN_CELL_SIZE_DEG, Math.min(5, cellNum))
            : 0.05;

    const entries = [
        ["window_days", merged.window_days],
        ["comparison_window_days", merged.comparison_window_days],
        ["cell_size", safeCellSize],
        ["date_from", merged.date_from],
        ["date_to", merged.date_to],
        ["area", merged.area],
        ["assistance_type", merged.assistance_type],
        ["case_status", merged.case_status],
        ["organization_id", merged.organization_id],
        ["data_source", merged.data_source],
        ["limit", merged.limit],
        ["offset", merged.offset],
    ];

    for (const [key, val] of entries) {
        if (val === undefined || val === null) continue;
        const str = String(val).trim();
        if (!str) continue;
        params.set(key, str);
    }
    return params.toString();
}

/**
 * Interprets backend X-Data-Origin / dataOrigin metadata so UI banners never conflate
 * seeded synthetic cases with real pilot submissions.
 */
export function describeDataOrigin(origin, counts = {}) {
    const demoCount = Number(counts.demoCount ?? 0);
    const liveCount = Number(counts.liveCount ?? 0);

    switch (origin) {
        case "SYNTHETIC_DEMO":
            return {
                origin,
                isSynthetic: true,
                hasData: true,
                badgeText: "DEMO DATA / SYNTHETIC DATA",
                tone: "pending",
                title: "Showing Synthetic Demonstration Dataset",
                description:
                    "These metrics summarize seeded synthetic test cases (NR-DEMO / fixture corpus). They illustrate system capability only and are never real-world child-welfare impact claims.",
                demoCount,
                liveCount,
            };
        case "LIVE_PILOT":
            return {
                origin,
                isSynthetic: false,
                hasData: true,
                badgeText: "LIVE PILOT DATA",
                tone: "verified",
                title: "Live Operational Observations",
                description:
                    "Metrics computed strictly from non-synthetic live submissions (seeded demo fixtures automatically excluded).",
                demoCount,
                liveCount,
            };
        case "NO_LIVE_DATA":
            return {
                origin,
                isSynthetic: false,
                hasData: false,
                badgeText: "NO LIVE PILOT DATA",
                tone: "muted",
                title: "No Live Pilot Observations Yet",
                description:
                    "No non-synthetic cases exist for this filter selection. Switch Data Source to Synthetic Demo to inspect seeded Mumbai baseline patterns.",
                demoCount,
                liveCount,
            };
        case "MIXED_EXPLICIT":
            return {
                origin,
                isSynthetic: true,
                hasData: true,
                badgeText: "DEMO + LIVE (COMBINED)",
                tone: "emergency",
                title: "Explicit Combined Demo + Live View",
                description:
                    "Synthetic seeded records and live submissions are combined because All Sources was selected. Do not use combined totals for pilot outcome reporting.",
                demoCount,
                liveCount,
            };
        case "NO_DEMO_DATA":
        case "NO_DATA":
        default:
            return {
                origin: origin || "NO_DATA",
                isSynthetic: false,
                hasData: false,
                badgeText: "NO OBSERVATIONS",
                tone: "muted",
                title: "No Matching Observations",
                description:
                    "No records match the active date range and filters. Absence of reports does not indicate low vulnerability or safety.",
                demoCount,
                liveCount,
            };
    }
}

export function formatMinutes(value) {
    if (value === null || value === undefined || Number.isNaN(Number(value))) {
        return "Insufficient data";
    }
    const mins = Math.round(Number(value));
    if (mins < 60) return `${mins}m`;
    const hours = Math.floor(mins / 60);
    const remMins = mins % 60;
    if (hours < 24) return remMins > 0 ? `${hours}h ${remMins}m` : `${hours}h`;
    const days = Math.floor(hours / 24);
    const remHours = hours % 24;
    return remHours > 0 ? `${days}d ${remHours}h` : `${days}d`;
}

export function formatCountOrSuppressed(value, suppressed, k = K_ANONYMITY_THRESHOLD) {
    if (suppressed || value === null || value === undefined) {
        return `Suppressed (<${k})`;
    }
    return Number(value).toLocaleString();
}

export function getGridCellBounds(centerLat, centerLon, cellSize = 0.05) {
    const half = Math.max(MIN_CELL_SIZE_DEG, Number(cellSize) || 0.05) / 2;
    const lat = Number(centerLat);
    const lon = Number(centerLon);
    return [
        [lat - half, lon - half],
        [lat + half, lon + half],
    ];
}

export function classifyMapCellStyle(cell) {
    if (cell?.suppressed || cell?.vulnerability_indicator === "INSUFFICIENT_EVIDENCE") {
        return {
            color: "#64748b",
            fillColor: "#94a3b8",
            fillOpacity: 0.22,
            weight: 1.5,
            dashArray: "4 4",
            label: "Insufficient Evidence / Suppressed (<5)",
            tone: "muted",
        };
    }
    switch (cell?.vulnerability_indicator) {
        case "HIGH":
            return {
                color: "#be123c",
                fillColor: "#f43f5e",
                fillOpacity: 0.42,
                weight: 2,
                dashArray: undefined,
                label: "High Reporting Intensity (Corroborated)",
                tone: "emergency",
            };
        case "MEDIUM":
            return {
                color: "#b45309",
                fillColor: "#f59e0b",
                fillOpacity: 0.36,
                weight: 2,
                dashArray: undefined,
                label: "Moderate Reporting Intensity",
                tone: "pending",
            };
        case "LOW":
        default:
            return {
                color: "#0369a1",
                fillColor: "#0ea5e9",
                fillOpacity: 0.28,
                weight: 1.5,
                dashArray: undefined,
                label: "Low Reported Volume (k >= 5)",
                tone: "verified",
            };
    }
}

export function summarizeResponseStages(responseTimes) {
    const stages = Array.isArray(responseTimes?.stage_breakdown)
        ? responseTimes.stage_breakdown
        : [];
    const measurable = stages.filter(
        (s) => s.key !== "total_lifecycle" && s.avg_minutes !== null && s.sample_size > 0,
    );
    const bottleneck = measurable.reduce(
        (max, cur) => (!max || cur.avg_minutes > max.avg_minutes ? cur : max),
        null,
    );
    return {
        stages,
        bottleneck,
        pendingCounts: responseTimes?.pending_counts ?? {},
        sampleSize: Number(responseTimes?.sample_size ?? 0),
    };
}

export function summarizeInterventions(items = []) {
    const summary = {
        total: items.length,
        confirmedOutcomes: 0,
        closedWithoutOutcome: 0,
        followupInProgress: 0,
        awaitingFollowup: 0,
        pendingFollowupsTotal: 0,
    };

    for (const item of items) {
        summary.pendingFollowupsTotal += Number(item.pending_followup_count ?? 0);
        if (item.partner_outcome_confirmed) summary.confirmedOutcomes++;
        else if (item.outcome_status === "CLOSED_WITHOUT_CONFIRMED_OUTCOME") {
            summary.closedWithoutOutcome++;
        } else if (item.outcome_status === "FOLLOWUP_IN_PROGRESS") {
            summary.followupInProgress++;
        } else {
            summary.awaitingFollowup++;
        }
    }

    summary.confirmedRatePct = summary.total
        ? Math.round((summary.confirmedOutcomes / summary.total) * 100)
        : null;
    return summary;
}

function escapeCsvCell(raw) {
    const text = raw === null || raw === undefined ? "" : String(raw);
    const formulaSafe = /^[=+\-@\t\r]/.test(text) ? `'${text}` : text;
    if (/[",\n\r]/.test(formulaSafe)) {
        return `"${formulaSafe.replace(/"/g, '""')}"`;
    }
    return formulaSafe;
}

/**
 * Generates privacy-safe aggregate CSV text with explicit provenance metadata headers.
 * Refuses to emit raw child GPS columns if accidentally passed unaggregated coordinates.
 */
export function buildPrivacySafeCsv({ sectionTitle, originMeta, filters, columns, rows }) {
    const safeColumns = columns.filter(
        (c) => c.key !== "latitude" && c.key !== "longitude" && c.key !== "reported_by",
    );
    const headerComments = [
        `# NIRIKSHAN Aggregated Analytics Export — ${sectionTitle}`,
        `# Data Origin: ${originMeta?.badgeText || "UNKNOWN"} (${originMeta?.origin || "UNKNOWN"})`,
        `# Generated At: ${new Date().toISOString()}`,
        `# Privacy Rule: Grid aggregation >= ${MIN_CELL_SIZE_DEG} deg; k >= ${K_ANONYMITY_THRESHOLD} suppression applied; zero child or reporter PII`,
        `# Filters: ${buildAnalyticsQuery(filters)}`,
    ];

    const headerRow = safeColumns.map((c) => escapeCsvCell(c.label)).join(",");
    const dataRows = (rows || []).map((row) =>
        safeColumns
            .map((col) => {
                const rawVal = col.format ? col.format(row[col.key], row) : row[col.key];
                return escapeCsvCell(rawVal);
            })
            .join(","),
    );

    return [...headerComments, headerRow, ...dataRows].join("\r\n");
}
