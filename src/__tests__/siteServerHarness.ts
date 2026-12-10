/**
 * Runs the real `server.ts` against a fake Convex, for src/lib/siteServer.test.ts.
 * Started as its own `bun` process (outside `bun test`, so the happy-dom globals are not loaded).
 *
 * Fake sites: alice.boop.ad and mallory.boop.ad serve their own HTML; mallsub.boop.ad redirects to
 * https://evil.example/phish. broken.boop.ad makes Convex answer 500. Every other hostname is missing.
 */
const sites: Record<string, { status: "active" } | { status: "redirect"; location: string }> = {
  "alice.boop.ad": { status: "active" },
  "mallory.boop.ad": { status: "active" },
  "mallsub.boop.ad": { status: "redirect", location: "https://evil.example/phish" },
};

const convex = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  fetch(request) {
    const url = new URL(request.url);
    if (url.pathname.startsWith("/bucket/")) {
      const name = url.pathname.slice("/bucket/".length);
      return new Response(`<p>SITE:${name}</p>`, { headers: { "Content-Type": "text/html; charset=utf-8" } });
    }
    if (url.pathname === "/api/sites/resolve-host") {
      const hostname = url.searchParams.get("hostname") ?? "";
      if (hostname === "broken.boop.ad") return new Response("boom", { status: 500 });
      const site = sites[hostname];
      if (!site) return Response.json({ status: "missing", hostname }, { status: 404 });
      if (site.status === "redirect") return Response.json({ hostname, ...site });
      return Response.json({ status: "active", hostname, bucketUrl: `${url.origin}/bucket/${hostname}`, contentType: "text/html; charset=utf-8" });
    }
    if (url.pathname === "/api/sites/resolve-asset") return Response.json({ status: "missing" }, { status: 404 });
    return new Response("not found", { status: 404 });
  },
});

process.env.CONVEX_HTTP_URL = `http://127.0.0.1:${convex.port}`;
process.env.PORT = "0";
await import("../../server.ts");
