import React, { createContext, useContext, useEffect, useState } from "react";

/**
 * Developer-only role switcher. UI-only, NOT wired to auth or backend permissions.
 * Determines which set of routes and navigation items the shell renders.
 * Remove before production.
 */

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
    roles: ROLES,
});

export function RoleProvider({ children }) {
    // In-memory only: reload restores default role.
    const [role, setRoleState] = useState("citizen");

    return (
        <RoleContext.Provider value={{ role, setRole: setRoleState, roles: ROLES }}>
            {children}
        </RoleContext.Provider>
    );
}

export const useRole = () => useContext(RoleContext);
export { ROLES };
