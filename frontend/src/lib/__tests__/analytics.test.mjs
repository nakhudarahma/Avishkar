import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
    buildAnalyticsQuery,
    buildPrivacySafeCsv,
    classifyMapCellStyle,
    describeDataOrigin,
    formatCountOrSuppressed,
    formatMinutes,
    summarizeInterventions,
    summarizeResponseStages,
} from "../analyticsHelpers.js";

describe("analyticsHelpers privacy, honest nulls, and data origin formatting", () => {
    it("clamps grid cell_size >= 0.02 and omits empty filter keys", () => {
        const q = buildAnalyticsQuery({
            cell_size: 0.001,
            window_days: 30,
            area: "  Dadar ",
            case_status: "",
            data_source: "DEMO",
        });
        assert.match(q, /cell_size=0\.02/);
        assert.match(q, /window_days=30/);
        assert.match(q, /area=Dadar/);
        assert.match(q, /data_source=DEMO/);
        assert.doesNotMatch(q, /case_status=/);
    });

    it("separates SYNTHETIC_DEMO from LIVE_PILOT and NO_LIVE_DATA honestly", () => {
        const demo = describeDataOrigin("SYNTHETIC_DEMO", { demoCount: 574, liveCount: 0 });
        assert.equal(demo.isSynthetic, true);
        assert.equal(demo.badgeText, "DEMO DATA / SYNTHETIC DATA");

        const noLive = describeDataOrigin("NO_LIVE_DATA", { demoCount: 574, liveCount: 0 });
        assert.equal(noLive.hasData, false);
        assert.equal(noLive.isSynthetic, false);
        assert.match(noLive.title, /No Live Pilot/i);
    });

    it("formats nulls as Insufficient data and suppresses counts below k=5", () => {
        assert.equal(formatMinutes(null), "Insufficient data");
        assert.equal(formatMinutes(75), "1h 15m");
        assert.equal(formatCountOrSuppressed(3, true), "Suppressed (<5)");
        assert.equal(formatCountOrSuppressed(null, false), "Suppressed (<5)");
        assert.equal(formatCountOrSuppressed(18, false), "18");
    });

    it("renders dashed grey cell style for suppressed or blind-spot cells", () => {
        const suppressedStyle = classifyMapCellStyle({
            suppressed: true,
            vulnerability_indicator: "HIGH",
        });
        assert.equal(suppressedStyle.dashArray, "4 4");
        assert.equal(suppressedStyle.tone, "muted");
    });

    it("identifies bottleneck stage and distinguishes closure vs confirmed intervention outcome", () => {
        const rt = summarizeResponseStages({
            sample_size: 10,
            stage_breakdown: [
                { key: "report_to_ack", label: "Ack", avg_minutes: 12, sample_size: 8 },
                { key: "org_accept_to_l3", label: "L3", avg_minutes: 45, sample_size: 5 },
                { key: "total_lifecycle", label: "Total", avg_minutes: 120, sample_size: 3 },
            ],
        });
        assert.equal(rt.bottleneck.key, "org_accept_to_l3");

        const inv = summarizeInterventions([
            { partner_outcome_confirmed: true, outcome_status: "CONFIRMED_OUTCOME", pending_followup_count: 0 },
            {
                partner_outcome_confirmed: false,
                outcome_status: "CLOSED_WITHOUT_CONFIRMED_OUTCOME",
                pending_followup_count: 1,
            },
        ]);
        assert.equal(inv.confirmedOutcomes, 1);
        assert.equal(inv.closedWithoutOutcome, 1);
        assert.equal(inv.confirmedRatePct, 50);
    });

    it("strips forbidden raw coordinate/PII columns and neutralizes CSV formula injection", () => {
        const csv = buildPrivacySafeCsv({
            sectionTitle: "Vulnerability Grid",
            originMeta: describeDataOrigin("SYNTHETIC_DEMO"),
            filters: { data_source: "DEMO" },
            columns: [
                { key: "area_label", label: "Area" },
                { key: "latitude", label: "Latitude" },
                { key: "reported_by", label: "Reporter" },
                { key: "observation_count", label: "Observations" },
            ],
            rows: [
                { area_label: "=SUM(A1)", latitude: 19.01, reported_by: "u1", observation_count: 12 },
            ],
        });
        assert.match(csv, /# Data Origin: DEMO DATA \/ SYNTHETIC DATA/);
        assert.doesNotMatch(csv, /Latitude/);
        assert.doesNotMatch(csv, /Reporter/);
        assert.match(csv, /'=SUM\(A1\)/);
    });
});
