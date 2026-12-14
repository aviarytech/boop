/**
 * Sign in with 1Keep: the server-side checks in convex/lib/oneKeep.ts, run
 * against a small OIDC provider made here (RS256 keys from jose), and the
 * app's parsing of the return URL. The provider is called in-process: the
 * test setup's happy-dom replaces the global fetch, so nothing here uses it.
 */
import { beforeAll, beforeEach, describe, expect, test } from "bun:test";
import * as jose from "jose";
import {
  authorizationUrl, callbackIssuerOk, constantTimeEqual, discover, exchangeCode, flowCookie, oneKeepConfig,
  parseOrigin, readCookie, resetOneKeepCaches, returnUrl, returnWith, sha256b64u, verifyIdToken,
  NATIVE_RETURN, type OneKeepConfig, type ProviderMetadata,
} from "../../convex/lib/oneKeep";
import { appPathFor } from "../lib/deeplinks";
import { parseOneKeepReturn } from "../lib/oneKeep";
import { stripUrlFragments } from "../lib/analytics";

const issuer = "https://1keep.test";
let jwks: ReturnType<typeof jose.createLocalJWKSet>;
let key: CryptoKey;
let otherKey: CryptoKey;
const KID = "test-1";
let lastTokenRequest: { auth: string | null; body: URLSearchParams } | null = null;
let discoveryOverride: Record<string, unknown> | null = null;

beforeAll(async () => {
  const pair = await jose.generateKeyPair("RS256", { extractable: true });
  key = pair.privateKey as CryptoKey;
  otherKey = (await jose.generateKeyPair("RS256")).privateKey as CryptoKey;
  const jwk = { ...(await jose.exportJWK(pair.publicKey)), kid: KID, alg: "RS256", use: "sig" };
  jwks = jose.createLocalJWKSet({ keys: [jwk] });
});

async function provider(req: Request): Promise<Response> {
  const url = new URL(req.url);
  if (url.origin !== issuer) return new Response("wrong host", { status: 502 });
  if (url.pathname === "/.well-known/openid-configuration") {
    return Response.json(discoveryOverride ?? {
      issuer,
      authorization_endpoint: `${issuer}/authorize`,
      token_endpoint: `${issuer}/token`,
      jwks_uri: `${issuer}/jwks`,
      code_challenge_methods_supported: ["S256"],
      id_token_signing_alg_values_supported: ["RS256"],
      authorization_response_iss_parameter_supported: true,
    });
  }
  if (url.pathname === "/token" && req.method === "POST") {
    lastTokenRequest = { auth: req.headers.get("authorization"), body: new URLSearchParams(await req.text()) };
    return Response.json({ id_token: "the.id.token", token_type: "Bearer" });
  }
  return new Response("not found", { status: 404 });
}
const fakeFetch = (input: string | URL | Request, init?: RequestInit) => provider(new Request(input, init));

beforeEach(() => { resetOneKeepCaches(); discoveryOverride = null; lastTokenRequest = null; });

const cfg = (): OneKeepConfig => ({
  issuer, clientId: "boop", clientSecret: "s3cret value+/=", redirectUri: "https://site.example/auth/1keep/callback",
  webOrigins: ["https://boop.ad"],
});

async function idToken(claims: Record<string, unknown> = {}, opts: { signWith?: CryptoKey; kid?: string; iat?: number } = {}) {
  const now = Math.floor(Date.now() / 1000);
  return new jose.SignJWT({ nonce: "the-nonce", ...claims })
    .setProtectedHeader({ alg: "RS256", kid: opts.kid ?? KID })
    .setIssuer((claims.iss as string) ?? issuer)
    .setAudience((claims.aud as string | string[]) ?? "boop")
    .setSubject((claims.sub as string) ?? "pairwise-sub-1")
    .setIssuedAt(opts.iat ?? now)
    .setExpirationTime((opts.iat ?? now) + 300)
    .sign(opts.signWith ?? key);
}

const check = (token: string, nonce = "the-nonce") =>
  verifyIdToken(token, { issuer, clientId: "boop", nonce, jwksUri: `${issuer}/jwks`, keys: jwks });

describe("ID token checks", () => {
  test("a good token gives (iss, sub) and nothing else", async () => {
    const identity = await check(await idToken({ email: "someone@example.com" }));
    expect(identity).toEqual({ iss: issuer, sub: "pairwise-sub-1" });
  });

  test("wrong signing key is refused", async () => {
    await expect(check(await idToken({}, { signWith: otherKey }))).rejects.toThrow();
  });

  test("wrong issuer is refused", async () => {
    await expect(check(await idToken({ iss: "https://evil.example" }))).rejects.toThrow();
  });

  test("another app's audience is refused", async () => {
    await expect(check(await idToken({ aud: "print" }))).rejects.toThrow();
  });

  test("several audiences need azp = boop", async () => {
    await expect(check(await idToken({ aud: ["boop", "print"] }))).rejects.toThrow();
    await expect(check(await idToken({ aud: ["boop", "print"], azp: "print" }))).rejects.toThrow();
    expect((await check(await idToken({ aud: ["boop", "print"], azp: "boop" }))).sub).toBe("pairwise-sub-1");
  });

  test("a different nonce is refused", async () => {
    await expect(check(await idToken(), "another-nonce")).rejects.toThrow("nonce");
  });

  test("a token without a nonce is refused", async () => {
    const now = Math.floor(Date.now() / 1000);
    const token = await new jose.SignJWT({}).setProtectedHeader({ alg: "RS256", kid: KID })
      .setIssuer(issuer).setAudience("boop").setSubject("s").setIssuedAt(now).setExpirationTime(now + 300).sign(key);
    await expect(check(token)).rejects.toThrow();
  });

  test("an old token is refused", async () => {
    await expect(check(await idToken({}, { iat: Math.floor(Date.now() / 1000) - 3600 }))).rejects.toThrow();
  });

  test("an unsigned or HS256 token is refused", async () => {
    const unsigned = new jose.UnsecuredJWT({ nonce: "the-nonce" }).setIssuer(issuer).setAudience("boop").setSubject("s").setIssuedAt().setExpirationTime("5m").encode();
    await expect(check(unsigned)).rejects.toThrow();
    const hs = await new jose.SignJWT({ nonce: "the-nonce" }).setProtectedHeader({ alg: "HS256" })
      .setIssuer(issuer).setAudience("boop").setSubject("s").setIssuedAt().setExpirationTime("5m")
      .sign(new TextEncoder().encode("x".repeat(32)));
    await expect(check(hs)).rejects.toThrow();
  });
});

describe("discovery", () => {
  test("reads the endpoints", async () => {
    const meta = await discover(issuer, fakeFetch);
    expect(meta.token_endpoint).toBe(`${issuer}/token`);
    expect(meta.authorization_response_iss_parameter_supported).toBe(true);
  });

  test("refuses a document naming another issuer", async () => {
    discoveryOverride = { issuer: "https://evil.example", authorization_endpoint: `${issuer}/a`, token_endpoint: `${issuer}/t`, jwks_uri: `${issuer}/j` };
    await expect(discover(issuer, fakeFetch)).rejects.toThrow("different issuer");
  });

  test("refuses endpoints on another origin, so the secret can't be sent elsewhere", async () => {
    discoveryOverride = { issuer, authorization_endpoint: `${issuer}/a`, token_endpoint: "https://evil.example/token", jwks_uri: `${issuer}/j` };
    await expect(discover(issuer, fakeFetch)).rejects.toThrow("token_endpoint");
  });

  test("refuses a provider without S256", async () => {
    discoveryOverride = { issuer, authorization_endpoint: `${issuer}/a`, token_endpoint: `${issuer}/t`, jwks_uri: `${issuer}/j`, code_challenge_methods_supported: ["plain"] };
    await expect(discover(issuer, fakeFetch)).rejects.toThrow("S256");
  });
});

describe("authorization request and token exchange", () => {
  test("the authorize URL asks for code + PKCE S256 with state and nonce", async () => {
    const meta = await discover(issuer, fakeFetch);
    const url = new URL(authorizationUrl(cfg(), meta, { state: "st", nonce: "no", codeChallenge: "ch" }));
    expect(url.origin + url.pathname).toBe(`${issuer}/authorize`);
    expect(Object.fromEntries(url.searchParams)).toEqual({
      response_type: "code", client_id: "boop", redirect_uri: "https://site.example/auth/1keep/callback",
      scope: "openid", state: "st", nonce: "no", code_challenge: "ch", code_challenge_method: "S256",
    });
  });

  test("the code goes back with the verifier and client_secret_basic", async () => {
    const meta = await discover(issuer, fakeFetch);
    expect(await exchangeCode(cfg(), meta, "the-code", "the-verifier", fakeFetch)).toBe("the.id.token");
    expect(lastTokenRequest?.body.get("code_verifier")).toBe("the-verifier");
    expect(lastTokenRequest?.body.get("grant_type")).toBe("authorization_code");
    expect(lastTokenRequest?.body.get("client_secret")).toBeNull();
    const [id, secret] = atob(lastTokenRequest!.auth!.replace("Basic ", "")).split(":").map(s => decodeURIComponent(s.replace(/\+/g, " ")));
    expect([id, secret]).toEqual(["boop", "s3cret value+/="]);
  });

  test("RFC 9207 iss on the redirect", () => {
    const meta: ProviderMetadata = { issuer, authorization_endpoint: "", token_endpoint: "", jwks_uri: "", authorization_response_iss_parameter_supported: true };
    expect(callbackIssuerOk(meta, issuer)).toBe(true);
    expect(callbackIssuerOk(meta, null)).toBe(false);
    expect(callbackIssuerOk(meta, "https://evil.example")).toBe(false);
    expect(callbackIssuerOk({ ...meta, authorization_response_iss_parameter_supported: false }, null)).toBe(true);
  });
});

describe("settings and return addresses", () => {
  const env = {
    ONEKEEP_SIGNIN: "true", ONEKEEP_ISSUER: "https://staging.1keep.example", ONEKEEP_CLIENT_ID: "boop",
    ONEKEEP_CLIENT_SECRET: "x".repeat(43), CONVEX_SITE_URL: "https://site.example", ONEKEEP_WEB_ORIGINS: "https://boop.ad, http://localhost:5173",
  };

  test("off unless ONEKEEP_SIGNIN is exactly true", () => {
    expect(oneKeepConfig({ ...env, ONEKEEP_SIGNIN: undefined }, () => {})).toBeNull();
    expect(oneKeepConfig({ ...env, ONEKEEP_SIGNIN: "1" }, () => {})).toBeNull();
    expect(oneKeepConfig(env, () => {})?.redirectUri).toBe("https://site.example/auth/1keep/callback");
  });

  test("a missing setting keeps it off and is named, never its value", () => {
    const lines: string[] = [];
    expect(oneKeepConfig({ ...env, ONEKEEP_CLIENT_SECRET: "short" }, l => lines.push(l))).toBeNull();
    expect(lines.join()).toContain("ONEKEEP_CLIENT_SECRET");
    expect(lines.join()).not.toContain("short");
  });

  test("an http issuer only on a local deployment", () => {
    const local = { ...env, ONEKEEP_ISSUER: "http://127.0.0.1:4000" };
    expect(oneKeepConfig(local, () => {})).toBeNull();
    expect(oneKeepConfig({ ...local, CONVEX_SITE_URL: "http://127.0.0.1:3211" }, () => {})?.issuer).toBe("http://127.0.0.1:4000");
  });

  test("origins: https, or http only on loopback, and no path", () => {
    expect(parseOrigin("https://boop.ad")).toBe("https://boop.ad");
    expect(parseOrigin("http://localhost:5173")).toBe("http://localhost:5173");
    expect(parseOrigin("http://boop.ad")).toBeNull();
    expect(parseOrigin("https://boop.ad/x")).toBeNull();
    expect(parseOrigin("https://u:p@boop.ad")).toBeNull();
  });

  test("return URL: only listed web origins, and the app's own scheme for native", () => {
    const c = cfg();
    expect(returnUrl(c, "web", "https://boop.ad")).toBe("https://boop.ad/auth/1keep/done");
    expect(returnUrl(c, "web", "https://evil.example")).toBeNull();
    expect(returnUrl(c, "web", undefined)).toBeNull();
    expect(returnUrl(c, "ios", "https://evil.example")).toBe(NATIVE_RETURN);
    expect(returnWith("https://boop.ad/auth/1keep/done", { code: "abc" })).toBe("https://boop.ad/auth/1keep/done#code=abc");
  });

  test("the binding cookie is HttpOnly, path-scoped and Lax", () => {
    const c = flowCookie("v", true);
    expect(c).toContain("HttpOnly");
    expect(c).toContain("Path=/auth/1keep");
    expect(c).toContain("SameSite=Lax");
    expect(c).toContain("Secure");
    expect(readCookie("a=1; boop_1keep_flow=f.s; b=2", "boop_1keep_flow")).toBe("f.s");
  });

  test("hash and compare helpers", async () => {
    // RFC 7636 appendix B
    expect(await sha256b64u("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk")).toBe("E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM");
    expect(constantTimeEqual("abc", "abc")).toBe(true);
    expect(constantTimeEqual("abc", "abd")).toBe(false);
    expect(constantTimeEqual("abc", "abcd")).toBe(false);
  });
});

describe("app: return URL parsing", () => {
  const code = "A".repeat(43);

  test("native links: only https://boop.ad; the 1Keep app return finishes on /auth/1keep/done", () => {
    expect(NATIVE_RETURN).toBe("https://boop.ad/auth/1keep/app");
    expect(appPathFor("https://boop.ad/invitations/x")).toBe("/invitations/x");
    expect(appPathFor(`${NATIVE_RETURN}#code=${code}`)).toBe(`/auth/1keep/done#code=${code}`);
    expect(appPathFor(`${NATIVE_RETURN}?x=1#code=${code}`)).toBeNull();
    expect(appPathFor(`ad.boop.app:/auth/1keep/done#code=${code}`)).toBeNull();
    expect(appPathFor("http://boop.ad/auth/1keep/app#code=x")).toBeNull();
    expect(appPathFor("https://evil.example/auth/1keep/done")).toBeNull();
    expect(appPathFor("not a url")).toBeNull();
  });

  test("the fragment gives a code or a known error", () => {
    expect(parseOneKeepReturn(`#code=${code}`)).toEqual({ code });
    expect(parseOneKeepReturn("#code=short")).toBeNull();
    expect(parseOneKeepReturn("#error=cancelled")).toEqual({ error: "cancelled" });
    expect(parseOneKeepReturn("#error=<script>")).toEqual({ error: "failed" });
    expect(parseOneKeepReturn("")).toBeNull();
  });
});

describe("analytics never sends the handoff code", () => {
  test("fragments are dropped from every URL in properties, $set and $set_once", () => {
    const url = `https://boop.ad/auth/1keep/done#code=${"A".repeat(43)}`;
    const event = stripUrlFragments({
      properties: { $current_url: url, $session_entry_url: url, $pathname: "/auth/1keep/done", note: "see #3" },
      $set: { $current_url: url },
      $set_once: { $initial_current_url: url },
    });
    expect(JSON.stringify(event)).not.toContain("code=");
    expect(event.properties?.$session_entry_url).toBe("https://boop.ad/auth/1keep/done");
    expect(event.properties?.note).toBe("see #3");
    expect(stripUrlFragments(null)).toBeNull();
  });
});
