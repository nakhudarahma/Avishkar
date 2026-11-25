export const ROLE_BASE_PATHS = {
    citizen: "/",
    pcrn_l1: "/l1",
    pcrn_l2: "/l2",
    pcrn_l3: "/l3",
    ngo: "/ngo",
    admin: "/",
};

export function getDefaultPathForRole(role) {
    return ROLE_BASE_PATHS[role] || "/";
}

export function getEffectiveRoles(profile) {
    if (!profile) return [];
    const raw = Array.isArray(profile.roles) && profile.roles.length > 0
        ? profile.roles
        : profile.role
            ? [profile.role]
            : [];
    return [...new Set(raw.filter(Boolean))];
}

export function isProfileOnboarded(profile) {
    if (!profile) return false;
    return Boolean(profile.mobile && profile.city && profile.state);
}

export function canAccessRoute({ authenticated, profile, allowedRoles = null }) {
    if (!authenticated || !profile) {
        return { allowed: false, reason: "unauthenticated", redirectTo: "/login" };
    }

    if (Array.isArray(allowedRoles) && allowedRoles.length > 0) {
        const roles = getEffectiveRoles(profile);
        const permitted =
            roles.includes("admin") || allowedRoles.some((required) => roles.includes(required));
        if (!permitted) {
            return {
                allowed: false,
                reason: "forbidden",
                redirectTo: getDefaultPathForRole(profile.role),
            };
        }
    }

    return { allowed: true, reason: null, redirectTo: null };
}
