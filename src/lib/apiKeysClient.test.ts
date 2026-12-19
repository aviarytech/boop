/** Settings → API keys client: JWT-only calls to /api/v1/keys, raw key returned once. */
import { describe, expect, test } from "bun:test";
import { ApiKeysError, createApiKey, listApiKeys, revokeApiKey } from "./apiKeysClient";

const BASE = "https://fixture.convex.site";
// Fixture values only; neither is a real credential.
const TOKEN = "header.payload.sig";
const FAKE_KEY = "pa_live_TESTONLYxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx";

type Seen = { url: string; init: RequestInit };

function fakeFetch(status: number, body: unknown, seen: Seen[] = []) {
  return {
    seen,
    fetch: async (url: string, init: RequestInit = {}) => {
      seen.push({ url, init });
      return new Response(body === undefined ? "not json" : JSON.stringify(body), { status });
    },
  };
}

function header(init: RequestInit, name: string): string | undefined {
  return (init.headers as Record<string, string> | undefined)?.[name];
}

describe("listApiKeys", () => {
  test("sends the session token as a bearer header, without cookies, and sorts newest first", async () => {
    const { fetch, seen } = fakeFetch(200, {
      keys: [
        { id: "a", prefix: "pa_live_AAAA", label: "Old", scopes: ["lists:read"], createdAt: 1 },
        { id: "b", prefix: "pa_live_BBBB", label: "New", scopes: ["items:read"], createdAt: 2 },
      ],
    });
    const keys = await listApiKeys({ baseUrl: BASE, token: TOKEN, fetch });
    expect(keys.map(k => k.id)).toEqual(["b", "a"]);
    expect(seen[0].url).toBe(`${BASE}/api/v1/keys`);
    expect(seen[0].init.method).toBe("GET");
    expect(header(seen[0].init, "Authorization")).toBe(`Bearer ${TOKEN}`);
    expect(seen[0].init.credentials).toBe("omit");
    expect(header(seen[0].init, "X-API-Key")).toBeUndefined();
  });

  test("drops malformed rows instead of rendering them", async () => {
    const { fetch } = fakeFetch(200, { keys: [{ id: "a" }, null, { id: "b", prefix: "p", label: "l", scopes: [], createdAt: 3 }] });
    expect((await listApiKeys({ baseUrl: BASE, token: TOKEN, fetch })).map(k => k.id)).toEqual(["b"]);
  });

  test("a 401 asks the person to sign in again", async () => {
    const { fetch } = fakeFetch(401, { error: "Authentication required" });
    const error = await listApiKeys({ baseUrl: BASE, token: TOKEN, fetch }).catch(e => e);
    expect(error).toBeInstanceOf(ApiKeysError);
    expect(error.status).toBe(401);
    expect(error.message).toMatch(/Sign in again/);
  });

  test("a 500 shows the generic message, not the server's", async () => {
    const { fetch } = fakeFetch(500, { error: "Internal stack at convex/foo.ts:12" });
    const error = await listApiKeys({ baseUrl: BASE, token: TOKEN, fetch }).catch(e => e);
    expect(error.message).toBe("Couldn't load your API keys.");
  });

  test("a network failure is reported as such", async () => {
    const error = await listApiKeys({ baseUrl: BASE, token: TOKEN, fetch: async () => { throw new TypeError("offline"); } }).catch(e => e);
    expect(error).toBeInstanceOf(ApiKeysError);
    expect(error.status).toBe(0);
  });
});

describe("createApiKey", () => {
  test("posts the trimmed label and the ticked scopes in a fixed order, and returns the raw key", async () => {
    const { fetch, seen } = fakeFetch(200, { id: "k1", key: FAKE_KEY, prefix: FAKE_KEY.slice(0, 12) });
    const created = await createApiKey({ baseUrl: BASE, token: TOKEN, fetch }, { label: "  CI agent ", scopes: ["items:write", "lists:read"] });
    expect(created).toEqual({ id: "k1", key: FAKE_KEY, prefix: FAKE_KEY.slice(0, 12) });
    expect(seen[0].init.method).toBe("POST");
    expect(JSON.parse(String(seen[0].init.body))).toEqual({ label: "CI agent", scopes: ["lists:read", "items:write"] });
    expect(header(seen[0].init, "Authorization")).toBe(`Bearer ${TOKEN}`);
  });

  test("never sends a scope outside the agent set", async () => {
    const { fetch, seen } = fakeFetch(200, { id: "k1", key: FAKE_KEY, prefix: "p" });
    // A tampered caller can't widen the request; the server filters too.
    await createApiKey({ baseUrl: BASE, token: TOKEN, fetch }, { label: "x", scopes: ["*", "items:read"] as never });
    expect(JSON.parse(String(seen[0].init.body)).scopes).toEqual(["items:read"]);
  });

  test("refuses an empty label or no scopes without calling the server", async () => {
    const { fetch, seen } = fakeFetch(200, {});
    await expect(createApiKey({ baseUrl: BASE, token: TOKEN, fetch }, { label: "   ", scopes: ["lists:read"] })).rejects.toThrow("label");
    await expect(createApiKey({ baseUrl: BASE, token: TOKEN, fetch }, { label: "x", scopes: [] })).rejects.toThrow("permission");
    await expect(createApiKey({ baseUrl: BASE, token: TOKEN, fetch }, { label: "x".repeat(65), scopes: ["lists:read"] })).rejects.toThrow("label");
    expect(seen).toHaveLength(0);
  });

  test("a response without a key is an error, not an empty key", async () => {
    const { fetch } = fakeFetch(200, { id: "k1", prefix: "p" });
    await expect(createApiKey({ baseUrl: BASE, token: TOKEN, fetch }, { label: "x", scopes: ["lists:read"] })).rejects.toBeInstanceOf(ApiKeysError);
  });

  test("shows the server's 400 message", async () => {
    const { fetch } = fakeFetch(400, { error: "label is required" });
    await expect(createApiKey({ baseUrl: BASE, token: TOKEN, fetch }, { label: "x", scopes: ["lists:read"] })).rejects.toThrow("label is required");
  });
});

describe("revokeApiKey", () => {
  test("sends DELETE with the key id as an encoded query parameter", async () => {
    const { fetch, seen } = fakeFetch(200, { success: true });
    await revokeApiKey({ baseUrl: BASE, token: TOKEN, fetch }, "agentApiKeys:a&b");
    expect(seen[0].url).toBe(`${BASE}/api/v1/keys?keyId=agentApiKeys%3Aa%26b`);
    expect(seen[0].init.method).toBe("DELETE");
    expect(header(seen[0].init, "Authorization")).toBe(`Bearer ${TOKEN}`);
  });

  test("a key that's already gone says so", async () => {
    const { fetch } = fakeFetch(404, { error: "API key not found" });
    const error = await revokeApiKey({ baseUrl: BASE, token: TOKEN, fetch }, "k").catch(e => e);
    expect(error.status).toBe(404);
    expect(error.message).toBe("That key no longer exists.");
  });
});
