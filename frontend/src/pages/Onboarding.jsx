import React, { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { toast } from "sonner";
import {
    Lock,
    ArrowRight,
    ArrowLeft,
    Loader2,
    User,
    ShieldCheck,
    Building2,
    Stethoscope,
    CheckCircle2,
} from "lucide-react";
import { useRole } from "@/lib/role";
import { api, getAccessToken } from "@/lib/api";
import { isProfileOnboarded } from "@/lib/authGuards";
import {
    isOnboardingComplete,
    saveOnboardingProfile,
    clearOnboarding,
} from "@/lib/onboardingStore";
import CitizenOnboardingDetails from "@/components/onboarding/CitizenOnboardingDetails";
import { cn } from "@/lib/utils";

const ACCOUNT_TYPE_OPTIONS = [
    {
        id: "citizen",
        title: "Citizen",
        badge: "Instant access",
        description: "Report child-safety concerns confidentially and track case progress.",
        icon: User,
    },
    {
        id: "pcrn_l1",
        title: "PCRN Level 1 Responder",
        badge: "21+ · Coordinator approval",
        description:
            "Volunteer as a verified community first responder. (PCRN Level 2 unlocks after L1 approval and training.)",
        icon: ShieldCheck,
    },
    {
        id: "ngo",
        title: "Partner NGO",
        badge: "Admin verification",
        description:
            "Register your child-welfare organization to handle referrals and authorize Level 3 professionals.",
        icon: Building2,
    },
    {
        id: "pcrn_l3",
        title: "Level 3 Professional",
        badge: "NGO invitation required",
        description:
            "Join using an official invitation link or token issued by a verified Partner NGO.",
        icon: Stethoscope,
    },
];

export default function Onboarding() {
    const navigate = useNavigate();
    const { profile, setRole, setProfile } = useRole();

    const [step, setStep] = useState("account_type"); // "account_type" | "details"
    const [accountType, setAccountType] = useState("citizen");
    const [detailsComplete, setDetailsComplete] = useState(false);
    const [profileData, setProfileData] = useState(null);
    const [isSaving, setIsSaving] = useState(false);

    // Returning users who already have server-persisted profile details skip onboarding unless forced.
    useEffect(() => {
        const search = new URLSearchParams(window.location.search);
        if (search.get("force") === "true" || search.get("reset") === "true") {
            clearOnboarding();
            return;
        }
        if (isProfileOnboarded(profile) && isOnboardingComplete()) {
            navigate("/", { replace: true });
        }
    }, [navigate, profile]);

    const handleAccountTypeContinue = () => {
        if (accountType === "pcrn_l3") {
            navigate("/l3/invite");
            return;
        }
        setStep("details");
    };

    const handleContinue = async () => {
        if (!detailsComplete || !profileData) return;

        setIsSaving(true);
        try {
            if (getAccessToken()) {
                await api("/profile", {
                    method: "PATCH",
                    body: JSON.stringify({
                        full_name: profileData.name,
                        mobile_number: profileData.phone,
                        city_district: profileData.district,
                        state: profileData.state,
                    }),
                });
                const updatedProfile = await api("/profile");
                try {
                    window.sessionStorage.setItem("nirikshan_profile", JSON.stringify(updatedProfile));
                } catch {
                    // storage can be disabled
                }
                setProfile(updatedProfile);
            }

            const saved = saveOnboardingProfile({
                name: profileData.name,
                phone: profileData.phone,
                state: profileData.state,
                district: profileData.district,
            });
            if (!saved) {
                toast.error("Couldn't save your profile. Please try again.");
                return;
            }

            setRole("citizen");
            if (accountType === "pcrn_l1") {
                toast.success("Profile saved. Complete your PCRN Level 1 responder application.");
                navigate("/l1/signup");
                return;
            }
            if (accountType === "ngo") {
                toast.success("Profile saved. Complete your Partner NGO registration.");
                navigate("/ngo/signup");
                return;
            }

            toast.success("Profile saved. Welcome to Nirikshan.");
            navigate("/");
        } catch (err) {
            toast.error(err?.message || "Couldn't save your profile. Please try again.");
        } finally {
            setIsSaving(false);
        }
    };

    const canContinue = detailsComplete && !isSaving;
    const selectedMeta = ACCOUNT_TYPE_OPTIONS.find((opt) => opt.id === accountType);

    return (
        <div className="relative min-h-dvh w-full overflow-x-hidden bg-background">
            {/* Backdrop */}
            <div
                aria-hidden
                className="pointer-events-none fixed inset-0 z-0 overflow-hidden"
            >
                <div className="absolute inset-0 bg-gradient-to-b from-soft-teal/70 via-background to-background" />
                <div className="absolute -top-32 left-1/2 h-96 w-96 -translate-x-1/2 rounded-full bg-primary/10 blur-3xl" />
                <div className="grain absolute inset-0 opacity-[0.15]" />
            </div>

            <div className="relative z-10 mx-auto flex min-h-dvh w-full max-w-lg flex-col px-4 py-8 sm:px-6 sm:py-10">
                {/* Brand */}
                <div className="mb-6 flex items-center gap-3">
                    <span className="grid h-10 w-10 place-items-center rounded-xl overflow-hidden logo-glow shadow-soft shrink-0">
                        <img src="/icons/icon-192.png" alt="Nirikshan Logo" className="h-full w-full object-cover" />
                    </span>
                    <div className="leading-tight">
                        <div className="font-display text-lg font-semibold text-foreground">
                            Nirikshan
                        </div>
                        <div className="text-[10px] uppercase tracking-[0.16em] text-muted">
                            {step === "account_type" ? "Account setup" : `${selectedMeta?.title || "Citizen"} setup`}
                        </div>
                    </div>
                </div>

                <div className="animate-in fade-in-0 slide-in-from-bottom-4 duration-500 ease-out">
                    {step === "account_type" ? (
                        <>
                            <div className="mb-6">
                                <h1 className="font-display text-3xl font-bold tracking-tight text-foreground sm:text-4xl">
                                    Choose your account type
                                </h1>
                                <p className="mt-2 text-sm leading-relaxed text-secondary sm:text-base">
                                    Signed in as{" "}
                                    <span className="font-medium text-foreground">
                                        {profile?.email || "your Google account"}
                                    </span>
                                    . What type of NIRIKSHAN account would you like to create?
                                </p>
                            </div>

                            <div
                                data-testid="onboarding-account-type-step"
                                className="space-y-4 rounded-3xl border border-border/60 bg-card/70 p-6 shadow-2xl shadow-foreground/10 backdrop-blur-[16px] sm:p-8"
                            >
                                <div className="space-y-2.5">
                                    {ACCOUNT_TYPE_OPTIONS.map((opt) => {
                                        const Icon = opt.icon;
                                        const selected = accountType === opt.id;
                                        return (
                                            <button
                                                key={opt.id}
                                                type="button"
                                                onClick={() => setAccountType(opt.id)}
                                                data-testid={`onboarding-type-${opt.id}`}
                                                aria-pressed={selected}
                                                className={cn(
                                                    "flex w-full items-start gap-3.5 rounded-2xl border p-4 text-left transition-all duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                                                    selected
                                                        ? "border-primary bg-soft-teal/70 shadow-sm"
                                                        : "border-border bg-background/70 hover:border-primary/40 hover:bg-accent/50",
                                                )}
                                            >
                                                <span
                                                    className={cn(
                                                        "grid h-10 w-10 shrink-0 place-items-center rounded-xl",
                                                        selected
                                                            ? "bg-primary text-primary-foreground"
                                                            : "bg-soft-teal text-primary",
                                                    )}
                                                >
                                                    <Icon className="h-5 w-5" />
                                                </span>
                                                <span className="min-w-0 flex-1">
                                                    <span className="flex flex-wrap items-center justify-between gap-2">
                                                        <span className="text-sm font-semibold text-foreground">
                                                            {opt.title}
                                                        </span>
                                                        <span className="rounded-full bg-background/90 px-2 py-0.5 text-[10px] font-semibold text-secondary border border-border/70">
                                                            {opt.badge}
                                                        </span>
                                                    </span>
                                                    <span className="mt-1 block text-xs leading-relaxed text-secondary">
                                                        {opt.description}
                                                    </span>
                                                </span>
                                                {selected && (
                                                    <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
                                                )}
                                            </button>
                                        );
                                    })}
                                </div>

                                <button
                                    type="button"
                                    onClick={handleAccountTypeContinue}
                                    data-testid="onboarding-type-continue"
                                    className="inline-flex w-full items-center justify-center gap-2 rounded-full bg-primary px-6 py-3.5 text-sm font-semibold text-primary-foreground shadow-lg shadow-primary/20 transition-all duration-200 hover:-translate-y-px hover:bg-primary-hover hover:shadow-xl hover:shadow-primary/30 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-card active:translate-y-0"
                                >
                                    Continue as {selectedMeta?.title}
                                    <ArrowRight className="h-4 w-4" />
                                </button>
                            </div>
                        </>
                    ) : (
                        <>
                            <div className="mb-6 space-y-2">
                                <button
                                    type="button"
                                    onClick={() => setStep("account_type")}
                                    data-testid="onboarding-back-to-type"
                                    className="inline-flex items-center gap-1.5 text-xs font-medium text-secondary hover:text-foreground"
                                >
                                    <ArrowLeft className="h-3.5 w-3.5" /> Change account type
                                </button>
                                <h1 className="font-display text-3xl font-bold tracking-tight text-foreground sm:text-4xl">
                                    {accountType === "citizen"
                                        ? "Complete your Citizen profile"
                                        : accountType === "pcrn_l1"
                                          ? "Details for PCRN Level 1"
                                          : "Details for Partner NGO"}
                                </h1>
                                <p className="text-sm leading-relaxed text-secondary sm:text-base">
                                    {accountType === "citizen"
                                        ? "Confirm your details so we can route reports to the right local responders."
                                        : "Save your contact details first — next, you'll complete verification for this role."}
                                </p>
                            </div>

                            <div className="space-y-6 rounded-3xl border border-border/60 bg-card/70 p-6 shadow-2xl shadow-foreground/10 backdrop-blur-[16px] sm:p-8">
                                <CitizenOnboardingDetails
                                    onCompleteChange={setDetailsComplete}
                                    onProfileChange={setProfileData}
                                />

                                {/* Continue */}
                                <button
                                    type="button"
                                    onClick={handleContinue}
                                    disabled={!canContinue}
                                    data-testid="onboarding-continue"
                                    className="inline-flex w-full items-center justify-center gap-2 rounded-full bg-primary px-6 py-3.5 text-sm font-semibold text-primary-foreground shadow-lg shadow-primary/20 transition-all duration-200 hover:-translate-y-px hover:bg-primary-hover hover:shadow-xl hover:shadow-primary/30 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-card active:translate-y-0 disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:translate-y-0"
                                >
                                    {isSaving ? (
                                        <>
                                            <Loader2 className="h-4 w-4 animate-spin" />
                                            Saving…
                                        </>
                                    ) : (
                                        <>
                                            {accountType === "citizen" ? "Continue" : "Save & Continue to Application"}
                                            <ArrowRight className="h-4 w-4" />
                                        </>
                                    )}
                                </button>

                                {/* Trust line */}
                                <div className="flex items-start gap-2.5 rounded-2xl border border-border/60 bg-background/60 p-3.5 text-xs leading-relaxed text-secondary backdrop-blur-sm">
                                    <Lock className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
                                    <span>
                                        Your number and location are never shared with anyone
                                        you report to.
                                    </span>
                                </div>
                            </div>
                        </>
                    )}
                </div>
            </div>
        </div>
    );
}
