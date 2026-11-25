import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
    buildRoleChannelSpecs,
    classifyRealtimeStatus,
    computeBackoffDelayMs,
    mapTableToDomains,
    mergeNotificationsDeduplicated,
} from "../realtimeHelpers.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const frontendSrcDir = path.resolve(__dirname, "../..");

test("buildRoleChannelSpecs returns empty list when unauthenticated", () => {
    assert.deepEqual(buildRoleChannelSpecs({ userId: null, roles: ["citizen"] }), []);
    assert.deepEqual(buildRoleChannelSpecs({}), []);
});

test("buildRoleChannelSpecs creates strictly user- and org-scoped channel subscriptions per role", () => {
    const citizenSpecs = buildRoleChannelSpecs({
        userId: "user-cit-1",
        roles: ["citizen"],
    });
    assert.deepEqual(
        citizenSpecs.map((s) => s.channelName),
        ["nr:notifications:user-cit-1", "nr:cases-self:user-cit-1"],
    );

    const l1Specs = buildRoleChannelSpecs({
        userId: "user-l1-1",
        roles: ["pcrn_l1"],
    });
    assert.ok(l1Specs.some((s) => s.channelName === "nr:dispatch:user-l1-1"));
    const dispatchBindings = l1Specs.find((s) => s.channelName === "nr:dispatch:user-l1-1").bindings;
    assert.ok(
        dispatchBindings.every((b) => b.filter?.includes("user-l1-1")),
        "L1 dispatch bindings must be strictly filtered by responder userId",
    );

    const l2Specs = buildRoleChannelSpecs({
        userId: "user-l2-1",
        roles: ["pcrn_l2"],
    });
    assert.ok(l2Specs.some((s) => s.channelName === "nr:escalations:user-l2-1"));

    const ngoSpecs = buildRoleChannelSpecs({
        userId: "user-ngo-1",
        roles: ["ngo"],
        orgIds: ["org-a", "org-a"],
    });
    const ngoChannel = ngoSpecs.find((s) => s.channelName === "nr:ngo:user-ngo-1");
    assert.ok(ngoChannel);
    const orgAssignmentBindings = ngoChannel.bindings.filter(
        (b) => b.filter === "organization_id=eq.org-a",
    );
    assert.equal(orgAssignmentBindings.length, 2, "Deduplicated org IDs bind both assignment tables");

    const l3Specs = buildRoleChannelSpecs({
        userId: "user-l3-1",
        roles: ["pcrn_l3"],
    });
    const l3Channel = l3Specs.find((s) => s.channelName === "nr:l3:user-l3-1");
    assert.ok(l3Channel);
    assert.ok(
        l3Channel.bindings.some(
            (b) =>
                b.table === "ngo_professional_assignments" &&
                b.filter === "professional_user_id=eq.user-l3-1",
        ),
    );
});

test("mergeNotificationsDeduplicated deduplicates by id, merges updated fields, and sorts newest first", () => {
    const older = {
        id: "n-1",
        title: "Old",
        is_read: false,
        created_at: "2026-01-01T10:00:00.000Z",
    };
    const newer = {
        id: "n-2",
        title: "New",
        is_read: false,
        created_at: "2026-01-01T12:00:00.000Z",
    };
    const updatedOlder = {
        id: "n-1",
        title: "Old",
        is_read: true,
        created_at: "2026-01-01T10:00:00.000Z",
    };

    const merged = mergeNotificationsDeduplicated([older], [newer, updatedOlder]);
    assert.equal(merged.length, 2);
    assert.equal(merged[0].id, "n-2");
    assert.equal(merged[1].id, "n-1");
    assert.equal(merged[1].is_read, true);
});

test("computeBackoffDelayMs scales exponentially and respects max cap", () => {
    assert.equal(computeBackoffDelayMs(1, 2000, 30000), 2000);
    assert.equal(computeBackoffDelayMs(2, 2000, 30000), 4000);
    assert.equal(computeBackoffDelayMs(3, 2000, 30000), 8000);
    assert.equal(computeBackoffDelayMs(5, 2000, 30000), 30000);
    assert.equal(computeBackoffDelayMs(10, 2000, 30000), 30000);
});

test("classifyRealtimeStatus maps Supabase channel states accurately", () => {
    assert.equal(classifyRealtimeStatus([]), "offline");
    assert.equal(classifyRealtimeStatus(["SUBSCRIBED", "SUBSCRIBED"]), "connected");
    assert.equal(classifyRealtimeStatus(["SUBSCRIBED", "CHANNEL_ERROR"]), "fallback");
    assert.equal(classifyRealtimeStatus(["TIMED_OUT"]), "fallback");
    assert.equal(classifyRealtimeStatus(["SUBSCRIBED", "CLOSED"]), "reconnecting");
    assert.equal(classifyRealtimeStatus(["JOINING"]), "connecting");
});

test("mapTableToDomains maps every replicated table to affected UI domains", () => {
    for (const tableName of [
        "notifications",
        "cases",
        "dispatch_offers",
        "dispatch_requests",
        "case_assignments",
        "case_escalations",
        "ngo_professional_assignments",
        "chat_messages",
        "verification_evidence",
    ]) {
        const domains = mapTableToDomains(tableName);
        assert.ok(Array.isArray(domains) && domains.length > 0, `${tableName} should map to >=1 domain`);
    }
    assert.deepEqual(mapTableToDomains("unknown_table"), []);
});

test("security: frontend source never references SUPABASE_SERVICE_ROLE_KEY", () => {
    const filesToScan = [];
    function walk(dir) {
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
            const fullPath = path.join(dir, entry.name);
            if (entry.isDirectory()) {
                walk(fullPath);
            } else if (/\.(js|jsx|ts|tsx|mjs)$/.test(entry.name) && !fullPath.includes("__tests__")) {
                filesToScan.push(fullPath);
            }
        }
    }
    walk(frontendSrcDir);
    assert.ok(filesToScan.length > 20, "Should scan frontend source tree");
    for (const file of filesToScan) {
        const content = fs.readFileSync(file, "utf8");
        assert.equal(
            content.includes("SUPABASE_SERVICE_ROLE_KEY"),
            false,
            `Forbidden secret reference found in ${file}`,
        );
    }
});

test("integration coverage: all role dashboards, notifications center, and layout header wire realtime hooks", () => {
    const requiredImports = [
        "components/Layout.jsx",
        "pages/Notifications.jsx",
        "pages/Home.jsx",
        "pages/MyCases.jsx",
        "pages/CaseDetails.jsx",
        "pages/l1/L1Home.jsx",
        "pages/l1/L1Dispatch.jsx",
        "pages/l1/L1Requests.jsx",
        "pages/l2/L2Home.jsx",
        "pages/l2/L2Assistance.jsx",
        "pages/ngo/NGOHome.jsx",
        "pages/ngo/NGOCases.jsx",
        "pages/ngo/NGOAssigned.jsx",
        "pages/ngo/NGOImpact.jsx",
        "pages/l3/L3Home.jsx",
        "pages/l3/L3Cases.jsx",
        "pages/l3/L3MyCases.jsx",
    ];
    for (const relPath of requiredImports) {
        const content = fs.readFileSync(path.join(frontendSrcDir, relPath), "utf8");
        assert.match(
            content,
            /@\/lib\/realtime/,
            `${relPath} must subscribe via @/lib/realtime`,
        );
    }
    const appJs = fs.readFileSync(path.join(frontendSrcDir, "App.js"), "utf8");
    assert.match(appJs, /<RealtimeProvider>[\s\S]*<\/RealtimeProvider>/);
});
