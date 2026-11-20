import React, { useEffect, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { toast } from "sonner";
import {
    Stethoscope,
    ShieldCheck,
    ArrowRight,
    Lock,
    XCircle,
    ArrowLeft,
} from "lucide-react";
import { useRole } from "@/lib/role";
import { checkLevel3Invitation } from "@/lib/checkLevel3Invitation";

function GoogleIcon() {
    return (
        <svg className="h-5 w-5 shrink-0" viewBox="0 0 24 24" aria-hidden="true">
            <path
                fill="#4285F4"
                d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"
            />
            <path
                fill="#34A853"
                d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"
            />
            <path
                fill="#FBBC05"
                d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.06H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.94l2.85-2.22.81-.63z"
            />
            <path
                fill="#EA4335"
                d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.06l3.66 2.84c.87-2.6 3.3-4.52 6.16-4.52z"
            />
        </svg>
    );
}

export default function L3Login() {
    const navigate = useNavigate();
    const [searchParams] = useSearchParams();
    const { setRole } = useRole();

    const [isSubmitting, setIsSubmitting] = useState(false);
    const [notInvited, setNotInvited] = useState(searchParams.get("not-invited") === "1");

    useEffect(() => {
        if (searchParams.get("not-invited") === "1") setNotInvited(true);
    }, [searchParams]);

    const handleMockGoogleSignIn = async () => {
        setNotInvited(false);
        setIsSubmitting(true);

        let result;
        try {
            // TODO: BACKEND: replace checkLevel3Invitation with the real call that checks the signed-in Google email against the NGO invitation list.
            result = await checkLevel3Invitation();
        } catch {
            result = null;
        } finally {
            setIsSubmitting(false);
        }

        if (result && result.invited === true) {
            setRole("pcrn_l3");
            toast.success("Signed in. Level 3 access granted.");
            navigate("/l3");
            return;
        }

        setNotInvited(true);
    };

    return (
        <div className="min-h-[85vh] flex items-center justify-center px-4 py-8 sm:px-6 lg:px-8">
            <div className="w-full max-w-md space-y-6">
                {/* Header Badge & Title */}
                <div className="text-center space-y-2 pb-1">
                    <div className="inline-flex items-center gap-2 rounded-full border border-primary/20 bg-primary/10 px-3.5 py-1 text-xs font-semibold text-primary">
                        <Stethoscope className="h-3.5 w-3.5" />
                        Level 3 Professional Portal
                    </div>
                    <h1 className="font-display text-2xl sm:text-3xl font-bold tracking-tight text-foreground">
                        Level 3 Sign In
                    </h1>
                    <p className="text-xs sm:text-sm text-secondary leading-normal">
                        For Child Welfare Professionals, Medical Experts, Legal Advisors & NGO Partners
                    </p>
                </div>

                {/* NGO Invitation Notice Box */}
                <div className="rounded-2xl border border-primary/30 bg-primary/10 p-5 sm:p-6 space-y-3 shadow-sm">
                    <div className="flex items-center gap-2.5 text-primary font-bold text-xs uppercase tracking-wider">
                        <ShieldCheck className="h-4 w-4 text-primary shrink-0" />
                        <span>NGO invitation required</span>
                    </div>
                    <p className="text-xs sm:text-sm text-secondary leading-relaxed">
                        Sign in with the Google account your NGO sent the invitation to. Signing in will verify you and give you access to your assigned cases.
                    </p>
                </div>

                {/* Inline not-invited message */}
                {notInvited && (
                    <div
                        data-testid="l3-not-invited-alert"
                        className="rounded-2xl border border-emergency/30 bg-emergency/10 p-4 flex items-start gap-3 text-xs text-emergency shadow-sm"
                    >
                        <XCircle className="h-5 w-5 shrink-0 mt-0.5" />
                        <p className="leading-relaxed text-emergency/90">
                            This email hasn't been invited. Contact your NGO administrator.
                        </p>
                    </div>
                )}

                {/* Card Container */}
                <div className="rounded-2xl border border-border bg-card p-6 shadow-xl space-y-4">
                    {!notInvited && (
                        <button
                            type="button"
                            onClick={handleMockGoogleSignIn}
                            disabled={isSubmitting}
                            data-testid="l3-google-signin-btn"
                            className="group inline-flex w-full items-center justify-center gap-3 rounded-full bg-primary px-6 py-3.5 text-sm font-semibold text-primary-foreground shadow-lg shadow-primary/20 transition-all duration-200 hover:-translate-y-0.5 hover:bg-primary-hover hover:shadow-xl hover:shadow-primary/30 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-card active:translate-y-0 active:scale-[0.99] disabled:cursor-not-allowed disabled:opacity-60 disabled:hover:translate-y-0"
                        >
                            <span className="grid h-7 w-7 shrink-0 place-items-center rounded-full bg-white ring-1 ring-black/5">
                                <GoogleIcon />
                            </span>
                            <span>{isSubmitting ? "Please wait…" : "Sign in with Invited Google Account"}</span>
                            <ArrowRight className="h-4 w-4 -translate-x-1 opacity-0 transition-all group-hover:translate-x-0 group-hover:opacity-100" />
                        </button>
                    )}

                    {/* Confidentiality Footer Note */}
                    <div className="rounded-xl border border-border bg-background p-3 flex items-start gap-2 text-xs text-muted">
                        <Lock className="h-3.5 w-3.5 text-primary shrink-0 mt-0.5" />
                        <span>Professional credentials and sensitive case evidence are protected under Level 3 authorization protocols.</span>
                    </div>
                </div>

                {/* Help text */}
                <div className="text-center text-xs text-muted space-y-2">
                    {notInvited && (
                        <div>
                            <Link
                                to="/login"
                                data-testid="l3-back-to-login"
                                className="inline-flex items-center gap-1.5 text-sm text-primary hover:underline"
                            >
                                <ArrowLeft className="h-3.5 w-3.5" /> Back
                            </Link>
                        </div>
                    )}
                    <p>
                        Haven't received an invitation yet? Contact your NGO administrator.
                    </p>
                </div>
            </div>
        </div>
    );
}
