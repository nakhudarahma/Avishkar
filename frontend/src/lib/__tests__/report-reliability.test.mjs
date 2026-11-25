import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import {
    EMERGENCY_LEVELS,
    buildManualPinLocation,
    createReportIdempotencyKey,
    formatLocationSourceLabel,
    isSignedUrlExpired,
    normalizeEmergencySelection,
    resolveBrowserGeolocation,
    validateReportLocation,
} from "../reportLocation.js";

test("GPS success captures valid rounded coordinates and GPS source", async () => {
    const fakeGeo = {
        getCurrentPosition(success) {
            success({ coords: { latitude: 19.07604321, longitude: 72.87771234, accuracy: 18 } });
        },
    };
    const res = await resolveBrowserGeolocation(fakeGeo);
    assert.equal(res.ok, true);
    assert.deepEqual(
        {
            latitude: res.location.latitude,
            longitude: res.location.longitude,
            accuracyM: res.location.accuracyM,
            source: res.location.source,
            selectionMethod: res.location.selectionMethod,
        },
        {
            latitude: 19.076043,
            longitude: 72.877712,
            accuracyM: 18,
            source: "GPS",
            selectionMethod: "GPS",
        },
    );
    assert.equal(formatLocationSourceLabel(res.location.source, res.location.selectionMethod), "Device GPS");
});

test("GPS permission denied, unsupported, and timeout return explicit non-blocking fallbacks", async () => {
    const unsupported = await resolveBrowserGeolocation(undefined);
    assert.equal(unsupported.ok, false);
    assert.equal(unsupported.code, "UNSUPPORTED");
    assert.match(unsupported.message, /map|manually/i);

    const denied = await resolveBrowserGeolocation({
        getCurrentPosition(_s, error) {
            error({ code: 1 });
        },
    });
    assert.equal(denied.ok, false);
    assert.equal(denied.code, "PERMISSION_DENIED");
    assert.match(denied.message, /denied/i);

    const unavailable = await resolveBrowserGeolocation({
        getCurrentPosition(_s, error) {
            error({ code: 2 });
        },
    });
    assert.equal(unavailable.ok, false);
    assert.equal(unavailable.code, "POSITION_UNAVAILABLE");

    const timedOut = await resolveBrowserGeolocation({
        getCurrentPosition(_s, error) {
            error({ code: 3 });
        },
    });
    assert.equal(timedOut.ok, false);
    assert.equal(timedOut.code, "TIMEOUT");
    assert.match(timedOut.message, /timed out/i);
});

test("manual map pin click, pin move, and manual lat/lng entry work cleanly and reject invalid or text-only input", () => {
    const mapClick1 = buildManualPinLocation(19.1234567, 72.9876543, "MAP_PIN");
    assert.equal(mapClick1.ok, true);
    assert.equal(mapClick1.location.latitude, 19.123457);
    assert.equal(mapClick1.location.longitude, 72.987654);
    assert.equal(mapClick1.location.source, "MANUAL");
    assert.equal(
        formatLocationSourceLabel(mapClick1.location.source, mapClick1.location.selectionMethod),
        "Manual Map Pin",
    );

    // Moving the pin produces updated coordinates
    const movedPin = buildManualPinLocation(19.222222, 72.888888, "MAP_PIN");
    assert.equal(movedPin.ok, true);
    assert.equal(movedPin.location.latitude, 19.222222);

    // Direct manual coordinate entry
    const manualInput = buildManualPinLocation("28.6139", "77.2090", "MANUAL_INPUT");
    assert.equal(manualInput.ok, true);
    assert.equal(
        formatLocationSourceLabel(manualInput.location.source, manualInput.location.selectionMethod),
        "Manual Coordinates",
    );

    // Invalid coordinates & text-only substitutes are strictly rejected
    assert.equal(validateReportLocation({ latitude: null, longitude: null }).valid, false);
    assert.equal(validateReportLocation({ latitude: 91, longitude: 72 }).valid, false);
    assert.equal(validateReportLocation({ latitude: 19, longitude: -181 }).valid, false);
    assert.equal(buildManualPinLocation("Dadar East", "Near station").ok, false);
});

test("emergency levels expose IMMEDIATE, URGENT, and STANDARD with legacy draft normalization", () => {
    assert.equal(EMERGENCY_LEVELS.IMMEDIATE.value, "IMMEDIATE");
    assert.equal(EMERGENCY_LEVELS.URGENT.value, "URGENT");
    assert.equal(EMERGENCY_LEVELS.STANDARD.value, "STANDARD");
    assert.equal(normalizeEmergencySelection("yes"), "IMMEDIATE");
    assert.equal(normalizeEmergencySelection("no"), "STANDARD");
    assert.equal(normalizeEmergencySelection("urgent"), "URGENT");
    assert.equal(normalizeEmergencySelection(""), null);
});

test("idempotency keys are unique and signed URL expiry check detects past or near-expiry timestamps", () => {
    const k1 = createReportIdempotencyKey();
    const k2 = createReportIdempotencyKey();
    assert.notEqual(k1, k2);
    assert.match(k1, /^rep-[A-Za-z0-9._:-]+$/);

    const now = Date.now();
    assert.equal(isSignedUrlExpired(new Date(now - 10_000).toISOString(), now), true);
    assert.equal(isSignedUrlExpired(new Date(now + 1000).toISOString(), now, 5000), true);
    assert.equal(isSignedUrlExpired(new Date(now + 120_000).toISOString(), now, 5000), false);
    assert.equal(isSignedUrlExpired(null, now), true);
});

test("GPS retries network accuracy when high-accuracy times out and flags coarse fixes as approximate", async () => {
    const seenOptions = [];
    const fallbackGeo = {
        getCurrentPosition(success, error, opts) {
            seenOptions.push(opts);
            if (opts?.enableHighAccuracy) {
                error({ code: 3 });
                return;
            }
            success({ coords: { latitude: 19.218331, longitude: 72.978089, accuracy: 4500 } });
        },
    };
    const res = await resolveBrowserGeolocation(fallbackGeo);
    assert.equal(res.ok, true);
    assert.equal(seenOptions.length, 2);
    assert.equal(seenOptions[0].enableHighAccuracy, true);
    assert.equal(seenOptions[1].enableHighAccuracy, false);
    assert.equal(res.location.isApproximate, true);
    assert.equal(res.location.accuracyM, 4500);
});

test("Report.jsx, Layout.jsx, L1Dispatch.jsx, DispatchMap.jsx, and CaseDetails.jsx integrate auto-GPS, auto-sync, SVG map pin, Leaflet picker, 3 emergency levels, Idempotency-Key, and signed evidence viewer", () => {
    const reportSrc = readFileSync(resolve(process.cwd(), "src/pages/Report.jsx"), "utf8");
    const layoutSrc = readFileSync(resolve(process.cwd(), "src/components/Layout.jsx"), "utf8");
    const l1DispatchSrc = readFileSync(resolve(process.cwd(), "src/pages/l1/L1Dispatch.jsx"), "utf8");
    const dispatchMapSrc = readFileSync(
        resolve(process.cwd(), "src/components/dispatch/DispatchMap.jsx"),
        "utf8",
    );
    const detailsSrc = readFileSync(resolve(process.cwd(), "src/pages/CaseDetails.jsx"), "utf8");
    const apiSrc = readFileSync(resolve(process.cwd(), "src/lib/api.js"), "utf8");

    assert.match(layoutSrc, /resolveBrowserGeolocation/);
    assert.match(layoutSrc, /updateResponderLocation/);
    assert.match(l1DispatchSrc, /autoSave=\{online\}/);
    assert.match(reportSrc, /resolveBrowserGeolocation/);
    assert.doesNotMatch(dispatchMapSrc, /glyph:\s*"!"/);
    assert.match(dispatchMapSrc, /<svg[^>]*viewBox="0 0 32 42"/);
    assert.doesNotMatch(reportSrc, /openstreetmap\.org\/export\/embed\.html/i);
    assert.match(reportSrc, /DispatchMap/);
    assert.match(reportSrc, /LocationPickerControl/);
    assert.match(reportSrc, /createCaseReport/);
    assert.match(reportSrc, /uploadCaseEvidence/);
    assert.match(reportSrc, /URGENT/);
    assert.match(reportSrc, /IMMEDIATE/);
    assert.match(reportSrc, /STANDARD/);

    assert.match(apiSrc, /Idempotency-Key/);
    assert.match(apiSrc, /getCaseEvidence/);

    assert.match(detailsSrc, /getCaseEvidence/);
    assert.match(detailsSrc, /signed_url/);
    assert.match(detailsSrc, /refresh-evidence-btn/);
    assert.match(detailsSrc, /Secure link expired or unavailable/);
});
