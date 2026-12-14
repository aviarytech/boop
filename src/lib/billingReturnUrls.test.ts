/**
 * R-007: Stripe return addresses. The server only accepts Boop's own origins, and the native
 * apps send the public origin instead of their WebView's https://localhost.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { getFunctionName } from "convex/server";
import {
  CANONICAL_APP_ORIGIN,
  allowedBillingReturnOrigins,
  allowedBillingReturnUrl,
  billingReturnOrigin,
  inAppPathForBillingUrl,
  normalizeOrigin,
} from "../../shared/billingReturnUrls";
import { createCheckout, createPortal } from "../../convex/billingHttp";
import { convexHttpUrlFrom } from "./convexUrls";

const REJECTED = [
  "https://evil.example/d?billing=success",
  "https://boop.ad.evil.example/d",
  "https://evil.example/https://boop.ad/d",
  "https://boop.ad@evil.example/d",
  "https://user:pass@boop.ad/d",
  "https://user@boop.ad/d",
  "http://boop.ad/d",
  "https://boop.ad:8443/d",
  "https://localhost/d?billing=success",
  "capacitor://localhost/d",
  "http://localhost:5173/pricing",
  "https://sub.boop.ad/d",
  "https://boop.adx/d",
  "javascript:alert(1)//https://boop.ad",
  "data:text/html,https://boop.ad",
  "//evil.example/d",
  "/d?billing=success",
  "https:\\\\evil.example\\d",
  "https://boop.ad\\@evil.example/",
  "https://boop.ad/d\nLocation: https://evil.example",
  "https://boop.ad/d\t",
  `https://boop.ad/${"a".repeat(2048)}`,
  "",
  "not a url",
];

describe("allowedBillingReturnUrl", () => {
  test("accepts Boop's own origins and keeps the path and query", () => {
    expect(allowedBillingReturnUrl("https://boop.ad/d?billing=success", {})).toBe("https://boop.ad/d?billing=success");
    expect(allowedBillingReturnUrl("https://boop.ad/pricing", {})).toBe("https://boop.ad/pricing");
    expect(allowedBillingReturnUrl("https://www.boop.ad/pricing", {})).toBe("https://www.boop.ad/pricing");
    expect(allowedBillingReturnUrl("https://BOOP.AD:443/pricing", {})).toBe("https://boop.ad/pricing");
  });

  test("rejects other origins, look-alikes, credentials, other schemes and malformed input", () => {
    for (const url of REJECTED) expect({ url, allowed: allowedBillingReturnUrl(url, {}) }).toEqual({ url, allowed: null });
  });

  test("rejects non-strings", () => {
    for (const value of [undefined, null, 1, {}, ["https://boop.ad/d"], { toString: () => "https://boop.ad/d" }]) {
      expect(allowedBillingReturnUrl(value, {})).toBeNull();
    }
  });

  test("BILLING_RETURN_ORIGINS adds exact origins only", () => {
    const env = { BILLING_RETURN_ORIGINS: " https://staging.boop.ad , http://localhost:5173,http://127.0.0.1:4173/" };
    expect(allowedBillingReturnUrl("https://staging.boop.ad/pricing", env)).toBe("https://staging.boop.ad/pricing");
    expect(allowedBillingReturnUrl("http://localhost:5173/d?billing=success", env)).toBe("http://localhost:5173/d?billing=success");
    expect(allowedBillingReturnUrl("http://127.0.0.1:4173/pricing", env)).toBe("http://127.0.0.1:4173/pricing");
    expect(allowedBillingReturnUrl("http://localhost:5174/pricing", env)).toBeNull();
    expect(allowedBillingReturnUrl("https://staging.boop.ad.evil.example/pricing", env)).toBeNull();
    expect(allowedBillingReturnUrl("https://boop.ad/pricing", env)).toBe("https://boop.ad/pricing");
  });

  test("malformed or unsafe BILLING_RETURN_ORIGINS entries are ignored", () => {
    const env = { BILLING_RETURN_ORIGINS: "http://evil.example,https://a.example/path,https://u:p@b.example,https://c.example?x=1,*,javascript:alert(1),,https://*.example" };
    expect([...allowedBillingReturnOrigins(env)]).toEqual(["https://boop.ad", "https://www.boop.ad"]);
    expect(allowedBillingReturnUrl("http://evil.example/", env)).toBeNull();
    expect(allowedBillingReturnUrl("https://a.example/path", env)).toBeNull();
  });

  test("normalizeOrigin", () => {
    expect(normalizeOrigin("https://Staging.Boop.ad/")).toBe("https://staging.boop.ad");
    expect(normalizeOrigin("http://[::1]:3000")).toBe("http://[::1]:3000");
    expect(normalizeOrigin("http://example.com")).toBeNull();
    expect(normalizeOrigin("ftp://example.com")).toBeNull();
  });
});

describe("billingReturnOrigin", () => {
  test("native apps return to the public origin, never the WebView's localhost", () => {
    expect(CANONICAL_APP_ORIGIN).toBe("https://boop.ad");
    expect(billingReturnOrigin(true, "https://localhost")).toBe("https://boop.ad");
    expect(billingReturnOrigin(true, "capacitor://localhost")).toBe("https://boop.ad");
    expect(allowedBillingReturnUrl(`${billingReturnOrigin(true, "https://localhost")}/d?billing=success`, {})).not.toBeNull();
  });

  test("the web keeps its own origin", () => {
    expect(billingReturnOrigin(false, "https://www.boop.ad")).toBe("https://www.boop.ad");
  });
});

describe("inAppPathForBillingUrl (in-place plan change in the native app)", () => {
  test("a Boop URL becomes an in-app route in the native app", () => {
    expect(inAppPathForBillingUrl("https://boop.ad/d?billing=success", true)).toBe("/d?billing=success");
    expect(inAppPathForBillingUrl("https://www.boop.ad/pricing#plans", true)).toBe("/pricing#plans");
  });

  test("Stripe pages, other hosts and the web navigate normally", () => {
    expect(inAppPathForBillingUrl("https://checkout.stripe.com/c/pay/cs_test_x", true)).toBeNull();
    expect(inAppPathForBillingUrl("https://billing.stripe.com/p/session/test_x", true)).toBeNull();
    expect(inAppPathForBillingUrl("https://boop.ad.evil.example/d", true)).toBeNull();
    expect(inAppPathForBillingUrl("https://u@boop.ad/d", true)).toBeNull();
    expect(inAppPathForBillingUrl("http://boop.ad/d", true)).toBeNull();
    expect(inAppPathForBillingUrl("not a url", true)).toBeNull();
    expect(inAppPathForBillingUrl("https://boop.ad/d?billing=success", false)).toBeNull();
  });
});

/** A fake action context: a signed-in user and a recording runAction. No Stripe, no Convex. */
function fakeCtx() {
  const actions: Array<{ name: string; args: Record<string, unknown> }> = [];
  const ctx = {
    runMutation: async () => null,
    runQuery: async (ref: unknown) => {
      const name = getFunctionName(ref as never);
      if (name === "actorSession:identity") return { turnkeySubOrgId: "sub-org" };
      if (name === "auth:getUserByTurnkeyIdInternal") return { _id: "user-1", email: "test@example.com" };
      throw new Error(`unexpected query ${name}`);
    },
    runAction: async (ref: unknown, args: Record<string, unknown>) => {
      actions.push({ name: getFunctionName(ref as never), args });
      return "https://checkout.stripe.com/c/pay/cs_test_fixture";
    },
  };
  return { ctx, actions };
}

type HttpHandler = { _handler: (ctx: unknown, request: Request) => Promise<Response> };

function post(path: string, body: unknown): Request {
  return new Request(`https://fixture.convex.site${path}`, {
    method: "POST",
    headers: { Authorization: "Bearer fixture-token", "Content-Type": "application/json", Origin: "https://boop.ad" },
    body: JSON.stringify(body),
  });
}

describe("billing HTTP handlers", () => {
  const saved = process.env.BILLING_RETURN_ORIGINS;
  afterEach(() => {
    if (saved === undefined) delete process.env.BILLING_RETURN_ORIGINS;
    else process.env.BILLING_RETURN_ORIGINS = saved;
  });

  const checkout = (body: unknown) => {
    const { ctx, actions } = fakeCtx();
    return (createCheckout as unknown as HttpHandler)._handler(ctx, post("/api/billing/checkout", body)).then((res) => ({ res, actions }));
  };
  const portal = (body: unknown) => {
    const { ctx, actions } = fakeCtx();
    return (createPortal as unknown as HttpHandler)._handler(ctx, post("/api/billing/portal", body)).then((res) => ({ res, actions }));
  };

  test("checkout with Boop return addresses reaches Stripe with them", async () => {
    delete process.env.BILLING_RETURN_ORIGINS;
    const { res, actions } = await checkout({ priceId: "price_test", successUrl: "https://boop.ad/d?billing=success", cancelUrl: "https://boop.ad/pricing" });
    expect(res.status).toBe(200);
    expect(actions).toHaveLength(1);
    expect(actions[0].name).toBe("billingActions:createCheckoutSession");
    expect(actions[0].args).toMatchObject({ successUrl: "https://boop.ad/d?billing=success", cancelUrl: "https://boop.ad/pricing", priceId: "price_test" });
  });

  test("checkout rejects a foreign successUrl or cancelUrl without calling Stripe", async () => {
    delete process.env.BILLING_RETURN_ORIGINS;
    for (const bad of ["https://evil.example/d", "https://localhost/d?billing=success", "https://boop.ad.evil.example/d"]) {
      for (const body of [
        { priceId: "price_test", successUrl: bad, cancelUrl: "https://boop.ad/pricing" },
        { priceId: "price_test", successUrl: "https://boop.ad/d", cancelUrl: bad },
      ]) {
        const { res, actions } = await checkout(body);
        expect({ bad, status: res.status }).toEqual({ bad, status: 400 });
        expect((await res.json()).error).toContain("Boop's own site");
        expect(actions).toHaveLength(0);
      }
    }
  });

  test("checkout still requires all three fields", async () => {
    const { res, actions } = await checkout({ priceId: "price_test", successUrl: "https://boop.ad/d" });
    expect(res.status).toBe(400);
    expect(actions).toHaveLength(0);
  });

  test("portal accepts a Boop returnUrl and rejects anything else, or a missing one", async () => {
    delete process.env.BILLING_RETURN_ORIGINS;
    const ok = await portal({ returnUrl: "https://boop.ad/pricing" });
    expect(ok.res.status).toBe(200);
    expect(ok.actions[0]).toMatchObject({ name: "billingActions:createPortalSession", args: { returnUrl: "https://boop.ad/pricing" } });

    for (const body of [{ returnUrl: "https://evil.example/pricing" }, { returnUrl: "https://localhost/pricing" }, {}]) {
      const { res, actions } = await portal(body);
      expect(res.status).toBe(400);
      expect(actions).toHaveLength(0);
    }
  });

  test("BILLING_RETURN_ORIGINS on the deployment allows a staging origin", async () => {
    process.env.BILLING_RETURN_ORIGINS = "https://staging.boop.ad";
    const { res, actions } = await portal({ returnUrl: "https://staging.boop.ad/pricing" });
    expect(res.status).toBe(200);
    expect(actions).toHaveLength(1);
  });
});

describe("convexHttpUrlFrom (.convex.cloud -> .convex.site)", () => {
  test("rewrites only the Convex Cloud hostname", () => {
    expect(convexHttpUrlFrom("https://happy-cat-123.convex.cloud")).toBe("https://happy-cat-123.convex.site");
    expect(convexHttpUrlFrom("https://happy-cat-123.convex.cloud/")).toBe("https://happy-cat-123.convex.site");
    expect(convexHttpUrlFrom(" https://Happy-Cat-123.CONVEX.cloud ")).toBe("https://happy-cat-123.convex.site");
  });

  test("leaves look-alikes and paths alone", () => {
    expect(convexHttpUrlFrom("https://x.convex.cloud.example.com")).toBe("https://x.convex.cloud.example.com");
    expect(convexHttpUrlFrom("https://convex.example.com/.convex.cloud")).toBe("https://convex.example.com/.convex.cloud");
    expect(convexHttpUrlFrom("https://.convex.cloud")).not.toContain(".convex.site");
  });

  test("local development uses the HTTP port", () => {
    expect(convexHttpUrlFrom("http://127.0.0.1:3210")).toBe("http://127.0.0.1:3211");
    expect(convexHttpUrlFrom("http://localhost:3210/")).toBe("http://localhost:3211");
    expect(convexHttpUrlFrom("http://127.0.0.1:4000")).toBe("http://127.0.0.1:4000");
  });

  test("self-hosted and unparsable values pass through without a trailing slash", () => {
    expect(convexHttpUrlFrom("https://convex.example.com/")).toBe("https://convex.example.com");
    expect(convexHttpUrlFrom("not a url/")).toBe("not a url");
  });
});
