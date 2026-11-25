// Test IDs for the auth feature (Google Sign-In, Gmail OTP verification, logout).
// Add new keys here as you wire up additional auth UI; see ./index.js for
// the recipe to add a new feature file.
//
// Directive:
//   - Keys are camelCase, values are kebab-case shaped as `<feature>-<element>`
//     (or `<feature>-<element>-<qualifier>` when an element repeats). Examples:
//     'google-auth-btn', 'otp-code-input', 'logout-button'.
//   - Reference them in JSX as `data-testid={LOGIN.googleButton}` (or relative).
//
// Why kebab-case values: required by qabot's CSS-attribute selector matcher
// and the lint rule `emergent(kebab-case-testid)`.

export const LOGIN = {
	googleButton: 'google-auth-btn',
	demoButton: 'demo-signin-btn',
};

export const OTP = {
	card: 'email-otp-verification-card',
	codeInput: 'otp-code-input',
	verifyButton: 'otp-verify-submit-btn',
	resendButton: 'otp-resend-btn',
	changeAccountButton: 'otp-change-account-btn',
};

export const LOGOUT = {
	button: 'logout-button',
};
