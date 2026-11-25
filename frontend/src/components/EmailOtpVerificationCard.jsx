import React, { useEffect, useState } from "react";
import { Mail, RefreshCw, ShieldCheck, ArrowLeft, Loader2, AlertCircle } from "lucide-react";
import {
    formatCountdownSeconds,
    getRemainingSeconds,
    isValidSixDigitOtp,
    sanitizeOtpInput,
} from "@/lib/otpHelpers";

export default function EmailOtpVerificationCard({
    challenge,
    onVerify,
    onResend,
    onRestart,
    submitting = false,
    darkCard = false,
}) {
    const [otpCode, setOtpCode] = useState("");
    const [errorMessage, setErrorMessage] = useState("");
    const [resending, setResending] = useState(false);
    const [nowMs, setNowMs] = useState(() => Date.now());

    useEffect(() => {
        setErrorMessage("");
        setOtpCode("");
    }, [challenge?.challenge_token]);

    useEffect(() => {
        const timer = window.setInterval(() => setNowMs(Date.now()), 1000);
        return () => window.clearInterval(timer);
    }, []);

    const expiresInSecs = getRemainingSeconds(challenge?.expires_at, nowMs);
    const resendInSecs = getRemainingSeconds(challenge?.resend_after, nowMs);
    const isExpired = Boolean(challenge?.expires_at) && expiresInSecs <= 0;
    const resendsRemaining =
        challenge?.resends_remaining != null ? Number(challenge.resends_remaining) : 3;

    const handleChange = (e) => {
        setOtpCode(sanitizeOtpInput(e.target.value));
        if (errorMessage) setErrorMessage("");
    };

    const handlePaste = (e) => {
        const pasted = e.clipboardData?.getData("text") || "";
        const sanitized = sanitizeOtpInput(pasted);
        if (sanitized) {
            e.preventDefault();
            setOtpCode(sanitized);
            if (errorMessage) setErrorMessage("");
        }
    };

    const handleSubmit = async (e) => {
        e.preventDefault();
        if (isExpired) {
            setErrorMessage("Verification code expired. Request a new code or switch account.");
            return;
        }
        if (!isValidSixDigitOtp(otpCode)) {
            setErrorMessage("Enter the 6-digit verification code sent to your email.");
            return;
        }
        setErrorMessage("");
        try {
            await onVerify(otpCode);
        } catch (err) {
            setErrorMessage(err?.message || "Invalid verification code.");
        }
    };

    const handleResendClick = async () => {
        if (resending || resendInSecs > 0 || resendsRemaining <= 0) return;
        setResending(true);
        setErrorMessage("");
        try {
            await onResend();
            setOtpCode("");
        } catch (err) {
            setErrorMessage(err?.message || "Unable to resend verification code.");
        } finally {
            setResending(false);
        }
    };

    return (
        <div
            data-testid="email-otp-verification-card"
            className="space-y-4"
        >
            <div className="space-y-1.5 text-center">
                <div
                    className={
                        darkCard
                            ? "mx-auto grid h-11 w-11 place-items-center rounded-2xl bg-primary/25 text-primary ring-1 ring-primary/40"
                            : "mx-auto grid h-11 w-11 place-items-center rounded-2xl bg-soft-teal text-primary"
                    }
                >
                    <Mail className="h-5 w-5" />
                </div>
                <h2
                    className={
                        darkCard
                            ? "font-display text-xl font-bold tracking-tight text-white"
                            : "font-display text-xl font-bold tracking-tight text-foreground"
                    }
                >
                    Check your email for a 6-digit code
                </h2>
                <p
                    className={
                        darkCard
                            ? "text-xs leading-relaxed text-white/80"
                            : "text-xs leading-relaxed text-secondary"
                    }
                >
                    We sent a single-use 6-digit verification code to your Google email{" "}
                    <span
                        data-testid="otp-masked-email"
                        className={darkCard ? "font-semibold text-white" : "font-semibold text-foreground"}
                    >
                        {challenge?.masked_email || "your Gmail"}
                    </span>
                    . Enter it below to complete sign-in.
                </p>
                {challenge?.account_linking_pending && (
                    <div
                        data-testid="otp-account-linking-notice"
                        className={
                            darkCard
                                ? "mt-2 rounded-xl border border-primary/40 bg-primary/15 px-3 py-2 text-[11px] leading-relaxed text-white/90"
                                : "mt-2 rounded-xl border border-primary/30 bg-primary/10 px-3 py-2 text-[11px] leading-relaxed text-foreground"
                        }
                    >
                        Verifying this code will securely link your existing NIRIKSHAN account to Google while
                        preserving your profile, roles, and case history.
                    </div>
                )}
            </div>

            <form onSubmit={handleSubmit} className="space-y-3" data-testid="email-otp-form">
                <div>
                    <label
                        htmlFor="otp-code-input"
                        className={darkCard ? "sr-only" : "sr-only"}
                    >
                        6-digit verification code
                    </label>
                    <input
                        id="otp-code-input"
                        type="text"
                        inputMode="numeric"
                        autoComplete="one-time-code"
                        maxLength={6}
                        value={otpCode}
                        onChange={handleChange}
                        onPaste={handlePaste}
                        disabled={submitting}
                        placeholder="000000"
                        data-testid="otp-code-input"
                        className={
                            darkCard
                                ? "w-full rounded-2xl border border-white/25 bg-white/10 px-4 py-3 text-center font-mono text-2xl font-bold tracking-[0.45em] text-white placeholder:text-white/35 focus:outline-none focus:ring-2 focus:ring-primary"
                                : "w-full rounded-2xl border border-border bg-background px-4 py-3 text-center font-mono text-2xl font-bold tracking-[0.45em] text-foreground placeholder:text-muted focus:outline-none focus:ring-2 focus:ring-primary"
                        }
                    />
                </div>

                <div
                    className={
                        darkCard
                            ? "flex items-center justify-between text-[11px] text-white/75"
                            : "flex items-center justify-between text-[11px] text-muted"
                    }
                >
                    <span data-testid="otp-expiry-countdown">
                        {isExpired ? (
                            <span className="font-semibold text-emergency">Code expired</span>
                        ) : (
                            <>Expires in {formatCountdownSeconds(expiresInSecs)}</>
                        )}
                    </span>
                    <span>
                        {resendsRemaining > 0
                            ? `${resendsRemaining} resend${resendsRemaining === 1 ? "" : "s"} left`
                            : "Max resends reached"}
                    </span>
                </div>

                {errorMessage && (
                    <div
                        role="alert"
                        data-testid="otp-error-alert"
                        className="flex items-start gap-2 rounded-xl border border-emergency/40 bg-emergency/15 px-3 py-2 text-xs text-emergency"
                    >
                        <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
                        <span>{errorMessage}</span>
                    </div>
                )}

                <button
                    type="submit"
                    disabled={submitting || !isValidSixDigitOtp(otpCode) || isExpired}
                    data-testid="otp-verify-submit-btn"
                    className="inline-flex w-full items-center justify-center gap-2 rounded-full bg-primary hover:bg-primary-hover text-primary-foreground px-4 py-2.5 text-sm font-semibold transition-colors disabled:opacity-50"
                >
                    {submitting ? (
                        <>
                            <Loader2 className="h-4 w-4 animate-spin" /> Verifying…
                        </>
                    ) : (
                        <>
                            <ShieldCheck className="h-4 w-4" /> Verify OTP &amp; Continue
                        </>
                    )}
                </button>
            </form>

            <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-xs">
                <button
                    type="button"
                    onClick={handleResendClick}
                    disabled={resending || resendInSecs > 0 || resendsRemaining <= 0 || submitting}
                    data-testid="otp-resend-btn"
                    className={
                        darkCard
                            ? "inline-flex items-center gap-1.5 font-medium text-white/85 hover:text-white disabled:opacity-50"
                            : "inline-flex items-center gap-1.5 font-medium text-primary hover:underline disabled:opacity-50"
                    }
                >
                    <RefreshCw className={`h-3.5 w-3.5 ${resending ? "animate-spin" : ""}`} />
                    {resending
                        ? "Sending…"
                        : resendInSecs > 0
                          ? `Resend in ${resendInSecs}s`
                          : "Resend OTP"}
                </button>

                <button
                    type="button"
                    onClick={onRestart}
                    disabled={submitting}
                    data-testid="otp-change-account-btn"
                    className={
                        darkCard
                            ? "inline-flex items-center gap-1 font-medium text-white/75 hover:text-white underline-offset-4 hover:underline"
                            : "inline-flex items-center gap-1 font-medium text-secondary hover:text-foreground underline-offset-4 hover:underline"
                    }
                >
                    <ArrowLeft className="h-3.5 w-3.5" /> Change account
                </button>
            </div>
        </div>
    );
}
