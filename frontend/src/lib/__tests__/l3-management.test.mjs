import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
    classifyL3Cases,
    filterAssignableProfessionals,
    filterTeamMembers,
    getAuthorizationStatusMeta,
    getIdentityStatusMeta,
    getInvitationStatusMeta,
    normalizeProfessionalRecord,
    validateInviteForm,
    validateReassignmentForm,
} from "../l3Management.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const frontendSrc = path.resolve(__dirname, "../..");

test("Identity verification (Simulated DigiLocker) stays explicitly distinct from NGO authorization", () => {
    const sim = getIdentityStatusMeta("SIMULATED_DIGILOCKER");
    assert.match(sim.label, /Simulated DigiLocker/i);
    assert.match(sim.detail, /NOT a live/i);

    const pendingAuth = getAuthorizationStatusMeta("PENDING_AUTHORIZATION");
    assert.equal(pendingAuth.tone, "pending");
    assert.match(pendingAuth.detail, /waiting for Partner NGO authorization/i);

    const revoked = getAuthorizationStatusMeta("REVOKED");
    assert.equal(revoked.tone, "emergency");

    assert.equal(getInvitationStatusMeta("EXPIRED").label, "Expired");
});

test("filterAssignableProfessionals permits ONLY active NGO-authorized pcrn_l3 members", () => {
    const candidates = [
        {
            user_id: "u-ok",
            member_role: "pcrn_l3",
            approved: true,
            authorization_status: "APPROVED",
            is_active: true,
            is_l3_authorized: true,
        },
        {
            user_id: "u-pending",
            member_role: "pcrn_l3",
            approved: false,
            authorization_status: "PENDING_AUTHORIZATION",
            is_active: false,
            is_l3_authorized: false,
        },
        {
            user_id: "u-inactive",
            member_role: "pcrn_l3",
            approved: true,
            authorization_status: "APPROVED",
            is_active: false,
            is_l3_authorized: false,
        },
        {
            user_id: "u-revoked",
            member_role: "pcrn_l3",
            approved: false,
            authorization_status: "REVOKED",
            is_active: false,
            is_l3_authorized: false,
        },
        {
            user_id: "u-ngo-admin",
            member_role: "ngo_admin",
            approved: true,
            authorization_status: "APPROVED",
            is_active: true,
            is_l3_authorized: false,
        },
    ];

    const assignable = filterAssignableProfessionals(candidates);
    assert.deepEqual(
        assignable.map((c) => c.user_id),
        ["u-ok"],
    );
});

test("Team normalization, filtering, invite validation, and reassignment validation", () => {
    const normalized = normalizeProfessionalRecord({
        user_id: "u-1",
        email: "aparna@example.org",
        member_title: "Child Psychologist",
        member_role: "pcrn_l3",
        approved: true,
        authorization_status: "APPROVED",
        is_active: true,
        is_l3_authorized: true,
        identity_verification_status: "SIMULATED_DIGILOCKER",
        active_cases_count: 2,
        profiles: { full_name: "Dr. Aparna Rao" },
    });
    assert.equal(normalized.name, "Dr. Aparna Rao");
    assert.equal(normalized.initials, "DA");
    assert.equal(normalized.active_cases_count, 2);

    const pendingNorm = normalizeProfessionalRecord({
        user_id: "u-2",
        email: "newbie@example.org",
        member_role: "pcrn_l3",
        approved: false,
        authorization_status: "PENDING_AUTHORIZATION",
        is_active: false,
        is_l3_authorized: false,
        profiles: { full_name: "Kiran Patel" },
    });

    const all = [normalized, pendingNorm];
    assert.equal(filterTeamMembers(all, { query: "aparna" }).length, 1);
    assert.equal(filterTeamMembers(all, { filter: "pending_auth" })[0].user_id, "u-2");
    assert.equal(filterTeamMembers(all, { filter: "authorized" })[0].user_id, "u-1");

    assert.equal(validateInviteForm({ fullName: "A", email: "bad", memberTitle: "" }).valid, false);
    assert.equal(
        validateInviteForm({ fullName: "Dr. Meera", email: "Meera@NGO.org", memberTitle: "Social Worker" })
            .normalized.email,
        "meera@ngo.org",
    );

    assert.equal(
        validateReassignmentForm({ currentUserId: "u-1", nextUserId: "u-1", reason: "Shift change" }).valid,
        false,
    );
    assert.equal(
        validateReassignmentForm({ currentUserId: "u-1", nextUserId: "u-2", reason: "ok" }).valid,
        false,
    );
    assert.equal(
        validateReassignmentForm({
            currentUserId: "u-1",
            nextUserId: "u-2",
            reason: "Assigned to specialist nearer to shelter",
        }).valid,
        true,
    );
});

test("classifyL3Cases separates NGO-assigned cases from personal citizen-reported cases", () => {
    const grouped = classifyL3Cases([
        { id: "c1", status: "assigned", isAssignedL3: true, isReportedByMe: false },
        { id: "c2", status: "intervention", isAssignedL3: true, isReportedByMe: false },
        { id: "c3", status: "resolved", isAssignedL3: true, isReportedByMe: false },
        { id: "c4", status: "under_review", isAssignedL3: false, isReportedByMe: true },
    ]);

    assert.deepEqual(
        grouped.assigned.map((c) => c.id),
        ["c1", "c2"],
    );
    assert.deepEqual(
        grouped.active.map((c) => c.id),
        ["c2"],
    );
    assert.deepEqual(
        grouped.completed.map((c) => c.id),
        ["c3"],
    );
    assert.deepEqual(
        grouped.reported.map((c) => c.id),
        ["c4"],
    );
});

test("NGOProfessionals has removed mock INITIAL_TEAM state and L1 21+ minimum age remains intact", () => {
    const ngoProfsCode = fs.readFileSync(path.join(frontendSrc, "pages/ngo/NGOProfessionals.jsx"), "utf8");
    assert.equal(ngoProfsCode.includes("INITIAL_TEAM"), false);
    assert.match(ngoProfsCode, /inviteOrgProfessional/);
    assert.match(ngoProfsCode, /updateOrgProfessional/);
    assert.match(ngoProfsCode, /revokeOrgInvitation/);

    const l1StepsCode = fs.readFileSync(
        path.join(frontendSrc, "components/onboarding/L1SignupSteps.jsx"),
        "utf8",
    );
    assert.match(l1StepsCode, /21 or older/);

    const digiNotice = fs.readFileSync(
        path.join(frontendSrc, "components/PrototypeDigiLockerBanner.jsx"),
        "utf8",
    );
    assert.match(digiNotice, /DigiLocker verification is simulated/);
});
