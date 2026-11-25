import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
    buildTelHref,
    EMERGENCY_DISCLAIMER,
    filterDisplayableVerifiedContacts,
    normalizeEmergencyContactsPayload,
    VERIFIED_NATIONAL_FALLBACK_CONTACTS,
} from "../emergencyContacts.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const frontendSrcDir = path.resolve(__dirname, "../..");

test("VERIFIED_NATIONAL_FALLBACK_CONTACTS includes 112 primary, 1098 Child Helpline, and legacy 100", () => {
    const nums = VERIFIED_NATIONAL_FALLBACK_CONTACTS.map((c) => c.phone_number);
    assert.deepEqual(nums, ["112", "1098", "100"]);
    assert.equal(VERIFIED_NATIONAL_FALLBACK_CONTACTS[0].is_primary, true);
    assert.equal(VERIFIED_NATIONAL_FALLBACK_CONTACTS[1].is_primary, true);
    assert.equal(VERIFIED_NATIONAL_FALLBACK_CONTACTS[2].is_primary, false);
    assert.match(EMERGENCY_DISCLAIMER, /does not replace ERSS-112/i);
});

test("buildTelHref sanitizes valid helpline numbers cleanly", () => {
    assert.equal(buildTelHref("112"), "tel:112");
    assert.equal(buildTelHref("1098"), "tel:1098");
    assert.equal(buildTelHref("+91 22-2262 1234"), "tel:+912222621234");
    assert.equal(buildTelHref(""), null);
});

test("filterDisplayableVerifiedContacts excludes unverified, inactive, and expired contacts", () => {
    const now = Date.parse("2026-11-24T12:00:00.000Z");
    const rows = [
        { id: "1", phone_number: "112", verification_status: "VERIFIED", is_active: true },
        { id: "2", phone_number: "999", verification_status: "UNVERIFIED", is_active: true },
        { id: "3", phone_number: "888", verification_status: "VERIFIED", is_active: false },
        {
            id: "4",
            phone_number: "777",
            verification_status: "VERIFIED",
            is_active: true,
            expires_at: "2026-11-24T11:00:00.000Z",
        },
        {
            id: "5",
            phone_number: "1800112",
            verification_status: "VERIFIED",
            is_active: true,
            expires_at: "2026-12-24T12:00:00.000Z",
        },
    ];
    const valid = filterDisplayableVerifiedContacts(rows, now);
    assert.deepEqual(
        valid.map((r) => r.id),
        ["1", "5"],
    );
});

test("normalizeEmergencyContactsPayload falls back to national contacts when payload is missing or regional empty", () => {
    const fallback = normalizeEmergencyContactsPayload(null);
    assert.equal(fallback.regionalCoverage, "NATIONAL_FALLBACK_ONLY");
    assert.equal(fallback.regionalContacts.length, 0);
    assert.equal(fallback.primaryContacts.length, 2);
    assert.equal(fallback.compatibilityContacts.length, 1);

    const withRegional = normalizeEmergencyContactsPayload({
        regional_contacts: [
            {
                id: "reg-1",
                scope: "DISTRICT",
                state: "Maharashtra",
                district: "Thane",
                contact_name: "Thane District Childline",
                phone_number: "02225341098",
                verification_status: "VERIFIED",
                is_active: true,
            },
            {
                id: "reg-unverified",
                scope: "DISTRICT",
                state: "Maharashtra",
                district: "Thane",
                contact_name: "Unverified Test",
                phone_number: "12345",
                verification_status: "UNVERIFIED",
                is_active: true,
            },
        ],
        national_contacts: VERIFIED_NATIONAL_FALLBACK_CONTACTS,
    });
    assert.equal(withRegional.regionalCoverage, "VERIFIED_REGIONAL_AVAILABLE");
    assert.deepEqual(
        withRegional.regionalContacts.map((r) => r.id),
        ["reg-1"],
    );
});

test("Report.jsx, CaseDetails.jsx, and EmergencyGuidanceCard.jsx integrate verified tel links cleanly without auto-calling", () => {
    const guidanceCard = fs.readFileSync(
        path.join(frontendSrcDir, "components/EmergencyGuidanceCard.jsx"),
        "utf8",
    );
    const reportPage = fs.readFileSync(path.join(frontendSrcDir, "pages/Report.jsx"), "utf8");
    const caseDetails = fs.readFileSync(
        path.join(frontendSrcDir, "pages/CaseDetails.jsx"),
        "utf8",
    );

    assert.match(guidanceCard, /getEmergencyContacts/);
    assert.match(guidanceCard, /tel:100|buildTelHref/);
    assert.match(guidanceCard, /never places calls automatically/i);
    assert.match(reportPage, /EmergencyGuidanceCard/);
    assert.match(reportPage, /report-state/);
    assert.match(reportPage, /report-district/);
    assert.match(caseDetails, /EmergencyGuidanceCard/);
    assert.match(caseDetails, /flagEmergency/);
});
