/** X-Original-Host is trusted only with the Cloudflare edge secret (Passe-partout, Medium). */
import { describe, expect, test } from "bun:test";
import { cleanHostname, createSiteHostResolver, escapeHtml, missingSiteHtml } from "../../shared/siteHost";

const SECRET = "0123456789abcdef0123456789abcdef";

function headers(values: Record<string, string>) {
  const map = new Map(Object.entries(values).map(([k, v]) => [k.toLowerCase(), v]));
  return { get: (name: string) => map.get(name.toLowerCase()) ?? null };
}

describe("cleanHostname", () => {
  test("lower-cases and drops the port and trailing dot", () => {
    expect(cleanHostname("Alice.Boop.AD:443")).toBe("alice.boop.ad");
    expect(cleanHostname("boop.ad.")).toBe("boop.ad");
    expect(cleanHostname(" localhost:3000 ")).toBe("localhost");
    expect(cleanHostname("boop-boop-pr-321.up.railway.app")).toBe("boop-boop-pr-321.up.railway.app");
  });

  test("rejects anything that is not a plain DNS hostname", () => {
    for (const value of [
      "",
      "<img src=x onerror=alert(document.domain)>",
      "<i>pp-marker</i>",
      "alice.boop.ad/evil",
      "alice.boop.ad?x",
      "alice boop.ad",
      "alice.boop.ad\"",
      "-alice.boop.ad",
      "alice-.boop.ad",
      "alice..boop.ad",
      "under_score.boop.ad",
      "évil.boop.ad",
      `${"a".repeat(64)}.boop.ad`,
      `${"a.".repeat(127)}ad`,
    ]) {
      expect({ value, hostname: cleanHostname(value) }).toEqual({ value, hostname: "" });
    }
  });
});

describe("ORIGIN_EDGE_SECRET set", () => {
  const resolver = createSiteHostResolver({ ORIGIN_EDGE_SECRET: SECRET });

  test("is edge-secret mode with no warnings", () => {
    expect(resolver.mode).toBe("edge-secret");
    expect(resolver.warnings).toEqual([]);
  });

  test("a spoofed X-Original-Host without the secret is ignored; the Host header decides", () => {
    expect(resolver.hostnameFor(headers({ host: "boop.ad", "x-original-host": "mallory.boop.ad" }))).toBe("boop.ad");
    expect(resolver.hostnameFor(headers({ host: "alice.boop.ad", "x-original-host": "mallory.boop.ad" }))).toBe("alice.boop.ad");
  });

  test("a wrong, empty or truncated secret is ignored", () => {
    for (const sent of ["wrong", "", SECRET.slice(0, -1), `${SECRET}x`, SECRET.toUpperCase()]) {
      const h = headers({ host: "boop.ad", "x-original-host": "mallory.boop.ad", "x-boop-edge-secret": sent });
      expect({ sent, hostname: resolver.hostnameFor(h) }).toEqual({ sent, hostname: "boop.ad" });
    }
  });

  test("the Cloudflare path (correct secret) still routes custom domains", () => {
    const h = headers({ host: "boop.ad", "x-original-host": "shop.example.com", "x-boop-edge-secret": SECRET });
    expect(resolver.hostnameFor(h)).toBe("shop.example.com");
    expect(resolver.hostnameFor(headers({ host: "boop.ad", "x-boop-edge-secret": SECRET }))).toBe("boop.ad");
  });

  test("a malformed hostname is rejected even from the edge", () => {
    const h = headers({ host: "boop.ad", "x-original-host": "<b>x</b>", "x-boop-edge-secret": SECRET });
    expect(resolver.hostnameFor(h)).toBe("");
    expect(resolver.hostnameFor(headers({ host: "<b>x</b>" }))).toBe("");
  });

  test("a short secret still works but warns, and no warning contains the secret", () => {
    const short = createSiteHostResolver({ ORIGIN_EDGE_SECRET: "short-secret" });
    expect(short.mode).toBe("edge-secret");
    expect(short.warnings).toHaveLength(1);
    expect(short.warnings.join(" ")).not.toContain("short-secret");
    expect(short.hostnameFor(headers({ host: "boop.ad", "x-original-host": "alice.boop.ad", "x-boop-edge-secret": "short-secret" }))).toBe("alice.boop.ad");
  });
});

describe("ORIGIN_EDGE_SECRET unset (transition: today's behaviour)", () => {
  for (const value of [undefined, "", "   "]) {
    test(`value ${JSON.stringify(value)} keeps trusting X-Original-Host and warns`, () => {
      const resolver = createSiteHostResolver({ ORIGIN_EDGE_SECRET: value });
      expect(resolver.mode).toBe("legacy");
      expect(resolver.warnings).toHaveLength(1);
      expect(resolver.warnings[0]).toContain("ORIGIN_EDGE_SECRET is not set");
      // Custom domains keep working before the Cloudflare rule sends the secret.
      expect(resolver.hostnameFor(headers({ host: "boop.ad", "x-original-host": "Shop.Example.com:443" }))).toBe("shop.example.com");
      expect(resolver.hostnameFor(headers({ host: "alice.boop.ad" }))).toBe("alice.boop.ad");
      // Markup is still rejected.
      expect(resolver.hostnameFor(headers({ host: "boop.ad", "x-original-host": "<i>pp-marker</i>" }))).toBe("");
    });
  }
});

describe("404 page", () => {
  test("escapes the hostname", () => {
    expect(escapeHtml(`<img src=x onerror="a('b')">&`)).toBe("&#60;img src=x onerror=&#34;a(&#39;b&#39;)&#34;&#62;&#38;");
    const html = missingSiteHtml("<img src=x onerror=alert(document.domain)>");
    expect(html).not.toContain("<img");
    expect(html).toContain("<strong>&#60;img src=x onerror=alert(document.domain)&#62;</strong>");
    expect(missingSiteHtml("alice.boop.ad")).toContain("<strong>alice.boop.ad</strong>");
  });
});
