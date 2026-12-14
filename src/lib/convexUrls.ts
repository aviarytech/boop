/**
 * Convex HTTP-action base URL.
 *
 * Convex serves functions on .convex.cloud and HTTP actions on .convex.site
 * (locally, :3210 and :3211). Extracted from useAuth so other modules can call
 * HTTP endpoints without importing the auth provider and creating a cycle.
 */
export function getConvexHttpUrl(): string {
  return convexHttpUrlFrom(import.meta.env.VITE_CONVEX_URL as string);
}

const CLOUD_SUFFIX = ".convex.cloud";
const SITE_SUFFIX = ".convex.site";
const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]"]);

/**
 * The HTTP-actions origin for a Convex deployment URL.
 *
 * Only the hostname is rewritten, and only when it ends in .convex.cloud, so a path, a
 * trailing slash or a look-alike such as https://x.convex.cloud.example.com never produces a
 * wrong address. The result has no trailing slash, so callers can append "/api/…".
 * Anything that is not a Convex Cloud or local URL (a self-hosted or custom domain) is
 * returned without its trailing slash: set VITE_CONVEX_HTTP_URL for those.
 */
export function convexHttpUrlFrom(convexUrl: string): string {
  const raw = (convexUrl ?? "").trim();
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return raw.replace(/\/+$/, "");
  }

  // Local development: functions on :3210, HTTP actions on :3211.
  if (LOOPBACK.has(url.hostname)) {
    if (url.port === "3210") url.port = "3211";
    return url.origin;
  }

  const host = url.hostname.toLowerCase();
  if (host.endsWith(CLOUD_SUFFIX) && host.length > CLOUD_SUFFIX.length) {
    url.hostname = host.slice(0, -CLOUD_SUFFIX.length) + SITE_SUFFIX;
    return url.origin;
  }

  return url.href.replace(/\/+$/, "");
}
