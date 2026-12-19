/**
 * The real `bun server.ts`, against a fake Convex (src/__tests__/siteServerHarness.ts), with and
 * without ORIGIN_EDGE_SECRET. Replays Passe-partout's X-Original-Host proof (spoofed hosts, the
 * redirect to evil.example, markup on the 404 page) and checks the PR #321 preview-host rule.
 * Requests go through node:http because `bun test` replaces fetch with happy-dom's, and happy-dom
 * would not let us set Host.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { request as httpRequest, type IncomingHttpHeaders } from "node:http";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

const SECRET = "test-edge-secret-0123456789abcdef0123";
const HARNESS = join(import.meta.dir, "../__tests__/siteServerHarness.ts");

type Reply = { headers: IncomingHttpHeaders; status: number; location?: string; cacheControl?: string; body: string };
type Server = { port: number; stop: () => Promise<string> };

const cwd = mkdtempSync(join(tmpdir(), "boop-site-server-"));
mkdirSync(join(cwd, "dist"));
writeFileSync(join(cwd, "dist", "index.html"), "<p>BOOP APP</p>");

async function startServer(env: Record<string, string>): Promise<Server> {
  const proc = Bun.spawn([process.execPath, HARNESS], {
    cwd,
    env: { PATH: process.env.PATH ?? "", APP_HOSTNAMES: "boop.ad,www.boop.ad", ...env },
    stdout: "pipe",
    stderr: "pipe",
  });
  const reader = proc.stdout.getReader();
  const decoder = new TextDecoder();
  let out = "";
  const deadline = Date.now() + 15_000;
  while (!/listening on :(\d+)/.test(out)) {
    if (Date.now() > deadline) throw new Error(`server did not start: ${out}`);
    const { value, done } = await reader.read();
    if (done) throw new Error(`server exited: ${out}${await new Response(proc.stderr).text()}`);
    out += decoder.decode(value);
  }
  reader.releaseLock();
  const port = Number(out.match(/listening on :(\d+)/)![1]);
  return {
    port,
    async stop() {
      proc.kill();
      await proc.exited;
      return new Response(proc.stderr).text();
    },
  };
}

function get(server: Server, headers: Record<string, string | string[]>, path = "/"): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const req = httpRequest({ host: "127.0.0.1", port: server.port, path, method: "GET", headers }, (res) => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (chunk) => (body += chunk));
      res.on("end", () =>
        resolve({
          headers: res.headers,
          status: res.statusCode ?? 0,
          location: res.headers.location,
          cacheControl: res.headers["cache-control"],
          body,
        })
      );
    });
    req.on("error", reject);
    req.end();
  });
}

/** Sends raw HTTP/1.1 bytes, for requests node:http will not make (no Host header at all). */
function raw(server: Server, text: string): Promise<string> {
  return new Promise((resolve, reject) => {
    let out = "";
    const socket = connect(server.port, "127.0.0.1", () => socket.write(text));
    socket.setEncoding("utf8");
    socket.on("data", (chunk) => (out += chunk));
    socket.on("end", () => resolve(out));
    socket.on("error", reject);
  });
}

const APP = { status: 200, body: "<p>BOOP APP</p>" };
const site = (name: string) => ({ status: 200, body: `<p>SITE:${name}</p>` });

afterAll(() => rmSync(cwd, { recursive: true, force: true }));

describe("ORIGIN_EDGE_SECRET set", () => {
  let server: Server;
  let stderr = "";
  beforeAll(async () => {
    server = await startServer({ ORIGIN_EDGE_SECRET: SECRET });
  });
  afterAll(async () => {
    stderr = await server.stop();
    expect(stderr).not.toContain("ORIGIN_EDGE_SECRET is not set");
    expect(stderr).not.toContain(SECRET);
    // The first ignored spoof is logged, without the spoofed value.
    expect(stderr).toContain("X-Original-Host ignored");
    expect(stderr).not.toContain("mallory");
  });

  test("normal visits still work", async () => {
    expect(await get(server, { host: "boop.ad" })).toMatchObject(APP);
    expect(await get(server, { host: "alice.boop.ad" })).toMatchObject(site("alice.boop.ad"));
  });

  test("app pages and the 1Keep return enforce the CSP and host-only HSTS", async () => {
    const html = readFileSync(join(import.meta.dir, "../../index.html"), "utf8");
    const theme = html.match(/<script>([\s\S]*?)<\/script>/)![1];
    const hash = createHash("sha256").update(theme).digest("base64");
    for (const path of ["/", "/login", "/auth/1keep/done"]) {
      const { headers } = await get(server, { host: "boop.ad" }, path);
      expect(headers["strict-transport-security"]).toBe("max-age=31536000");
      expect(headers["x-frame-options"]).toBe("DENY");
      const directives = headers["content-security-policy"]?.split("; ");
      expect(directives).toContain("frame-ancestors 'none'");
      expect(directives).toContain(`script-src 'self' 'sha256-${hash}'`);
      const connect = directives?.find(d => d.startsWith("connect-src "))?.split(" ");
      for (const origin of ["https://*.convex.site", "wss://*.convex.cloud", "https://api.turnkey.com"]) {
        expect(connect).toContain(origin);
      }
    }
  });

  test("customer sites do not inherit the app's policies", async () => {
    const { headers } = await get(server, { host: "alice.boop.ad" });
    expect(headers["content-security-policy"]).toBeUndefined();
    expect(headers["strict-transport-security"]).toBeUndefined();
    expect(headers["x-frame-options"]).toBeUndefined();
  });

  test("a spoofed X-Original-Host does not put another site on boop.ad (attack 2)", async () => {
    expect(await get(server, { host: "boop.ad", "x-original-host": "mallory.boop.ad" })).toMatchObject(APP);
  });

  test("a spoofed X-Original-Host does not replace someone else's site (attack 3)", async () => {
    expect(await get(server, { host: "alice.boop.ad", "x-original-host": "mallory.boop.ad" })).toMatchObject(site("alice.boop.ad"));
  });

  test("a spoofed X-Original-Host cannot make boop.ad redirect off-site (attack 4)", async () => {
    const reply = await get(server, { host: "boop.ad", "x-original-host": "mallsub.boop.ad" });
    expect(reply).toMatchObject(APP);
    expect(reply.location).toBeUndefined();
  });

  test("a wrong secret is treated like no secret", async () => {
    const reply = await get(server, { host: "boop.ad", "x-original-host": "mallsub.boop.ad", "x-boop-edge-secret": "nope" });
    expect(reply).toMatchObject(APP);
    expect(reply.location).toBeUndefined();
  });

  test("the Cloudflare path (correct secret) serves the customer's site and its redirect", async () => {
    expect(await get(server, { host: "boop.ad", "x-original-host": "alice.boop.ad", "x-boop-edge-secret": SECRET })).toMatchObject(
      site("alice.boop.ad")
    );
    const redirect = await get(server, { host: "boop.ad", "x-original-host": "mallsub.boop.ad", "x-boop-edge-secret": SECRET });
    expect(redirect.status).toBe(302);
    expect(redirect.location).toBe("https://evil.example/phish");
  });

  test("markup in the hostname gets a 400 and is never echoed (attack 5)", async () => {
    for (const headers of [
      { host: "boop.ad", "x-original-host": "<img src=x onerror=alert(document.domain)>", "x-boop-edge-secret": SECRET },
      { host: "<i>pp-marker</i>" },
    ]) {
      const reply = await get(server, headers);
      expect(reply.status).toBe(400);
      expect(reply.body).not.toContain("<");
    }
  });

  test("duplicated headers do not combine into trust", async () => {
    // Two secrets arrive as one joined value, which never matches.
    const doubled = await get(server, { host: "boop.ad", "x-original-host": "mallory.boop.ad", "x-boop-edge-secret": [SECRET, SECRET] });
    expect(doubled).toMatchObject(APP);
    // Two X-Original-Host values with a correct secret are not a hostname.
    const twoHosts = await get(server, { host: "boop.ad", "x-original-host": ["alice.boop.ad", "mallory.boop.ad"], "x-boop-edge-secret": SECRET });
    expect(twoHosts.status).toBe(400);
  });

  test("a missing Host, a junk port or an IPv6 literal gets a 400, not a 500", async () => {
    const noHost = await raw(server, "GET / HTTP/1.1\r\nConnection: close\r\n\r\n");
    expect(noHost.split("\r\n")[0]).toMatch(/^HTTP\/1\.1 400/);
    for (const host of ["alice.boop.ad:abc", "alice.boop.ad:65536", "[::1]:3000"]) {
      const reply = await get(server, { host });
      expect({ host, status: reply.status }).toEqual({ host, status: 400 });
    }
  });

  test("a Convex failure for a hosted site is a plain 500 from the server, not Bun's error page", async () => {
    const reply = await get(server, { host: "broken.boop.ad" });
    expect(reply.status).toBe(500);
    expect(reply.body).toBe("boop tripped while serving this. Try again in a moment.");
  });

  test("an unknown site gets the 404 page with its hostname", async () => {
    const reply = await get(server, { host: "nobody.boop.ad" });
    expect(reply.status).toBe(404);
    expect(reply.body).toContain("<strong>nobody.boop.ad</strong>");
  });
});

describe("ORIGIN_EDGE_SECRET unset (transition: custom domains keep working)", () => {
  let server: Server;
  let stderr = "";
  beforeAll(async () => {
    server = await startServer({});
  });
  afterAll(async () => {
    stderr = await server.stop();
    expect(stderr).toContain("ORIGIN_EDGE_SECRET is not set");
  });

  test("X-Original-Host still routes, as today, so merging cannot break custom domains", async () => {
    expect(await get(server, { host: "boop.ad", "x-original-host": "alice.boop.ad" })).toMatchObject(site("alice.boop.ad"));
    expect(await get(server, { host: "boop.ad" })).toMatchObject(APP);
  });

  test("markup in X-Original-Host still gets a 400 and is never echoed", async () => {
    const reply = await get(server, { host: "boop.ad", "x-original-host": "<i>pp-marker</i>" });
    expect(reply.status).toBe(400);
    expect(reply.body).not.toContain("pp-marker");
  });
});

describe("Railway PR preview (PR #321 rule) with production's variables copied in", () => {
  let server: Server;
  beforeAll(async () => {
    server = await startServer({
      ORIGIN_EDGE_SECRET: SECRET,
      RAILWAY_ENVIRONMENT_NAME: "boop-pr-322",
      RAILWAY_PUBLIC_DOMAIN: "boop-boop-pr-322.up.railway.app",
    });
  });
  afterAll(async () => {
    await server.stop();
  });

  test("the preview's own domain serves the app", async () => {
    expect(await get(server, { host: "boop-boop-pr-322.up.railway.app" })).toMatchObject(APP);
  });

  test("a spoofed X-Original-Host on the preview is ignored", async () => {
    expect(await get(server, { host: "boop-boop-pr-322.up.railway.app", "x-original-host": "mallory.boop.ad" })).toMatchObject(APP);
  });
});
