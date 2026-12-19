/**
 * Which hostname a request to `server.ts` is for.
 *
 * Cloudflare for SaaS proxies customer-domain traffic to the boop.ad Railway origin. Railway routes
 * by Host header, so the Cloudflare Worker boop-saas-router (infra/cloudflare/boop-saas-router)
 * rewrites Host -> boop.ad and keeps the customer's hostname in `X-Original-Host`. Any client can
 * send that header too, and trusting it lets them choose which site a response is for (host-header
 * poisoning, and cache poisoning as soon as anything caches these responses).
 *
 * - `ORIGIN_EDGE_SECRET` set ("edge-secret" mode): `X-Original-Host` counts only on requests that
 *   also carry `X-Boop-Edge-Secret` equal to it, which only our Cloudflare Worker adds. Everything
 *   else is routed by its Host header.
 * - `ORIGIN_EDGE_SECRET` unset ("legacy" mode): `X-Original-Host` is trusted as before, so merging
 *   this cannot break custom domains before the Cloudflare Worker sends the secret. The server logs a
 *   warning at startup. See docs/deployment-runbook.md for the rollout order.
 *
 * `ORIGIN_EDGE_SECRET_PREVIOUS` is also accepted while set, so the secret can be rotated without
 * a gap. With a secret set, an `X-Original-Host` that arrives without a valid secret is ignored and
 * logged at most once a minute, so a hostname the Worker does not cover shows up in logs.
 *
 * In both modes a hostname that is not a plain DNS name, or has a port that is not a number, is
 * rejected (the caller answers 400).
 */
import { createHash, timingSafeEqual } from "node:crypto";

export const ORIGINAL_HOST_HEADER = "x-original-host";
export const EDGE_SECRET_HEADER = "x-boop-edge-secret";
/** Shorter secrets still work, but the server warns. 32 characters is what `openssl rand -hex 16` gives. */
export const MIN_EDGE_SECRET_LENGTH = 32;

export type SiteHostEnv = Partial<Record<"ORIGIN_EDGE_SECRET" | "ORIGIN_EDGE_SECRET_PREVIOUS", string>>;
export type HeaderSource = { get(name: string): string | null };
export type SiteHostMode = "edge-secret" | "legacy";

const LABEL = "[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?";
const HOSTNAME = new RegExp(`^(?=.{1,253}$)${LABEL}(?:\\.${LABEL})*$`);

/** Ignored-header warnings are logged at most this often. */
export const IGNORED_HEADER_LOG_INTERVAL_MS = 60_000;

/**
 * A lower-case DNS hostname without port or trailing dot, or "" when the value is not one.
 * A port, when present, must be digits up to 65535 (an empty port is allowed, as in RFC 3986).
 */
export function cleanHostname(value: string): string {
  const [name, port, ...rest] = value.trim().toLowerCase().split(":");
  if (rest.length > 0) return "";
  if (port !== undefined && (!/^\d{0,5}$/.test(port) || Number(port) > 65535)) return "";
  const hostname = name.replace(/\.$/, "");
  return HOSTNAME.test(hostname) ? hostname : "";
}

export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

function digest(value: string): Buffer {
  return createHash("sha256").update(value, "utf8").digest();
}

export type SiteHostResolver = {
  mode: SiteHostMode;
  /** Startup warnings for the server log. Never contains the secret. */
  warnings: string[];
  /** The hostname to route on, or "" when the request's hostname is malformed. */
  hostnameFor(headers: HeaderSource): string;
};

export type SiteHostOptions = {
  /** Where the rate-limited "X-Original-Host ignored" warning goes. Defaults to console.warn. */
  warn?: (message: string) => void;
  now?: () => number;
};

export function createSiteHostResolver(env: SiteHostEnv, options: SiteHostOptions = {}): SiteHostResolver {
  const warn = options.warn ?? ((message: string) => console.warn(`[server] ${message}`));
  const now = options.now ?? Date.now;
  const secret = (env.ORIGIN_EDGE_SECRET ?? "").trim();
  const previous = (env.ORIGIN_EDGE_SECRET_PREVIOUS ?? "").trim();
  const secretDigest = secret ? digest(secret) : null;
  // The previous value counts only alongside a current one, so it can never switch edge-secret mode on.
  const acceptedDigests = secretDigest ? [secretDigest, ...(previous ? [digest(previous)] : [])] : [];
  const warnings: string[] = [];

  if (!secretDigest) {
    warnings.push(
      "ORIGIN_EDGE_SECRET is not set: X-Original-Host is trusted from any client. " +
        "Set it once the Cloudflare Worker sends X-Boop-Edge-Secret (docs/deployment-runbook.md)."
    );
  } else if (secret.length < MIN_EDGE_SECRET_LENGTH) {
    warnings.push(`ORIGIN_EDGE_SECRET is shorter than ${MIN_EDGE_SECRET_LENGTH} characters; use a long random value.`);
  }

  if (!secretDigest && previous) {
    warnings.push("ORIGIN_EDGE_SECRET_PREVIOUS is set without ORIGIN_EDGE_SECRET; it is ignored.");
  }

  // Both sides are hashed first so the comparison is constant-time and does not leak the length.
  function fromTrustedEdge(headers: HeaderSource): boolean {
    const sent = headers.get(EDGE_SECRET_HEADER);
    if (!sent) return false;
    const sentDigest = digest(sent.trim());
    let match = false;
    for (const accepted of acceptedDigests) match = timingSafeEqual(sentDigest, accepted) || match;
    return match;
  }

  let lastIgnoredLog = -Infinity;
  let ignoredSinceLog = 0;
  // Never logs header values as sent: only the cleaned Host, and whether a secret was present.
  function noteIgnored(headers: HeaderSource): void {
    ignoredSinceLog += 1;
    const at = now();
    if (at - lastIgnoredLog < IGNORED_HEADER_LOG_INTERVAL_MS) return;
    const host = cleanHostname(headers.get("host") ?? "") || "(invalid)";
    const secretState = headers.get(EDGE_SECRET_HEADER) ? "a wrong" : "no";
    warn(
      `X-Original-Host ignored on ${ignoredSinceLog} request(s) since the last warning; latest had Host ${host} and ${secretState} X-Boop-Edge-Secret. ` +
        "If custom domains show the boop app, the Cloudflare Worker is not sending the secret for them."
    );
    lastIgnoredLog = at;
    ignoredSinceLog = 0;
  }

  return {
    mode: secretDigest ? "edge-secret" : "legacy",
    warnings,
    hostnameFor(headers) {
      const original = headers.get(ORIGINAL_HOST_HEADER);
      if (original && (!secretDigest || fromTrustedEdge(headers))) return cleanHostname(original);
      if (original) noteIgnored(headers);
      return cleanHostname(headers.get("host") ?? "");
    },
  };
}

/** The "Nothing here yet." page for a hostname with no site. The hostname is escaped. */
export function missingSiteHtml(hostname: string): string {
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Not found on boop</title><style>body{font-family:ui-sans-serif,system-ui,sans-serif;margin:0;min-height:100vh;display:grid;place-items:center;background:#fafaf7;color:#292524}.wrap{max-width:34rem;padding:2rem}h1{font-size:clamp(2rem,8vw,4rem);line-height:1;margin:0 0 1rem}p{font-size:1.05rem;color:#57534e;line-height:1.6}</style></head><body><main class="wrap"><h1>Nothing here yet.</h1><p><strong>${escapeHtml(hostname)}</strong> does not exist on boop, or it is still waking up. Check the link and try again.</p></main></body></html>`;
}
