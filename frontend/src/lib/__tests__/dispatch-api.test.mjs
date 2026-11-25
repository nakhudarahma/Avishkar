import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { getProgressiveDispatchApiStatus } from "../../lib/dispatchApi.js";

test("progressive dispatch API client reports live backend endpoints connected", () => {
    const status = getProgressiveDispatchApiStatus();
    assert.equal(status.connected, true);
    assert.match(status.message, /dispatch\/offers/i);
});

test("L1Dispatch and L2Assistance wire real dispatch API functions", () => {
    const dispatchApiSource = readFileSync(
        resolve(process.cwd(), "src/lib/dispatchApi.js"),
        "utf8",
    );
    const l1Source = readFileSync(
        resolve(process.cwd(), "src/pages/l1/L1Dispatch.jsx"),
        "utf8",
    );
    const l2Source = readFileSync(
        resolve(process.cwd(), "src/pages/l2/L2Assistance.jsx"),
        "utf8",
    );

    assert.match(dispatchApiSource, /\/dispatch\/offers/);
    assert.match(dispatchApiSource, /\/dispatch\/cases\//);
    assert.match(dispatchApiSource, /location_source/);
    assert.match(l1Source, /listDispatchOffers/);
    assert.match(l1Source, /acceptDispatchOffer/);
    assert.match(l1Source, /declineDispatchOffer/);
    assert.match(l1Source, /pre-acceptance-coord-guard/);
    assert.match(l2Source, /fetchL2EscalationData/);
    assert.match(l2Source, /dispatch_summary/);
});
