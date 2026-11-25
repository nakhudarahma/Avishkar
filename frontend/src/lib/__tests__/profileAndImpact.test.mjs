import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
    computeInitials,
    deriveProfileIdentityView,
    formatLocation,
    formatMemberSince,
    formatResponseMinutes,
    getRoleApprovalMeta,
    normalizeNgoImpactData,
} from "../profileHelpers.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const pagesDir = path.resolve(__dirname, "../../pages");

describe("profileHelpers and live-data profile/NGOImpact contracts", () => {
    it("derives profile view strictly from authenticated payload without placeholder fallbacks", () => {
        const view = deriveProfileIdentityView(
            {
                id: "u1",
                name: "Meera Nair",
                email: "meera@nirikshan.org",
                mobile: "+91 90000 12345",
                city: "Kochi",
                state: "Kerala",
                joined: "2026-09-12T10:00:00Z",
                role: "pcrn_l2",
                roles: ["citizen", "pcrn_l1", "pcrn_l2"],
                role_statuses: [
                    { role: "pcrn_l2", approval_status: "APPROVED", is_active: true },
                    { role: "pcrn_l1", approval_status: "APPROVED", is_active: true },
                ],
            },
            "Level 2 Coordinator",
        );

        assert.equal(view.name, "Meera Nair");
        assert.equal(view.initials, "MN");
        assert.equal(view.email, "meera@nirikshan.org");
        assert.equal(view.location, "Kochi, Kerala");
        assert.match(view.joinedLabel, /2026/);
        assert.equal(view.isComplete, true);

        const l2Meta = getRoleApprovalMeta(
            { role_statuses: [{ role: "pcrn_l2", approval_status: "PENDING", is_active: false }] },
            "pcrn_l2",
        );
        assert.equal(l2Meta.status, "PENDING");
        assert.equal(l2Meta.tone, "pending");
    });

    it("handles incomplete or switched accounts cleanly without stale values", () => {
        const empty = deriveProfileIdentityView(null, "Level 1 Responder");
        assert.equal(empty.name, "Level 1 Responder");
        assert.equal(empty.email, "");
        assert.equal(empty.joinedLabel, "Member");
        assert.equal(empty.isComplete, false);
        assert.equal(formatLocation("", ""), "Location not set");
        assert.equal(formatMemberSince(null), "Member");
        assert.equal(formatResponseMinutes(null), "—");
        assert.equal(formatResponseMinutes(95), "1h 35m");
        assert.equal(computeInitials("", "U"), "U");
    });

    it("normalizes NGOImpact payload honestly for synthetic, empty live, and null outcome rates", () => {
        const demoImpact = normalizeNgoImpactData(
            {
                organization: { id: "org-1", name: "Child Support NGO" },
                data_origin: "SYNTHETIC_DEMO",
                demo_count: 144,
                live_count: 0,
                referrals: { received: 10, accepted: 8, declined: 2, avg_response_minutes: 42 },
                team: { total_members: 4, authorized_l3_active: 2, assigned_cases_to_l3: 3 },
                outcomes: {
                    interventions_recorded: 5,
                    followups_total: 4,
                    followups_completed: 2,
                    followups_pending: 2,
                    partner_confirmed_outcomes: 2,
                    closed_cases: 3,
                    closed_without_confirmed_outcome: 1,
                    confirmed_outcome_rate_pct: 40,
                },
                monthly_activity: [{ month: "2026-10", label: "Oct 2026", received: 10 }],
                area_distribution: [{ area: "Dadar", count: null, suppressed: true }],
                areas_served: [{ id: "a1", area_name: "Dadar" }],
            },
            null,
        );

        assert.equal(demoImpact.originInfo.isSynthetic, true);
        assert.equal(demoImpact.originInfo.badgeText, "DEMO DATA / SYNTHETIC DATA");
        assert.equal(demoImpact.referrals.avgResponseLabel, "42 min");
        assert.equal(demoImpact.outcomes.closedWithoutConfirmedOutcome, 1);

        const emptyLive = normalizeNgoImpactData({
            data_origin: "NO_LIVE_DATA",
            referrals: { received: 0, avg_response_minutes: null },
            outcomes: { confirmed_outcome_rate_pct: null },
        });
        assert.equal(emptyLive.originInfo.hasData, false);
        assert.equal(emptyLive.referrals.avgResponseLabel, "Insufficient data");
        assert.equal(emptyLive.outcomes.confirmedOutcomeRatePct, null);
    });

    it("verifies converted profile & NGO pages no longer import mock identities or hardcoded emails", () => {
        const filesToCheck = [
            "Profile.jsx",
            "l1/L1Profile.jsx",
            "l2/L2Profile.jsx",
            "l3/L3Profile.jsx",
            "ngo/NGOProfile.jsx",
            "ngo/NGOImpact.jsx",
            "ngo/NGOProfessionals.jsx",
        ];

        for (const rel of filesToCheck) {
            const src = fs.readFileSync(path.join(pagesDir, rel), "utf8");
            assert.doesNotMatch(src, /\b(L1_USER|L2_USER|L3_USER|NGO_ORG|NGO_STATS|NGO_MONTHLY|NGO_AREA_MIX|NGO_RECOGNITION|CITIZEN|IMPACT)\b/, `${rel} still references mock constants`);
            assert.doesNotMatch(src, /rehan(\.sharma)?@example\.com/i, `${rel} still contains hardcoded email`);
        }

        const l1RequestsSrc = fs.readFileSync(path.join(pagesDir, "l1/L1Requests.jsx"), "utf8");
        assert.match(l1RequestsSrc, /if \(online \|\| status !== "ngo_alerted"/, "L1Requests.jsx must guard scheduleMockAssignment behind !online");
        assert.match(l1RequestsSrc, /if \(online \|\| additionalSupportStatus !== "requested"/, "L1Requests.jsx must guard scheduleMockLevel2Acceptance behind !online");
    });
});
