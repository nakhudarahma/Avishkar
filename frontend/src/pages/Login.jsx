import React, { useState } from "react";
import ModalPortal from "@/components/ModalPortal";
import { useNavigate, Link, useSearchParams } from "react-router-dom";
import { toast } from "sonner";
import {
    ShieldCheck,
    ShieldAlert,
    Lock,
    LogIn,
    UserPlus,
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
import { isOnboardingComplete, skipOnboardingForDemo, clearOnboarding } from "@/lib/onboardingStore";
import { checkLevel3Invitation } from "@/lib/checkLevel3Invitation";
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
    const [searchParams] = useSearchParams();
    const { setRole } = useRole();
    const [mode, setMode] = useState(() =>
        searchParams.get("mode") === "signup" ? "signup" : "signin"
    ); // "signin" | "signup"
    const [isSubmitting, setIsSubmitting] = useState(false);
    const [showRolePicker, setShowRolePicker] = useState(false);
    const [pickerMode, setPickerMode] = useState("demo"); // "demo" | "google"

    const handleGoogleAuth = () => {
        setIsSubmitting(true);
        setTimeout(() => {
            setIsSubmitting(false);
            setPickerMode("google");
            setShowRolePicker(true);
        }, 600);
    };

    const handleDemoSignIn = () => {
        setPickerMode("demo");
        setShowRolePicker(true);
    };

    const handleRoleSelect = async (roleId) => {
        const role = ROLES.find((r) => r.id === roleId);
        if (!role) return;

        // Google sign-in flow: Level 3 only — check invitation before navigating (no extra Google prompt).
        if (pickerMode === "google" && role.id === "pcrn_l3") {
            let result;
            try {
                result = await checkLevel3Invitation();
            } catch {
                result = null;
            }
            setShowRolePicker(false);
            if (result && result.invited === true) {
                setRole("pcrn_l3");
                navigate("/l3");
            } else {
                navigate("/l3/login?not-invited=1");
            }
            return;
        }

        // Google sign-in flow: Level 1 only — start 5-step Level 1 sign-up flow.
        if (pickerMode === "google" && role.id === "pcrn_l1") {
            setShowRolePicker(false);
            navigate("/l1/signup");
            return;
        }

        // Google sign-in flow: Level 2 only — start 6-step Level 2 sign-up flow.
        if (pickerMode === "google" && role.id === "pcrn_l2") {
            setShowRolePicker(false);
            navigate("/l2/signup");
            return;
        }

        // Google sign-in flow: NGO only — start 5-step NGO registration flow.
        if (pickerMode === "google" && role.id === "ngo") {
            setShowRolePicker(false);
            navigate("/ngo/signup");
            return;
        }

        setShowRolePicker(false);
        setRole(role.id);

        // Demo accounts skip onboarding and go straight to their portal.
        if (pickerMode === "demo") {
            skipOnboardingForDemo();
            toast.success(`Signed in to the ${role.label} demo account.`);
            navigate(role.basePath);
            return;
        }

        // Google sign-in is treated as successful here. In signup mode or for new citizens,
        // take them directly to profile onboarding.
        if (role.id === "citizen") {
            if (mode === "signup" || !isOnboardingComplete()) {
                clearOnboarding();
                toast.success("Signed in with Google. Let's finish your profile.");
                navigate("/onboarding");
                return;
            }
        }

        toast.success(`Signed in as ${role.label}.`);
        navigate(role.basePath);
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
                                    {/* Tabs with sliding indicator */}
                                    <div className="relative mb-4 grid grid-cols-2 rounded-xl border border-white/15 bg-white/10 p-1 text-xs font-medium backdrop-blur-sm">
                                        <span
                                            aria-hidden
                                            className="pointer-events-none absolute inset-y-1 left-1 w-[calc(50%-4px)] rounded-lg border border-primary/60 bg-primary/25 shadow-sm transition-transform duration-300 ease-out"
                                            style={{
                                                transform:
                                                    mode === "signin"
                                                        ? "translateX(0)"
                                                        : "translateX(100%)",
                                            }}
                                        />
                                        <button
                                            type="button"
                                            onClick={() => setMode("signin")}
                                            className={cn(
                                                "relative z-10 flex items-center justify-center gap-2 rounded-lg py-2.5 transition-colors duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-[hsl(var(--navy)/0.55)]",
                                                mode === "signin"
                                                    ? "font-semibold text-white"
                                                    : "text-white/70 hover:text-white"
                                            )}
                                        >
                                            <LogIn className="h-3.5 w-3.5" /> Sign In
                                        </button>
                                        <button
                                            type="button"
                                            onClick={() => setMode("signup")}
                                            className={cn(
                                                "relative z-10 flex items-center justify-center gap-2 rounded-lg py-2.5 transition-colors duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-[hsl(var(--navy)/0.55)]",
                                                mode === "signup"
                                                    ? "font-semibold text-white"
                                                    : "text-white/70 hover:text-white"
                                            )}
                                        >
                                            <UserPlus className="h-3.5 w-3.5" /> Create Account
                                        </button>
                                    </div>

                                    <div className="mb-4 space-y-1 text-center">
                                        <h2 className="font-display text-2xl font-bold tracking-tight text-white">
                                            {mode === "signin" ? "Sign in to Nirikshan" : "Create your Nirikshan account"}
                                        </h2>
                                        {mode === "signin" && (
                                            <p className="mx-auto max-w-xs text-sm leading-relaxed text-white/75">
                                                Continue with your Google account. No new password needed.
                                            </p>
                                        )}
                                    </div>

                                    <div className="space-y-3" data-testid="citizen-google-auth-form">
                                        {/* Google button — primary */}
                                        <button
                                            type="button"
                                            onClick={handleGoogleAuth}
                                            disabled={isSubmitting}
                                            data-testid="google-auth-btn"
                                            className="group inline-flex w-full items-center justify-center gap-3 rounded-full bg-primary px-6 py-3.5 text-sm font-semibold text-primary-foreground shadow-lg shadow-primary/20 transition-all duration-200 hover:-translate-y-0.5 hover:bg-primary-hover hover:shadow-xl hover:shadow-primary/30 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-[hsl(var(--navy)/0.55)] active:translate-y-0 active:scale-[0.99] disabled:cursor-not-allowed disabled:opacity-60 disabled:hover:translate-y-0"
                                        >
                                            <span className="grid h-7 w-7 shrink-0 place-items-center rounded-full bg-white ring-1 ring-black/5">
                                                <GoogleIcon />
                                            </span>
                                            <span>
                                                {isSubmitting
                                                    ? "Please wait…"
                                                    : mode === "signin"
                                                        ? "Continue with Google"
                                                        : "Sign up with Google"}
                                            </span>
                                            <ArrowRight className="h-4 w-4 -translate-x-1 opacity-0 transition-all group-hover:translate-x-0 group-hover:opacity-100" />
                                        </button>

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
                                    {pickerMode === "google"
                                        ? "Choose your profile"
                                        : "Try a demo account"}
                                </h2>
                                <p className="mt-1 text-sm text-muted-foreground">
                                    {pickerMode === "google"
                                        ? "How would you like to continue in Nirikshan?"
                                        : "Choose a portal to explore with sample data."}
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
