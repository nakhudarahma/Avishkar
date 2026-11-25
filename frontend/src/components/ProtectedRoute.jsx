import React, { useEffect } from "react";
import { Navigate, Outlet, useLocation } from "react-router-dom";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { getAccessToken } from "@/lib/api";
import { canAccessRoute } from "@/lib/authGuards";
import { useRole } from "@/lib/role";

export default function ProtectedRoute({
    allowedRoles = null,
    loginPath = "/login",
    children,
}) {
    const location = useLocation();
    const { authStatus, profile } = useRole();

    const decision =
        authStatus === "loading"
            ? { allowed: false, reason: "loading", redirectTo: null }
            : canAccessRoute({
                  authenticated: authStatus === "authenticated" && Boolean(getAccessToken()),
                  profile,
                  allowedRoles,
              });

    useEffect(() => {
        if (decision.reason === "forbidden") {
            toast.error("Access denied: your account does not have an approved role for this portal.", {
                id: "role-access-denied",
            });
        }
    }, [decision.reason]);

    if (authStatus === "loading") {
        return (
            <div
                data-testid="auth-session-loading"
                className="flex min-h-dvh w-full flex-col items-center justify-center gap-3 bg-background text-sm text-secondary"
            >
                <Loader2 className="h-6 w-6 animate-spin text-primary" />
                <span>Restoring session…</span>
            </div>
        );
    }

    if (!decision.allowed) {
        if (decision.reason === "unauthenticated") {
            return <Navigate to={loginPath} state={{ from: location.pathname }} replace />;
        }
        return <Navigate to={decision.redirectTo} replace />;
    }

    return children || <Outlet />;
}
