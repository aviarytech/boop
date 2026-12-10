/**
 * boop-saas-router: the Cloudflare Worker in front of Boop on the boop.ad zone, for every
 * hostname and path (see wrangler.toml for the route).
 *
 * - boop.ad and www.boop.ad pass through unchanged.
 * - Every other hostname (hosted `<name>.boop.ad` subdomains and Cloudflare for SaaS custom
 *   domains) is sent to the Railway origin with Host `boop.ad`, the visitor's hostname in
 *   `X-Original-Host`, and `X-Boop-Edge-Secret` from the Worker secret `ORIGIN_EDGE_SECRET`.
 *   Both headers are always overwritten, so nothing a visitor sends in them reaches the server.
 *
 * `server.ts` (shared/siteHost.ts) only believes `X-Original-Host` when `X-Boop-Edge-Secret`
 * matches its own `ORIGIN_EDGE_SECRET` (or `ORIGIN_EDGE_SECRET_PREVIOUS` during a rotation).
 * The secret value lives only in the Worker secret and in Railway; never put it in this repo.
 * See docs/deployment-runbook.md, "Trusting X-Original-Host".
 *
 * This is the code that was live on 2026-12-10 (Worker version d9a68834, Boop #322).
 */
const APP_HOSTS = new Set(["boop.ad", "www.boop.ad"]);
const RAILWAY_HOST = "boop-production-ccdd.up.railway.app";

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const customerHost = url.hostname.toLowerCase();

    if (APP_HOSTS.has(customerHost)) {
      return fetch(request);
    }

    const upstream = new URL(url.pathname + url.search, `https://${RAILWAY_HOST}`);
    const headers = new Headers(request.headers);
    headers.set("Host", "boop.ad");
    headers.set("X-Original-Host", customerHost);
    // Proves to server.ts that X-Original-Host came from this Worker (Boop #322).
    // Always overwrite whatever the client sent.
    if (env && env.ORIGIN_EDGE_SECRET) {
      headers.set("X-Boop-Edge-Secret", env.ORIGIN_EDGE_SECRET);
    } else {
      headers.delete("X-Boop-Edge-Secret");
    }

    return fetch(upstream.toString(), {
      method: request.method,
      headers,
      body: request.body,
      redirect: "manual",
    });
  },
};
