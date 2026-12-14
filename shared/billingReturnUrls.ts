/**
 * Where Stripe may send someone back to after Checkout or the Customer Portal.
 *
 * The client proposes successUrl / cancelUrl / returnUrl, and Stripe redirects there after
 * payment. Without a check, any signed-in caller could make a real boop-branded Stripe page
 * bounce to an arbitrary site (and the in-place upgrade path hands successUrl straight back
 * for the app to navigate to). The server therefore only accepts addresses on Boop's own
 * origins: https://boop.ad and https://www.boop.ad, plus any origins listed in the Convex
 * env var BILLING_RETURN_ORIGINS (comma-separated, e.g. a staging deployment's web origin or
 * http://localhost:5173 for local development). Production does not need to set it.
 *
 * Native builds (Capacitor) have no real origin of their own (window.location.origin is
 * https://localhost or capacitor://localhost), so the client uses CANONICAL_APP_ORIGIN there.
 */

export const CANONICAL_APP_ORIGIN = "https://boop.ad";

const DEFAULT_ORIGINS = [CANONICAL_APP_ORIGIN, "https://www.boop.ad"];

/** Plenty for a path and query; Stripe rejects URLs over 5000 characters anyway. */
const MAX_RETURN_URL_LENGTH = 2048;

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

/** Plain DNS names (no wildcards or other punctuation the URL parser lets through) or IPv6 literals. */
const PLAIN_HOSTNAME = /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*|\[[0-9a-f:.]+\])$/;

export type BillingReturnEnv = Partial<Record<"BILLING_RETURN_ORIGINS", string>>;

/**
 * A bare origin from configuration ("https://staging.boop.ad", "http://localhost:5173"),
 * or null when the entry is not one: anything with a path, query, fragment or credentials,
 * a wildcard or other non-plain hostname, a non-http(s) scheme, or plain http to a
 * non-loopback host.
 */
export function normalizeOrigin(value: string): string | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return null;
  }
  if (url.username || url.password || url.search || url.hash) return null;
  if (url.pathname !== "/") return null;
  if (!PLAIN_HOSTNAME.test(url.hostname)) return null;
  if (url.protocol === "https:") return url.origin;
  if (url.protocol === "http:" && LOOPBACK_HOSTS.has(url.hostname)) return url.origin;
  return null;
}

/** The origins Stripe may return to: Boop's own, plus valid BILLING_RETURN_ORIGINS entries. */
export function allowedBillingReturnOrigins(env: BillingReturnEnv): Set<string> {
  const extra = (env.BILLING_RETURN_ORIGINS ?? "").split(",");
  const origins = new Set<string>(DEFAULT_ORIGINS);
  for (const entry of extra) {
    const origin = normalizeOrigin(entry);
    if (origin) origins.add(origin);
  }
  return origins;
}

function hasControlOrBackslash(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f || code === 0x5c) return true;
  }
  return false;
}

/**
 * The normalized return URL when it is an absolute http(s) URL on an allowed origin,
 * otherwise null. Comparison is on the parsed origin, so look-alikes such as
 * https://boop.ad.evil.example, https://boop.ad@evil.example or scheme tricks never match.
 */
export function allowedBillingReturnUrl(value: unknown, env: BillingReturnEnv): string | null {
  if (typeof value !== "string" || value.length === 0 || value.length > MAX_RETURN_URL_LENGTH) return null;
  // Control characters and backslashes are rewritten by the URL parser; refuse rather than guess.
  if (hasControlOrBackslash(value)) return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  if (url.username || url.password) return null;
  return allowedBillingReturnOrigins(env).has(url.origin) ? url.href : null;
}

/**
 * The origin the app should send to Stripe as its return address: the page's own origin on
 * the web, and the canonical public origin in the native apps, whose WebView origin
 * (https://localhost, capacitor://localhost) is not reachable from Stripe.
 */
export function billingReturnOrigin(isNative: boolean, pageOrigin: string): string {
  return isNative ? CANONICAL_APP_ORIGIN : pageOrigin;
}

/**
 * In the native apps, a URL the server hands back that is on Boop's own public origin (the
 * in-place plan change returns successUrl directly) must be opened as an in-app route: setting
 * window.location to https://boop.ad would hand it to the system browser and leave the app.
 * Returns the path + query + fragment to navigate to, or null to navigate normally (the web,
 * Stripe's own pages, anything unparsable).
 */
export function inAppPathForBillingUrl(url: string, isNative: boolean): string | null {
  if (!isNative) return null;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (!DEFAULT_ORIGINS.includes(parsed.origin) || parsed.username || parsed.password) return null;
  return `${parsed.pathname}${parsed.search}${parsed.hash}`;
}
