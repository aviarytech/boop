/**
 * Sign in with 1Keep: the OpenID Connect relying-party side, with no Convex
 * imports so the tests can drive it against a real or in-test provider.
 *
 * 1Keep (aviarytech/1keep, service/) is an ordinary OIDC provider: authorization
 * code flow, PKCE S256, `client_secret_basic`, RS256 ID tokens and a pairwise
 * `sub`. Boop keys an account on (iss, sub) and never on email (1Keep PLAN.md
 * R7.15). The routes are in convex/oneKeepHttp.ts and the stored state in
 * convex/oneKeep.ts.
 *
 * Off unless the deployment sets ONEKEEP_SIGNIN=true; see oneKeepConfig.
 */
import * as jose from "jose";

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

export interface OneKeepConfig {
  issuer: string;
  clientId: string;
  clientSecret: string;
  /** `${CONVEX_SITE_URL}/auth/1keep/callback`, registered exactly with 1Keep. */
  redirectUri: string;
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
// Small crypto helpers (Web Crypto only: Convex's runtime has no node:crypto).
// ---------------------------------------------------------------------------

export function randomToken(bytes = 32): string {
  const b = new Uint8Array(bytes);
  crypto.getRandomValues(b);
  return jose.base64url.encode(b);
}

export async function sha256b64u(value: string): Promise<string> {
  return jose.base64url.encode(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value))));
}

/** A base64url S256 value: 32 bytes, 43 characters, no padding. */
export const S256_VALUE = /^[A-Za-z0-9_-]{43}$/;
/** A random token from randomToken(32). */
export const TOKEN_VALUE = /^[A-Za-z0-9_-]{43}$/;

export function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

// ---------------------------------------------------------------------------
// Discovery, token exchange and ID token checks.
// ---------------------------------------------------------------------------

export interface ProviderMetadata {
  issuer: string;
  authorization_endpoint: string;
  token_endpoint: string;
  jwks_uri: string;
  authorization_response_iss_parameter_supported?: boolean;
}

type Fetch = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

const DISCOVERY_TTL_MS = 10 * 60 * 1000;
const discoveryCache = new Map<string, { at: number; meta: ProviderMetadata }>();
const jwksCache = new Map<string, ReturnType<typeof jose.createRemoteJWKSet>>();

/** Test hook: forget cached metadata and key sets. */
export function resetOneKeepCaches() { discoveryCache.clear(); jwksCache.clear(); }

function sameOrigin(url: unknown, origin: string): url is string {
  if (typeof url !== "string") return false;
  try { return new URL(url).origin === origin; } catch { return false; }
}

/**
 * Read 1Keep's discovery document. Its issuer must be exactly the configured
 * one, and every endpoint must be on that origin, so a tampered or misrouted
 * document can't send codes or the client secret anywhere else.
 */
export async function discover(issuer: string, fetchFn: Fetch = fetch, now = Date.now()): Promise<ProviderMetadata> {
  const cached = discoveryCache.get(issuer);
  if (cached && now - cached.at < DISCOVERY_TTL_MS) return cached.meta;
  const res = await fetchFn(`${issuer}/.well-known/openid-configuration`, { redirect: "error", headers: { accept: "application/json" } });
  if (!res.ok) throw new Error(`1Keep discovery answered ${res.status}`);
  const meta = await res.json() as Record<string, unknown>;
  if (meta.issuer !== issuer) throw new Error("1Keep discovery names a different issuer");
  for (const key of ["authorization_endpoint", "token_endpoint", "jwks_uri"] as const) {
    if (!sameOrigin(meta[key], issuer)) throw new Error(`1Keep discovery: ${key} is not on the issuer's origin`);
  }
  const methods = meta.code_challenge_methods_supported;
  if (Array.isArray(methods) && !methods.includes("S256")) throw new Error("1Keep discovery: S256 PKCE not offered");
  const algs = meta.id_token_signing_alg_values_supported;
  if (Array.isArray(algs) && !algs.includes("RS256")) throw new Error("1Keep discovery: RS256 not offered");
  const result: ProviderMetadata = {
    issuer,
    authorization_endpoint: meta.authorization_endpoint as string,
    token_endpoint: meta.token_endpoint as string,
    jwks_uri: meta.jwks_uri as string,
    authorization_response_iss_parameter_supported: meta.authorization_response_iss_parameter_supported === true,
  };
  discoveryCache.set(issuer, { at: now, meta: result });
  return result;
}

/**
 * Allowance, in seconds, between 1Keep's clock and ours when checking a link's
 * auth_time (the same 10 s Print uses).
 */
export const AUTH_TIME_SKEW_S = 10;

/**
 * A link asks 1Keep for a fresh sign-in (prompt=login, max_age=0): a 1Keep
 * session someone else left in a shared browser must not be linked to the
 * signed-in boop account. Sign-in may still use an existing 1Keep session.
 */
export function authorizationUrl(
  cfg: OneKeepConfig, meta: ProviderMetadata,
  p: { state: string; nonce: string; codeChallenge: string; intent: "signin" | "link" },
): string {
  const url = new URL(meta.authorization_endpoint);
  const params = new URLSearchParams({
    response_type: "code",
    client_id: cfg.clientId,
    redirect_uri: cfg.redirectUri,
    scope: "openid",
    state: p.state,
    nonce: p.nonce,
    code_challenge: p.codeChallenge,
    code_challenge_method: "S256",
  });
  if (p.intent === "link") {
    params.set("prompt", "login");
    params.set("max_age", "0");
  }
  url.search = params.toString();
  return url.toString();
}

/** RFC 6749 §2.3.1: each part is form-urlencoded before joining. */
function basicAuth(id: string, secret: string): string {
  const enc = (s: string) => encodeURIComponent(s).replace(/%20/g, "+");
  return `Basic ${btoa(`${enc(id)}:${enc(secret)}`)}`;
}

export async function exchangeCode(cfg: OneKeepConfig, meta: ProviderMetadata, code: string, codeVerifier: string, fetchFn: Fetch = fetch): Promise<string> {
  const res = await fetchFn(meta.token_endpoint, {
    method: "POST",
    redirect: "error",
    headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json", authorization: basicAuth(cfg.clientId, cfg.clientSecret) },
    body: new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: cfg.redirectUri, code_verifier: codeVerifier }).toString(),
  });
  // 1Keep's error bodies are its own; they are not passed on to the browser.
  if (!res.ok) throw new Error(`1Keep token endpoint answered ${res.status}`);
  const body = await res.json() as Record<string, unknown>;
  if (typeof body.id_token !== "string" || !body.id_token) throw new Error("1Keep returned no ID token");
  return body.id_token;
}

function jwksFor(uri: string) {
  let set = jwksCache.get(uri);
  // Re-fetched when a token names a kid it doesn't hold (1Keep key rollover, PLAN.md M1).
  if (!set) { set = jose.createRemoteJWKSet(new URL(uri), { cooldownDuration: 30_000, cacheMaxAge: 10 * 60_000 }); jwksCache.set(uri, set); }
  return set;
}

export interface OneKeepIdentity { iss: string; sub: string }

/**
 * Check an ID token: RS256 signature against 1Keep's JWKS, issuer, audience,
 * azp, expiry, issued-at and the nonce this flow sent. Returns (iss, sub) only:
 * nothing else in the token is used to find or make an account.
 *
 * `authAfter` (ms, link flows only): the person must have signed in to 1Keep
 * after this moment, give or take AUTH_TIME_SKEW_S. A token without auth_time
 * is refused.
 */
export async function verifyIdToken(
  idToken: string,
  p: { issuer: string; clientId: string; nonce: string; jwksUri: string; keys?: jose.JWTVerifyGetKey; currentDate?: Date; authAfter?: number },
): Promise<OneKeepIdentity> {
  const { payload } = await jose.jwtVerify(idToken, p.keys ?? jwksFor(p.jwksUri), {
    algorithms: ["RS256"],
    issuer: p.issuer,
    audience: p.clientId,
    requiredClaims: ["sub", "iat", "exp", "nonce"],
    maxTokenAge: "10 minutes",
    clockTolerance: 30,
    currentDate: p.currentDate,
  });
  const aud = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
  if (payload.azp !== undefined && payload.azp !== p.clientId) throw new Error("ID token azp is another app");
  if (aud.length > 1 && payload.azp !== p.clientId) throw new Error("ID token has several audiences and no azp for Boop");
  if (typeof payload.nonce !== "string" || !constantTimeEqual(payload.nonce, p.nonce)) throw new Error("ID token nonce does not match");
  if (typeof payload.sub !== "string" || payload.sub.length === 0 || payload.sub.length > 255) throw new Error("ID token sub is invalid");
  if (p.authAfter !== undefined) {
    const authTime = payload.auth_time;
    if (typeof authTime !== "number" || !Number.isFinite(authTime)) throw new Error("ID token has no auth_time for a link");
    if (authTime < Math.floor(p.authAfter / 1000) - AUTH_TIME_SKEW_S) throw new Error("1Keep sign-in is older than this link");
  }
  return { iss: p.issuer, sub: payload.sub };
}

/**
 * RFC 9207: when 1Keep says it sends `iss` on the redirect, it must be there
 * and be this issuer; when it doesn't say so, a present `iss` must still match.
 */
export function callbackIssuerOk(meta: ProviderMetadata, iss: string | null): boolean {
  if (iss === null) return meta.authorization_response_iss_parameter_supported !== true;
  return iss === meta.issuer;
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
