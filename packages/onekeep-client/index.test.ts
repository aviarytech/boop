import { expect, test } from "bun:test";
import { authorizationParameters, authorizationUrl, isFreshAuthentication } from "./index";

const redirectUri = "https://print.example.test/auth/1keep/callback";
const request = { state: "state", nonce: "nonce", codeChallenge: "challenge" };

test("Print passes only the original parameters to openid-client, including setup", () => {
  const base = {
    redirect_uri: redirectUri, scope: "openid", state: "state", nonce: "nonce",
    code_challenge: "challenge", code_challenge_method: "S256",
  };
  expect(authorizationParameters(redirectUri, { ...request, intent: "signin" })).toEqual(base);
  for (const intent of ["setup", "link"] as const) {
    expect(authorizationParameters(redirectUri, { ...request, intent })).toEqual({ ...base, prompt: "login" });
  }
});

test("Print checks the exact millisecond cutoff against verified auth_time in seconds", () => {
  expect(isFreshAuthentication(100, 110_000)).toBe(true);
  expect(isFreshAuthentication(100, 110_001)).toBe(false);
  expect(isFreshAuthentication(undefined, 110_000)).toBe(false);
  expect(isFreshAuthentication("100", 110_000)).toBe(false);
});

test("the full URL uses the caller's client and adds max_age only for links", () => {
  const issuer = "https://1keep.test";
  const config = { issuer, clientId: "another-app", clientSecret: "unused", redirectUri };
  const meta = {
    issuer, authorization_endpoint: issuer + "/authorize",
    token_endpoint: issuer + "/token", jwks_uri: issuer + "/jwks",
  };
  for (const intent of ["signin", "link"] as const) {
    const params = new URL(authorizationUrl(config, meta, { ...request, intent })).searchParams;
    expect(Object.fromEntries(params)).toEqual({
      response_type: "code", client_id: config.clientId,
      ...authorizationParameters(redirectUri, { ...request, intent }),
      ...(intent === "link" ? { max_age: "0" } : {}),
    });
  }
});
