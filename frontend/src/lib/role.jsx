import React, { createContext, useCallback, useContext, useEffect, useState } from "react";
import { getAccessToken, getRefreshToken, logoutSession, restoreSession } from "@/lib/api";
import { getEffectiveRoles } from "@/lib/authGuards";

const ROLES = [
    { id: "citizen", label: "Citizen", basePath: "/" },
    { id: "pcrn_l1", label: "Level 1", basePath: "/l1" },
    { id: "pcrn_l2", label: "Level 2", basePath: "/l2" },
    { id: "pcrn_l3", label: "Level 3", basePath: "/l3" },
    { id: "ngo", label: "NGO", basePath: "/ngo" },
];

const RoleContext = createContext({
    role: "citizen",
    setRole: () => {},
    profile: null,
    setProfile: () => {},
    authStatus: "unauthenticated",
    signOut: async () => {},
    refreshProfile: async () => null,
    roles: ROLES,
});

const ACTIVE_ROLE_KEY = "nirikshan_active_role";

function readStoredProfile() {
    try {
        if (!getAccessToken() && !getRefreshToken()) return null;
        return JSON.parse(window.sessionStorage.getItem("nirikshan_profile") || "null");
    } catch {
        return null;
    }
}

function readStoredActiveRole(profile) {
    if (!profile) return "citizen";
    try {
        const stored = window.sessionStorage.getItem(ACTIVE_ROLE_KEY);
        const allowed = getEffectiveRoles(profile);
        if (stored && (allowed.includes(stored) || allowed.includes("admin"))) {
            return stored;
        }
    } catch { /* ignore storage errors */ }
    return profile.role || "citizen";
}

export function RoleProvider({ children }) {
    const initialProfile = readStoredProfile();
    const hasSessionToken = Boolean(getAccessToken() || getRefreshToken());

    const [profile, setProfileState] = useState(initialProfile);
    const [role, setRoleState] = useState(() => readStoredActiveRole(initialProfile));
    const [authStatus, setAuthStatus] = useState(() =>
        hasSessionToken ? "loading" : "unauthenticated",
    );

    const setProfile = useCallback((nextProfile, preferredRole = null) => {
        setProfileState(nextProfile);
        if (nextProfile) {
            setAuthStatus("authenticated");
            const allowed = getEffectiveRoles(nextProfile);
            setRoleState((prev) => {
                if (preferredRole && (allowed.includes(preferredRole) || allowed.includes("admin"))) {
                    try { window.sessionStorage.setItem(ACTIVE_ROLE_KEY, preferredRole); } catch {}
                    return preferredRole;
                }
                const stored = readStoredActiveRole(nextProfile);
                if (prev && (allowed.includes(prev) || allowed.includes("admin"))) {
                    return stored && stored !== "citizen" && allowed.includes(stored) ? stored : prev;
                }
                return stored || nextProfile.role || "citizen";
            });
        } else {
            setAuthStatus("unauthenticated");
            setRoleState("citizen");
            try { window.sessionStorage.removeItem(ACTIVE_ROLE_KEY); } catch {}
        }
    }, []);

    // Never allow client-side role switching to a role the authenticated user does not hold.
    const setRole = useCallback(
        (nextRole) => {
            if (!nextRole) {
                setRoleState("citizen");
                try { window.sessionStorage.removeItem(ACTIVE_ROLE_KEY); } catch {}
                return;
            }
            if (!profile) return;
            const allowed = getEffectiveRoles(profile);
            if (allowed.includes(nextRole) || allowed.includes("admin")) {
                setRoleState(nextRole);
                try { window.sessionStorage.setItem(ACTIVE_ROLE_KEY, nextRole); } catch {}
            }
        },
        [profile],
    );

    const refreshProfile = useCallback(async () => {
        const restored = await restoreSession();
        if (restored) {
            setProfile(restored);
            return restored;
        }
        setProfile(null);
        return null;
    }, [setProfile]);

    const signOut = useCallback(async () => {
        await logoutSession();
        setProfile(null);
    }, [setProfile]);

    useEffect(() => {
        let active = true;
        if (getAccessToken() || getRefreshToken()) {
            restoreSession().then((restored) => {
                if (!active) return;
                if (restored) {
                    setProfile(restored);
                } else {
                    setProfile(null);
                }
            });
        } else {
            setAuthStatus("unauthenticated");
        }

        const handleExpired = () => {
            if (!active) return;
            setProfile(null);
        };
        window.addEventListener("nirikshan:auth-expired", handleExpired);
        return () => {
            active = false;
            window.removeEventListener("nirikshan:auth-expired", handleExpired);
        };
    }, [setProfile]);

    return (
        <RoleContext.Provider
            value={{
                role,
                setRole,
                profile,
                setProfile,
                authStatus,
                signOut,
                refreshProfile,
                roles: ROLES,
            }}
        >
            {children}
        </RoleContext.Provider>
    );
}

export const useRole = () => useContext(RoleContext);
export { ROLES };
