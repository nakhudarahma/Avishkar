/**
 * Citizen onboarding persistence — temporary localStorage stand-in.
 *
 * All onboarding storage reads/writes live here so they can be swapped for the
 * real profile API in one place. Nothing else in the app should touch these keys.
 */

const COMPLETE_KEY = "onboardingComplete";
const NAME_KEY = "onboardingName";
const PHONE_KEY = "onboardingPhone";
const STATE_KEY = "onboardingState";
const DISTRICT_KEY = "onboardingDistrict";
const DEMO_SKIP_KEY = "nirikshan.demoOnboardingSkipped";

function readLocal(key) {
    try {
        return window.localStorage.getItem(key);
    } catch (err) {
        return null;
    }
}

function writeLocal(key, value) {
    try {
        window.localStorage.setItem(key, value);
        return true;
    } catch (err) {
        return false;
    }
}

/**
 * Has the citizen finished onboarding?
 */
export function isOnboardingComplete() {
    // TODO: BACKEND — GET /api/profile/me and return profile.onboardingComplete.
    // For now: a persisted localStorage flag, or a demo session that skips setup.
    try {
        return (
            window.localStorage.getItem(COMPLETE_KEY) === "true" ||
            window.sessionStorage.getItem(DEMO_SKIP_KEY) === "true"
        );
    } catch (err) {
        return false;
    }
}

/**
 * Read the saved onboarding details (if any).
 */
export function getOnboardingProfile() {
    // TODO: BACKEND — GET /api/profile/me and read
    // { name, phone, state, district }.
    return {
        name: readLocal(NAME_KEY) || "",
        phone: readLocal(PHONE_KEY) || "",
        state: readLocal(STATE_KEY) || "",
        district: readLocal(DISTRICT_KEY) || "",
    };
}

/**
 * Persist name + phone + state + district and mark onboarding complete.
 */
export function saveOnboardingProfile({ name, phone, state, district }) {
    // TODO: BACKEND — PATCH /api/profile with
    // { name, phone, state, district, onboardingComplete: true } for the
    // signed-in user, then return the saved profile. Replace the localStorage
    // writes below.
    const nameSaved = writeLocal(NAME_KEY, name);
    const phoneSaved = writeLocal(PHONE_KEY, phone);
    const stateSaved = writeLocal(STATE_KEY, state);
    const districtSaved = writeLocal(DISTRICT_KEY, district);
    const completeSaved = writeLocal(COMPLETE_KEY, "true");
    return (
        nameSaved &&
        phoneSaved &&
        stateSaved &&
        districtSaved &&
        completeSaved
    );
}

/**
 * Demo accounts bypass onboarding entirely.
 */
export function skipOnboardingForDemo() {
    // TODO: BACKEND — demo sessions should bypass onboarding server-side and
    // must not persist a real citizen profile.
    try {
        window.sessionStorage.setItem(DEMO_SKIP_KEY, "true");
        return true;
    } catch (err) {
        return false;
    }
}

/**
 * Clear onboarding state (e.g. on logout).
 */
export function resetOnboarding() {
    // TODO: BACKEND — clear onboarding state server-side on logout.
    try {
        window.localStorage.removeItem(COMPLETE_KEY);
        window.localStorage.removeItem(NAME_KEY);
        window.localStorage.removeItem(PHONE_KEY);
        window.localStorage.removeItem(STATE_KEY);
        window.localStorage.removeItem(DISTRICT_KEY);
        window.sessionStorage.removeItem(DEMO_SKIP_KEY);
        return true;
    } catch (err) {
        return false;
    }
}

export const clearOnboarding = resetOnboarding;
