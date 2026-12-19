/** Boop configuration, return addresses and browser binding for Sign in with 1Keep. */
import type { OneKeepClientConfig } from "../../packages/onekeep-client/index";

/**
 * Where the app goes back to on iOS and Android: an https link only the real app can
 * claim (Universal Links / verified App Links, RFC 8252 §7.2). Not a private-use scheme:
 * any app can register one of those and catch a flow it started itself.
 * Listed in public/.well-known/apple-app-site-association and the Android manifest.
 */
export const NATIVE_RETURN = "https://boop.ad/auth/1keep/app";
/** The web app's return path, on one of ONEKEEP_WEB_ORIGINS. */
export const WEB_RETURN_PATH = "/auth/1keep/done";
/** The binding cookie set by /auth/1keep/go and read by the callback. */
export const FLOW_COOKIE = "boop_1keep_flow";
/** A sign-in must reach 1Keep's callback within this long of starting. */
export const FLOW_TTL_MS = 10 * 60 * 1000;
/** The app must redeem the one-time handoff code within this long. */
export const HANDOFF_TTL_MS = 2 * 60 * 1000;

export type OneKeepPlatform = "web" | "ios" | "android";
export type OneKeepIntent = "signin" | "link";

export interface OneKeepConfig extends OneKeepClientConfig {
  /** Exact origins the web app may be sent back to. */
  webOrigins: string[];
  /** ONEKEEP_NATIVE: the iOS and Android apps may start a flow too. Off by default. */
  native: boolean;
}

const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);

/** An origin only: https, or http on a loopback host. Returns it normalised, or null. */
export function parseOrigin(value: string): string | null {
  let url: URL;
  try { url = new URL(value); } catch { return null; }
  if (url.username || url.password) return null;
  if (url.protocol !== "https:" && !(url.protocol === "http:" && LOOPBACK.has(url.hostname))) return null;
  if (value.replace(/\/$/, "") !== url.origin) return null; // no path, query or fragment
  return url.origin;
}

/**
 * The deployment's settings, or null when the switch is off or a value is
 * missing. A missing value is logged by name, never by value.
 */
export function oneKeepConfig(env: Record<string, string | undefined> = process.env, log: (line: string) => void = console.error): OneKeepConfig | null {
  if (env.ONEKEEP_SIGNIN !== "true") return null;
  const problems: string[] = [];
  const issuer = parseOrigin(env.ONEKEEP_ISSUER ?? "");
  if (!issuer) problems.push("ONEKEEP_ISSUER (an https origin, no path)");
  const clientId = env.ONEKEEP_CLIENT_ID ?? "";
  if (!/^[A-Za-z0-9._-]{3,64}$/.test(clientId)) problems.push("ONEKEEP_CLIENT_ID");
  const clientSecret = env.ONEKEEP_CLIENT_SECRET ?? "";
  if (clientSecret.length < 16) problems.push("ONEKEEP_CLIENT_SECRET");
  const site = parseOrigin(env.CONVEX_SITE_URL ?? "");
  if (!site) problems.push("CONVEX_SITE_URL");
  // An http (loopback) issuer is for local tests only: not on a deployment that is itself https.
  if (issuer?.startsWith("http:") && !site?.startsWith("http:")) problems.push("ONEKEEP_ISSUER (http only when this deployment is local)");
  const webOrigins = (env.ONEKEEP_WEB_ORIGINS ?? "").split(",").map(s => s.trim()).filter(Boolean);
  const parsedOrigins = webOrigins.map(parseOrigin);
  if (webOrigins.length === 0 || parsedOrigins.some(o => o === null)) problems.push("ONEKEEP_WEB_ORIGINS (comma-separated origins)");
  if (problems.length > 0) {
    log(`[1keep] ONEKEEP_SIGNIN is on but these settings are missing or invalid, so 1Keep sign-in stays off: ${problems.join(", ")}`);
    return null;
  }
  return { issuer: issuer!, clientId, clientSecret, redirectUri: `${site}/auth/1keep/callback`, webOrigins: parsedOrigins as string[], native: env.ONEKEEP_NATIVE === "true" };
}

// ---------------------------------------------------------------------------
// Where the app goes back to, and the binding cookie.
// ---------------------------------------------------------------------------

/** The return URL for a flow, or null if the origin isn't allowed. */
export function returnUrl(cfg: OneKeepConfig, platform: OneKeepPlatform, webOrigin: string | undefined): string | null {
  if (platform === "ios" || platform === "android") return NATIVE_RETURN;
  const origin = webOrigin ? parseOrigin(webOrigin) : null;
  if (!origin || !cfg.webOrigins.includes(origin)) return null;
  return `${origin}${WEB_RETURN_PATH}`;
}

/** The fragment carries the handoff code, so it never reaches a server log or a Referer. */
export function returnWith(base: string, params: Record<string, string>): string {
  return `${base}#${new URLSearchParams(params).toString()}`;
}

export function flowCookie(value: string, secure: boolean, maxAgeSeconds = FLOW_TTL_MS / 1000): string {
  // Lax, not Strict: the callback is a top-level navigation from 1Keep's site.
  return `${FLOW_COOKIE}=${value}; HttpOnly; Path=/auth/1keep; Max-Age=${maxAgeSeconds}; SameSite=Lax${secure ? "; Secure" : ""}`;
}

export function readCookie(header: string | null, name: string): string | null {
  if (!header) return null;
  for (const part of header.split(";")) {
    const [k, ...rest] = part.trim().split("=");
    if (k === name) return rest.join("=");
  }
  return null;
}

/** A plain page for the cases with nowhere safe to send the person back to. */
export function problemPage(message: string, status = 400): Response {
  const esc = message.replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
  return new Response(
    `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>boop</title>` +
    `<body style="font:16px system-ui,sans-serif;max-width:32rem;margin:15vh auto;padding:0 1rem;color:#1c1b22">` +
    `<h1 style="font-size:1.25rem">Couldn't finish signing in with 1Keep</h1><p>${esc}</p><p>Go back to boop and try again.</p></body>`,
    { status, headers: securityHeaders({ "content-type": "text/html; charset=utf-8" }) },
  );
}

export function securityHeaders(extra: Record<string, string> = {}): Record<string, string> {
  return {
    "cache-control": "no-store",
    "referrer-policy": "no-referrer",
    "x-content-type-options": "nosniff",
    "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
    ...extra,
  };
}
