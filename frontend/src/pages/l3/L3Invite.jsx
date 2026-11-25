import React, { useCallback, useEffect, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { toast } from "sonner";
import {
    Stethoscope,
    Building2,
    ShieldCheck,
    CheckCircle2,
    XCircle,
    Clock,
    AlertTriangle,
    ArrowLeft,
    Loader2,
    Lock,
} from "lucide-react";
import {
    acceptL3Invitation,
    cancelEmailOtp,
    declineL3Invitation,
    getAccessToken,
    getMyL3Invitations,
    previewL3Invitation,
    resendEmailOtp,
    signInWithGoogle,
    verifyEmailOtp,
} from "@/lib/api";
import { loadPendingOtpChallenge } from "@/lib/otpHelpers";
import { getInvitationStatusMeta } from "@/lib/l3Management";
import { useRole } from "@/lib/role";
import { ToneBadge } from "@/components/StatusBadge";
import PrototypeDigiLockerBanner from "@/components/PrototypeDigiLockerBanner";
import EmailOtpVerificationCard from "@/components/EmailOtpVerificationCard";
import GoogleSignInButton from "@/components/GoogleSignInButton";

export default function L3Invite() {
    const navigate = useNavigate();
    const [searchParams, setSearchParams] = useSearchParams();
    const { profile, authStatus, setProfile, setRole, refreshProfile } = useRole();

    const urlToken = (searchParams.get("token") || "").trim();
    const [tokenInput, setTokenInput] = useState(urlToken);
    const [preview, setPreview] = useState(null);
    const [previewError, setPreviewError] = useState("");
    const [loadingPreview, setLoadingPreview] = useState(false);

    const [myData, setMyData] = useState({ invitations: [], affiliations: [] });
    const [loadingMine, setLoadingMine] = useState(false);

    const [pendingOtp, setPendingOtp] = useState(() => loadPendingOtpChallenge());
    const [authBusy, setAuthBusy] = useState(false);

    const [fullName, setFullName] = useState("");
    const [specialization, setSpecialization] = useState("");
    const [credentialsSummary, setCredentialsSummary] = useState("");
    const [simulatedDigiLockerAck, setSimulatedDigiLockerAck] = useState(false);
    const [submitting, setSubmitting] = useState(false);
    const [resultState, setResultState] = useState(null);

    const online = authStatus === "authenticated" && Boolean(getAccessToken());

    useEffect(() => {
        if (profile?.name && !fullName) {
            setFullName(profile.name);
        }
    }, [profile?.name, fullName]);

    const loadPreview = useCallback(async (token) => {
        if (!token || token.length < 16) {
            setPreview(null);
            setPreviewError("");
            return;
        }
        setLoadingPreview(true);
        setPreviewError("");
        try {
            const data = await previewL3Invitation(token);
            setPreview(data);
            if (data?.specialization && !specialization) {
                setSpecialization(data.specialization);
            }
        } catch (err) {
            setPreview(null);
            setPreviewError(err?.message || "Unable to verify invitation token.");
        } finally {
            setLoadingPreview(false);
        }
    }, [specialization]);

    const loadMyInvitations = useCallback(async () => {
        if (!getAccessToken()) return;
        setLoadingMine(true);
        try {
            const data = await getMyL3Invitations();
            setMyData({
                invitations: Array.isArray(data?.invitations) ? data.invitations : [],
                affiliations: Array.isArray(data?.affiliations) ? data.affiliations : [],
            });
        } catch {
            setMyData({ invitations: [], affiliations: [] });
        } finally {
            setLoadingMine(false);
        }
    }, []);

    useEffect(() => {
        if (urlToken) {
            setTokenInput(urlToken);
            loadPreview(urlToken);
        }
    }, [urlToken, loadPreview]);

    useEffect(() => {
        if (online) {
            loadMyInvitations();
        }
    }, [online, loadMyInvitations]);

    const handleInspectToken = (e) => {
        e.preventDefault();
        const cleaned = tokenInput.trim();
        if (cleaned.length < 16) {
            toast.error("Paste the full invitation token shared by your Partner NGO.");
            return;
        }
        setSearchParams({ token: cleaned });
        loadPreview(cleaned);
    };

    const handleGoogleCredential = async (idToken) => {
        setAuthBusy(true);
        try {
            if (pendingOtp?.challenge_token) {
                await cancelEmailOtp(pendingOtp.challenge_token);
                setPendingOtp(null);
            }
            const res = await signInWithGoogle(idToken);
            if (res?.otp_required) {
                setPendingOtp(res);
                toast.success(`Enter the 6-digit verification code sent to ${res.masked_email || "your Gmail"}.`);
                return;
            }
            setProfile(res.profile, res.profile.role || "citizen");
            toast.success("Signed in. Complete invitation review below.");
            await loadMyInvitations();
        } catch (err) {
            toast.error(err?.message || "Google sign-in failed.");
        } finally {
            setAuthBusy(false);
        }
    };

    const handleVerifyOtp = async (code) => {
        if (!pendingOtp?.challenge_token) return;
        setAuthBusy(true);
        try {
            const session = await verifyEmailOtp(pendingOtp.challenge_token, code);
            setPendingOtp(null);
            setProfile(session.profile, session.profile.role || "citizen");
            toast.success(
                session?.account_linked
                    ? "Google account linked and verified. Complete invitation review below."
                    : "Verified. Complete invitation review below.",
            );
            await loadMyInvitations();
        } finally {
            setAuthBusy(false);
        }
    };

    const handleResendOtp = async () => {
        if (!pendingOtp?.challenge_token) return;
        const updated = await resendEmailOtp(pendingOtp.challenge_token);
        setPendingOtp((prev) => ({ ...(prev || {}), ...updated }));
        toast.success("A new verification code was sent to your Gmail.");
    };

    const handleRestartOtp = async () => {
        if (pendingOtp?.challenge_token) {
            await cancelEmailOtp(pendingOtp.challenge_token);
            setPendingOtp(null);
            toast.info("Sign-in reset. Choose a Google account.");
        }
    };

    const handleAccept = async (e) => {
        e.preventDefault();
        const token = urlToken || tokenInput.trim();
        if (!token) {
            toast.error("Invitation token is required to accept securely.");
            return;
        }
        setSubmitting(true);
        try {
            const res = await acceptL3Invitation({
                token,
                ...(fullName.trim() ? { full_name: fullName.trim() } : {}),
                ...(specialization.trim() ? { specialization: specialization.trim() } : {}),
                ...(credentialsSummary.trim() ? { credentials_summary: credentialsSummary.trim() } : {}),
                simulated_digilocker_ack: Boolean(simulatedDigiLockerAck),
            });
            setResultState(res);
            await refreshProfile();
            await loadMyInvitations();
            await loadPreview(token);
            toast.success("Invitation accepted. Awaiting Partner NGO authorization.");
        } catch (err) {
            toast.error(err?.message || "Unable to accept invitation.");
        } finally {
            setSubmitting(false);
        }
    };

    const handleDecline = async () => {
        const token = urlToken || tokenInput.trim();
        if (!token) return;
        setSubmitting(true);
        try {
            await declineL3Invitation({ token });
            toast.info("Invitation declined.");
            await loadPreview(token);
            await loadMyInvitations();
        } catch (err) {
            toast.error(err?.message || "Unable to decline invitation.");
        } finally {
            setSubmitting(false);
        }
    };

    const statusMeta = preview ? getInvitationStatusMeta(preview.status) : null;
    const isAlreadyActiveL3 = Array.isArray(profile?.roles) && profile.roles.includes("pcrn_l3");

    return (
        <div className="min-h-screen bg-background px-4 py-8 sm:px-6 lg:px-8">
            <div className="mx-auto max-w-2xl space-y-6">
                <div className="flex items-center justify-between">
                    <Link
                        to="/l3/login"
                        className="inline-flex items-center gap-1.5 text-sm text-secondary hover:text-foreground"
                    >
                        <ArrowLeft className="h-4 w-4" /> Back to Level 3 Sign In
                    </Link>
                    {isAlreadyActiveL3 && (
                        <button
                            type="button"
                            onClick={() => {
                                setRole("pcrn_l3");
                                navigate("/l3");
                            }}
                            className="rounded-full bg-primary px-4 py-1.5 text-xs font-semibold text-primary-foreground"
                        >
                            Open L3 Portal
                        </button>
                    )}
                </div>

                <div className="space-y-2 text-center">
                    <div className="inline-flex items-center gap-2 rounded-full border border-primary/25 bg-primary/10 px-3.5 py-1 text-xs font-semibold text-primary">
                        <Stethoscope className="h-3.5 w-3.5" /> Level 3 Professional Onboarding
                    </div>
                    <h1 className="font-display text-2xl sm:text-3xl font-bold text-foreground">
                        Partner NGO Invitation
                    </h1>
                    <p className="text-xs sm:text-sm text-secondary">
                        Level 3 authorization is strictly controlled by a verified Partner NGO.
                    </p>
                </div>

                <PrototypeDigiLockerBanner />

                {/* Token input when opened without ?token= or switching tokens */}
                {!urlToken && (
                    <form
                        onSubmit={handleInspectToken}
                        data-testid="l3-invite-token-form"
                        className="rounded-2xl border border-border bg-card p-5 space-y-3"
                    >
                        <div className="text-xs font-semibold uppercase tracking-wider text-muted">
                            Verify Invitation Link / Token
                        </div>
                        <div className="flex flex-col sm:flex-row gap-2">
                            <input
                                type="text"
                                value={tokenInput}
                                onChange={(e) => setTokenInput(e.target.value)}
                                placeholder="Paste the invitation token sent by your Partner NGO"
                                data-testid="l3-invite-token-input"
                                className="flex-1 rounded-xl border border-border bg-background px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-primary/40"
                            />
                            <button
                                type="submit"
                                className="rounded-full bg-primary hover:bg-primary-hover text-primary-foreground px-5 py-2 text-xs font-semibold"
                            >
                                Verify Token
                            </button>
                        </div>
                    </form>
                )}

                {loadingPreview && (
                    <div className="rounded-2xl border border-border bg-card p-6 flex items-center justify-center gap-2 text-sm text-secondary">
                        <Loader2 className="h-4 w-4 animate-spin text-primary" /> Verifying invitation…
                    </div>
                )}

                {previewError && (
                    <div
                        data-testid="l3-invite-error"
                        className="rounded-2xl border border-emergency/30 bg-emergency/10 p-4 flex items-start gap-3 text-sm text-emergency"
                    >
                        <XCircle className="h-5 w-5 shrink-0 mt-0.5" />
                        <div>
                            <div className="font-semibold">Invitation unavailable</div>
                            <p className="text-xs mt-0.5">{previewError}</p>
                        </div>
                    </div>
                )}

                {preview && (
                    <div
                        data-testid="l3-invite-preview-card"
                        className="rounded-2xl border border-border bg-card p-6 space-y-4 shadow-sm"
                    >
                        <div className="flex flex-wrap items-start justify-between gap-3">
                            <div className="flex items-start gap-3">
                                <span className="grid place-items-center h-11 w-11 rounded-xl bg-soft-teal text-primary shrink-0">
                                    <Building2 className="h-5 w-5" />
                                </span>
                                <div>
                                    <div className="text-xs text-muted uppercase tracking-wider font-semibold">
                                        Inviting Partner NGO
                                    </div>
                                    <h2 className="font-display text-lg font-semibold text-foreground">
                                        {preview.organization_name}
                                    </h2>
                                    {preview.organization_location && (
                                        <p className="text-xs text-secondary">{preview.organization_location}</p>
                                    )}
                                </div>
                            </div>
                            {statusMeta && <ToneBadge tone={statusMeta.tone}>{statusMeta.label}</ToneBadge>}
                        </div>

                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs rounded-xl border border-border bg-background p-4">
                            <div>
                                <span className="text-muted block">Invited Professional</span>
                                <span className="font-medium text-foreground">{preview.invited_name}</span>
                            </div>
                            <div>
                                <span className="text-muted block">Intended Account Email</span>
                                <span className="font-medium text-foreground">{preview.invited_email_masked}</span>
                            </div>
                            <div>
                                <span className="text-muted block">Role Title</span>
                                <span className="font-medium text-foreground">{preview.member_title}</span>
                            </div>
                            <div>
                                <span className="text-muted block">Expires</span>
                                <span className="font-medium text-foreground">
                                    {preview.expires_at ? new Date(preview.expires_at).toLocaleString("en-IN") : "—"}
                                </span>
                            </div>
                        </div>

                        {preview.status !== "PENDING" && !resultState && (
                            <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-4 flex items-start gap-2.5 text-xs text-amber-800 dark:text-amber-200">
                                <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
                                <div>
                                    This invitation is currently <strong>{preview.status}</strong> and cannot be
                                    accepted again.
                                </div>
                            </div>
                        )}
                    </div>
                )}

                {resultState && (
                    <div
                        data-testid="l3-invite-pending-auth-card"
                        className="rounded-2xl border border-pending/30 bg-pending/10 p-6 space-y-2"
                    >
                        <div className="flex items-center gap-2 text-pending font-semibold text-sm">
                            <Clock className="h-4 w-4" /> Pending Partner NGO Authorization
                        </div>
                        <p className="text-xs sm:text-sm text-secondary leading-relaxed">
                            Your acceptance for <strong>{resultState.organization_name}</strong> has been recorded
                            (Identity status: <strong>{resultState.identity_verification_status}</strong>). Level 3
                            case access will remain disabled until the Partner NGO explicitly authorizes your profile.
                        </p>
                    </div>
                )}

                {!online && (
                    <div
                        data-testid="l3-invite-auth-gate"
                        className="rounded-2xl border border-border bg-card p-6 space-y-4"
                    >
                        {pendingOtp ? (
                            <EmailOtpVerificationCard
                                challenge={pendingOtp}
                                onVerify={handleVerifyOtp}
                                onResend={handleResendOtp}
                                onRestart={handleRestartOtp}
                                submitting={authBusy}
                                darkCard={false}
                            />
                        ) : (
                            <>
                                <div className="flex items-start gap-2.5">
                                    <Lock className="h-4 w-4 text-primary shrink-0 mt-0.5" />
                                    <div>
                                        <h3 className="text-sm font-semibold text-foreground">
                                            Authenticate your NIRIKSHAN account first
                                        </h3>
                                        <p className="text-xs text-secondary mt-0.5">
                                            Continue with the Google account matching the invitation and complete Gmail OTP
                                            verification. New to NIRIKSHAN?{" "}
                                            <Link to="/login" className="text-primary underline font-medium">
                                                Start on the sign-in page
                                            </Link>
                                            .
                                        </p>
                                    </div>
                                </div>

                                <GoogleSignInButton
                                    disabled={authBusy}
                                    testId="l3-invite-google-btn"
                                    onCredential={handleGoogleCredential}
                                    onError={(err) => toast.error(err?.message || "Google sign-in failed.")}
                                />
                            </>
                        )}
                    </div>
                )}

                {online && preview?.status === "PENDING" && !resultState && (
                    <form
                        onSubmit={handleAccept}
                        data-testid="l3-invite-accept-form"
                        className="rounded-2xl border border-border bg-card p-6 space-y-4 shadow-sm"
                    >
                        <div className="flex items-center justify-between gap-2">
                            <h3 className="font-display text-lg font-semibold text-foreground">
                                Complete Professional Onboarding
                            </h3>
                            <ToneBadge tone="info">{profile?.email}</ToneBadge>
                        </div>

                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                            <label className="block text-xs">
                                <span className="font-medium text-secondary">Full Name</span>
                                <input
                                    type="text"
                                    value={fullName}
                                    onChange={(e) => setFullName(e.target.value)}
                                    placeholder="Your full name"
                                    data-testid="l3-onboarding-name"
                                    className="mt-1 w-full rounded-xl border border-border bg-background px-3 py-2 text-sm"
                                />
                            </label>
                            <label className="block text-xs">
                                <span className="font-medium text-secondary">Specialization</span>
                                <input
                                    type="text"
                                    value={specialization}
                                    onChange={(e) => setSpecialization(e.target.value)}
                                    placeholder="e.g., Child Psychology, Legal Aid"
                                    data-testid="l3-onboarding-specialization"
                                    className="mt-1 w-full rounded-xl border border-border bg-background px-3 py-2 text-sm"
                                />
                            </label>
                        </div>

                        <label className="block text-xs">
                            <span className="font-medium text-secondary">Credentials / Experience Summary</span>
                            <textarea
                                value={credentialsSummary}
                                onChange={(e) => setCredentialsSummary(e.target.value)}
                                rows={3}
                                placeholder="Relevant registrations, child protection experience, or credentials for Partner NGO review"
                                data-testid="l3-onboarding-credentials"
                                className="mt-1 w-full rounded-xl border border-border bg-background px-3 py-2 text-sm resize-none"
                            />
                        </label>

                        <label className="flex items-start gap-2.5 rounded-xl border border-border bg-background p-3 text-xs text-secondary cursor-pointer">
                            <input
                                type="checkbox"
                                checked={simulatedDigiLockerAck}
                                onChange={(e) => setSimulatedDigiLockerAck(e.target.checked)}
                                data-testid="l3-simulated-digilocker-checkbox"
                                className="mt-0.5 h-4 w-4 rounded accent-primary"
                            />
                            <span>
                                <strong>Simulated DigiLocker Identity Check (Prototype):</strong> Acknowledge identity
                                preview for this prototype. Live DigiLocker integration is not active, and this
                                does <em>not</em> automatically grant NGO authorization.
                            </span>
                        </label>

                        <div className="flex flex-col sm:flex-row gap-2 pt-1">
                            <button
                                type="button"
                                disabled={submitting}
                                onClick={handleDecline}
                                data-testid="l3-invite-decline-btn"
                                className="flex-1 rounded-full border border-border bg-background hover:bg-accent text-foreground py-2.5 text-sm font-medium"
                            >
                                Decline Invitation
                            </button>
                            <button
                                type="submit"
                                disabled={submitting}
                                data-testid="l3-invite-accept-btn"
                                className="flex-1 inline-flex items-center justify-center gap-2 rounded-full bg-primary hover:bg-primary-hover text-primary-foreground py-2.5 text-sm font-semibold disabled:opacity-60"
                            >
                                <CheckCircle2 className="h-4 w-4" />
                                {submitting ? "Submitting…" : "Accept Invitation & Request Authorization"}
                            </button>
                        </div>
                    </form>
                )}

                {online && (
                    <div className="rounded-2xl border border-border bg-card p-6 space-y-4">
                        <div className="flex items-center justify-between">
                            <h3 className="font-display text-base font-semibold text-foreground flex items-center gap-2">
                                <ShieldCheck className="h-4 w-4 text-primary" /> Your Level 3 Invitations & NGO Status
                            </h3>
                            {loadingMine && <Loader2 className="h-4 w-4 animate-spin text-muted" />}
                        </div>

                        {myData.affiliations.length > 0 && (
                            <div className="space-y-2">
                                {myData.affiliations.map((aff) => (
                                    <div
                                        key={`${aff.organization_id}-${aff.created_at}`}
                                        className="rounded-xl border border-border bg-background p-3.5 flex flex-wrap items-center justify-between gap-2"
                                    >
                                        <div>
                                            <div className="text-sm font-semibold text-foreground">
                                                {aff.organization_name}
                                            </div>
                                            <div className="text-xs text-muted">
                                                {aff.member_title} · Identity: {aff.identity_verification_status}
                                            </div>
                                            {aff.revocation_reason && (
                                                <div className="text-xs text-emergency mt-1">
                                                    Reason: {aff.revocation_reason}
                                                </div>
                                            )}
                                        </div>
                                        <ToneBadge
                                            tone={
                                                aff.authorization_status === "APPROVED"
                                                    ? "verified"
                                                    : aff.authorization_status === "PENDING_AUTHORIZATION"
                                                      ? "pending"
                                                      : "emergency"
                                            }
                                        >
                                            {aff.authorization_status}
                                        </ToneBadge>
                                    </div>
                                ))}
                            </div>
                        )}

                        {myData.affiliations.length === 0 && myData.invitations.length === 0 && !loadingMine && (
                            <p className="text-xs text-muted">
                                No NGO affiliations or invitations found for <strong>{profile?.email}</strong>. Paste
                                a one-time invitation token from your Partner NGO above to begin onboarding.
                            </p>
                        )}
                    </div>
                )}
            </div>
        </div>
    );
}
