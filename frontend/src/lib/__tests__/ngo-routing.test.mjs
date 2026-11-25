import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
    DECLINE_REASONS,
    formatServiceLabel,
    mapQueueRowToReferral,
    summarizeRoutingEligibility,
    validateDeclineReason,
} from "../ngoRouting.js";

describe("ngoRouting helpers", () => {
    it("formats canonical and catalog service labels clearly", () => {
        assert.equal(formatServiceLabel("SHELTER_ACCOMMODATION"), "Shelter and temporary accommodation");
        assert.equal(
            formatServiceLabel("CUSTOM_CODE", [{ code: "CUSTOM_CODE", label: "Custom Care" }]),
            "Custom Care",
        );
    });

    it("validates decline reasons before allowing NGO referral decline", () => {
        assert.equal(DECLINE_REASONS.length >= 3, true);
        assert.equal(validateDeclineReason("   ").valid, false);
        assert.equal(validateDeclineReason("no").valid, false);
        const ok = validateDeclineReason("  At current capacity today ");
        assert.equal(ok.valid, true);
        assert.equal(ok.trimmed, "At current capacity today");
    });

    it("maps responder queue row into referral card model with matched services without exposing child identity", () => {
        const mapped = mapQueueRowToReferral({
            id: "assign-1",
            case_id: "case-uuid-1",
            distance_km: 2.34,
            offered_at: "2026-11-24T05:00:00Z",
            routing_metadata: {
                matched_services: ["SHELTER_ACCOMMODATION", "FOOD_SUPPLIES"],
                required_services: ["SHELTER_ACCOMMODATION"],
                area_match_type: "AREA_NAME",
            },
            cases: {
                id: "case-uuid-1",
                case_code: "NR-TEST-01",
                emergency_level: "URGENT",
                child_description: "Unattended child near transit hub. Needs shelter support.",
                location_label: "Andheri West",
            },
        });

        assert.equal(mapped.id, "NR-TEST-01");
        assert.equal(mapped.caseId, "NR-TEST-01");
        assert.equal(mapped.priority, "high");
        assert.equal(mapped.distanceKm, "2.3 km");
        assert.equal(mapped.matchedServices.length, 2);
        assert.equal(mapped.matchedServices[0].label, "Shelter and temporary accommodation");
        assert.equal(mapped.areaMatchType, "AREA_NAME");
    });

    it("summarizes routing eligibility diagnostic checks", () => {
        const summary = summarizeRoutingEligibility({
            eligible: false,
            checks: [
                { code: "ORG_APPROVED", passed: true, detail: "Approved" },
                { code: "APPROVED_SERVICES", passed: false, detail: "No approved services yet" },
            ],
        });
        assert.equal(summary.eligible, false);
        assert.equal(summary.passedCount, 1);
        assert.equal(summary.totalCount, 2);
        assert.deepEqual(summary.blockingReasons, ["No approved services yet"]);
    });
});
