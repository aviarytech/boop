/** Confidential 1Keep OIDC client. Keep credentials and flow state on the server. */
import * as jose from "jose";

export interface OneKeepClientConfig {
  issuer: string;
  clientId: string;
  clientSecret: string;
  /** Exact callback URL registered with 1Keep. */
  redirectUri: string;
}

// ---------------------------------------------------------------------------
// Small crypto helpers (Web Crypto only).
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

/** Allow for clock skew when a new link requires fresh authentication. */
export const AUTH_TIME_SKEW_MS = 10_000;
export const AUTH_TIME_SKEW_S = AUTH_TIME_SKEW_MS / 1000;

/** Print checks the verified auth_time against the exact start, including milliseconds. */
export function isFreshAuthentication(authTime: unknown, startedAtMs: number): boolean {
  return typeof authTime === "number" && authTime * 1000 >= startedAtMs - AUTH_TIME_SKEW_MS;
}

interface AuthorizationRequest {
  state: string;
  nonce: string;
  codeChallenge: string;
  intent: "signin" | "link" | "setup";
}

/** Parameters shared with Print's openid-client, which supplies client_id and response_type. */
export function authorizationParameters(redirectUri: string, p: AuthorizationRequest): Record<string, string> {
  return {
    redirect_uri: redirectUri,
    scope: "openid",
    state: p.state,
    nonce: p.nonce,
    code_challenge: p.codeChallenge,
    code_challenge_method: "S256",
    ...(p.intent !== "signin" ? { prompt: "login" } : {}),
  };
}

/** Boop also requests max_age=0 when linking to prevent reuse of a shared browser session. */
export function authorizationUrl(
  cfg: OneKeepClientConfig, meta: ProviderMetadata,
  p: AuthorizationRequest & { intent: "signin" | "link" },
): string {
  const url = new URL(meta.authorization_endpoint);
  const params = new URLSearchParams({
    response_type: "code",
    client_id: cfg.clientId,
    ...authorizationParameters(cfg.redirectUri, p),
  });
  if (p.intent === "link") params.set("max_age", "0");
  url.search = params.toString();
  return url.toString();
}

/** RFC 6749 §2.3.1: each part is form-urlencoded before joining. */
function basicAuth(id: string, secret: string): string {
  const enc = (s: string) => encodeURIComponent(s).replace(/%20/g, "+");
  return `Basic ${btoa(`${enc(id)}:${enc(secret)}`)}`;
}

export async function exchangeCode(cfg: OneKeepClientConfig, meta: ProviderMetadata, code: string, codeVerifier: string, fetchFn: Fetch = fetch): Promise<string> {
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
  if (aud.length > 1 && payload.azp !== p.clientId) throw new Error("ID token has several audiences and no azp for this client");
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
