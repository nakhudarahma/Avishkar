/**
 * Citizen onboarding — front-end-only mocks.
 *
 * No backend exists yet. Each function below is a drop-in seam so a teammate
 * can replace the mock with the real API call without touching the UI.
 * Profile persistence lives in `@/lib/onboardingStore`.
 */

const OTP_TTL_SECONDS = 30;

/**
 * Request an OTP for the given phone number.
 */
export async function sendOtp(phone) {
    // TODO: BACKEND — POST /api/onboarding/otp/send with { phone }.
    // The server should generate a one-time code, send it via the SMS provider
    // (e.g. MSG91/Twilio), rate-limit requests, and return { success, expiresIn }.
    await new Promise((resolve) => setTimeout(resolve, 600));
    return { success: true, expiresIn: OTP_TTL_SECONDS };
}

/**
 * Verify the OTP the user entered.
 */
export async function verifyOtp(phone, otp) {
    // TODO: BACKEND — POST /api/onboarding/otp/verify with { phone, otp }.
    // The server must compare the code against the stored OTP, enforce expiry
    // and attempt limits, and return a short-lived verification token.
    // Mock: accept any 6-digit code.
    await new Promise((resolve) => setTimeout(resolve, 600));
    const isValid = /^\d{6}$/.test(otp);
    return {
        success: isValid,
        token: isValid ? "mock-verification-token" : null,
    };
}

export { OTP_TTL_SECONDS };
