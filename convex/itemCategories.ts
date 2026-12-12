import { actorMutation } from "./lib/authenticated";
/**
 * Mutations for a list's item categories.
 *
 * Every edit follows the same shape: materialise the list's set (a no-op once it
 * owns one), apply a pure operation from lib/itemCategories, and persist. The
 * rules live in that shared module so the server enforces exactly what the UI
 * shows rather than a second, drifting copy.
 */

import { v } from "convex/values";

import type { MutationCtx } from "./_generated/server";
import type { Id } from "./_generated/dataModel";
import { canUserEditList } from "./lib/permissions";
import {
  type Category,
  OTHER_CATEGORY_ID,
  addCategory,
  boardCategories,
  CategoryError,
  deleteCategory,
  hasOwnCategories,
  materialiseCategories,
  moveCategory,
  renameCategory,
  setCategoryEmoji,
} from "./lib/itemCategories";

const editorArgs = {
  listId: v.id("lists"),
};

/**
 * Loads the list, checks edit rights, and returns its materialised set. Anyone
 * who can edit the list can edit its categories — they can already add and
 * reclassify items, so restricting this to the owner would be inconsistent.
 */
async function loadEditableSet(
  ctx: MutationCtx,
  listId: Id<"lists">,
  userDid: string,
  legacyDid?: string
): Promise<Category[]> {
  const list = await ctx.db.get(listId);
  if (!list) throw new Error("List not found");
  if (!(await canUserEditList(ctx, listId, userDid, legacyDid))) {
    throw new Error("You do not have permission to edit this list");
  }
  return materialiseCategories(list.itemCategories, list.customAisles);
}

async function persist(
  ctx: MutationCtx,
  listId: Id<"lists">,
  categories: Category[]
): Promise<void> {
  await ctx.db.patch(listId, { itemCategories: categories });
}

export const { public: addListCategory, internal: addListCategoryInternal } = actorMutation({
  resources: args => ({ lists: [args.listId] }),
  scope: "items:write",
  args: { ...editorArgs, name: v.string(), emoji: v.string() },
  handler: async (ctx, args) => {
    const set = await loadEditableSet(ctx, args.listId, ctx.actor.did, ctx.actor.legacyDid);
    await persist(ctx, args.listId, addCategory(set, args.name, args.emoji));
  },
});

export const { public: renameListCategory, internal: renameListCategoryInternal } = actorMutation({
  resources: args => ({ lists: [args.listId] }),
  scope: "items:write",
  args: { ...editorArgs, categoryId: v.string(), name: v.string() },
  handler: async (ctx, args) => {
    const set = await loadEditableSet(ctx, args.listId, ctx.actor.did, ctx.actor.legacyDid);
    await persist(ctx, args.listId, renameCategory(set, args.categoryId, args.name));
  },
});

export const { public: setListCategoryEmoji, internal: setListCategoryEmojiInternal } = actorMutation({
  resources: args => ({ lists: [args.listId] }),
  scope: "items:write",
  args: { ...editorArgs, categoryId: v.string(), emoji: v.string() },
  handler: async (ctx, args) => {
    const set = await loadEditableSet(ctx, args.listId, ctx.actor.did, ctx.actor.legacyDid);
    await persist(ctx, args.listId, setCategoryEmoji(set, args.categoryId, args.emoji));
  },
});

export const { public: moveListCategory, internal: moveListCategoryInternal } = actorMutation({
  resources: args => ({ lists: [args.listId] }),
  scope: "items:write",
  args: {
    ...editorArgs,
    categoryId: v.string(),
    direction: v.union(v.literal("up"), v.literal("down")),
  },
  handler: async (ctx, args) => {
    const set = await loadEditableSet(ctx, args.listId, ctx.actor.did, ctx.actor.legacyDid);
    await persist(ctx, args.listId, moveCategory(set, args.categoryId, args.direction));
  },
});

export const { public: deleteListCategory, internal: deleteListCategoryInternal } = actorMutation({
  resources: args => ({ lists: [args.listId] }),
  scope: "items:write",
  args: { ...editorArgs, categoryId: v.string() },
  handler: async (ctx, args) => {
    const set = await loadEditableSet(ctx, args.listId, ctx.actor.did, ctx.actor.legacyDid);
    const next = deleteCategory(set, args.categoryId);

    // Items explicitly filed here would otherwise point at a category that no
    // longer exists. The client degrades those to Other on read, but leaving the
    // stale id behind would resurrect the group if the name were ever reused.
    const items = await ctx.db
      .query("items")
      .withIndex("by_list", (q) => q.eq("listId", args.listId))
      .collect();
    let reassigned = 0;
    for (const item of items) {
      if (item.groceryAisle === args.categoryId) {
        await ctx.db.patch(item._id, { groceryAisle: OTHER_CATEGORY_ID });
        reassigned += 1;
      }
    }

    await persist(ctx, args.listId, next);
    return { reassigned };
  },
});

/**
 * First-time Board setup: gives a list that still uses the grocery defaults its
 * own columns and makes Board the list's default view when the caller owns it.
 *
 * Nothing loses its place. An open item already filed in an aisle keeps it, and
 * that aisle is kept as a column after the new ones; legacy per-list aisles are
 * kept the same way. Only open top-level items with no category of their own
 * are filed into the first column (their order is kept).
 *
 * Refuses on a list that already owns categories, so a stale setup card can
 * never overwrite columns someone has since edited.
 */
export const { public: setUpBoard, internal: setUpBoardInternal } = actorMutation({
  resources: args => ({ lists: [args.listId] }),
  scope: "items:write",
  args: {
    ...editorArgs,
    columns: v.array(v.object({ name: v.string(), emoji: v.string() })),
  },
  handler: async (ctx, args) => {
    const list = await ctx.db.get(args.listId);
    if (!list) throw new Error("List not found");
    if (!(await canUserEditList(ctx, args.listId, ctx.actor.did, ctx.actor.legacyDid))) {
      throw new Error("You do not have permission to edit this list");
    }
    if (hasOwnCategories(list.itemCategories)) {
      throw new CategoryError("This list already has its own columns");
    }

    const items = await ctx.db
      .query("items")
      .withIndex("by_list", (q) => q.eq("listId", args.listId))
      .collect();
    const open = items.filter((item) => !item.checked && !item.parentId);

    // What the list shows today: the defaults plus any legacy aisles.
    const previous = materialiseCategories(undefined, list.customAisles);
    const legacy = new Set((list.customAisles ?? []).map((c) => c.id));
    const inUse = new Set(open.map((item) => item.groceryAisle).filter((id): id is string => !!id));
    const keep = previous.filter((c) => c.id !== OTHER_CATEGORY_ID && (legacy.has(c.id) || inUse.has(c.id)));
    const set = boardCategories(args.columns, keep);
    const first = set[0].id;
    const ids = new Set(set.map((c) => c.id));

    const now = Date.now();
    let filed = 0;
    for (const item of open) {
      if (item.groceryAisle && item.groceryAisle !== OTHER_CATEGORY_ID && ids.has(item.groceryAisle)) continue;
      await ctx.db.patch(item._id, { groceryAisle: first, updatedAt: now });
      filed += 1;
    }

    const dids = [ctx.actor.did, ...(ctx.actor.legacyDid ? [ctx.actor.legacyDid] : [])];
    const isOwner = dids.includes(list.ownerDid);
    await ctx.db.patch(args.listId, isOwner ? { itemCategories: set, itemViewMode: "board" } : { itemCategories: set });
    return { filed, kept: open.length - filed, columns: set.map((c) => c.id) };
  },
});
