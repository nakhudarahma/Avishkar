export const GOOGLE_CLIENT_ID = (process.env.REACT_APP_GOOGLE_CLIENT_ID || "").trim();

const GSI_SCRIPT_SRC = "https://accounts.google.com/gsi/client";
let scriptPromise = null;

export function loadGoogleIdentityScript() {
    if (typeof window === "undefined") {
        return Promise.reject(new Error("Google Sign-In requires a browser environment."));
    }
    if (window.google?.accounts?.id) {
        return Promise.resolve(window.google.accounts.id);
    }
    if (scriptPromise) {
        return scriptPromise;
    }

    scriptPromise = new Promise((resolve, reject) => {
        const timeoutId = window.setTimeout(() => {
            scriptPromise = null;
            reject(new Error("Timed out loading Google Sign-In. Check your network connection."));
        }, 12000);

        const cleanup = () => window.clearTimeout(timeoutId);

        const existing = document.querySelector(`script[src="${GSI_SCRIPT_SRC}"]`);
        if (existing) {
            if (window.google?.accounts?.id) {
                cleanup();
                resolve(window.google.accounts.id);
                return;
            }
            existing.addEventListener(
                "load",
                () => {
                    cleanup();
                    if (window.google?.accounts?.id) resolve(window.google.accounts.id);
                    else reject(new Error("Google Identity Services did not initialize."));
                },
                { once: true },
            );
            existing.addEventListener(
                "error",
                () => {
                    cleanup();
                    scriptPromise = null;
                    reject(new Error("Failed to load Google Sign-In script."));
                },
                { once: true },
            );
            return;
        }

        const script = document.createElement("script");
        script.src = GSI_SCRIPT_SRC;
        script.async = true;
        script.defer = true;
        script.onload = () => {
            cleanup();
            if (window.google?.accounts?.id) {
                resolve(window.google.accounts.id);
            } else {
                scriptPromise = null;
                reject(new Error("Google Identity Services did not initialize."));
            }
        };
        script.onerror = () => {
            cleanup();
            scriptPromise = null;
            reject(new Error("Unable to load Google Sign-In. Allow accounts.google.com and retry."));
        };
        document.head.appendChild(script);
    });

    return scriptPromise;
}
