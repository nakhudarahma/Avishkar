import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
    canAccessRoute,
    getDefaultPathForRole,
    getEffectiveRoles,
    isProfileOnboarded,
} from "../authGuards.js";

describe("frontend route guards and session helpers", () => {
    it("redirects unauthenticated access to /login across protected portals", () => {
        for (const allowedRoles of [null, ["pcrn_l1"], ["pcrn_l2"], ["pcrn_l3"], ["ngo"]]) {
            assert.deepEqual(
                canAccessRoute({ authenticated: false, profile: null, allowedRoles }),
                { allowed: false, reason: "unauthenticated", redirectTo: "/login" },
            );
        }
    });

    it("blocks citizens from accessing L1, L2, L3, and NGO dashboards", () => {
        const citizenProfile = { id: "u-1", role: "citizen", roles: ["citizen"] };
        for (const allowedRoles of [["pcrn_l1"], ["pcrn_l2"], ["pcrn_l3"], ["ngo"]]) {
            assert.deepEqual(
                canAccessRoute({ authenticated: true, profile: citizenProfile, allowedRoles }),
                { allowed: false, reason: "forbidden", redirectTo: "/" },
            );
        }
        assert.deepEqual(
            canAccessRoute({ authenticated: true, profile: citizenProfile, allowedRoles: null }),
            { allowed: true, reason: null, redirectTo: null },
        );
    });

    it("allows approved L1 responders into /l1 but blocks /l2, /l3, and /ngo", () => {
        const l1Profile = { id: "u-2", role: "pcrn_l1", roles: ["pcrn_l1", "citizen"] };
        assert.deepEqual(
            canAccessRoute({ authenticated: true, profile: l1Profile, allowedRoles: ["pcrn_l1"] }),
            { allowed: true, reason: null, redirectTo: null },
        );
        for (const allowedRoles of [["pcrn_l2"], ["pcrn_l3"], ["ngo"]]) {
            assert.deepEqual(
                canAccessRoute({ authenticated: true, profile: l1Profile, allowedRoles }),
                { allowed: false, reason: "forbidden", redirectTo: "/l1" },
            );
        }
        assert.equal(getDefaultPathForRole("pcrn_l1"), "/l1");
        assert.deepEqual(getEffectiveRoles(l1Profile), ["pcrn_l1", "citizen"]);
    });

    it("detects persisted onboarding completeness for multi-device login", () => {
        assert.equal(
            isProfileOnboarded({ mobile: "+919876543210", city: "Mumbai", state: "Maharashtra" }),
            true,
        );
        assert.equal(
            isProfileOnboarded({ mobile: null, city: null, state: null }),
            false,
        );
        assert.equal(isProfileOnboarded(null), false);
    });
});
