import React, { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { toast } from "sonner";
import { Lock, ArrowRight, Loader2 } from "lucide-react";
import { useRole } from "@/lib/role";
import {
    isOnboardingComplete,
    saveOnboardingProfile,
    clearOnboarding,
} from "@/lib/onboardingStore";
import CitizenOnboardingDetails from "@/components/onboarding/CitizenOnboardingDetails";

export default function Onboarding() {
    const navigate = useNavigate();
    const { setRole } = useRole();

    const [detailsComplete, setDetailsComplete] = useState(false);
    const [profileData, setProfileData] = useState(null);
    const [isSaving, setIsSaving] = useState(false);

    // Returning citizens never see onboarding again unless requested (?force=true or ?reset=true).
    useEffect(() => {
        const search = new URLSearchParams(window.location.search);
        if (search.get("force") === "true" || search.get("reset") === "true") {
            clearOnboarding();
            return;
        }
        // Only bounce to home if the profile was actually marked complete.
        if (isOnboardingComplete()) {
            navigate("/", { replace: true });
        }
    }, [navigate]);

    const handleContinue = () => {
        if (!detailsComplete || !profileData) return;

        setIsSaving(true);
        const saved = saveOnboardingProfile({
            name: profileData.name,
            phone: profileData.phone,
            state: profileData.state,
            district: profileData.district,
        });
        setIsSaving(false);

        if (!saved) {
            toast.error("Couldn't save your profile. Please try again.");
            return;
        }

        setRole("citizen");
        toast.success("Profile saved. Welcome to Nirikshan.");
        navigate("/");
    };

    const canContinue = detailsComplete && !isSaving;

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
                            Citizen setup
                        </div>
                    </div>
                </div>

                <div className="animate-in fade-in-0 slide-in-from-bottom-4 duration-500 ease-out">
                    <div className="mb-6">
                        <h1 className="font-display text-3xl font-bold tracking-tight text-foreground sm:text-4xl">
                            Almost there
                        </h1>
                        <p className="mt-2 text-sm leading-relaxed text-secondary sm:text-base">
                            Two quick details so we can verify you and route reports
                            to the right place.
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
                                    Continue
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
                </div>
            </div>
        </div>
    );
}
