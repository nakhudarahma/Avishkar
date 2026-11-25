import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
    formatCountdownSeconds,
    getRemainingSeconds,
    isValidSixDigitOtp,
    sanitizeOtpInput,
} from "../otpHelpers.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const frontendSrcDir = path.resolve(__dirname, "../..");

test("sanitizeOtpInput preserves leading zeroes, accepts pasted whitespace, and strips non-digits", () => {
    assert.equal(sanitizeOtpInput("004219"), "004219");
    assert.equal(sanitizeOtpInput("012 345\n"), "012345");
    assert.equal(sanitizeOtpInput("code: 98ab76543"), "987654");
    assert.equal(isValidSixDigitOtp("004219"), true);
    assert.equal(isValidSixDigitOtp("00421"), false);
});

test("countdown helpers compute bounded remaining seconds and MM:SS format", () => {
    const base = Date.parse("2026-11-24T12:00:00.000Z");
    assert.equal(getRemainingSeconds("2026-11-24T12:05:00.000Z", base), 300);
    assert.equal(getRemainingSeconds("2026-11-24T11:59:00.000Z", base), 0);
    assert.equal(formatCountdownSeconds(300), "05:00");
    assert.equal(formatCountdownSeconds(9), "00:09");
});

test("Login, L3Login, L3Invite, Onboarding, CitizenOnboardingDetails, api.js, and EmailOtpVerificationCard enforce Google-only + mandatory Gmail OTP", () => {
    const appJs = fs.readFileSync(path.join(frontendSrcDir, "App.js"), "utf8");
    const apiJs = fs.readFileSync(path.join(frontendSrcDir, "lib/api.js"), "utf8");
    const otpHelpers = fs.readFileSync(path.join(frontendSrcDir, "lib/otpHelpers.js"), "utf8");
    const loginJsx = fs.readFileSync(path.join(frontendSrcDir, "pages/Login.jsx"), "utf8");
    const l3LoginJsx = fs.readFileSync(path.join(frontendSrcDir, "pages/l3/L3Login.jsx"), "utf8");
    const l3InviteJsx = fs.readFileSync(path.join(frontendSrcDir, "pages/l3/L3Invite.jsx"), "utf8");
    const onboardingJsx = fs.readFileSync(path.join(frontendSrcDir, "pages/Onboarding.jsx"), "utf8");
    const detailsJsx = fs.readFileSync(
        path.join(frontendSrcDir, "components/onboarding/CitizenOnboardingDetails.jsx"),
        "utf8",
    );
    const ngoSignupJsx = fs.readFileSync(path.join(frontendSrcDir, "pages/ngo/NGOSignup.jsx"), "utf8");
    const otpCardJsx = fs.readFileSync(
        path.join(frontendSrcDir, "components/EmailOtpVerificationCard.jsx"),
        "utf8",
    );

    // signInWithGoogle must intercept otp_required before calling saveSession
    assert.match(apiJs, /if \(res\?\.otp_required && res\?\.challenge_token\)/);
    assert.match(apiJs, /\/auth\/otp\/verify/);
    assert.match(apiJs, /\/auth\/otp\/resend/);
    assert.match(apiJs, /\/auth\/otp\/cancel/);
    assert.match(apiJs, /clearPendingOtpChallenge\(\)/);

    // Email/password and reset-password flows must be completely removed
    assert.equal(fs.existsSync(path.join(frontendSrcDir, "pages/ResetPassword.jsx")), false);
    assert.equal(fs.existsSync(path.join(frontendSrcDir, "lib/onboarding.js")), false);
    for (const src of [appJs, apiJs, loginJsx, l3LoginJsx, l3InviteJsx]) {
        assert.equal(/type=["']password["']/.test(src), false);
        assert.equal(/handleForgotPassword|registerAccount|requestPasswordReset|confirmPasswordReset|ResetPassword/.test(src), false);
    }

    // Challenge metadata stored locally must never contain raw OTP field
    assert.equal(/["']otp["']\s*:/.test(otpHelpers), false);
    assert.match(loginJsx, /GoogleSignInButton/);
    assert.match(loginJsx, /EmailOtpVerificationCard/);
    assert.match(loginJsx, /cancelExistingPendingChallenge/);
    assert.match(l3LoginJsx, /GoogleSignInButton/);
    assert.match(l3LoginJsx, /EmailOtpVerificationCard/);
    assert.match(l3InviteJsx, /GoogleSignInButton/);
    assert.match(l3InviteJsx, /EmailOtpVerificationCard/);
    assert.match(otpCardJsx, /onPaste=\{handlePaste\}/);
    assert.match(otpCardJsx, /Resend OTP/);

    // Onboarding uses real Google profile, has no hardcoded Aarav Sharma or mobile OTP stubs, and asks account type
    assert.match(detailsJsx, /useRole/);
    assert.equal(/Aarav Sharma|sendOtp|Send OTP|phoneVerified/.test(detailsJsx), false);
    assert.equal(/Send OTP|phoneVerified/.test(ngoSignupJsx), false);
    assert.match(onboardingJsx, /onboarding-type-\$\{opt\.id\}/);
    assert.match(onboardingJsx, /id:\s*"citizen"/);
    assert.match(onboardingJsx, /id:\s*"pcrn_l1"/);
    assert.match(onboardingJsx, /id:\s*"ngo"/);
    assert.match(onboardingJsx, /id:\s*"pcrn_l3"/);
});
