import { afterEach, beforeEach, describe, expect, test } from "bun:test";
// @ts-expect-error plain JS Worker module without type declarations
import worker from "./index.js";

const SECRET = "test-edge-secret-0123456789abcdef0123456789abcdef";

type Captured = { input: Request | string; init?: RequestInit };
let calls: Captured[] = [];
const realFetch = globalThis.fetch;

beforeEach(() => {
  calls = [];
  globalThis.fetch = (async (input: Request | string, init?: RequestInit) => {
    calls.push({ input, init });
    return new Response("ok");
  }) as typeof fetch;
});

afterEach(() => {
  globalThis.fetch = realFetch;
});

function sentHeaders(): Headers {
  const init = calls[0].init;
  if (!init) throw new Error("expected fetch(url, init)");
  return new Headers(init.headers);
}

describe("boop-saas-router", () => {
  test("boop.ad and www.boop.ad pass through unchanged", async () => {
    for (const host of ["boop.ad", "www.boop.ad"]) {
      calls = [];
      const request = new Request(`https://${host}/lists?x=1`);
      await worker.fetch(request, { ORIGIN_EDGE_SECRET: SECRET });
      expect(calls).toHaveLength(1);
      expect(calls[0].input).toBe(request);
      expect(calls[0].init).toBeUndefined();
    }
  });

  test("a custom domain goes to Railway with its hostname and the secret", async () => {
    await worker.fetch(new Request("https://Example.COM/a/b?c=d", { method: "POST", body: "hi" }), {
      ORIGIN_EDGE_SECRET: SECRET,
    });
    expect(calls[0].input).toBe("https://boop-production-ccdd.up.railway.app/a/b?c=d");
    expect(calls[0].init?.method).toBe("POST");
    expect(calls[0].init?.redirect).toBe("manual");
    const headers = sentHeaders();
    expect(headers.get("x-original-host")).toBe("example.com");
    expect(headers.get("x-boop-edge-secret")).toBe(SECRET);
  });

  test("headers a visitor sends are overwritten, never passed on", async () => {
    const request = new Request("https://site.example/", {
      headers: { "X-Original-Host": "victim.boop.ad", "X-Boop-Edge-Secret": "guess" },
    });
    await worker.fetch(request, { ORIGIN_EDGE_SECRET: SECRET });
    const headers = sentHeaders();
    expect(headers.get("x-original-host")).toBe("site.example");
    expect(headers.get("x-boop-edge-secret")).toBe(SECRET);
  });

  test("without the Worker secret, a visitor's X-Boop-Edge-Secret is removed", async () => {
    const request = new Request("https://name.boop.ad/", { headers: { "X-Boop-Edge-Secret": "guess" } });
    await worker.fetch(request, {});
    const headers = sentHeaders();
    expect(headers.get("x-original-host")).toBe("name.boop.ad");
    expect(headers.has("x-boop-edge-secret")).toBe(false);
  });
});
