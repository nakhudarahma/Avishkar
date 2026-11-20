// TODO: BACKEND: replace in-memory demo store with profile/onboarding API.
export {
    isOnboardingComplete,
    getOnboardingComplete,
    isOnboardingDemoSkipped,
    getOnboardingProfile,
    saveOnboardingProfile,
    skipOnboardingForDemo,
    resetOnboarding,
    clearOnboarding,
} from "@/lib/demoStore";
