import React, { useState } from "react";
import ModalPortal from "@/components/ModalPortal";
import { useNavigate, Link } from "react-router-dom";
import { toast } from "sonner";
import {
    ShieldCheck,
    ShieldAlert,
    Lock,
    Sparkles,
    HeartHandshake,
    Moon,
    Sun,
    ArrowRight,
    User,
    Stethoscope,
    Building2,
    X,
    Inbox,
    SearchCheck,
    CheckCircle2,
} from "lucide-react";
import { useRole, ROLES } from "@/lib/role";
import {
    cancelEmailOtp,
    resendEmailOtp,
    signInDemoRole,
    signInWithGoogle,
    verifyEmailOtp,
} from "@/lib/api";
import { loadPendingOtpChallenge } from "@/lib/otpHelpers";
import EmailOtpVerificationCard from "@/components/EmailOtpVerificationCard";
import { getEffectiveRoles, isProfileOnboarded } from "@/lib/authGuards";
import {
    saveOnboardingProfile,
    skipOnboardingForDemo,
    clearOnboarding,
} from "@/lib/onboardingStore";
import GoogleSignInButton from "@/components/GoogleSignInButton";
import { useTheme } from "@/lib/theme";
import { cn } from "@/lib/utils";
import {
    Tooltip,
    TooltipTrigger,
    TooltipContent,
    TooltipProvider,
} from "@/components/ui/tooltip";

const DEMO_ROLE_META = {
    citizen: {
        icon: User,
        description: "Report concerns and track your cases.",
    },
    pcrn_l1: {
        icon: ShieldCheck,
        description: "Community responder workspace.",
    },
    pcrn_l2: {
        icon: ShieldAlert,
        description: "Regional coordinator workspace.",
    },
    pcrn_l3: {
        icon: Stethoscope,
        description: "Child-welfare professional workspace.",
    },
    ngo: {
        icon: Building2,
        description: "Verified partner organization workspace.",
    },
};

const TRUST_POINTS = [
    {
        icon: ShieldCheck,
        title: "Reviewed by people, not AI",
        body: "Every report is read by a trained responder.",
    },
    {
        icon: Lock,
        title: "Your identity stays private",
        body: "Report without being named or exposed.",
    },
    {
        icon: HeartHandshake,
        title: "Followed through to resolution",
        body: "Reports are tracked until someone acts.",
    },
];

function ThemeToggle() {
    const { theme, toggleTheme } = useTheme();
    return (
        <TooltipProvider delayDuration={200}>
            <Tooltip>
                <TooltipTrigger asChild>
                    <button
                        type="button"
                        onClick={toggleTheme}
                        aria-label="Toggle theme"
                        data-testid="login-theme-toggle"
                        className="no-min-touch grid place-items-center h-10 w-10 rounded-full border border-border bg-card/80 backdrop-blur hover:bg-accent text-foreground transition-all duration-200 hover:-translate-y-px hover:shadow-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
                        style={{ minHeight: "unset" }}
                    >
                        {theme === "dark" ? (
                            <Sun className="h-4 w-4" />
                        ) : (
                            <Moon className="h-4 w-4" />
                        )}
                    </button>
                </TooltipTrigger>
                <TooltipContent side="bottom">Toggle theme</TooltipContent>
            </Tooltip>
        </TooltipProvider>
    );
}

function TrustPoints({ tone = "onLight", className }) {
    const onDark = tone === "onDark";
    return (
        <ul className={cn("space-y-4", className)}>
            {TRUST_POINTS.map((point) => (
                <li key={point.title} className="flex items-start gap-4">
                    <span
                        className={cn(
                            "grid place-items-center h-10 w-10 rounded-xl shrink-0",
                            onDark
                                ? "bg-white/10 ring-1 ring-white/20"
                                : "bg-soft-teal text-primary"
                        )}
                    >
                        <point.icon className="h-4 w-4" />
                    </span>
                    <div>
                        <div
                            className={cn(
                                "text-sm font-semibold",
                                onDark ? "text-white" : "text-foreground"
                            )}
                        >
                            {point.title}
                        </div>
                        <div
                            className={cn(
                                "text-xs leading-relaxed mt-1",
                                onDark ? "text-white/75" : "text-muted-foreground"
                            )}
                        >
                            {point.body}
                        </div>
                    </div>
                </li>
            ))}
        </ul>
    );
}

export default function Login() {
    const navigate = useNavigate();
    const { setRole, setProfile } = useRole();
    const [isSubmitting, setIsSubmitting] = useState(false);
    const [showRolePicker, setShowRolePicker] = useState(false);
    const [pendingOtp, setPendingOtp] = useState(() => loadPendingOtpChallenge());

    const routeAuthenticatedUser = (
        session,
        preferredRole = null,
    ) => {
        const effectiveRoles = getEffectiveRoles(session.profile);
        const activeRole =
            preferredRole &&
            (effectiveRoles.includes(preferredRole) || effectiveRoles.includes("admin"))
                ? preferredRole
                : session.profile.role || "citizen";
        setProfile(session.profile, activeRole);
        setRole(activeRole);

        if (
            activeRole === "citizen" &&
            !session.is_demo &&
            (session.is_new_user || !isProfileOnboarded(session.profile))
        ) {
            clearOnboarding();
            toast.success("Signed in. Let's set up your account.");
            navigate("/onboarding");
            return;
        }

        if (isProfileOnboarded(session.profile)) {
            saveOnboardingProfile({
                name: session.profile.name,
                phone: session.profile.mobile,
                state: session.profile.state,
                district: session.profile.city,
            });
        }

        const target = ROLES.find((r) => r.id === activeRole);
        toast.success(
            session.is_demo
                ? `Signed into live ${target?.label || activeRole} demo portal.`
                : "Signed in successfully.",
        );
        navigate(target ? target.basePath : "/");
    };

    const cancelExistingPendingChallenge = async () => {
        if (pendingOtp?.challenge_token) {
            await cancelEmailOtp(pendingOtp.challenge_token);
            setPendingOtp(null);
        }
    };

    const handleAuthStepResponse = (res) => {
        if (res?.otp_required) {
            setPendingOtp(res);
            toast.success(`Enter the 6-digit verification code sent to ${res.masked_email || "your Gmail"}.`);
            return;
        }
        routeAuthenticatedUser(res);
    };

    const handleVerifyOtp = async (code) => {
        if (!pendingOtp?.challenge_token) return;
        setIsSubmitting(true);
        try {
            const session = await verifyEmailOtp(pendingOtp.challenge_token, code);
            setPendingOtp(null);
            if (session?.account_linked) {
                toast.success("Existing NIRIKSHAN account linked to Google.");
            }
            routeAuthenticatedUser(session);
        } finally {
            setIsSubmitting(false);
        }
    };

    const handleResendOtp = async () => {
        if (!pendingOtp?.challenge_token) return;
        const updated = await resendEmailOtp(pendingOtp.challenge_token);
        setPendingOtp((prev) => ({ ...(prev || {}), ...updated }));
        toast.success("A new verification code was sent to your Gmail.");
    };

    const handleRestartOtp = async () => {
        await cancelExistingPendingChallenge();
        toast.info("Sign-in reset. Choose a Google account to continue.");
    };

    const handleGoogleCredential = async (idToken) => {
        setIsSubmitting(true);
        try {
            await cancelExistingPendingChallenge();
            const res = await signInWithGoogle(idToken);
            handleAuthStepResponse(res);
        } catch (err) {
            toast.error(err?.message || "Google sign-in failed.");
        } finally {
            setIsSubmitting(false);
        }
    };

    const handleDemoSignIn = () => {
        setShowRolePicker(true);
    };

    const handleRoleSelect = async (roleId) => {
        const role = ROLES.find((r) => r.id === roleId);
        if (!role) return;

        setShowRolePicker(false);
        setIsSubmitting(true);
        try {
            await cancelExistingPendingChallenge();
            const res = await signInDemoRole(role.id);
            skipOnboardingForDemo();
            routeAuthenticatedUser(res, role.id);
        } catch (err) {
            toast.error(err?.message || "Unable to sign in to the demo account.");
        } finally {
            setIsSubmitting(false);
        }
    };

    return (
        <div className="relative h-dvh w-full overflow-hidden bg-background">
            {/* ---------------------------------------------------------------- */}
            {/* Full-viewport backdrop — photo with overlays                     */}
            {/* ---------------------------------------------------------------- */}
            <div
                aria-hidden
                className="pointer-events-none fixed inset-0 z-0 overflow-hidden"
            >
                <div
                    className="login-bg-image absolute inset-0 bg-cover bg-[position:center_center] lg:bg-[position:60%_center]"
                    style={{ backgroundImage: "url('/images/login-bg.png')" }}
                />
                <div className="absolute inset-0 bg-[hsl(var(--primary)/0.3)] mix-blend-soft-light dark:bg-[hsl(var(--primary)/0.38)]" />
                <div className="absolute inset-0 bg-[linear-gradient(to_right,hsl(var(--navy)/0.85)_0%,hsl(var(--navy)/0.45)_30%,transparent_60%)]" />
                <div className="absolute inset-0 bg-gradient-to-t from-black/35 via-black/10 to-transparent" />
            </div>

            {/* Centered shell — keeps left content close to the card on wide screens */}
            <div className="relative z-10 mx-auto flex h-dvh w-full max-w-[1200px] overflow-hidden">
                {/* ------------------------------------------------------------ */}
                {/* Brand panel (desktop)                                        */}
                {/* ------------------------------------------------------------ */}
                <aside className="relative hidden h-full w-1/2 flex-col justify-between p-8 text-white lg:flex">
                    {/* Brand */}
                    <div className="relative flex items-center gap-4">
                        <span className="grid place-items-center h-12 w-12 rounded-2xl overflow-hidden logo-glow ring-1 ring-white/25 shadow-md backdrop-blur shrink-0">
                            <img src="/icons/icon-192.png" alt="Nirikshan Logo" className="h-full w-full object-cover" />
                        </span>
                        <div className="leading-tight">
                            <div className="font-display text-xl font-semibold tracking-tight">
                                Nirikshan
                            </div>
                            <div className="text-[11px] uppercase tracking-[0.18em] text-white/75">
                                Making the invisible visible
                            </div>
                        </div>
                    </div>

                    {/* Headline */}
                    <div
                        className="relative space-y-5"
                        style={{ textShadow: "0 1px 3px rgba(0, 0, 0, 0.35)" }}
                    >
                        <h1 className="login-enter font-display text-4xl font-semibold leading-[1.08] tracking-tight xl:text-5xl" style={{ animationDelay: "0ms" }}>
                            Every observation
                            <br />
                            <span className="font-display italic text-primary">can protect a child.</span>
                        </h1>
                        <p className="login-enter max-w-sm text-sm leading-relaxed text-white/85 xl:text-base" style={{ animationDelay: "100ms" }}>
                            See something concerning? Report it safely. Trained people
                            review every report and make sure it reaches the right help.
                        </p>

                        <div className="login-enter pt-1" style={{ animationDelay: "200ms" }}>
                            <TrustPoints tone="onDark" />
                        </div>

                        {/* Journey + chip */}
                        <div className="pt-1">
                            <div className="login-enter inline-flex items-center gap-2 rounded-full border border-white/15 bg-white/10 px-3 py-1.5 text-[11px] font-medium text-white/90 backdrop-blur-md" style={{ animationDelay: "300ms" }}>
                                <Lock className="h-3.5 w-3.5 text-primary" />
                                <span>Identity protected</span>
                            </div>
                            <div className="login-enter mt-3 w-full max-w-[440px] rounded-2xl border border-white/15 bg-white/10 p-3 backdrop-blur-md" style={{ animationDelay: "300ms" }}>
                                <div className="flex items-center gap-2 text-[11px]">
                                    <span className="flex items-center gap-1.5 font-medium text-primary">
                                        <Inbox className="h-3.5 w-3.5" />
                                        Received
                                    </span>
                                    <span className="h-px flex-1 bg-white/25" />
                                    <span className="flex items-center gap-1.5 text-white/70">
                                        <SearchCheck className="h-3.5 w-3.5" />
                                        Reviewed
                                    </span>
                                    <span className="h-px flex-1 bg-white/25" />
                                    <span className="flex items-center gap-1.5 text-white/70">
                                        <CheckCircle2 className="h-3.5 w-3.5" />
                                        Resolved
                                    </span>
                                </div>
                            </div>
                        </div>
                    </div>

                    {/* Footer */}
                    <div className="relative flex items-center gap-2 text-[11px] text-white/65">
                        <span className="h-1.5 w-1.5 rounded-full bg-emerald-300" />
                        A civic-tech initiative · Maharashtra, India
                    </div>
                </aside>

                {/* ------------------------------------------------------------ */}
                {/* Auth panel                                                   */}
                {/* ------------------------------------------------------------ */}
                <main className="relative flex h-full min-h-0 flex-1 flex-col overflow-hidden">
                    {/* Top bar */}
                    <div className="flex shrink-0 items-center justify-between px-6 py-4 sm:px-8">
                        <Link
                            to="/"
                            className="no-min-touch flex items-center gap-3 lg:invisible"
                            style={{ minHeight: "unset" }}
                        >
                            <span className="grid place-items-center h-10 w-10 rounded-xl overflow-hidden logo-glow shadow-soft shrink-0">
                                <img src="/icons/icon-192.png" alt="Nirikshan Logo" className="h-full w-full object-cover" />
                            </span>
                            <span className="leading-tight">
                                <span className="block font-display text-lg font-semibold text-foreground">
                                    Nirikshan
                                </span>
                                <span className="block text-[10px] uppercase tracking-[0.16em] text-muted">
                                    Citizen Portal
                                </span>
                            </span>
                        </Link>
                        <ThemeToggle />
                    </div>

                    {/* Card area */}
                    <div className="flex min-h-0 flex-1 items-center justify-center px-6 pb-3 sm:px-8 sm:pb-4">
                        <div className="login-enter w-full max-w-[27rem]" style={{ animationDelay: "150ms" }}>
                            {/* Glass card */}
                            <div className="relative">
                                <div className="pointer-events-none absolute -inset-3 -z-10 rounded-[2rem] bg-primary/20 blur-2xl" aria-hidden />
                                <div className="rounded-3xl border border-white/15 bg-[hsl(var(--navy)/0.55)] p-5 shadow-2xl shadow-black/30 backdrop-blur-[20px] sm:p-6">
                                    {pendingOtp ? (
                                        <EmailOtpVerificationCard
                                            challenge={pendingOtp}
                                            onVerify={handleVerifyOtp}
                                            onResend={handleResendOtp}
                                            onRestart={handleRestartOtp}
                                            submitting={isSubmitting}
                                            darkCard={true}
                                        />
                                    ) : (
                                        <>
                                    <div className="mb-5 space-y-1.5 text-center">
                                        <h2 className="font-display text-2xl font-bold tracking-tight text-white">
                                            Continue to Nirikshan
                                        </h2>
                                        <p className="mx-auto max-w-xs text-sm leading-relaxed text-white/75">
                                            Sign in or create your account with Google. We&rsquo;ll send a 6-digit
                                            verification code to your Gmail.
                                        </p>
                                    </div>

                                    <div className="space-y-3" data-testid="citizen-google-auth-form">
                                        {/* Google Identity Services button — primary */}
                                        <GoogleSignInButton
                                            disabled={isSubmitting}
                                            onCredential={handleGoogleCredential}
                                            onError={(err) => toast.error(err?.message || "Google sign-in failed.")}
                                        />

                                        {/* Divider — lines on both sides */}
                                        <div className="flex items-center gap-3 py-1">
                                            <div className="h-px flex-1 bg-white/20" />
                                            <span className="whitespace-nowrap text-[10px] font-semibold uppercase tracking-[0.16em] text-white/60">
                                                or
                                            </span>
                                            <div className="h-px flex-1 bg-white/20" />
                                        </div>

                                        {/* Demo button — secondary */}
                                        <button
                                            type="button"
                                            onClick={handleDemoSignIn}
                                            disabled={isSubmitting}
                                            data-testid="demo-signin-btn"
                                            className="inline-flex w-full items-center justify-center gap-2 rounded-full border border-white/25 bg-white/5 px-4 py-3 text-xs font-semibold text-white/85 transition-all duration-200 hover:-translate-y-0.5 hover:border-white/40 hover:bg-white/10 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 focus-visible:ring-offset-[hsl(var(--navy)/0.55)] active:translate-y-0 disabled:cursor-not-allowed disabled:opacity-60 disabled:hover:translate-y-0"
                                        >
                                            <Sparkles className="h-4 w-4 shrink-0 text-primary" />
                                            <span>Try the demo</span>
                                        </button>
                                        <p className="-mt-1 text-center text-[11px] text-white/75">
                                            Sample data, no sign-up.
                                        </p>
                                    </div>
                                        </>
                                    )}

                                    {/* Privacy */}
                                    <div className="mt-3 flex items-start gap-3 rounded-2xl border border-white/10 bg-white/5 p-3 text-xs text-white/75 backdrop-blur-sm">
                                        <Lock className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
                                        <div className="leading-relaxed">
                                            We never share who reported. Your details stay private.
                                        </div>
                                    </div>
                                </div>
                            </div>

                            {/* Footer */}
                            <div className="mt-3 space-y-1 text-center text-xs text-white/75">
                                <p>
                                    Need help? Read our{" "}
                                    <Link
                                        to="/safety"
                                        className="font-medium text-primary hover:underline"
                                    >
                                        Safety Guidelines
                                    </Link>
                                </p>
                                <p className="flex items-center justify-center gap-1.5 text-[11px]">
                                    <a href="#" className="text-white/75 hover:text-white hover:underline">Privacy Policy</a>
                                    <span aria-hidden className="text-white/50">·</span>
                                    <a href="#" className="text-white/75 hover:text-white hover:underline">Terms</a>
                                    <span aria-hidden className="text-white/50">·</span>
                                    <a href="#" className="text-white/75 hover:text-white hover:underline">Contact</a>
                                </p>
                            </div>

                            {/* Mobile: features below the card */}
                            <div className="mt-3 hidden max-h-28 overflow-y-auto sm:block lg:hidden">
                                <TrustPoints tone="onLight" />
                            </div>
                        </div>
                    </div>
                </main>
            </div>

            {/* ------------------------------------------------------------ */}
            {/* Demo account picker                                          */}
            {/* ------------------------------------------------------------ */}
            {showRolePicker && (
                <ModalPortal>
                <div
                    className="fixed inset-0 z-[1000] flex items-end justify-center p-4 sm:items-center"
                    role="dialog"
                    aria-modal="true"
                    aria-labelledby="role-picker-title"
                >
                    <div
                        className="absolute inset-0 bg-background/80 backdrop-blur-sm"
                        onClick={() => setShowRolePicker(false)}
                    />
                    <div className="animate-in fade-in-0 zoom-in-95 slide-in-from-bottom-4 relative w-full max-w-md rounded-3xl border border-border/60 bg-card p-6 shadow-2xl duration-300 sm:p-8">
                        <div className="mb-6 flex items-start justify-between gap-4">
                            <div>
                                <h2
                                    id="role-picker-title"
                                    className="font-display text-2xl font-bold tracking-tight text-foreground"
                                >
                                    Try a demo account
                                </h2>
                                <p className="mt-1 text-sm text-muted-foreground">
                                    Explore a live backend-synced portal with realistic data.
                                </p>
                            </div>
                            <button
                                type="button"
                                onClick={() => setShowRolePicker(false)}
                                aria-label="Close profile picker"
                                className="no-min-touch grid h-9 w-9 shrink-0 place-items-center rounded-full text-muted-foreground transition-colors hover:bg-primary/10 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                                style={{ minHeight: "unset" }}
                            >
                                <X className="h-4 w-4" />
                            </button>
                        </div>

                        <div className="space-y-2">
                            {ROLES.map((role) => {
                                const meta = DEMO_ROLE_META[role.id];
                                const Icon = meta.icon;
                                return (
                                    <button
                                        key={role.id}
                                        type="button"
                                        onClick={() => handleRoleSelect(role.id)}
                                        data-testid={`demo-role-${role.id}`}
                                        className="group flex w-full items-center gap-4 rounded-2xl border border-border bg-background/60 p-4 text-left transition-all duration-200 hover:-translate-y-px hover:border-primary/40 hover:bg-primary/10 hover:shadow-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-card"
                                    >
                                        <span className="grid h-11 w-11 shrink-0 place-items-center rounded-xl bg-soft-teal text-primary">
                                            <Icon className="h-5 w-5" />
                                        </span>
                                        <span className="min-w-0 flex-1">
                                            <span className="block text-sm font-semibold text-foreground">
                                                {role.label}
                                            </span>
                                            <span className="mt-0.5 block text-xs text-muted-foreground">
                                                {meta.description}
                                            </span>
                                        </span>
                                        <ArrowRight className="h-4 w-4 shrink-0 text-muted transition-all group-hover:translate-x-0.5 group-hover:text-primary" />
                                    </button>
                                );
                            })}
                        </div>
                    </div>
                </div>
                </ModalPortal>
            )}
        </div>
    );
}
