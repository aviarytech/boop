/**
 * Sign in with 1Keep (OIDC authorization code + PKCE S256), behind the
 * ONEKEEP_SIGNIN switch. Every route answers 404 while the switch is off or a
 * setting is missing.
 *
 *   POST /auth/1keep/begin     the app starts a flow, and gets the URL to open
 *   GET  /auth/1keep/go        web only: binds the flow to this browser, then on to 1Keep
 *   GET  /auth/1keep/callback  1Keep's redirect_uri: checks it all, hands the app a one-time code
 *   POST /auth/1keep/redeem    the app trades that code and its verifier for the result
 *
 * Boop is a confidential client: the client secret and the PKCE verifier stay
 * in Convex. The app proves it started the flow with a second verifier of its
 * own (handoffChallenge), as RFC 8252 does for native apps, so the one-time
 * code in the return URL is useless to anyone who sees it.
 */
import { httpAction } from "./_generated/server";
import { internal } from "./_generated/api";
import { clientPlatform, declaredCapabilities } from "../shared/clientCapabilities";
import {
  S256_VALUE, TOKEN_VALUE, authorizationUrl, callbackIssuerOk, discover, exchangeCode,
  randomToken, sha256b64u, verifyIdToken,
} from "../packages/onekeep-client/index";
import {
  FLOW_COOKIE, NATIVE_RETURN, flowCookie, oneKeepConfig, problemPage, readCookie,
  returnUrl, returnWith, securityHeaders, type OneKeepConfig,
} from "./lib/oneKeep";

const SKIP_RATE_LIMIT = process.env.NODE_ENV !== "production";
const VERIFIER = /^[A-Za-z0-9._~-]{43,128}$/;

function notFound(): Response {
  return new Response("Not found", { status: 404, headers: securityHeaders({ "content-type": "text/plain" }) });
}

function clientIp(request: Request): string {
  const forwarded = request.headers.get("x-forwarded-for");
  if (forwarded) return forwarded.split(",")[0].trim();
  return request.headers.get("x-real-ip")?.trim() || request.headers.get("cf-connecting-ip")?.trim() || "unknown-ip";
}

/** CORS only for boop's own web origins. Native builds fetch through CapacitorHttp, which sends no Origin check. */
function cors(request: Request, cfg: OneKeepConfig): Record<string, string> {
  const origin = request.headers.get("origin");
  if (!origin || !cfg.webOrigins.includes(origin)) return {};
  return {
    "access-control-allow-origin": origin,
    "access-control-allow-methods": "POST, OPTIONS",
    "access-control-allow-headers": "Content-Type, Authorization",
    "access-control-allow-credentials": "true",
    vary: "Origin",
  };
}

/**
 * The app's own WebView origins. CapacitorHttp should send no Origin at all, but if a
 * platform build ever forwards one, native sign-in must not break. They get no CORS
 * headers, so a browser page on such an origin can send but never read a response, and
 * redeem refuses them anything but a native flow (no login CSRF into a web session).
 */
const NATIVE_APP_ORIGINS = new Set(["capacitor://localhost", "https://localhost"]);
function nativeAppOrigin(request: Request): boolean {
  const origin = request.headers.get("origin");
  return origin !== null && NATIVE_APP_ORIGINS.has(origin);
}

/** A browser request from a page that isn't boop is refused outright. */
function foreignOrigin(request: Request, cfg: OneKeepConfig): boolean {
  const origin = request.headers.get("origin");
  return origin !== null && !cfg.webOrigins.includes(origin) && !NATIVE_APP_ORIGINS.has(origin);
}

function json(request: Request, cfg: OneKeepConfig, data: unknown, status = 200, extra: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: securityHeaders({ "content-type": "application/json", ...cors(request, cfg), ...extra }),
  });
}

/** The session for a link flow comes only from the Authorization header, never a cookie, so another site can't start one. */
function bearer(request: Request): string | undefined {
  const header = request.headers.get("authorization");
  const match = header?.match(/^Bearer\s+(\S+)$/i);
  return match ? match[1] : undefined;
}

async function rateLimited(ctx: Parameters<Parameters<typeof httpAction>[0]>[0], request: Request, endpoint: "oneKeepBegin" | "oneKeepRedeem"): Promise<number | null> {
  if (SKIP_RATE_LIMIT) return null;
  const result = await ctx.runMutation(internal.rateLimits.checkAndIncrementInternal, { key: clientIp(request), endpoint });
  return result.allowed ? null : (result.retryAfterMs ?? 60_000);
}

async function readJson(request: Request): Promise<Record<string, unknown> | null> {
  try {
    const body = await request.json();
    return body && typeof body === "object" && !Array.isArray(body) ? body as Record<string, unknown> : null;
  } catch { return null; }
}

function secureCookies(cfg: OneKeepConfig): boolean {
  return cfg.redirectUri.startsWith("https:");
}

function clearFlowCookie(cfg: OneKeepConfig): string {
  return flowCookie("", secureCookies(cfg), 0);
}

/**
 * Back to the app. Web: a redirect to boop's own /auth/1keep/done. Native: a
 * page that opens the app's scheme, with a button in case the browser won't
 * follow a redirect to another app by itself.
 */
function backToApp(cfg: OneKeepConfig, returnTo: string, params: Record<string, string>): Response {
  const target = returnWith(returnTo, params);
  if (!returnTo.startsWith(NATIVE_RETURN)) {
    return new Response(null, { status: 302, headers: securityHeaders({ location: target, "set-cookie": clearFlowCookie(cfg) }) });
  }
  // No automatic redirect: iOS and Android open the app for an https link reliably only on a
  // tap, and a scripted jump to boop.ad could leave the person on the website instead.
  const attr = target.replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
  return new Response(
    `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">` +
    `<title>boop</title>` +
    `<body style="font:16px system-ui,sans-serif;max-width:32rem;margin:15vh auto;padding:0 1rem;text-align:center;color:#1c1b22">` +
    `<p>Done with 1Keep. Tap Open boop to finish signing in.</p><p><a href="${attr}" style="display:inline-block;padding:.75rem 1.25rem;border-radius:.75rem;background:#1c1b22;color:#fff;text-decoration:none">Open boop</a></p></body>`,
    { status: 200, headers: securityHeaders({ "content-type": "text/html; charset=utf-8", "set-cookie": clearFlowCookie(cfg) }) },
  );
}

export const oneKeepPreflight = httpAction(async (_ctx, request) => {
  const cfg = oneKeepConfig();
  if (!cfg) return notFound();
  if (foreignOrigin(request, cfg)) return new Response(null, { status: 403 });
  return new Response(null, { status: 204, headers: { ...cors(request, cfg), "access-control-max-age": "600" } });
});

export const oneKeepBegin = httpAction(async (ctx, request) => {
  const cfg = oneKeepConfig();
  if (!cfg) return notFound();
  if (foreignOrigin(request, cfg)) return json(request, cfg, { error: "Not allowed" }, 403);
  const retry = await rateLimited(ctx, request, "oneKeepBegin");
  if (retry !== null) return json(request, cfg, { error: "Too many tries. Wait a minute and try again." }, 429, { "retry-after": String(Math.ceil(retry / 1000)) });

  const body = await readJson(request);
  const intent = body?.intent;
  const platform = body?.platform;
  const handoffChallenge = body?.handoffChallenge;
  if ((intent !== "signin" && intent !== "link") || (platform !== "web" && platform !== "ios" && platform !== "android")
    || typeof handoffChallenge !== "string" || !S256_VALUE.test(handoffChallenge)) {
    return json(request, cfg, { error: "Bad request" }, 400);
  }
  // The apps have their own switch: until ONEKEEP_NATIVE is on (assetlinks and the
  // AASA are live), no caller can start an iOS or Android flow.
  if (platform !== "web" && !cfg.native) return json(request, cfg, { error: "1Keep sign-in isn't available in the app yet." }, 403);
  const returnTo = returnUrl(cfg, platform, typeof body?.webOrigin === "string" ? body.webOrigin : undefined);
  if (!returnTo) return json(request, cfg, { error: "This site can't use 1Keep sign-in." }, 400);

  let meta;
  try { meta = await discover(cfg.issuer); }
  catch (error) {
    console.error("[1keep] discovery failed:", error instanceof Error ? error.message : error);
    return json(request, cfg, { error: "1Keep isn't answering right now. Try again soon." }, 502);
  }

  const flowId = randomToken();
  const state = randomToken();
  const nonce = randomToken();
  const codeVerifier = randomToken();
  const native = platform !== "web";
  const created = await ctx.runMutation(internal.oneKeep.createFlowInternal, {
    flowId, state, nonce, codeVerifier, handoffChallenge, intent, platform, returnTo,
    authToken: intent === "link" ? bearer(request) : undefined,
    // Native flows open 1Keep straight away in the system browser. A /go hop
    // could load inside the app's WebView (the Convex host is allowed there),
    // and the app's own verifier already binds the result to this install.
    started: native,
  });
  if (!created.ok) return json(request, cfg, { error: created.error }, created.status);

  const url = native
    ? authorizationUrl(cfg, meta, { state, nonce, intent, codeChallenge: await sha256b64u(codeVerifier) })
    : `${new URL(cfg.redirectUri).origin}/auth/1keep/go?flow=${encodeURIComponent(flowId)}`;
  return json(request, cfg, { url });
});

export const oneKeepGo = httpAction(async (ctx, request) => {
  const cfg = oneKeepConfig();
  if (!cfg) return notFound();
  const flowId = new URL(request.url).searchParams.get("flow") ?? "";
  if (!TOKEN_VALUE.test(flowId)) return problemPage("That sign-in link isn't valid.");

  let meta;
  try { meta = await discover(cfg.issuer); }
  catch (error) {
    console.error("[1keep] discovery failed:", error instanceof Error ? error.message : error);
    return problemPage("1Keep isn't answering right now.", 502);
  }
  const cookieValue = `${flowId}.${randomToken()}`;
  const started = await ctx.runMutation(internal.oneKeep.startFlowInternal, { flowId, bindingHash: await sha256b64u(cookieValue) });
  if (!started) return problemPage("That sign-in link has been used or has expired.");

  const location = authorizationUrl(cfg, meta, { state: started.state, nonce: started.nonce, intent: started.intent, codeChallenge: await sha256b64u(started.codeVerifier) });
  return new Response(null, { status: 302, headers: securityHeaders({ location, "set-cookie": flowCookie(cookieValue, secureCookies(cfg)) }) });
});

export const oneKeepCallback = httpAction(async (ctx, request) => {
  const cfg = oneKeepConfig();
  if (!cfg) return notFound();
  const params = new URL(request.url).searchParams;
  const state = params.get("state") ?? "";
  if (!TOKEN_VALUE.test(state)) return problemPage("This sign-in didn't come back from 1Keep properly.");

  const cookie = readCookie(request.headers.get("cookie"), FLOW_COOKIE);
  const claim = await ctx.runMutation(internal.oneKeep.claimCallbackInternal, {
    state,
    bindingHash: cookie ? await sha256b64u(cookie) : undefined,
  });
  if (!claim.ok) {
    if (claim.reason === "expired" && claim.returnTo) return backToApp(cfg, claim.returnTo, { error: "expired" });
    if (claim.reason === "browser") return problemPage("This sign-in was started in a different browser. Start again from boop in this browser.");
    return problemPage("This sign-in has already been used or has expired.");
  }

  const fail = async (error: "cancelled" | "failed") => {
    await ctx.runMutation(internal.oneKeep.failFlowInternal, { flowId: claim.flowId });
    return backToApp(cfg, claim.returnTo, { error });
  };

  const providerError = params.get("error");
  if (providerError) return fail(providerError === "access_denied" ? "cancelled" : "failed");
  const code = params.get("code");
  if (!code || code.length > 2048) return fail("failed");

  try {
    const meta = await discover(cfg.issuer);
    if (!callbackIssuerOk(meta, params.get("iss"))) {
      console.error("[1keep] callback iss did not match the issuer");
      return fail("failed");
    }
    const idToken = await exchangeCode(cfg, meta, code, claim.codeVerifier);
    const identity = await verifyIdToken(idToken, {
      issuer: cfg.issuer, clientId: cfg.clientId, nonce: claim.nonce, jwksUri: meta.jwks_uri,
      // A link needs a 1Keep sign-in made during this flow, not a session left in the browser.
      authAfter: claim.intent === "link" ? claim.startedAt : undefined,
    });
    const handoff = randomToken();
    await ctx.runMutation(internal.oneKeep.finishCallbackInternal, {
      flowId: claim.flowId, iss: identity.iss, sub: identity.sub, handoffHash: await sha256b64u(handoff),
    });
    return backToApp(cfg, claim.returnTo, { code: handoff });
  } catch (error) {
    console.error("[1keep] callback failed:", error instanceof Error ? error.message : error);
    return fail("failed");
  }
});

export const oneKeepRedeem = httpAction(async (ctx, request) => {
  const cfg = oneKeepConfig();
  if (!cfg) return notFound();
  if (foreignOrigin(request, cfg)) return json(request, cfg, { error: "Not allowed" }, 403);
  const retry = await rateLimited(ctx, request, "oneKeepRedeem");
  if (retry !== null) return json(request, cfg, { error: "Too many tries. Wait a minute and try again." }, 429, { "retry-after": String(Math.ceil(retry / 1000)) });

  const body = await readJson(request);
  const code = body?.code;
  const verifier = body?.verifier;
  if (typeof code !== "string" || !TOKEN_VALUE.test(code) || typeof verifier !== "string" || !VERIFIER.test(verifier)) {
    return json(request, cfg, { error: "Bad request" }, 400);
  }
  const result = await ctx.runMutation(internal.oneKeep.redeemInternal, {
    handoffHash: await sha256b64u(code), verifier, authToken: bearer(request),
  });
  if (result.kind === "error") return json(request, cfg, { error: result.error }, result.status);
  if (result.kind === "unlinked") return json(request, cfg, { status: "unlinked" });
  if (result.kind === "linked") return json(request, cfg, { status: "linked" });

  const native = result.platform !== "web";
  if (!native && nativeAppOrigin(request) && !cfg.webOrigins.includes(request.headers.get("origin")!)) {
    return json(request, cfg, { error: "Not allowed" }, 403);
  }
  const auth = await ctx.runAction(internal.authInternal.createAuthToken, {
    subOrgId: result.turnkeySubOrgId, email: result.email, persistentMobile: native,
  });
  // Tagged with the link, so unlinking this 1Keep signs this session out.
  let established: { ok: true } | { ok: false; reason?: "unlinked" | "mismatch" };
  try {
    established = await ctx.runMutation(internal.oneKeep.establishSessionInternal, { authToken: auth.token, linkId: result.linkId });
  } catch (error) {
    // A server or database error, not an unlink: say so, and don't send them to email sign-in.
    console.error("[1keep] Could not record the session:", error instanceof Error ? error.message : error);
    return json(request, cfg, { error: "Couldn't finish signing in. Try again." }, 503);
  }
  if (!established.ok) {
    // No session either way, and retrying can't help: 401.
    const error = established.reason === "mismatch"
      ? "Couldn't sign you in with that 1Keep. Sign in with your email code."
      // Unlinked between redeem and here.
      : "That 1Keep is no longer linked. Sign in with your email code.";
    return json(request, cfg, { error }, 401);
  }
  try {
    await ctx.runMutation(internal.clientCapabilities.recordInternal, {
      subject: result.turnkeySubOrgId,
      clientCapabilities: declaredCapabilities(body?.clientCapabilities),
      platform: clientPlatform(result.platform),
    });
  } catch (error) {
    console.error("[1keep] Could not record client capabilities:", error);
  }
  return json(request, cfg, {
    status: "signed-in",
    token: auth.token,
    user: { turnkeySubOrgId: result.turnkeySubOrgId, email: result.email, did: result.did, displayName: result.displayName },
  }, 200, native ? {} : { "set-cookie": auth.cookieValue });
});
