import { authorizeResources } from "./lib/permissions";
import { requireSession } from "./lib/session";
import { v } from "convex/values";
import { internalQuery, internalMutation, mutation } from "./_generated/server";
import { internal } from "./_generated/api";
import { requireScope, authenticate, type ResolvedActor } from "./lib/actor";
import { verifyAuthToken } from "./lib/jwt";
import { hashApiKey } from "./lib/apiKeyHelpers";
import { AuthError } from "./lib/auth";
import { DAY_MS, MOBILE_IDLE_MS, MOBILE_SESSION_SECONDS } from "./lib/sessionTokens";
import type { Doc } from "./_generated/dataModel";

export const resolve = internalQuery({
  args: { authToken: v.optional(v.string()), apiKey: v.optional(v.string()) },
  handler: (ctx, args): Promise<ResolvedActor> => authenticate(ctx, args),
});

// Establishing a record proves possession of a signed session, never a DID.
// `fields` tags a new record, e.g. with the 1Keep link a sign-in came through
// (convex/oneKeep.ts), so unlinking can end exactly those sessions.
export async function establishSessionRecord(
  ctx: import("./_generated/server").MutationCtx,
  authToken: string,
  fields: { oneKeepLinkId?: import("./_generated/dataModel").Id<"oneKeepLinks"> } = {},
) {
  const session = await verifyAuthToken(authToken).catch(() => {
    throw new AuthError("Invalid or expired token", "INVALID_TOKEN");
  });
  const tokenHash = await hashApiKey(authToken);
  const now = Date.now();
  const existing = await ctx.db.query("accessSessions").withIndex("by_hash", q => q.eq("tokenHash", tokenHash)).first();
  if (existing) {
    if (existing.revokedAt !== undefined || (existing.idleExpiresAt !== undefined && existing.idleExpiresAt <= now)) {
      throw new AuthError("Invalid or expired token", "INVALID_TOKEN");
    }
    if (session.mobile) await keepMobileSessionAlive(ctx, existing, session.expiresAt, now);
    return session;
  }
  const user = await ctx.db.query("users").withIndex("by_turnkey_id", q => q.eq("turnkeySubOrgId", session.turnkeySubOrgId)).first();
  if (!user) throw new AuthError("User not found", "UNAUTHORIZED");
  const idleExpiresAt = session.mobile ? Math.min(now + MOBILE_IDLE_MS, session.expiresAt) : undefined;
  const id = await ctx.db.insert("accessSessions", {
    tokenHash, subject: session.turnkeySubOrgId, expiresAt: session.expiresAt,
    ...(idleExpiresAt !== undefined ? { idleExpiresAt } : {}), ...fields,
  });
  await ctx.scheduler.runAt(session.expiresAt, internal.actorSession.expire, { id });
  if (idleExpiresAt !== undefined) await ctx.scheduler.runAt(idleExpiresAt, internal.actorSession.endIdle, { id });
  return session;
}

/**
 * Opening the app re-establishes its session: push the idle deadline back, at
 * most once a day so a busy phone doesn't rewrite its row (and re-run every
 * query that reads it) on each launch. Rows from before phone sessions expired
 * also get their token expiry here, so they are cleaned up once it passes.
 * No new endIdle is scheduled for a moved deadline: reads refuse the session
 * once it passes, and cleanupExpiredSessions revokes it within a minute.
 */
async function keepMobileSessionAlive(
  ctx: import("./_generated/server").MutationCtx,
  record: Doc<"accessSessions">,
  tokenExpiresAt: number,
  now: number,
) {
  const patch: { expiresAt?: number; idleExpiresAt?: number } = {};
  if (record.expiresAt === undefined) patch.expiresAt = tokenExpiresAt;
  const target = Math.min(now + MOBILE_IDLE_MS, tokenExpiresAt);
  if (record.idleExpiresAt === undefined || target - record.idleExpiresAt >= DAY_MS) patch.idleExpiresAt = target;
  if (patch.expiresAt === undefined && patch.idleExpiresAt === undefined) return;
  await ctx.db.patch(record._id, patch);
  if (patch.expiresAt !== undefined) await ctx.scheduler.runAt(patch.expiresAt, internal.actorSession.expire, { id: record._id });
}
const establishOperation = {
  args: { authToken: v.string() },
  handler: async (ctx: import("./_generated/server").MutationCtx, args: { authToken: string }) => {
    await establishSessionRecord(ctx, args.authToken);
  },
};
export const establish = mutation(establishOperation);
export const establishInternal = internalMutation(establishOperation);
export const expire = internalMutation({
  args: { id: v.id("accessSessions") },
  handler: async (ctx, { id }) => {
    const record = await ctx.db.get(id);
    if (record && record.expiresAt !== undefined && record.expiresAt <= Date.now()) await ctx.db.delete(id);
  },
});

/**
 * Sign out a phone session nobody has used for MOBILE_IDLE_MS. The row stays,
 * revoked, until the token itself expires, so the token can't be established
 * again. A deadline moved since this was scheduled makes it a no-op.
 */
async function endIdleSession(ctx: import("./_generated/server").MutationCtx, record: Doc<"accessSessions">, now: number) {
  if (record.revokedAt !== undefined || record.idleExpiresAt === undefined || record.idleExpiresAt > now) return false;
  await ctx.db.patch(record._id, { revokedAt: now });
  return true;
}
export const endIdle = internalMutation({
  args: { id: v.id("accessSessions") },
  handler: async (ctx, { id }) => {
    const record = await ctx.db.get(id);
    if (record) await endIdleSession(ctx, record, Date.now());
  },
});

// Recover records whose individual expiry callback did not complete. Revoked
// records remain until token expiry so they cannot be established again.
export const cleanupExpiredSessions = internalMutation({
  args: {},
  handler: async (ctx) => {
    const expired = await ctx.db
      .query("accessSessions")
      // Lower bound skips persistent sessions; Convex sorts a missing expiresAt first.
      .withIndex("by_expires_at", q => q.gte("expiresAt", 0).lte("expiresAt", Date.now()))
      .take(100);
    for (const session of expired) await ctx.db.delete(session._id);
    // Likewise for idle phone sessions whose endIdle callback did not complete.
    const idle = await ctx.db
      .query("accessSessions")
      .withIndex("by_live_idle_expires_at", q => q.eq("revokedAt", undefined).gte("idleExpiresAt", 0).lte("idleExpiresAt", Date.now()))
      .take(100);
    for (const session of idle) await endIdleSession(ctx, session, Date.now());
    return expired.length;
  },
});

/**
 * One-off, after deploying phone-session expiry: give rows from never-expiring
 * phone sessions an end. Their tokens now expire a year after issue, which is
 * no later than a year from now, so that bounds the row; a live one also gets
 * the idle limit from now. Run until it returns 0:
 *   npx convex run actorSession:backfillMobileSessionLimits
 */
export const backfillMobileSessionLimits = internalMutation({
  args: {},
  handler: async (ctx) => {
    const now = Date.now();
    const rows = await ctx.db.query("accessSessions")
      .withIndex("by_expires_at", q => q.eq("expiresAt", undefined))
      .take(100);
    for (const row of rows) {
      const expiresAt = now + MOBILE_SESSION_SECONDS * 1000;
      const idleExpiresAt = row.revokedAt === undefined ? now + MOBILE_IDLE_MS : undefined;
      await ctx.db.patch(row._id, { expiresAt, ...(idleExpiresAt !== undefined ? { idleExpiresAt } : {}) });
      await ctx.scheduler.runAt(expiresAt, internal.actorSession.expire, { id: row._id });
      if (idleExpiresAt !== undefined) await ctx.scheduler.runAt(idleExpiresAt, internal.actorSession.endIdle, { id: row._id });
    }
    return rows.length;
  },
});

const revokeOperation = {
  args: { authToken: v.string() },
  handler: async (ctx: import("./_generated/server").MutationCtx, args: { authToken: string }) => {
    const tokenHash = await hashApiKey(args.authToken);
    const record = await ctx.db.query("accessSessions").withIndex("by_hash", q => q.eq("tokenHash", tokenHash)).first();
    if (record) {
      await ctx.db.patch(record._id, { revokedAt: Date.now() });
    } else {
      // A pre-rollout JWT can be logged out before its first authenticated call.
      const session = await verifyAuthToken(args.authToken);
      const id = await ctx.db.insert("accessSessions", { tokenHash, subject: session.turnkeySubOrgId, expiresAt: session.expiresAt, revokedAt: Date.now() });
      await ctx.scheduler.runAt(session.expiresAt, internal.actorSession.expire, { id });
    }
  },
};
export const revoke = mutation(revokeOperation);
export const revokeInternal = internalMutation(revokeOperation);

export const identity = internalQuery({
  args: { authToken: v.string() },
  handler: (ctx, args) => requireSession(ctx, args.authToken),
});

export const authorize = internalQuery({
  args: {
    authToken: v.optional(v.string()), apiKey: v.optional(v.string()),
    authority: v.union(v.literal("read"), v.literal("edit"), v.literal("owner")),
    scope: v.union(v.literal("lists:read"), v.literal("lists:write"), v.literal("items:read"), v.literal("items:write"), v.literal("*")),
    resources: v.object({
      lists: v.optional(v.array(v.union(v.id("lists"), v.null()))),
      items: v.optional(v.array(v.union(v.id("items"), v.null()))),
      anchors: v.optional(v.array(v.union(v.id("bitcoinAnchors"), v.null()))),
      accounts: v.optional(v.array(v.union(v.id("users"), v.null()))),
    }),
  },
  handler: async (ctx, args): Promise<void> => {
    const actor = await authenticate(ctx, args);
    requireScope(actor, args.scope);
    await authorizeResources(ctx, actor, {
      lists: args.resources.lists?.filter(id => id !== null),
      items: args.resources.items?.filter(id => id !== null),
      anchors: args.resources.anchors?.filter(id => id !== null),
      accounts: args.resources.accounts?.filter(id => id !== null),
    }, args.authority);
  },
});
