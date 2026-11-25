const PENDING_OTP_STORAGE_KEY = "nirikshan_pending_otp_challenge";

export function sanitizeOtpInput(raw) {
    return String(raw || "")
        .replace(/\D/g, "")
        .slice(0, 6);
}

export function isValidSixDigitOtp(code) {
    return /^\d{6}$/.test(String(code || ""));
}

export function getRemainingSeconds(isoTimestamp, nowMs = Date.now()) {
    if (!isoTimestamp) return 0;
    const targetMs = new Date(isoTimestamp).getTime();
    if (!Number.isFinite(targetMs)) return 0;
    return Math.max(0, Math.ceil((targetMs - nowMs) / 1000));
}

export function formatCountdownSeconds(totalSeconds) {
    const secs = Math.max(0, Math.floor(Number(totalSeconds) || 0));
    const mins = Math.floor(secs / 60);
    const rem = secs % 60;
    return `${String(mins).padStart(2, "0")}:${String(rem).padStart(2, "0")}`;
}

export function savePendingOtpChallenge(challenge) {
    if (typeof window === "undefined" || !challenge?.challenge_token) return;
    // Persists ONLY opaque non-secret metadata; never stores an OTP code.
    const safeMetadata = {
        otp_required: true,
        challenge_token: String(challenge.challenge_token),
        masked_email: String(challenge.masked_email || ""),
        expires_at: challenge.expires_at || null,
        resend_after: challenge.resend_after || null,
        max_attempts: Number(challenge.max_attempts || 5),
        max_resends: Number(challenge.max_resends || 3),
        resends_remaining:
            challenge.resends_remaining != null ? Number(challenge.resends_remaining) : 3,
        operation: challenge.operation || "GOOGLE_AUTH",
    };
    try {
        window.sessionStorage.setItem(PENDING_OTP_STORAGE_KEY, JSON.stringify(safeMetadata));
    } catch {
        // Ignore storage restrictions
    }
}

export function loadPendingOtpChallenge(nowMs = Date.now()) {
    if (typeof window === "undefined") return null;
    try {
        const raw = window.sessionStorage.getItem(PENDING_OTP_STORAGE_KEY);
        if (!raw) return null;
        const parsed = JSON.parse(raw);
        if (!parsed?.challenge_token) {
            window.sessionStorage.removeItem(PENDING_OTP_STORAGE_KEY);
            return null;
        }
        if (parsed.expires_at && getRemainingSeconds(parsed.expires_at, nowMs) <= 0) {
            window.sessionStorage.removeItem(PENDING_OTP_STORAGE_KEY);
            return null;
        }
        return parsed;
    } catch {
        return null;
    }
}

export function clearPendingOtpChallenge() {
    if (typeof window === "undefined") return;
    try {
        window.sessionStorage.removeItem(PENDING_OTP_STORAGE_KEY);
    } catch {
        // Ignore storage restrictions
    }
}
