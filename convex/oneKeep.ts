/**
 * Sign in with 1Keep: the stored state behind convex/oneKeepHttp.ts.
 *
 * A flow moves created → started → exchanging → returned → done, and each step
 * happens once. The app that started a flow holds a verifier whose S256 is the
 * flow's handoffChallenge, so the result (a session, or a new link) is handed
 * only to that app, never to whoever opened a URL.
 *
 * Accounts are found only by (iss, sub) in oneKeepLinks. Nothing here reads a
 * user's email to find, merge or link an account (1Keep PLAN.md R7.15). A link
 * is made only from the account's own signed-in session: the same access
 * session that started the link flow must redeem it.
 */
import { v } from "convex/values";
import { internalMutation, mutation, query, type MutationCtx, type QueryCtx } from "./_generated/server";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { requireSession } from "./lib/session";
import { AuthError } from "./lib/auth";
import { constantTimeEqual, sha256b64u } from "../packages/onekeep-client/index";
import { FLOW_TTL_MS, HANDOFF_TTL_MS, oneKeepConfig } from "./lib/oneKeep";
import { establishSessionRecord } from "./actorSession";
import { verifyAuthToken } from "./lib/jwt";

const platformV = v.union(v.literal("web"), v.literal("ios"), v.literal("android"));

async function flowBy<K extends "by_flow_id" | "by_state" | "by_handoff">(ctx: Pick<MutationCtx, "db">, index: K, value: string): Promise<Doc<"oneKeepFlows"> | null> {
  const field = index === "by_flow_id" ? "flowId" : index === "by_state" ? "state" : "handoffHash";
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return ctx.db.query("oneKeepFlows").withIndex(index, (q: any) => q.eq(field, value)).first();
}

async function linkFor(ctx: Pick<MutationCtx, "db">, iss: string, sub: string) {
  return ctx.db.query("oneKeepLinks").withIndex("by_iss_sub", q => q.eq("iss", iss).eq("sub", sub)).first();
}

/** The configured issuer, or null while 1Keep sign-in is off here. */
function currentIssuer(): string | null {
  return oneKeepConfig(process.env, () => {})?.issuer ?? null;
}

/**
 * This account's 1Keep under the configured issuer. A link made under an earlier
 * issuer can't sign anyone in (redeem checks the issuer), so it doesn't count.
 */
async function currentLinkForUser(ctx: Pick<QueryCtx, "db">, userId: Id<"users">) {
  const issuer = currentIssuer();
  if (!issuer) return null;
  const links = await ctx.db.query("oneKeepLinks").withIndex("by_user", q => q.eq("userId", userId)).collect();
  return links.find(l => l.iss === issuer) ?? null;
}

async function sessionUser(ctx: MutationCtx, authToken: string | undefined) {
  const session = await requireSession(ctx, authToken);
  const user = await ctx.db.query("users").withIndex("by_turnkey_id", q => q.eq("turnkeySubOrgId", session.turnkeySubOrgId)).first();
  if (!user || user.deletionRequestedAt !== undefined) throw new AuthError("Authentication required", "UNAUTHORIZED");
  return { session, user };
}

/**
 * Record a new flow. A link flow must come from a signed-in session, and is
 * tied to that exact session.
 */
export const createFlowInternal = internalMutation({
  args: {
    flowId: v.string(),
    state: v.string(),
    nonce: v.string(),
    codeVerifier: v.string(),
    handoffChallenge: v.string(),
    intent: v.union(v.literal("signin"), v.literal("link")),
    platform: platformV,
    returnTo: v.string(),
    authToken: v.optional(v.string()),
    // Native flows go straight to 1Keep (no /go step, so no cookie): see oneKeepHttp.begin.
    started: v.boolean(),
  },
  handler: async (ctx, args): Promise<{ ok: true } | { ok: false; status: number; error: string }> => {
    let linkSubject: string | undefined;
    let linkAccessSessionId: Id<"accessSessions"> | undefined;
    if (args.intent === "link") {
      let found;
      try { found = await sessionUser(ctx, args.authToken); }
      catch { return { ok: false, status: 401, error: "Sign in to boop first." }; }
      const existing = await currentLinkForUser(ctx, found.user._id);
      if (existing) return { ok: false, status: 409, error: "This account already has a 1Keep. Unlink it first." };
      linkSubject = found.session.turnkeySubOrgId;
      linkAccessSessionId = found.session.accessSessionId;
    }
    const now = Date.now();
    await ctx.db.insert("oneKeepFlows", {
      flowId: args.flowId, state: args.state, nonce: args.nonce, codeVerifier: args.codeVerifier,
      handoffChallenge: args.handoffChallenge, intent: args.intent, platform: args.platform, returnTo: args.returnTo,
      linkSubject, linkAccessSessionId,
      status: args.started ? "started" : "created",
      createdAt: now, expiresAt: now + FLOW_TTL_MS,
    });
    return { ok: true };
  },
});

/** /go: bind a web flow to this browser's cookie. Works once. */
export const startFlowInternal = internalMutation({
  args: { flowId: v.string(), bindingHash: v.string() },
  handler: async (ctx, { flowId, bindingHash }): Promise<{ state: string; nonce: string; codeVerifier: string; intent: "signin" | "link" } | null> => {
    const flow = await flowBy(ctx, "by_flow_id", flowId);
    if (!flow || flow.status !== "created" || flow.platform !== "web" || flow.expiresAt <= Date.now()) return null;
    await ctx.db.patch(flow._id, { status: "started", bindingHash });
    return { state: flow.state, nonce: flow.nonce, codeVerifier: flow.codeVerifier, intent: flow.intent };
  },
});

/**
 * The callback: claim the flow named by `state`, once. A web flow must come
 * back to the browser that started it (the cookie from /go).
 */
export const claimCallbackInternal = internalMutation({
  args: { state: v.string(), bindingHash: v.optional(v.string()) },
  handler: async (ctx, { state, bindingHash }): Promise<
    | { ok: true; flowId: string; nonce: string; codeVerifier: string; returnTo: string; intent: "signin" | "link"; startedAt: number }
    | { ok: false; reason: "unknown" | "used" | "expired" | "browser"; returnTo?: string }
  > => {
    const flow = await flowBy(ctx, "by_state", state);
    if (!flow) return { ok: false, reason: "unknown" };
    if (flow.status !== "started") return { ok: false, reason: "used" };
    if (flow.expiresAt <= Date.now()) return { ok: false, reason: "expired", returnTo: flow.returnTo };
    if (flow.platform === "web") {
      // Not consumed on a mismatch: someone else's URL can't burn the real flow.
      if (!flow.bindingHash || !bindingHash || !constantTimeEqual(flow.bindingHash, bindingHash)) return { ok: false, reason: "browser" };
    }
    await ctx.db.patch(flow._id, { status: "exchanging" });
    return {
      ok: true, flowId: flow.flowId, nonce: flow.nonce, codeVerifier: flow.codeVerifier, returnTo: flow.returnTo,
      intent: flow.intent, startedAt: flow.createdAt,
    };
  },
});

/** The callback checked the ID token: hold its (iss, sub) for the app to redeem. */
export const finishCallbackInternal = internalMutation({
  args: { flowId: v.string(), iss: v.string(), sub: v.string(), handoffHash: v.string() },
  handler: async (ctx, args) => {
    const flow = await flowBy(ctx, "by_flow_id", args.flowId);
    if (!flow || flow.status !== "exchanging") throw new Error("1Keep flow is not waiting for its callback");
    await ctx.db.patch(flow._id, { status: "returned", iss: args.iss, sub: args.sub, handoffHash: args.handoffHash, expiresAt: Date.now() + HANDOFF_TTL_MS });
  },
});

export const failFlowInternal = internalMutation({
  args: { flowId: v.string() },
  handler: async (ctx, { flowId }) => {
    const flow = await flowBy(ctx, "by_flow_id", flowId);
    if (flow && flow.status !== "done") await ctx.db.patch(flow._id, { status: "done" });
  },
});

export type RedeemResult =
  | { kind: "signin"; userId: Id<"users">; linkId: Id<"oneKeepLinks">; turnkeySubOrgId: string; email: string; did: string; displayName: string; platform: "web" | "ios" | "android" }
  | { kind: "unlinked" }
  | { kind: "linked" }
  | { kind: "error"; status: number; error: string };

/**
 * The app redeems the handoff code with its verifier. The flow is used up
 * whatever the outcome, so a code works at most once.
 */
export const redeemInternal = internalMutation({
  args: { handoffHash: v.string(), verifier: v.string(), authToken: v.optional(v.string()) },
  handler: async (ctx, args): Promise<RedeemResult> => {
    const flow = await flowBy(ctx, "by_handoff", args.handoffHash);
    const gone = { kind: "error", status: 400, error: "This sign-in has expired. Try again." } as const;
    if (!flow || flow.status !== "returned" || !flow.iss || !flow.sub) return gone;
    await ctx.db.patch(flow._id, { status: "done" });
    if (flow.expiresAt <= Date.now()) return gone;
    if (!constantTimeEqual(await sha256b64u(args.verifier), flow.handoffChallenge)) {
      return { kind: "error", status: 400, error: "This sign-in was started somewhere else. Try again from this device." };
    }
    // The issuer must still be the configured one: a flow from before a
    // settings change is not honoured against a different 1Keep.
    if (oneKeepConfig(process.env, () => {})?.issuer !== flow.iss) return gone;

    const link = await linkFor(ctx, flow.iss, flow.sub);
    if (flow.intent === "signin") {
      if (!link) return { kind: "unlinked" };
      const user = await ctx.db.get(link.userId);
      if (!user || user.deletionRequestedAt !== undefined || !user.turnkeySubOrgId || !user.email) {
        return { kind: "error", status: 400, error: "That boop account can't be signed in to." };
      }
      // An account that never finished setup (no DID) gets no session from 1Keep.
      if (!user.did) return { kind: "error", status: 400, error: "Finish setting up this boop account with your email code first." };
      await ctx.db.patch(user._id, { lastLoginAt: Date.now() });
      return {
        kind: "signin", userId: user._id, linkId: link._id, turnkeySubOrgId: user.turnkeySubOrgId, email: user.email,
        did: user.did, displayName: user.displayName, platform: flow.platform,
      };
    }

    // Link: only the same signed-in session that started it.
    let found;
    try { found = await sessionUser(ctx, args.authToken); }
    catch { return { kind: "error", status: 401, error: "Sign in to boop again, then link 1Keep." }; }
    if (found.session.turnkeySubOrgId !== flow.linkSubject || found.session.accessSessionId !== flow.linkAccessSessionId) {
      return { kind: "error", status: 403, error: "This link was started from a different sign-in. Try again." };
    }
    if (link) {
      if (link.userId === found.user._id) return { kind: "linked" };
      return { kind: "error", status: 409, error: "That 1Keep is already linked to another boop account." };
    }
    const mine = await ctx.db.query("oneKeepLinks").withIndex("by_user", q => q.eq("userId", found.user._id)).collect();
    if (mine.some(l => l.iss === flow.iss)) return { kind: "error", status: 409, error: "This account already has a 1Keep. Unlink it first." };
    // Links under an earlier issuer are dead; replace them rather than keep both.
    // Only that link's own 1Keep sessions and their keys end: nobody pressed
    // Unlink, so the device that made the old link stays signed in.
    for (const stale of mine) await removeLink(ctx, stale._id, { endLinker: false });
    const linkedAt = Date.now();
    await ctx.db.insert("oneKeepLinks", {
      iss: flow.iss, sub: flow.sub, userId: found.user._id, linkedAt, linkedBySessionId: found.session.accessSessionId,
    });
    // Tell the account by email (convex/oneKeepMail.ts). Only for a new link,
    // never when this 1Keep was already linked here.
    await ctx.scheduler.runAfter(0, internal.oneKeepMail.sendLinkNotice, { userId: found.user._id, linkedAt });
    return { kind: "linked" };
  },
});

/** Settings: whether 1Keep sign-in is on here, and whether this account has a 1Keep. */
export const linkStatus = query({
  args: { authToken: v.optional(v.string()) },
  handler: async (ctx, { authToken }) => {
    const session = await requireSession(ctx, authToken);
    const user = await ctx.db.query("users").withIndex("by_turnkey_id", q => q.eq("turnkeySubOrgId", session.turnkeySubOrgId)).first();
    if (!user) return { enabled: false, linked: false, linkedAt: null, unlinkEffects: null };
    const link = await currentLinkForUser(ctx, user._id);
    let unlinkEffects = null;
    if (link) {
      const scope = await unlinkScope(ctx, link, { keepSessionId: session.accessSessionId, endLinker: true });
      // Counts only, for the confirmation in Settings: what Unlink would end now.
      unlinkEffects = {
        // Other devices only; this one is `signsOutHere`.
        oneKeepSessions: scope.oneKeepSessions.length - (scope.signsOutHere ? 1 : 0),
        signsOutLinker: scope.linker !== null,
        signsOutHere: scope.signsOutHere,
        apiKeys: scope.keys.length,
      };
    }
    return { enabled: currentIssuer() !== null, linked: link !== null, linkedAt: link?.linkedAt ?? null, unlinkEffects };
  },
});

/**
 * What removing a link ends, all still active:
 *   - every session that signed in through it, and API keys they made;
 *   - with `endLinker`, the session that made the link, unless that is
 *     `keepSessionId` (the one doing the unlink, plainly in the owner's
 *     hands), and API keys that session made since the link. Keys it made
 *     before linking are left alone: they predate anything the link let in.
 * Other email sign-in sessions and their keys are untouched.
 */
async function unlinkScope(
  ctx: Pick<QueryCtx, "db">,
  link: Doc<"oneKeepLinks">,
  opts: { keepSessionId?: Id<"accessSessions">; endLinker: boolean },
) {
  const oneKeepSessions = (await ctx.db.query("accessSessions").withIndex("by_onekeep_link", q => q.eq("oneKeepLinkId", link._id)).collect())
    .filter(s => s.revokedAt === undefined);
  const keys = await ctx.db.query("agentApiKeys").withIndex("by_onekeep_link", q => q.eq("oneKeepLinkId", link._id)).collect();
  let linker: Id<"accessSessions"> | null = null;
  if (opts.endLinker && link.linkedBySessionId !== undefined && link.linkedBySessionId !== opts.keepSessionId) {
    const session = await ctx.db.get(link.linkedBySessionId);
    if (session && session.revokedAt === undefined) linker = session._id;
    const linkerKeys = await ctx.db.query("agentApiKeys").withIndex("by_access_session", q => q.eq("accessSessionId", link.linkedBySessionId)).collect();
    keys.push(...linkerKeys.filter(k => k.createdAt >= link.linkedAt));
  }
  // The session doing the unlink may itself have signed in with this 1Keep:
  // it is signed out too, and Settings says so ("signs you out here").
  const signsOutHere = opts.keepSessionId !== undefined && oneKeepSessions.some(s => s._id === opts.keepSessionId);
  return { oneKeepSessions, linker, signsOutHere, keys: keys.filter(k => k.revokedAt === undefined) };
}

/** Delete a link and end what `unlinkScope` lists for it. */
async function removeLink(
  ctx: Pick<MutationCtx, "db">,
  linkId: Id<"oneKeepLinks">,
  opts: { keepSessionId?: Id<"accessSessions">; endLinker: boolean },
) {
  const link = await ctx.db.get(linkId);
  if (!link) return;
  const scope = await unlinkScope(ctx, link, opts);
  const now = Date.now();
  for (const session of scope.oneKeepSessions) await ctx.db.patch(session._id, { revokedAt: now });
  if (scope.linker !== null) await ctx.db.patch(scope.linker, { revokedAt: now });
  for (const key of scope.keys) await ctx.db.patch(key._id, { revokedAt: now });
  await ctx.db.delete(linkId);
}

/**
 * Record the session a 1Keep sign-in just issued, tagged with its link. Refused
 * if the link was removed (or now belongs elsewhere) since redeem, so a sign-in
 * racing an unlink can't leave an untagged session behind.
 */
//
// Returns { ok: false } (not a throw) when the link is gone, so the HTTP layer
// can tell "unlinked" from a server error: thrown errors lose their class
// across runMutation.
export const establishSessionInternal = internalMutation({
  args: { authToken: v.string(), linkId: v.id("oneKeepLinks") },
  handler: async (ctx, { authToken, linkId }): Promise<{ ok: true } | { ok: false; reason: "unlinked" | "mismatch" }> => {
    const link = await ctx.db.get(linkId);
    const user = link ? await ctx.db.get(link.userId) : null;
    if (!link || !user) return { ok: false, reason: "unlinked" };
    // A token for another account than the link's: refused before anything is
    // recorded, as a 401 (retrying can't fix it), not a 503.
    const claims = await verifyAuthToken(authToken).catch(() => null);
    if (!claims || claims.turnkeySubOrgId !== user.turnkeySubOrgId) return { ok: false, reason: "mismatch" };
    await establishSessionRecord(ctx, authToken, { oneKeepLinkId: linkId });
    return { ok: true };
  },
});

/**
 * Settings: remove this account's 1Keep, sign out every session that used it
 * and the session that linked it (unless that's this one), and revoke API keys
 * those sessions made since the link (see `unlinkScope`). Other email sign-ins
 * are unaffected. Settings shows `linkStatus.unlinkEffects` before this runs.
 */
export const unlink = mutation({
  args: { authToken: v.optional(v.string()) },
  handler: async (ctx, { authToken }) => {
    const { session, user } = await sessionUser(ctx, authToken);
    for (const link of await ctx.db.query("oneKeepLinks").withIndex("by_user", q => q.eq("userId", user._id)).collect()) {
      await removeLink(ctx, link._id, { keepSessionId: session.accessSessionId, endLinker: true });
    }
  },
});

export const CLEANUP_BATCH = 200;

/** Hourly (convex/crons.ts). A full batch means more are waiting: run again straight away. */
export const cleanupExpiredFlows = internalMutation({
  args: {},
  handler: async (ctx) => {
    const expired = await ctx.db.query("oneKeepFlows").withIndex("by_expires_at", q => q.lt("expiresAt", Date.now())).take(CLEANUP_BATCH);
    for (const flow of expired) await ctx.db.delete(flow._id);
    if (expired.length === CLEANUP_BATCH) await ctx.scheduler.runAfter(0, internal.oneKeep.cleanupExpiredFlows, {});
    return expired.length;
  },
});
