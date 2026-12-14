import { preserveColumnTime } from "../shared/boardCard";
import { resourceUnavailable } from "./lib/authError";
import { canUserEditList } from "./lib/permissions";
import { actorMutation, actorQuery } from "./lib/authenticated";
/**
 * Tag management for categorizing items.
 */

import { v } from "convex/values";

import type { Doc } from "./_generated/dataModel";

/**
 * Helper to check if a user can edit a list (owner or editor).
 */

// Predefined tag colors (shared with the API's tag-by-name path).
export { TAG_COLORS } from "./lib/itemTags";
import { MAX_TAGS_PER_ITEM, MAX_TAGS_PER_LIST, TagError, duplicateTagMessage, findTagNamed, itemTagCapMessage, tagNameKey, tagCapMessage, tagNameMessage, validTagName } from "./lib/itemTags";

/**
 * Create a new tag for a list.
 */
export const { public: createTag, internal: createTagInternal } = actorMutation({
  resources: args => ({ lists: [args.listId] }),
  scope: "items:write",
  args: {
    listId: v.id("lists"),
    name: v.string(),
    color: v.string(),
  },
  handler: async (ctx, args) => {
    const canEdit = await canUserEditList(ctx, args.listId, ctx.actor.did, ctx.actor.legacyDid);
    if (!canEdit) {
      throw new Error("Not authorized to create tags for this list");
    }

    // The same name rule as tagging by name in the API (lib/itemTags.ts).
    const name = args.name.trim();
    if (!validTagName(name)) throw new TagError(tagNameMessage());

    // Reading the whole list (not one exact name) also makes two racing creates conflict and retry.
    const tags = await ctx.db.query("tags").withIndex("by_list", (q) => q.eq("listId", args.listId)).collect();
    // One name per list, ignoring case, as the API matches names (lib/itemTags.ts).
    if (findTagNamed(tags, name)) throw new TagError(duplicateTagMessage());
    // The same cap as tagging by name in the API (lib/itemTags.ts).
    if (tags.length >= MAX_TAGS_PER_LIST) throw new TagError(tagCapMessage());

    return await ctx.db.insert("tags", {
      listId: args.listId,
      name,
      color: args.color,
      createdByDid: ctx.actor.did,
      createdAt: Date.now(),
    });
  },
});

/**
 * Update a tag's name or color.
 */
export const { public: updateTag, internal: updateTagInternal } = actorMutation({
  resources: () => ({}),
  scope: "items:write",
  args: {
    tagId: v.id("tags"),
    name: v.optional(v.string()),
    color: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const tag = await ctx.db.get(args.tagId);
    if (!tag) throw resourceUnavailable();

    const canEdit = await canUserEditList(ctx, tag.listId, ctx.actor.did, ctx.actor.legacyDid);
    if (!canEdit) {
      throw resourceUnavailable();
    }

    const updates: Partial<Doc<"tags">> = {};
    if (args.name !== undefined) {
      const name = args.name.trim();
      if (!validTagName(name)) throw new TagError(tagNameMessage());
      // Another tag on the list may not have this name in any case; changing this tag's own capitals is fine.
      // A name that keeps this tag's key is never refused: on an older list holding both "Print" and
      // "print", either can still be saved as it is (a client sending the whole tag back, say).
      if (tagNameKey(name) !== tagNameKey(tag.name)) {
        const tags = await ctx.db.query("tags").withIndex("by_list", (q) => q.eq("listId", tag.listId)).collect();
        if (findTagNamed(tags, name, args.tagId)) throw new TagError(duplicateTagMessage());
      }
      updates.name = name;
    }
    if (args.color !== undefined) updates.color = args.color;

    await ctx.db.patch(args.tagId, updates);
    return args.tagId;
  },
});

/**
 * Delete a tag and remove it from all items.
 */
export const { public: deleteTag, internal: deleteTagInternal } = actorMutation({
  resources: () => ({}),
  scope: "items:write",
  args: {
    tagId: v.id("tags"),
  },
  handler: async (ctx, args) => {
    const tag = await ctx.db.get(args.tagId);
    if (!tag) throw resourceUnavailable();

    const canEdit = await canUserEditList(ctx, tag.listId, ctx.actor.did, ctx.actor.legacyDid);
    if (!canEdit) {
      throw resourceUnavailable();
    }

    // Remove tag from all items that have it
    const items = await ctx.db
      .query("items")
      .withIndex("by_list", (q) => q.eq("listId", tag.listId))
      .collect();

    for (const item of items) {
      if (item.tags?.includes(args.tagId)) {
        await ctx.db.patch(item._id, {
          tags: item.tags.filter((t) => t !== args.tagId),
        });
      }
    }

    await ctx.db.delete(args.tagId);
  },
});

/**
 * Get all tags for a list.
 */
export const { public: getListTags, internal: getListTagsInternal } = actorQuery({
  resources: args => ({ lists: [args.listId] }),
  scope: "items:read",
  args: { listId: v.id("lists") },
  handler: async (ctx, args) => {
    return await ctx.db
      .query("tags")
      .withIndex("by_list", (q) => q.eq("listId", args.listId))
      .collect();
  },
});

/**
 * Add a tag to an item.
 */
export const { public: addTagToItem, internal: addTagToItemInternal } = actorMutation({
  resources: args => ({ items: [args.itemId] }),
  scope: "items:write",
  args: {
    itemId: v.id("items"),
    tagId: v.id("tags"),
  },
  handler: async (ctx, args) => {
    const item = await ctx.db.get(args.itemId);
    if (!item) throw new Error("Item not found");

    const canEdit = await canUserEditList(ctx, item.listId, ctx.actor.did, ctx.actor.legacyDid);
    if (!canEdit) {
      throw new Error("Not authorized to update this item");
    }

    const tag = await ctx.db.get(args.tagId);
    if (!tag || tag.listId !== item.listId) {
      throw new Error("Tag not found or belongs to different list");
    }

    const currentTags = item.tags ?? [];
    if (!currentTags.includes(args.tagId)) {
      if (currentTags.length >= MAX_TAGS_PER_ITEM) throw new TagError(itemTagCapMessage());
      await ctx.db.patch(args.itemId, {
        ...preserveColumnTime(item),
        tags: [...currentTags, args.tagId],
        updatedAt: Date.now(),
      });
    }
  },
});

/**
 * Remove a tag from an item.
 */
export const { public: removeTagFromItem, internal: removeTagFromItemInternal } = actorMutation({
  resources: args => ({ items: [args.itemId] }),
  scope: "items:write",
  args: {
    itemId: v.id("items"),
    tagId: v.id("tags"),
  },
  handler: async (ctx, args) => {
    const item = await ctx.db.get(args.itemId);
    if (!item) throw new Error("Item not found");

    const canEdit = await canUserEditList(ctx, item.listId, ctx.actor.did, ctx.actor.legacyDid);
    if (!canEdit) {
      throw new Error("Not authorized to update this item");
    }

    const currentTags = item.tags ?? [];
    await ctx.db.patch(args.itemId, {
      ...preserveColumnTime(item),
      tags: currentTags.filter((t) => t !== args.tagId),
      updatedAt: Date.now(),
    });
  },
});
