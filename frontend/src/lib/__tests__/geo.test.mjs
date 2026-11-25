import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
    DISPATCH_RADIUS_STEPS_M,
    parseCoordinate,
    isValidCoordinates,
    haversineDistanceMeters,
    formatDistance,
    isLocationStale,
    formatLocationAge,
    formatCoordinates,
} from "../geo.js";

describe("frontend dispatch geo utilities", () => {
    it("exposes progressive radius stages matching database foundation", () => {
        assert.deepEqual(DISPATCH_RADIUS_STEPS_M, [1000, 2000, 5000, 10000]);
    });

    it("validates latitude/longitude bounds and rejects missing or malformed values", () => {
        assert.equal(parseCoordinate(" 19.076 "), 19.076);
        assert.equal(parseCoordinate(""), null);
        assert.equal(parseCoordinate(null), null);
        assert.equal(parseCoordinate("not-a-number"), null);

        assert.equal(isValidCoordinates(19.076, 72.8777), true);
        assert.equal(isValidCoordinates(-90, 180), true);
        assert.equal(isValidCoordinates(90.01, 72.8777), false);
        assert.equal(isValidCoordinates(19.076, -180.5), false);
        assert.equal(isValidCoordinates(null, 72.8777), false);
        assert.equal(isValidCoordinates(undefined, undefined), false);
    });

    it("computes accurate Haversine distances and formats meters/kilometers", () => {
        assert.equal(haversineDistanceMeters(19.076, 72.8777, 19.076, 72.8777), 0);

        const approx1KmNorth = haversineDistanceMeters(19.076, 72.8777, 19.085, 72.8777);
        assert.ok(approx1KmNorth > 990 && approx1KmNorth < 1015, `expected ~1000m, got ${approx1KmNorth}`);

        assert.equal(haversineDistanceMeters(null, 72.8, 19.0, 72.8), null);
        assert.equal(formatDistance(850), "850 m");
        assert.equal(formatDistance(2500), "2.50 km");
        assert.equal(formatDistance(null), "Distance unavailable");
        assert.equal(formatCoordinates(19.076, 72.8777), "19.07600, 72.87770");
        assert.equal(formatCoordinates(null, 72.8777), "Coordinates unavailable");
    });

    it("flags missing, invalid, and expired responder locations as stale", () => {
        assert.equal(isLocationStale(null, 15), true);
        assert.equal(isLocationStale("invalid-date", 15), true);

        const freshIso = new Date(Date.now() - 2 * 60 * 1000).toISOString();
        const staleIso = new Date(Date.now() - 25 * 60 * 1000).toISOString();
        assert.equal(isLocationStale(freshIso, 15), false);
        assert.equal(isLocationStale(staleIso, 15), true);
        assert.equal(formatLocationAge(null), "Never updated");
    });
});
