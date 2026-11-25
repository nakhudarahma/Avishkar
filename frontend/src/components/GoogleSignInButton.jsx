import React, { useEffect, useRef, useState } from "react";
import { Loader2 } from "lucide-react";
import { GOOGLE_CLIENT_ID, loadGoogleIdentityScript } from "@/lib/googleAuth";

export default function GoogleSignInButton({
    mode = "signin",
    disabled = false,
    onCredential,
    onError,
    testId = "google-auth-btn",
}) {
    const containerRef = useRef(null);
    const onCredentialRef = useRef(onCredential);
    const onErrorRef = useRef(onError);
    const [ready, setReady] = useState(false);
    const [loadError, setLoadError] = useState(null);

    onCredentialRef.current = onCredential;
    onErrorRef.current = onError;

    useEffect(() => {
        if (!GOOGLE_CLIENT_ID) return;
        let cancelled = false;

        loadGoogleIdentityScript()
            .then((gis) => {
                if (cancelled || !containerRef.current) return;

                gis.initialize({
                    client_id: GOOGLE_CLIENT_ID,
                    callback: (response) => {
                        if (response?.credential) {
                            onCredentialRef.current?.(response.credential);
                        } else {
                            onErrorRef.current?.(new Error("No credential returned by Google."));
                        }
                    },
                    ux_mode: "popup",
                    auto_select: false,
                });

                const measured = containerRef.current.clientWidth || 340;
                const buttonWidth = Math.max(240, Math.min(400, Math.round(measured)));

                containerRef.current.innerHTML = "";
                gis.renderButton(containerRef.current, {
                    type: "standard",
                    theme: "outline",
                    size: "large",
                    shape: "pill",
                    text: "continue_with",
                    width: buttonWidth,
                });

                setLoadError(null);
                setReady(true);
            })
            .catch((err) => {
                if (cancelled) return;
                const message = err?.message || "Unable to load Google Sign-In.";
                setLoadError(message);
                onErrorRef.current?.(err);
            });

        return () => {
            cancelled = true;
        };
    }, [mode]);

    if (!GOOGLE_CLIENT_ID) {
        return (
            <div
                data-testid={testId}
                className="w-full rounded-full border border-border/60 bg-muted/40 px-4 py-3 text-center text-xs text-muted-foreground"
            >
                Google Sign-In is not configured. Set REACT_APP_GOOGLE_CLIENT_ID.
            </div>
        );
    }

    if (loadError) {
        return (
            <div
                data-testid={testId}
                className="w-full rounded-2xl border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-center text-xs text-amber-200"
            >
                {loadError}
            </div>
        );
    }

    return (
        <div
            data-testid={testId}
            className={disabled ? "pointer-events-none opacity-60 transition-opacity" : "w-full"}
            aria-disabled={disabled}
        >
            {!ready && (
                <div className="mb-1 flex h-[44px] w-full items-center justify-center gap-2 rounded-full border border-white/20 bg-white/10 text-xs font-medium text-white/80">
                    <Loader2 className="h-4 w-4 animate-spin" />
                    <span>Loading Google Sign-In…</span>
                </div>
            )}
            <div
                ref={containerRef}
                className="flex min-h-[44px] w-full items-center justify-center overflow-hidden rounded-full"
            />
        </div>
    );
}
