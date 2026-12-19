/** How long boop sessions last. Read by the server (convex/lib) and the app. */

const DAY_SECONDS = 24 * 60 * 60;
export const DAY_MS = DAY_SECONDS * 1000;

export const WEB_SESSION_SECONDS = 30 * DAY_SECONDS;

/**
 * A phone session's hard limit. After it the app asks for a new sign-in code.
 * Sessions signed before phones got a limit carry no `exp`; they get the same
 * limit counted from their `iat` (legacyMobileExpiresAt).
 */
export const MOBILE_SESSION_SECONDS = 365 * DAY_SECONDS;

/**
 * A phone session unused for this long is signed out on the server. Opening
 * the app pushes the deadline back (establishSessionRecord, at most daily).
 */
export const MOBILE_IDLE_MS = 90 * DAY_MS;

/** The `sessionType` of phone sessions. The legacy one was signed without `exp`. */
export const MOBILE_SESSION_TYPES = ["mobile", "mobile_persistent"] as const;

/** When a phone session signed without `exp` stops being accepted (ms). */
export function legacyMobileExpiresAt(iat: number): number {
  return (iat + MOBILE_SESSION_SECONDS) * 1000;
}
