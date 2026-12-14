/**
 * Sign in with 1Keep, app side (server: convex/oneKeepHttp.ts).
 *
 * The app makes a verifier, sends only its S256 hash to /auth/1keep/begin,
 * and keeps the verifier on this device. 1Keep sends the person back to
 * /auth/1keep/done with a one-time code in the fragment; only this device
 * can redeem it, because only this device has the verifier.
 *
 * On iOS and Android the 1Keep page opens in the system browser (Capacitor
 * sends a top-level navigation to a host outside allowNavigation there), and
 * comes back on https://boop.ad/auth/1keep/app, a link only the real app can claim
 * (Universal Links / verified App Links); src/lib/deeplinks.ts routes it to /auth/1keep/done.
 */
import { Capacitor } from "@capacitor/core";
import { CLIENT_CAPABILITIES } from "../../shared/clientCapabilities";
import { getConvexHttpUrl } from "./convexUrls";
import { storageAdapter } from "./storageAdapter";

export type OneKeepIntent = "signin" | "link";

const PENDING_KEY = "boop-1keep-pending";
const PENDING_TTL_MS = 10 * 60 * 1000;
export const ONEKEEP_DONE_PATH = "/auth/1keep/done";

interface PendingFlow { verifier: string; intent: OneKeepIntent; startedAt: number }

function base64url(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function s256(value: string): Promise<string> {
  return base64url(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value))));
}

function platform(): "web" | "ios" | "android" {
  const p = Capacitor.getPlatform();
  return p === "ios" || p === "android" ? p : "web";
}

async function errorFrom(res: Response, fallback: string): Promise<Error> {
  try {
    const body = await res.json() as { error?: unknown };
    if (typeof body.error === "string" && body.error) return new Error(body.error);
  } catch { /* not JSON */ }
  return new Error(fallback);
}

/**
 * Start a 1Keep flow and leave for 1Keep. A link needs this account's own
 * session token; a sign-in needs none.
 */
export async function startOneKeep(intent: OneKeepIntent, token?: string | null): Promise<void> {
  if (intent === "link" && !token) throw new Error("Sign in to boop first.");
  const verifier = base64url(crypto.getRandomValues(new Uint8Array(32)));
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (intent === "link" && token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(`${getConvexHttpUrl()}/auth/1keep/begin`, {
    method: "POST",
    headers,
    credentials: "omit",
    body: JSON.stringify({ intent, platform: platform(), webOrigin: window.location.origin, handoffChallenge: await s256(verifier) }),
  });
  if (!res.ok) throw await errorFrom(res, "Couldn't start signing in with 1Keep. Try again.");
  const { url } = await res.json() as { url?: unknown };
  if (typeof url !== "string" || !/^https?:\/\//.test(url)) throw new Error("Couldn't start signing in with 1Keep. Try again.");
  await storageAdapter.set(PENDING_KEY, JSON.stringify({ verifier, intent, startedAt: Date.now() } satisfies PendingFlow));
  window.location.assign(url);
}

/** What /auth/1keep/done was handed in its fragment. */
export type OneKeepReturn = { code: string } | { error: "cancelled" | "expired" | "failed" } | null;

export function parseOneKeepReturn(hash: string): OneKeepReturn {
  const params = new URLSearchParams(hash.startsWith("#") ? hash.slice(1) : hash);
  const code = params.get("code");
  if (code && /^[A-Za-z0-9_-]{43}$/.test(code)) return { code };
  const error = params.get("error");
  if (error === "cancelled" || error === "expired") return { error };
  if (error) return { error: "failed" };
  return null;
}

/** The flow this device started, used up as it is read: a code is redeemed at most once. */
export async function takePendingFlow(now = Date.now()): Promise<PendingFlow | null> {
  const raw = await storageAdapter.get(PENDING_KEY);
  await storageAdapter.remove(PENDING_KEY);
  if (!raw) return null;
  try {
    const p = JSON.parse(raw) as PendingFlow;
    if (typeof p.verifier !== "string" || (p.intent !== "signin" && p.intent !== "link") || typeof p.startedAt !== "number") return null;
    if (now - p.startedAt > PENDING_TTL_MS || p.startedAt > now + 60_000) return null;
    return p;
  } catch { return null; }
}

export interface OneKeepSignedIn {
  status: "signed-in";
  token: string;
  user: { turnkeySubOrgId: string; email: string; did: string | null; displayName: string };
}
export type OneKeepRedeemed = OneKeepSignedIn | { status: "unlinked" } | { status: "linked" };

export async function redeemOneKeep(code: string, pending: PendingFlow, token?: string | null): Promise<OneKeepRedeemed> {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (pending.intent === "link" && token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(`${getConvexHttpUrl()}/auth/1keep/redeem`, {
    method: "POST",
    headers,
    // A web sign-in gets boop's session cookie, as an email sign-in does.
    credentials: pending.intent === "signin" ? "include" : "omit",
    body: JSON.stringify({ code, verifier: pending.verifier, clientCapabilities: CLIENT_CAPABILITIES }),
  });
  if (!res.ok) throw await errorFrom(res, "Couldn't finish signing in with 1Keep. Try again.");
  const body = await res.json() as OneKeepRedeemed;
  if (body.status === "signed-in" || body.status === "unlinked" || body.status === "linked") return body;
  throw new Error("Couldn't finish signing in with 1Keep. Try again.");
}

export type UnlinkOutcome = "unlinked" | "signed-out" | "unlink-failed" | "sign-out-failed";

/**
 * Unlink, then sign out here when this device signed in with that 1Keep (its
 * session ends with the unlink). Only a failed unlink is "unlink-failed": a
 * sign-out that fails afterwards (another sign-in or sign-out in progress)
 * leaves the unlink done, so the UI must not offer to unlink again.
 */
export async function unlinkThenSignOut(opts: {
  unlink: () => Promise<unknown>;
  signsOutHere: boolean;
  logout: () => Promise<void>;
}): Promise<UnlinkOutcome> {
  try { await opts.unlink(); }
  catch { return "unlink-failed"; }
  if (!opts.signsOutHere) return "unlinked";
  try { await opts.logout(); return "signed-out"; }
  catch { return "sign-out-failed"; }
}
