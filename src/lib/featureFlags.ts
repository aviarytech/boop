/**
 * Feature flags. boop has no flag service: a flag is a build-time env var that
 * is off unless it is set to "true".
 */

/**
 * Settings → "Agent enrollment code" (docs/agent-enrollment-codes.md). The
 * server has its own switch, the Convex env var AGENT_ENROLLMENT_CODES.
 */
export const AGENT_ENROLLMENT_CODES_ENABLED = import.meta.env.VITE_AGENT_ENROLLMENT_CODES === "true";

/**
 * "Sign in with 1Keep" on the login page, and Link 1Keep in Settings
 * (docs/1keep-signin.md). The server has its own switch, the Convex env var
 * ONEKEEP_SIGNIN, and answers 404 on /auth/1keep/* while that is off.
 */
export const ONEKEEP_SIGNIN_ENABLED = import.meta.env.VITE_ONEKEEP_SIGNIN === "true";
