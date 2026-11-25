import React, { useEffect, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { toast } from "sonner";
import {
    Stethoscope,
    ShieldCheck,
    Lock,
    XCircle,
    Clock,
    ArrowLeft,
    KeyRound,
    ArrowRight,
} from "lucide-react";
import { useRole } from "@/lib/role";
import {
    cancelEmailOtp,
    getAccessToken,
    getMyL3Invitations,
    resendEmailOtp,
    signInWithGoogle,
    verifyEmailOtp,
} from "@/lib/api";
import { loadPendingOtpChallenge } from "@/lib/otpHelpers";
import EmailOtpVerificationCard from "@/components/EmailOtpVerificationCard";
import GoogleSignInButton from "@/components/GoogleSignInButton";
import PrototypeDigiLockerBanner from "@/components/PrototypeDigiLockerBanner";
import { ToneBadge } from "@/components/StatusBadge";

export default function L3Login() {
    const navigate = useNavigate();
    const [searchParams] = useSearchParams();
    const { profile, authStatus, setRole, setProfile, signOut } = useRole();

    const [isSubmitting, setIsSubmitting] = useState(false);
    const [statusInfo, setStatusInfo] = useState(null);
    const [pendingOtp, setPendingOtp] = useState(() => loadPendingOtpChallenge());
    const [notInvited, setNotInvited] = useState(searchParams.get("not-invited") === "1");

    const inviteParam = searchParams.get("invite") || searchParams.get("token");

    useEffect(() => {
        if (inviteParam) {
            navigate(`/l3/invite?token=${encodeURIComponent(inviteParam)}`, { replace: true });
        }
    }, [inviteParam, navigate]);

    useEffect(() => {
        if (authStatus === "authenticated" && getAccessToken() && profile) {
            const roles = profile.roles || [profile.role];
            if (Array.isArray(roles) && roles.includes("pcrn_l3")) {
                setRole("pcrn_l3");
                navigate("/l3", { replace: true });
                return;
            }
            getMyL3Invitations()
                .then((data) => {
                    setStatusInfo({
                        email: profile.email,
                        invitations: Array.isArray(data?.invitations) ? data.invitations : [],
                        affiliations: Array.isArray(data?.affiliations) ? data.affiliations : [],
                    });
                })
                .catch(() => {
                    setStatusInfo({ email: profile.email, invitations: [], affiliations: [] });
                });
        }
    }, [authStatus, profile, navigate, setRole]);

    const handleSessionResult = async (session) => {
        setProfile(session.profile);
        const roles = session?.profile?.roles || [session?.profile?.role];
        if (Array.isArray(roles) && roles.includes("pcrn_l3")) {
            setRole("pcrn_l3");
            toast.success("Signed in. Authorized Level 3 access granted.");
            navigate("/l3");
            return;
        }
        const mine = await getMyL3Invitations().catch(() => ({ invitations: [], affiliations: [] }));
        const hasPendingInvites = (mine.invitations || []).some((i) => i.status === "PENDING");
        const hasPendingAuth = (mine.affiliations || []).some(
            (a) => a.authorization_status === "PENDING_AUTHORIZATION",
        );
        const hasRevoked = (mine.affiliations || []).some((a) =>
            ["REVOKED", "REJECTED"].includes(a.authorization_status),
        );

        setStatusInfo({
            email: session.profile?.email,
            invitations: mine.invitations || [],
            affiliations: mine.affiliations || [],
        });
        setNotInvited(!hasPendingInvites && !hasPendingAuth && !hasRevoked);
    };

    const handleGoogleCredential = async (idToken) => {
        setNotInvited(false);
        setIsSubmitting(true);
        try {
            if (pendingOtp?.challenge_token) {
                await cancelEmailOtp(pendingOtp.challenge_token);
                setPendingOtp(null);
            }
            const res = await signInWithGoogle(idToken);
            if (res?.otp_required) {
                setPendingOtp(res);
                toast.success(`Enter the 6-digit code sent to ${res.masked_email || "your email"}.`);
                return;
            }
            await handleSessionResult(res);
        } catch (err) {
            toast.error(err?.message || "Google sign-in failed.");
        } finally {
            setIsSubmitting(false);
        }
    };

    const handleVerifyL3Otp = async (code) => {
        if (!pendingOtp?.challenge_token) return;
        setIsSubmitting(true);
        try {
            const session = await verifyEmailOtp(pendingOtp.challenge_token, code);
            setPendingOtp(null);
            if (session?.account_linked) {
                toast.success("Existing NIRIKSHAN account linked to Google.");
            }
            await handleSessionResult(session);
        } finally {
            setIsSubmitting(false);
        }
    };

    const handleResendL3Otp = async () => {
        if (!pendingOtp?.challenge_token) return;
        const updated = await resendEmailOtp(pendingOtp.challenge_token);
        setPendingOtp((prev) => ({ ...(prev || {}), ...updated }));
        toast.success("A new verification code was sent to your Gmail.");
    };

    const handleRestartL3Otp = async () => {
        if (pendingOtp?.challenge_token) {
            await cancelEmailOtp(pendingOtp.challenge_token);
            setPendingOtp(null);
            toast.info("Sign-in reset. Choose a Google account.");
        }
    };

    const pendingAuthAffiliations = (statusInfo?.affiliations || []).filter(
        (a) => a.authorization_status === "PENDING_AUTHORIZATION",
    );
    const revokedAffiliations = (statusInfo?.affiliations || []).filter((a) =>
        ["REVOKED", "REJECTED"].includes(a.authorization_status),
    );
    const pendingInvitations = (statusInfo?.invitations || []).filter((i) => i.status === "PENDING");

    return (
        <div className="min-h-[85vh] flex items-center justify-center px-4 py-8 sm:px-6 lg:px-8">
            <div className="w-full max-w-md space-y-5">
                <div className="text-center space-y-2 pb-1">
                    <div className="inline-flex items-center gap-2 rounded-full border border-primary/20 bg-primary/10 px-3.5 py-1 text-xs font-semibold text-primary">
                        <Stethoscope className="h-3.5 w-3.5" />
                        Level 3 Professional Portal
                    </div>
                    <h1 className="font-display text-2xl sm:text-3xl font-bold tracking-tight text-foreground">
                        Level 3 Sign In
                    </h1>
                    <p className="text-xs sm:text-sm text-secondary leading-normal">
                        For Partner NGO-Registered &amp; Authorized Child Protection Professionals
                    </p>
                </div>

                <div className="rounded-2xl border border-primary/30 bg-primary/10 p-5 space-y-2 shadow-sm">
                    <div className="flex items-center gap-2 text-primary font-bold text-xs uppercase tracking-wider">
                        <ShieldCheck className="h-4 w-4 text-primary shrink-0" />
                        <span>Partner NGO registration &amp; authorization required</span>
                    </div>
                    <p className="text-xs text-secondary leading-relaxed">
                        Continue with your invited Google account and complete mandatory Gmail OTP verification.
                        Self-registration for Level 3 is disabled; a verified Partner NGO must invite and authorize your
                        account.
                    </p>
                </div>

                <PrototypeDigiLockerBanner />

                {pendingAuthAffiliations.length > 0 && (
                    <div
                        data-testid="l3-pending-authorization-alert"
                        className="rounded-2xl border border-pending/40 bg-pending/10 p-4 space-y-2 text-xs"
                    >
                        <div className="flex items-center gap-2 font-semibold text-pending">
                            <Clock className="h-4 w-4 shrink-0" />
                            <span>Pending Partner NGO Authorization</span>
                        </div>
                        {pendingAuthAffiliations.map((a) => (
                            <p key={a.organization_id} className="text-secondary leading-relaxed">
                                Your onboarding with <strong>{a.organization_name}</strong> ({a.member_title}) is
                                awaiting explicit NGO authorization before Level 3 portal access is enabled.
                            </p>
                        ))}
                    </div>
                )}

                {revokedAffiliations.length > 0 && (
                    <div
                        data-testid="l3-revoked-alert"
                        className="rounded-2xl border border-emergency/30 bg-emergency/10 p-4 space-y-2 text-xs text-emergency"
                    >
                        <div className="flex items-center gap-2 font-semibold">
                            <XCircle className="h-4 w-4 shrink-0" />
                            <span>Authorization Revoked or Not Approved</span>
                        </div>
                        {revokedAffiliations.map((a) => (
                            <p key={a.organization_id} className="leading-relaxed">
                                <strong>{a.organization_name}:</strong> {a.authorization_status}
                                {a.revocation_reason ? ` — ${a.revocation_reason}` : ""}
                            </p>
                        ))}
                    </div>
                )}

                {pendingInvitations.length > 0 && (
                    <div
                        data-testid="l3-pending-invitations-alert"
                        className="rounded-2xl border border-primary/30 bg-card p-4 space-y-3"
                    >
                        <div className="flex items-center justify-between">
                            <span className="text-xs font-semibold text-foreground">
                                Pending Partner NGO Invitation Found
                            </span>
                            <ToneBadge tone="pending">Action Needed</ToneBadge>
                        </div>
                        <p className="text-xs text-secondary">
                            Open your secure invitation link shared by your Partner NGO representative to complete
                            acceptance and onboarding.
                        </p>
                        <Link
                            to="/l3/invite"
                            className="inline-flex items-center gap-1.5 rounded-full bg-primary px-4 py-2 text-xs font-semibold text-primary-foreground"
                        >
                            Open Invitation Onboarding <ArrowRight className="h-3.5 w-3.5" />
                        </Link>
                    </div>
                )}

                {notInvited && (
                    <div
                        data-testid="l3-not-invited-alert"
                        className="rounded-2xl border border-emergency/30 bg-emergency/10 p-4 flex items-start gap-3 text-xs text-emergency shadow-sm"
                    >
                        <XCircle className="h-5 w-5 shrink-0 mt-0.5" />
                        <p className="leading-relaxed">
                            This account does not have active Partner NGO authorization for Level 3. Ask your NGO
                            officer to issue a Level 3 invitation, or accept your invitation link.
                        </p>
                    </div>
                )}

                <div className="rounded-2xl border border-border bg-card p-6 shadow-xl space-y-4">
                    {!statusInfo && pendingOtp ? (
                        <EmailOtpVerificationCard
                            challenge={pendingOtp}
                            onVerify={handleVerifyL3Otp}
                            onResend={handleResendL3Otp}
                            onRestart={handleRestartL3Otp}
                            submitting={isSubmitting}
                            darkCard={false}
                        />
                    ) : !statusInfo ? (
                        <GoogleSignInButton
                            disabled={isSubmitting}
                            testId="l3-google-signin-btn"
                            onCredential={handleGoogleCredential}
                            onError={(err) => toast.error(err?.message || "Google sign-in failed.")}
                        />
                    ) : (
                        <div className="space-y-3 text-xs text-secondary">
                            <div>
                                Signed in as <strong className="text-foreground">{statusInfo.email}</strong>
                            </div>
                            <div className="flex flex-wrap gap-2">
                                <Link
                                    to="/l3/invite"
                                    className="inline-flex items-center gap-1.5 rounded-full bg-primary px-4 py-2 font-semibold text-primary-foreground"
                                >
                                    <KeyRound className="h-3.5 w-3.5" /> Enter Invitation Token
                                </Link>
                                <Link
                                    to="/"
                                    className="inline-flex items-center gap-1.5 rounded-full border border-border px-4 py-2 font-medium text-foreground"
                                >
                                    Go to Citizen Portal
                                </Link>
                                <button
                                    type="button"
                                    onClick={async () => {
                                        await signOut();
                                        setStatusInfo(null);
                                        setNotInvited(false);
                                    }}
                                    className="inline-flex items-center gap-1.5 rounded-full border border-emergency/30 text-emergency px-4 py-2 font-medium"
                                >
                                    Sign Out
                                </button>
                            </div>
                        </div>
                    )}

                    <div className="rounded-xl border border-border bg-background p-3 flex items-start gap-2 text-xs text-muted">
                        <Lock className="h-3.5 w-3.5 text-primary shrink-0 mt-0.5" />
                        <span>
                            Partner NGO authorization is enforced server-side. Assigned Level 3 professionals access only
                            cases assigned by their authorizing NGO.
                        </span>
                    </div>
                </div>

                <div className="text-center text-xs text-muted space-y-2">
                    <div>
                        <Link
                            to="/l3/invite"
                            data-testid="l3-goto-invite"
                            className="inline-flex items-center gap-1.5 font-medium text-primary hover:underline"
                        >
                            <KeyRound className="h-3.5 w-3.5" /> Have an NGO invitation link or token? Accept here
                        </Link>
                    </div>
                    <div>
                        <Link
                            to="/login"
                            data-testid="l3-back-to-login"
                            className="inline-flex items-center gap-1.5 text-secondary hover:text-foreground"
                        >
                            <ArrowLeft className="h-3.5 w-3.5" /> Back to Main Sign In
                        </Link>
                    </div>
                </div>
            </div>
        </div>
    );
}
