import { publicDisplayName, chosenPublicDisplayName, displayNameError } from "./lib/publicDisplayName";
import { canUserViewList } from "./lib/permissions";
import { actorMutation, actorQuery } from "./lib/authenticated";
/**
 * User-related queries and mutations.
 * Provides user statistics and profile information.
 */

import { ConvexError, v } from "convex/values";
import { requireSession } from "./lib/session";
import { resourceUnavailable } from "./lib/authError";
import { internalMutation, type MutationCtx } from "./_generated/server";
import { internal } from "./_generated/api";
import type { Doc, Id, TableNames } from "./_generated/dataModel";

/**
 * Delete all data for a user (GDPR right to erasure).
 * Removes lists, items, tags, comments, activities, presence, publications,
 * categories, bookmarks, push tokens, referrals, feedback, subscriptions,
 * and the user record itself.
 */
export const { public: deleteUserData, internal: deleteUserDataInternal } = actorMutation({
  resources: args => ({ accounts: [args.userId] }),
  scope: "*",
  allowDeletingAccount: true,
  args: {
    userId: v.id("users"),
  },
  handler: async (ctx, { userId }) => {
    const user = await ctx.db.get(userId);
    if (!user) return;
    if (user.turnkeySubOrgId !== ctx.actor.turnkeySubOrgId || ctx.actor.viaApiKey) throw new Error("Not authorized to delete this account");

    await ctx.db.patch(userId, { deletionRequestedAt: Date.now() });
    await deleteUserBatch(ctx, user);
  },
});

/** Private continuation; no session token is needed after logout. */
export const continueUserDeletion = internalMutation({
  args: { userId: v.id("users") },
  handler: async (ctx, { userId }): Promise<void> => {
    const user = await ctx.db.get(userId);
    if (!user || user.deletionRequestedAt === undefined) return;
    await deleteUserBatch(ctx, user);
  },
});

// Bound all cleanup reads, including arbitrary-size child records. Each step
// reads at most one parent, one item, and four child documents (each <=1 MiB).
const DELETE_BATCH_SIZE = 4;
async function deleteUserBatch(ctx: MutationCtx, user: Doc<"users">): Promise<void> {
  // Snapshot once, including when resuming a deletion started by an older build.
  // Retries must never replace the identities whose records need erasure.
  if (user.deletionDids === undefined) {
    // Include a re-mint in progress: rows it already moved sit on its new DID
    // (or on an abandoned one it resumed), not on user.did (#300 review).
    const remint = user.pendingRemint;
    const deletionDids = [...new Set([user.did, user.legacyDid, remint?.newDid, ...(remint?.from ?? [])].filter(Boolean) as string[])];
    await ctx.db.patch(user._id, { deletionDids });
    user = { ...user, deletionDids };
  }
  if (!await deleteUserStep(ctx, user)) {
    await ctx.scheduler.runAfter(0, internal.users.continueUserDeletion, { userId: user._id });
  }
}

async function deleteUserStep(ctx: MutationCtx, user: Doc<"users">): Promise<boolean> {
  const userId = user._id;
  const dids = user.deletionDids!;
  const drain = async (pending: Promise<{ _id: Id<TableNames> }[]>): Promise<boolean> => {
    const rows = await pending;
    for (const row of rows) await ctx.db.delete(row._id);
    return rows.length > 0;
  };

  for (const did of dids) {
    const list = await ctx.db.query("lists")
      .withIndex("by_owner", q => q.eq("ownerDid", did)).first();
    if (!list) continue;
    const listId = list._id;
    const item = await ctx.db.query("items")
      .withIndex("by_list", q => q.eq("listId", listId)).first();
    if (item) {
      if (await drain(ctx.db.query("comments").withIndex("by_item", q => q.eq("itemId", item._id)).take(DELETE_BATCH_SIZE))) return false;
      if (await drain(ctx.db.query("itemAssignees").withIndex("by_item", q => q.eq("itemId", item._id)).take(DELETE_BATCH_SIZE))) return false;
      if (await drain(ctx.db.query("actionRecords").withIndex("by_item", q => q.eq("itemId", item._id)).take(DELETE_BATCH_SIZE))) return false;
      await ctx.db.delete(item._id);
      return false;
    }
    // A re-minted list keeps its Originals 5 log beside the current one; clear both.
    for (const original of await ctx.db.query("originalLogs").withIndex("by_list", q => q.eq("listId", listId)).collect()) {
      if (await drain(ctx.db.query("originalResources").withIndex("by_did_digest", q => q.eq("did", original.did)).take(DELETE_BATCH_SIZE))) return false;
    }
    for (const table of ["commentWebhooks", "itemAssignees", "tags", "activities", "presence", "publications", "bookmarks", "bitcoinAnchors", "noteBodies", "listEnvelopes", "originalLogs", "actionRecords"] as const) {
      if (await drain(ctx.db.query(table).withIndex("by_list", q => q.eq("listId", listId)).take(DELETE_BATCH_SIZE))) return false;
    }
    if (await drain(ctx.db.query("listGrants").withIndex("by_list_recipient", q => q.eq("listId", listId)).take(DELETE_BATCH_SIZE))) return false;
    if (await drain(ctx.db.query("listGrantRevocations").withIndex("by_list_recipient", q => q.eq("listId", listId)).take(DELETE_BATCH_SIZE))) return false;
    if (await drain(ctx.db.query("listInvitations").withIndex("by_list_email", q => q.eq("listId", listId)).take(DELETE_BATCH_SIZE))) return false;
    await ctx.db.delete(listId);
    return false;
  }

  for (const did of dids) {
    for (const table of ["categories", "listTemplates"] as const) {
      if (await drain(ctx.db.query(table).withIndex("by_owner", q => q.eq("ownerDid", did)).take(DELETE_BATCH_SIZE))) return false;
    }
    for (const table of ["bookmarks", "pushSubscriptions", "pushTokens"] as const) {
      if (await drain(ctx.db.query(table).withIndex("by_user", q => q.eq("userDid", did)).take(DELETE_BATCH_SIZE))) return false;
    }
    if (await drain(ctx.db.query("didLogs").withIndex("by_user_did", q => q.eq("userDid", did)).take(DELETE_BATCH_SIZE))) return false;
  }
  if (await drain(ctx.db.query("listGrants").withIndex("by_recipient", q => q.eq("recipientId", userId)).take(DELETE_BATCH_SIZE))) return false;
  if (await drain(ctx.db.query("listGrantRevocations").withIndex("by_recipient", q => q.eq("recipientId", userId)).take(DELETE_BATCH_SIZE))) return false;
  if (await drain(ctx.db.query("listInvitations").withIndex("by_recipient", q => q.eq("recipientId", userId)).take(DELETE_BATCH_SIZE))) return false;
  // Pending email invitations are not account-bound. Profile email is not proof
  // of ownership and must never authorize deletion of someone else’s invitations.
  if (await drain(ctx.db.query("invitationRequests").withIndex("by_owner_request", q => q.eq("ownerId", userId)).take(DELETE_BATCH_SIZE))) return false;
  if (await drain(ctx.db.query("oneKeepLinks").withIndex("by_user", q => q.eq("userId", userId)).take(DELETE_BATCH_SIZE))) return false;
  if (await drain(ctx.db.query("agentEnrollmentCodes").withIndex("by_owner_expires", q => q.eq("ownerId", userId)).take(DELETE_BATCH_SIZE))) return false;
  const code = await ctx.db.query("referralCodes").withIndex("by_user", q => q.eq("userId", userId)).first();
  if (code) {
    if (await drain(ctx.db.query("referrals").withIndex("by_code", q => q.eq("referralCodeId", code._id)).take(DELETE_BATCH_SIZE))) return false;
    await ctx.db.delete(code._id);
    return false;
  }
  if (await drain(ctx.db.query("referrals").withIndex("by_referee", q => q.eq("refereeId", userId)).take(DELETE_BATCH_SIZE))) return false;
  for (const table of ["feedback", "subscriptions"] as const) {
    if (await drain(ctx.db.query(table).withIndex("by_user", q => q.eq("userId", userId)).take(DELETE_BATCH_SIZE))) return false;
  }
  if (user.email && await drain(ctx.db.query("authSessions").withIndex("by_email", q => q.eq("email", user.email!)).take(DELETE_BATCH_SIZE))) return false;
  // Receipts live for the account lifetime so old lost-response retries remain safe.
  if (await drain(ctx.db.query("offlineReceipts").withIndex("by_account_operation", q => q.eq("accountId", userId)).take(DELETE_BATCH_SIZE))) return false;
  if (await drain(ctx.db.query("replaySequences").withIndex("by_account", q => q.eq("accountId", userId)).take(DELETE_BATCH_SIZE))) return false;
  if (user.turnkeySubOrgId && await drain(ctx.db.query("clientCapabilityReports").withIndex("by_subject_platform", q => q.eq("subject", user.turnkeySubOrgId!)).take(DELETE_BATCH_SIZE))) return false;
  await ctx.db.delete(userId);
  return true;
}

/** Enough for every person on a large board; a request for more is refused. */
export const MAX_ATTRIBUTION_DIDS = 200;

/**
 * Look up display names for a list of DIDs.
 * Returns public attribution names only; never derive names from private email.
 * Signed-in callers only, and an indexed lookup per DID: it used to be open
 * and scanned the users table once per DID (risk register R-019).
 */
export const { public: getUsersByDids, internal: getUsersByDidsInternal } = actorQuery({
  resources: () => ({}),
  scope: "items:read",
  args: {
    dids: v.array(v.string()),
  },
  handler: async (ctx, args) => {
    const dids = [...new Set(args.dids)];
    if (dids.length > MAX_ATTRIBUTION_DIDS) {
      throw new Error(`Ask for at most ${MAX_ATTRIBUTION_DIDS} people at a time`);
    }
    const result: Record<string, { displayName: string | null }> = {};

    for (const did of dids) {
      const user = await ctx.db
        .query("users")
        .withIndex("by_did", (q) => q.eq("did", did))
        .first();

      if (user) {
        result[did] = {
          displayName: publicDisplayName(user),
        };
      } else {
        // Extract a short name from DID for display
        const shortName = did.includes(':')
          ? did.split(':').pop()?.slice(0, 8) ?? 'Unknown'
          : did.slice(0, 8);
        result[did] = {
          displayName: shortName,
        };
      }
    }

    return result;
  },
});

/**
 * Get aggregate statistics for a user across all their lists.
 */
export const { public: getUserStats, internal: getUserStatsInternal } = actorQuery({
  resources: () => ({}),
  scope: "items:read",
  args: {},
  handler: async (ctx) => {
    const { did: userDid, legacyDid } = ctx.actor;

    // Get all lists where user is owner
    const ownedLists = await ctx.db
      .query("lists")
      .filter((q) =>
        q.or(
          q.eq(q.field("ownerDid"), userDid),
          legacyDid ? q.eq(q.field("ownerDid"), legacyDid) : q.eq(1, 0)
        )
      )
      .collect();

    // Get bookmarked lists
    const didsToCheck = [userDid];
    if (legacyDid) didsToCheck.push(legacyDid);

    const bookmarkedListIds: Id<"lists">[] = [];
    for (const did of didsToCheck) {
      const bookmarks = await ctx.db
        .query("bookmarks")
        .withIndex("by_user", (q) => q.eq("userDid", did))
        .collect();
      bookmarkedListIds.push(...bookmarks.map((b) => b.listId));
    }

    const grants = await ctx.db.query("listGrants")
      .withIndex("by_recipient", q => q.eq("recipientId", ctx.actor.userId)).collect();
    const ownedCandidates = new Set(ownedLists.map(list => list._id));
    const candidates = new Set([...ownedCandidates, ...bookmarkedListIds, ...grants.map(grant => grant.listId)]);
    const ownedListIds: Id<"lists">[] = [];
    const sharedListIds: Id<"lists">[] = [];
    for (const id of candidates) {
      if (!await canUserViewList(ctx, id, userDid, legacyDid)) continue;
      (ownedCandidates.has(id) ? ownedListIds : sharedListIds).push(id);
    }
    const allListIds = [...ownedListIds, ...sharedListIds];

    // Count items across all lists
    let totalItems = 0;
    let completedItems = 0;

    for (const listId of allListIds) {
      const items = await ctx.db
        .query("items")
        .withIndex("by_list", (q) => q.eq("listId", listId))
        .collect();

      totalItems += items.length;
      completedItems += items.filter((item) => item.checked).length;
    }

    return {
      totalLists: allListIds.length,
      ownedLists: ownedListIds.length,
      sharedLists: sharedListIds.length,
      totalItems,
      completedItems,
      pendingItems: totalItems - completedItems,
    };
  },
});


/** Only the authenticated account can explicitly choose its public attribution. */
export const { public: getMyPublicDisplayName, internal: getMyPublicDisplayNameInternal } = actorQuery({
  resources: () => ({}), scope: "lists:read", args: {},
  handler: async ctx => ({ displayName: chosenPublicDisplayName(await ctx.db.get(ctx.actor.userId)) }),
});

export const { public: setPublicDisplayName, internal: setPublicDisplayNameInternal } = actorMutation({
  resources: () => ({}), scope: "*", args: { displayName: v.string() },
  handler: async (ctx, args) => {
    if (ctx.actor.viaApiKey) throw resourceUnavailable();
    const session = await requireSession(ctx, ctx.credentials.authToken);
    const user = await ctx.db.get(ctx.actor.userId);
    const displayName = args.displayName.trim().normalize("NFKC");
    const error = displayNameError(displayName, session.email) ?? displayNameError(displayName, user?.email);
    if (error) throw new ConvexError(error);
    await ctx.db.patch(ctx.actor.userId, { displayName, displayNameChosenAt: Date.now() });
    return { displayName };
  },
});
