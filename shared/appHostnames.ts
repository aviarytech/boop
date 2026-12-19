/**
 * Which hostnames serve the React app; every other hostname is looked up as a hosted site.
 *
 * `APP_HOSTNAMES` (comma-separated) wins when set; otherwise the base domain, its www, and loopback.
 * A Railway pull-request environment also serves the app on its own generated domain
 * (`RAILWAY_PUBLIC_DOMAIN`, e.g. boop-boop-pr-319.up.railway.app). Without that, a preview copies
 * production's `APP_HOSTNAMES`, its own domain falls through to the hosted-site lookup, and every
 * path is "Nothing here yet." Only `*.up.railway.app` domains of environments named `…pr-<n>`
 * qualify, so production and custom domains are never affected.
 */
export type HostnameEnv = Partial<Record<"APP_HOSTNAMES" | "SITE_BASE_DOMAIN" | "WEBVH_DOMAIN" | "RAILWAY_ENVIRONMENT_NAME" | "RAILWAY_PUBLIC_DOMAIN", string>>;

export function normalizeBaseDomain(baseDomain: string): string {
  return baseDomain
    .replace(/^https?:\/\//i, "")
    .split("/")[0]
    .split(":")[0]
    .trim()
    .toLowerCase();
}

const PR_ENVIRONMENT = /(^|-)pr-\d+$/i;
const RAILWAY_GENERATED_DOMAIN = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.up\.railway\.app$/;

/** The generated domain of a Railway pull-request environment, or null. */
export function railwayPreviewHostname(env: HostnameEnv): string | null {
  if (!env.RAILWAY_ENVIRONMENT_NAME || !PR_ENVIRONMENT.test(env.RAILWAY_ENVIRONMENT_NAME.trim())) return null;
  const domain = normalizeBaseDomain(env.RAILWAY_PUBLIC_DOMAIN ?? "");
  return RAILWAY_GENERATED_DOMAIN.test(domain) ? domain : null;
}

export function configuredAppHostnames(env: HostnameEnv): Set<string> {
  const explicit = env.APP_HOSTNAMES;
  const baseDomain = normalizeBaseDomain(env.SITE_BASE_DOMAIN || env.WEBVH_DOMAIN || "boop.ad");
  const values = explicit
    ? explicit.split(",")
    : [baseDomain, `www.${baseDomain}`, "localhost", "127.0.0.1", "0.0.0.0"];
  const preview = railwayPreviewHostname(env);
  if (preview) values.push(preview);
  return new Set(values.map((value) => normalizeBaseDomain(value)).filter(Boolean));
}
