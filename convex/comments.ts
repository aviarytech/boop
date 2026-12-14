import { canUserEditList, canUserViewList } from "./lib/permissions";
import { actorQuery, actorMutation } from "./lib/authenticated";
import { resourceUnavailable } from "./lib/authError";
import { withoutCredential } from "./lib/actor";
import { internal } from "./_generated/api";
import { internalQuery } from "./_generated/server";
import { boardColumnOf, CategoryError, materialiseCategories, validateNeedsBrianTo } from "./lib/itemCategories";
import { enterColumn, isWaitingColumn, preserveColumnTime } from "../shared/boardCard";
import { tagNamesOf } from "./lib/itemTags";
import { itemUpdated, recordActions } from "./lib/actionRecords";
import { validAgentName, validWebhookUrl } from "./lib/commentFields";
import { v } from "convex/values";

/**
 * Get all comments for an item, ordered by creation time.
 */
export const { public: getItemComments, internal: getItemCommentsInternal } = actorQuery({
  resources: args => ({ items: [args.itemId] }),
  scope: "items:read",
  args: {
    itemId: v.id("items"),
  },
  handler: async (ctx, args) => {
    const item = await ctx.db.get(args.itemId);
    if (!item) {
      throw new Error("Item not found");
    }

    // Verify user can view this list
    const canView = await canUserViewList(
      ctx,
      item.listId,
      ctx.actor.did,
      ctx.actor.legacyDid
    );
    if (!canView) {
      throw new Error("Not authorized to view comments on this item");
    }

    const comments = await ctx.db
      .query("comments")
      .withIndex("by_item", (q) => q.eq("itemId", args.itemId))
      .collect();

    // Sort by createdAt ascending (oldest first for a thread)
    return comments.sort((a, b) => a.createdAt - b.createdAt).map(withoutCredential);
  },
});

/**
 * Add a comment to an item.
 * Owners and accepted editors can comment; viewers are read-only.
 */
export const { public: addComment, internal: addCommentInternal } = actorMutation({
  resources: args => ({ items: [args.itemId] }),
  scope: "items:write",
  args: {
    itemId: v.id("items"),
    text: v.string(),
    agentName: v.optional(v.string()),
    needsBrian: v.optional(v.boolean()),
    needsBrianTo: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const text = args.text.trim();
    if (!text) throw new Error("Comment text cannot be empty");
    const agent = ctx.actor.viaApiKey;
    if (!agent && (args.agentName !== undefined || args.needsBrian !== undefined || args.needsBrianTo !== undefined)) {
      throw resourceUnavailable();
    }
    // Older direct Convex clients only supplied text. New HTTP calls require a name.
    const agentName = agent ? (args.agentName ?? "Agent").trim() : undefined;
    if (agent && (!validAgentName(agentName) || text.length > 8000)) throw new Error("Invalid agent comment");
    const item = await ctx.db.get(args.itemId);
    if (!item) throw resourceUnavailable();
    const list = await ctx.db.get(item.listId);
    if (!list) throw resourceUnavailable();

    const now = Date.now();
    if (agentName && args.needsBrian) {
      if (item.checked || item.parentId) throw new CategoryError("Choose an open top-level card");
      const columns = materialiseCategories(list.itemCategories, list.customAisles);
      const before = boardColumnOf(item.groceryAisle, columns);
      const target = isWaitingColumn(before) ? before : columns.find(c => isWaitingColumn(c.id))?.id;
      if (!target) throw new CategoryError("This board has no waiting-on-me or waiting-on-brian column");
      const line = validateNeedsBrianTo(args.needsBrianTo ?? text.split(/[\r\n\u2028\u2029]/, 1)[0], target);
      const moved = before !== target;
      if (moved || line !== item.needsBrianTo) {
        await ctx.db.patch(item._id, {
          ...(moved ? enterColumn(now) : preserveColumnTime(item)),
          groceryAisle: target, needsBrianTo: line, updatedAt: now,
        });
        await recordActions(ctx, [itemUpdated(list, item, {
          ...(moved ? { column: target } : {}),
          ...(line !== item.needsBrianTo ? { needsBrianTo: line } : {}),
        }, { column: before })]);
      }
      await ctx.scheduler.runAfter(0, internal.notificationActions.sendPushNotificationInternal, {
        userDid: list.ownerDid, listId: list._id, ownerCard: item._id,
        title: `${agentName} · ${item.name}`, body: line,
        data: { listId: list._id, itemId: item._id },
      });
    }

    const commentId = await ctx.db.insert("comments", {
      itemId: item._id, userDid: ctx.actor.did, credential: ctx.actor.credential,
      text, createdAt: now,
      ...(agentName ? { agentName, needsBrian: !!args.needsBrian } : {}),
    });
    // The credential determines whether to emit, even for keys owned by Brian.
    if (agent || item.parentId) return commentId;
    const hook = await ctx.db.query("commentWebhooks").withIndex("by_list", q => q.eq("listId", list._id)).unique();
    if (!hook) return commentId;

    // Capture context at reply time. A later bot comment must not reroute a retry.
    const latest = await ctx.db.query("comments").withIndex("by_item_agent", q =>
      q.eq("itemId", item._id).eq("credential.kind", "apiKey")).order("desc").first();
    const tags = await Promise.all((item.tags ?? []).map(id => ctx.db.get(id)));
    const labels = new Map(tags.filter(t => t?.listId === list._id).map(t => [t!._id as string, t!]));
    const body = JSON.stringify({
      event: "comment.created",
      list: { id: list._id, name: list.name },
      item: { id: item._id, name: item.name,
        column: boardColumnOf(item.groceryAisle, materialiseCategories(list.itemCategories, list.customAisles)),
        tags: tagNamesOf(item.tags, labels) },
      comment: { id: commentId, text, createdAt: now },
      author: { did: ctx.actor.did, isListOwner: [ctx.actor.did, ctx.actor.legacyDid].includes(list.ownerDid) },
      agentName: latest?.agentName ?? null,
    });
    await ctx.scheduler.runAfter(0, internal.commentDelivery.deliver, { hookId: hook._id, commentId, body, attempt: 0 });
    return commentId;
  },
});

// Replacing the row invalidates queued deliveries for the old destination.
export const setWebhookInternal = actorMutation({
  authority: "owner",
  resources: args => ({ lists: [args.listId] }),
  scope: "*",
  args: { listId: v.id("lists"), url: v.union(v.string(), v.null()), secret: v.optional(v.string()) },
  handler: async (ctx, { listId, url, secret }) => {
    if (ctx.actor.viaApiKey) throw resourceUnavailable();
    if (url !== null && (!validWebhookUrl(url) || !secret || secret.length < 32 || secret.length > 512)) {
      throw new Error("Invalid webhook configuration");
    }
    const old = await ctx.db.query("commentWebhooks").withIndex("by_list", q => q.eq("listId", listId)).unique();
    if (old) await ctx.db.delete(old._id);
    if (url && secret) await ctx.db.insert("commentWebhooks", { listId, url, secret });
    return { enabled: url !== null };
  },
}).internal;

export const deliveryTarget = internalQuery({
  args: {
    hookId: v.id("commentWebhooks"), commentId: v.optional(v.id("comments")),
    assignmentId: v.optional(v.id("itemAssignees")),
  },
  handler: async (ctx, args) => {
    const hook = await ctx.db.get(args.hookId);
    if (!hook || (args.commentId && args.assignmentId)) return null;
    const list = await ctx.db.get(hook.listId);
    if (args.assignmentId) {
      const row = await ctx.db.get(args.assignmentId);
      if (row?.listId !== hook.listId || !list?.boardBots?.some(bot => bot.assigneeDid === row.assigneeDid)) return null;
      if ((await ctx.db.get(row.itemId))?.listId !== hook.listId) return null;
    } else if (args.commentId) {
      const comment = await ctx.db.get(args.commentId);
      if (comment?.credential?.kind !== "session") return null;
      if ((await ctx.db.get(comment.itemId))?.listId !== hook.listId) return null;
    } else return null;
    if (!list || !await canUserViewList(ctx, hook.listId, list.ownerDid)) return null;
    return { url: hook.url, secret: hook.secret };
  },
});

/**
 * Delete a comment.
 * Only current list owners/editors can delete, including their own comments.
 */
export const { public: deleteComment, internal: deleteCommentInternal } = actorMutation({
  resources: () => ({}),
  scope: "items:write",
  args: {
    commentId: v.id("comments"),
  },
  handler: async (ctx, args) => {
    const comment = await ctx.db.get(args.commentId);
    if (!comment) {
      throw resourceUnavailable();
    }

    const item = await ctx.db.get(comment.itemId);
    if (!item) {
      throw resourceUnavailable();
    }

    // Check if user can edit the list (owner or editor)
    const canEdit = await canUserEditList(
      ctx,
      item.listId,
      ctx.actor.did,
      ctx.actor.legacyDid
    );

    if (!canEdit) {
      throw resourceUnavailable();
    }

    await ctx.db.delete(args.commentId);
    // Deletion leaves an audit row naming who removed it with which credential. Only
    // the comment ID is kept: not its text or author, which readers of a later
    // published list must not learn.
    await ctx.db.insert("activities", {
      listId: item.listId,
      itemId: item._id,
      actorDid: ctx.actor.did,
      credential: ctx.actor.credential,
      type: "comment_deleted",
      metadata: { note: JSON.stringify({ commentId: comment._id }) },
      createdAt: Date.now(),
    });
  },
});

/**
 * Get comment count for an item (useful for showing badge on item).
 */
export const { public: getCommentCount, internal: getCommentCountInternal } = actorQuery({
  resources: args => ({ items: [args.itemId] }),
  scope: "items:read",
  args: { itemId: v.id("items") },
  handler: async (ctx, args) => {
    const comments = await ctx.db
      .query("comments")
      .withIndex("by_item", (q) => q.eq("itemId", args.itemId))
      .collect();
    return comments.length;
  },
});
