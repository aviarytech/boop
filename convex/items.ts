import { clearProgress, enterColumn, preserveColumnTime } from "../shared/boardCard";
import type { MutationCtx } from "./_generated/server";
import { changeAssignments, deleteAssignments, inheritedAssignmentFields, insertInheritedAssignments, withAssignments, withAssignmentsBatch } from "./lib/assignments";

import { hasScope } from "./lib/apiKeyHelpers";
import { getReplaySequence } from "./lib/replay";
import { noteConflict } from "./lib/noteConflict";
import { resourceUnavailable } from "./lib/authError";
import { actorMutation, actorQuery } from "./lib/authenticated";
import { requireScope } from "./lib/actor";
import { CONFLICT, EDIT_DESCRIPTION_MAX, NAME_MAX, URL_MAX, isValidDueDate, isWebUrl } from "./lib/itemFields";
import { ConvexError, v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";

import { internal } from "./_generated/api";
import { withMutationObservability } from "./lib/observability";
import { canUserEditList, canUserViewList } from "./lib/permissions";
import { MAX_NOTE_LENGTH, isNote } from "./lib/noteBody";
import { CategoryError, MAX_CATEGORY_ID_LENGTH, boardColumnOf, materialiseCategories, requireColumn, validateNeedsBrianTo } from "./lib/itemCategories";
import { actionSignatureEnvelope, deleteActionRecords, itemCompleted, itemCreated, itemReopened, itemUpdated, recordActions, type ListRef } from "./lib/actionRecords";
import type { ItemDetailChanges } from "../shared/actionRecord";
import { MAX_TAGS_PER_ITEM, TagError, itemTagCapMessage, requireTagNames, resolveTagNames, tagNameKey, tagNamesOf } from "./lib/itemTags";

// Compare effective columns, including a deleted aisle resolving to No column.
async function aisleUpdate(ctx: MutationCtx, item: Doc<"items">, groceryAisle: string | undefined, now: number) {
  const list = await ctx.db.get(item.listId);
  if (!list) throw resourceUnavailable();
  const categories = materialiseCategories(list.itemCategories, list.customAisles);
  const moved = !item.parentId && boardColumnOf(item.groceryAisle, categories) !== boardColumnOf(groceryAisle, categories);
  return { groceryAisle, ...(moved ? enterColumn(now) : preserveColumnTime(item)) };
}

/** The Board shows top-level cards only, so a sub-item takes no column. */
const SUB_ITEM_COLUMN = "Sub-items have no column: the board shows top-level items only. Set column on the parent item.";

/**
 * Add an item to a list.
 * Supports legacy DID for migrated users.
 */
export const { public: addItem, internal: addItemInternal, replay: addItemReplay } = actorMutation({
  offlineOperation: "addItem",
  resources: args => ({ lists: [args.listId], items: [args.parentId] }),
  scope: "items:write",
  args: {
    listId: v.id("lists"),
    name: v.string(),
    createdAt: v.number(),
    // Optional enhanced fields
    description: v.optional(v.string()),
    dueDate: v.optional(v.number()),
    url: v.optional(v.string()),
    recurrence: v.optional(v.object({
      frequency: v.union(v.literal("daily"), v.literal("weekly"), v.literal("monthly")),
      interval: v.optional(v.number()),
      nextDue: v.optional(v.number()),
      endDate: v.optional(v.number()),
    })),
    priority: v.optional(v.union(v.literal("high"), v.literal("medium"), v.literal("low"))),
    assigneeDid: v.optional(v.string()),
    assigneeDids: v.optional(v.array(v.string())),
    parentId: v.optional(v.id("items")), // For sub-items
    // Board view: the column (item category id) and position to add into.
    // Both optional; without them the item goes to the top with no explicit category.
    groceryAisle: v.optional(v.string()),
    order: v.optional(v.number()),
    // The API's column (POST /api/items/add): like groceryAisle, but it must be
    // a column the list has, or the add is refused (400). Wins over groceryAisle.
    column: v.optional(v.string()),
    needsBrianTo: v.optional(v.string()),
    // The API's tags, by name (lib/itemTags.ts): a name the list lacks becomes a new tag on it.
    tagNames: v.optional(v.array(v.string())),
    // The app's tags, by id: the Board files a new card under its active tag filter.
    // Each must be a tag of this list.
    tagIds: v.optional(v.array(v.id("tags"))),
    signed: v.optional(actionSignatureEnvelope), // The author's action-record signature (lib/actionRecords.ts)
  },
  handler: async (ctx, args) => withMutationObservability("items.addItem", async () => {
    // Input validation
    if (args.name.trim().length === 0) throw new Error("Item name cannot be empty");
    if (args.name.length > 500) throw new Error("Item name cannot exceed 500 characters");
    // addItem is the quick-entry form; the full markdown editor (NoteEditor) edits
    // via updateItem, which allows up to 50000 chars. The caps differ on purpose.
    if (args.description && args.description.length > 2000) throw new Error("Description cannot exceed 2000 characters");
    if (args.url && args.url.length > 2000) throw new Error("URL cannot exceed 2000 characters");
    if (args.groceryAisle !== undefined && args.groceryAisle.length > MAX_CATEGORY_ID_LENGTH) throw new Error("Category id is too long");
    if (args.order !== undefined && !Number.isFinite(args.order)) throw new Error("Order must be a finite number");

    // Verify the list exists
    const list = await ctx.db.get(args.listId);
    if (!list) {
      throw new Error("List not found");
    }
    // Notes are uncapped, so items on one would be an unmetered list.
    if (isNote(list)) throw new Error("Cannot add items to a note");

    // Verify user is authorized (owner or editor)
    const canEdit = await canUserEditList(
      ctx,
      args.listId,
      ctx.actor.did,
      ctx.actor.legacyDid
    );
    if (!canEdit) {
      throw resourceUnavailable();
    }

    if (args.column !== undefined && args.parentId) throw new CategoryError(SUB_ITEM_COLUMN);
    const column = args.column === undefined
      ? undefined
      : requireColumn(args.column, materialiseCategories(list.itemCategories, list.customAisles));

    const needsBrianTo = args.needsBrianTo === undefined ? undefined
      : validateNeedsBrianTo(args.needsBrianTo, column ?? "");

    // If it's a sub-item, verify parent exists and belongs to same list
    if (args.parentId) {
      const parent = await ctx.db.get(args.parentId);
      if (!parent || parent.listId !== args.listId) {
        throw resourceUnavailable();
      }
    }

    // Validated before anything is written; resolving may create tags on this list.
    if (args.tagIds && args.tagIds.length > MAX_TAGS_PER_ITEM) throw new TagError(itemTagCapMessage());
    // tagIds come from the Board's tag filter. A tag deleted since (perhaps while
    // this add waited offline) is dropped, so the add still syncs. A tag of another
    // list is dropped the same way: it is never applied, and the caller can't tell
    // it apart from a missing one.
    const listTagIds: Id<"tags">[] = [];
    for (const tagId of args.tagIds ?? []) {
      const tag = await ctx.db.get(tagId);
      if (tag && tag.listId === args.listId) listTagIds.push(tagId);
    }
    const named = args.tagNames === undefined
      ? []
      : await resolveTagNames(ctx, args.listId, requireTagNames(args.tagNames), ctx.actor.did);
    const tagIds = [...new Set([...listTagIds, ...named])];
    // Refuse rather than drop; the mutation rolls back any tag created above.
    if (tagIds.length > MAX_TAGS_PER_ITEM) throw new TagError(itemTagCapMessage());

    // Get min order to add new item at the top (for items with same parent)
    const existingItems = await ctx.db
      .query("items")
      .withIndex("by_list", (q) => q.eq("listId", args.listId))
      .collect();
    const sameParentItems = existingItems.filter(i => i.parentId === args.parentId);
    const minOrder = sameParentItems.reduce(
      (min, item) => Math.min(min, item.order ?? 0),
      0
    );

    const now = Date.now();
    const itemId = await ctx.db.insert("items", {
      listId: args.listId,
      name: args.name,
      checked: false,
      createdByDid: ctx.actor.did,
      checkedByDid: undefined,
      createdAt: args.createdAt,
      checkedAt: undefined,
      order: args.order ?? minOrder - 1,
      updatedAt: now,
      // Enhanced fields
      description: args.description,
      dueDate: args.dueDate,
      url: args.url,
      recurrence: args.recurrence,
      priority: args.priority,
      assignmentsVersion: 1,
      parentId: args.parentId,
      groceryAisle: column ?? args.groceryAisle,
      columnEnteredAt: args.parentId ? undefined : now,
      needsBrianTo,
      ...(tagIds.length > 0 ? { tags: tagIds } : {}),
    });

    await changeAssignments(ctx, (await ctx.db.get(itemId))!, ctx.actor.did, { replace: args.assigneeDids ?? (args.assigneeDid ? [args.assigneeDid] : []) });

    await recordActions(ctx, [itemCreated(list, itemId, args.name)], args.signed);

    // Notify other list members (fire-and-forget via scheduler)
    await ctx.scheduler.runAfter(0, internal.notificationActions.sendListNotificationInternal, {
      listId: args.listId,
      excludeDid: ctx.actor.did,
      title: list.name,
      body: `"${args.name}" was added`,
      data: { listId: args.listId },
    });

    return itemId;
  }),
});

/**
 * Update an item's details (name, description, due date, url, recurrence, priority).
 * Supports legacy DID for migrated users.
 */
export const { public: updateItem, internal: updateItemInternal, replay: updateItemReplay } = actorMutation({
  offlineOperation: "updateItem",
  resources: args => ({ items: [args.itemId] }),
  scope: "items:write",
  args: {
    itemId: v.id("items"),
    // Fields that can be updated
    name: v.optional(v.string()),
    description: v.optional(v.string()),
    expectedDescription: v.optional(v.string()),
    dueDate: v.optional(v.number()),
    url: v.optional(v.string()),
    recurrence: v.optional(v.object({
      frequency: v.union(v.literal("daily"), v.literal("weekly"), v.literal("monthly")),
      interval: v.optional(v.number()),
      nextDue: v.optional(v.number()),
      endDate: v.optional(v.number()),
    })),
    priority: v.optional(v.union(v.literal("high"), v.literal("medium"), v.literal("low"))),
    groceryAisle: v.optional(v.string()),
    // Board view: a card's position in its column (lower is higher). Sent
    // together with groceryAisle so a move is one replayable mutation.
    order: v.optional(v.number()),
    assigneeDid: v.optional(v.string()),
    assigneeDids: v.optional(v.array(v.string())),
    clearGroceryAisle: v.optional(v.boolean()),
    clearDueDate: v.optional(v.boolean()),
    clearRecurrence: v.optional(v.boolean()),
    clearUrl: v.optional(v.boolean()),
    clearPriority: v.optional(v.boolean()),
    clearAssigneeDid: v.optional(v.boolean()),
  },
  handler: async (ctx, args) => withMutationObservability("items.updateItem", async () => {
    if (args.description !== undefined && args.description.length > MAX_NOTE_LENGTH) {
      throw new Error(`Description cannot exceed ${MAX_NOTE_LENGTH} characters`);
    }
    if (args.order !== undefined && !Number.isFinite(args.order)) throw new Error("Order must be a finite number");
    const item = await ctx.db.get(args.itemId);
    if (!item) {
      throw new Error("Item not found");
    }

    const canEdit = await canUserEditList(ctx, item.listId, ctx.actor.did, ctx.actor.legacyDid);
    if (!canEdit) {
      throw resourceUnavailable();
    }

    if (args.description !== undefined && args.expectedDescription !== undefined &&
        (item.description ?? "") !== args.expectedDescription) {
      throw noteConflict();
    }
    const now = Date.now();
    const updates: Record<string, unknown> = {
      updatedAt: now,
      ...(args.clearGroceryAisle || args.groceryAisle !== undefined
        ? await aisleUpdate(ctx, item, args.clearGroceryAisle ? undefined : args.groceryAisle, now)
        : preserveColumnTime(item)),
    };

    if (args.name !== undefined) updates.name = args.name;
    if (args.description !== undefined) updates.description = args.description;
    if (args.dueDate !== undefined) updates.dueDate = args.dueDate;
    if (args.url !== undefined) updates.url = args.url;
    if (args.recurrence !== undefined) updates.recurrence = args.recurrence;
    if (args.priority !== undefined) updates.priority = args.priority;
    if (args.order !== undefined) updates.order = args.order;

    // Clear fields if requested
    if (args.clearDueDate) updates.dueDate = undefined;
    if (args.clearRecurrence) updates.recurrence = undefined;
    if (args.clearUrl) updates.url = undefined;
    if (args.clearPriority) updates.priority = undefined;

    if (args.assigneeDids !== undefined) {
      await changeAssignments(ctx, item, ctx.actor.did, { replace: args.assigneeDids });
    } else if (args.assigneeDid !== undefined || args.clearAssigneeDid) {
      await changeAssignments(ctx, item, ctx.actor.did, { legacy: args.clearAssigneeDid ? null : args.assigneeDid });
    }
    await ctx.db.patch(args.itemId, updates);
    return args.itemId;
  }),
});

/** Cap on a description written through editItem. It is copied into the item.updated
 * record, so it matches addItem's quick-entry cap, not the note editor's. */
/**
 * Edit an item's details and record the change (`item.updated`).
 *
 * The agent edit path behind `POST /api/items/update`. Unlike updateItem (the
 * app's editor, which autosaves descriptions and records nothing), every call
 * that changes something writes one unsigned action record naming the fields
 * it changed. A call that changes nothing writes nothing.
 *
 * `itemId` is a plain string so that a malformed id, or one from another table,
 * gets the same 403 as a missing item instead of an argument-validation error,
 * and so the scope check runs before anything about the id is looked at.
 */
export const { public: editItem, internal: editItemInternal } = actorMutation({
  resources: () => ({}),
  scope: "items:write",
  args: {
    itemId: v.string(),
    name: v.optional(v.string()),
    description: v.optional(v.union(v.string(), v.null())),
    priority: v.optional(v.union(v.literal("high"), v.literal("medium"), v.literal("low"), v.null())),
    url: v.optional(v.union(v.string(), v.null())),
    dueDate: v.optional(v.union(v.number(), v.null())),
    /** Board column id to move the card to; null (or "other") is "No column". 400 if the list has no such column. */
    column: v.optional(v.union(v.string(), v.null())),
    needsBrianTo: v.optional(v.union(v.string(), v.null())),
    /** Apply the edit only if the item's name is still this (409 otherwise). Needs items:read. */
    expectedName: v.optional(v.string()),
    /** Apply the edit only if the card is still in this column ("other" for none; 409 otherwise). Needs items:read. */
    expectedColumn: v.optional(v.string()),
    /** The item's whole tag set, by name ([] clears). Names the list lacks become new tags on it (lib/itemTags.ts). */
    tagNames: v.optional(v.array(v.string())),
  },
  handler: async (ctx, args) => withMutationObservability("items.editItem", async () => {
    const name = args.name?.trim();
    if (name !== undefined) {
      if (name.length === 0) throw new Error("Item name cannot be empty");
      if (name.length > NAME_MAX) throw new Error(`Item name cannot exceed ${NAME_MAX} characters`);
    }
    if (typeof args.description === "string" && args.description.length > EDIT_DESCRIPTION_MAX) {
      throw new Error(`Description cannot exceed ${EDIT_DESCRIPTION_MAX} characters`);
    }
    if (typeof args.url === "string" && args.url !== "" && (args.url.length > URL_MAX || !isWebUrl(args.url))) {
      throw new Error("URL must be an http or https link of at most 2000 characters");
    }
    if (typeof args.dueDate === "number" && !isValidDueDate(args.dueDate)) throw new Error("dueDate is out of range");
    const tagNames = args.tagNames === undefined ? undefined : requireTagNames(args.tagNames);
    // Preconditions and request validation against the current column are reads.
    const canRead = hasScope(ctx.actor.scopes, "items:read");
    const usesCurrentColumn = args.needsBrianTo !== undefined && args.column === undefined;
    if (args.expectedName !== undefined || args.expectedColumn !== undefined || usesCurrentColumn) {
      requireScope(ctx.actor, "items:read");
    }

    const itemId = ctx.db.normalizeId("items", args.itemId);
    const item = itemId ? await ctx.db.get(itemId) : null;
    if (!itemId || !item) throw resourceUnavailable();
    if (!await canUserEditList(ctx, item.listId, ctx.actor.did, ctx.actor.legacyDid)) throw resourceUnavailable();
    const list = await ctx.db.get(item.listId);
    if (!list) throw resourceUnavailable();
    // The read gives a sub-item column null: it has none to expect or set.
    if (item.parentId && (args.column !== undefined || args.expectedColumn !== undefined || args.needsBrianTo !== undefined)) throw new CategoryError(SUB_ITEM_COLUMN);
    if (args.expectedName !== undefined && args.expectedName !== item.name) throw new ConvexError(CONFLICT);
    const categories = materialiseCategories(list.itemCategories, list.customAisles);
    if (args.expectedColumn !== undefined && args.expectedColumn !== boardColumnOf(item.groceryAisle, categories)) {
      throw new ConvexError(CONFLICT);
    }

    // Only fields whose value actually changes; an empty string clears like null.
    const after: ItemDetailChanges = {};
    if (name !== undefined && name !== item.name) after.name = name;
    for (const field of ["description", "url"] as const) {
      const value = args[field];
      if (value === undefined) continue;
      const next = value === "" ? null : value;
      if (next !== (item[field] ?? null)) after[field] = next;
    }
    if (args.priority !== undefined && args.priority !== (item.priority ?? null)) after.priority = args.priority;
    if (args.dueDate !== undefined && args.dueDate !== (item.dueDate ?? null)) after.dueDate = args.dueDate;
    // A column is compared as the Board shows it: no category, a deleted one and
    // Other are all "No column", so moving between them is not a change.
    let columnBefore: string | undefined;
    if (args.column !== undefined) {
      const target = requireColumn(args.column, categories);
      columnBefore = boardColumnOf(item.groceryAisle, categories);
      if (target !== columnBefore) after.column = target;
    }
    if (args.needsBrianTo !== undefined || after.column !== undefined) {
      const needs = args.needsBrianTo == null ? null
        : validateNeedsBrianTo(args.needsBrianTo, after.column ?? boardColumnOf(item.groceryAisle, categories));
      if (needs !== (item.needsBrianTo ?? null)) after.needsBrianTo = needs;
    }
    // Tags are a set: compared ignoring order and case (tagNameKey), recorded as the stored
    // names. Tags are only created once the set is known to change.
    let tagsBefore: string[] | undefined;
    let tagIds: Id<"tags">[] | undefined;
    if (tagNames !== undefined) {
      const listTags = await ctx.db.query("tags").withIndex("by_list", (q) => q.eq("listId", item.listId)).collect();
      const byId = new Map(listTags.map((tag) => [tag._id as string, tag]));
      tagsBefore = tagNamesOf(item.tags, byId);
      const keys = (names: string[]) => JSON.stringify([...new Set(names.map(tagNameKey))].sort());
      if (keys(tagsBefore) !== keys(tagNames)) {
        tagIds = await resolveTagNames(ctx, item.listId, tagNames, ctx.actor.did);
        const stored = new Map((await Promise.all(tagIds.map((id) => ctx.db.get(id)))).filter((t) => t !== null).map((t) => [t._id as string, t]));
        after.tags = tagNamesOf(tagIds, stored);
      }
    }

    const changed = Object.keys(after) as (keyof ItemDetailChanges)[];
    if (changed.length > 0) {
      const now = Date.now();
      const patch: Record<string, unknown> = {
        updatedAt: now, ...(after.column ? enterColumn(now) : preserveColumnTime(item)),
      };
      // A move with a new request can keep the same text.
      if (after.column && args.needsBrianTo) patch.needsBrianTo = args.needsBrianTo.trim();
      for (const field of changed) {
        if (field === "column") patch.groceryAisle = after.column;
        else if (field === "tags") patch.tags = tagIds;
        else patch[field] = after[field] ?? undefined;
      }
      await recordActions(ctx, [itemUpdated(list, item, after, { column: columnBefore, tags: tagsBefore })]);
      await ctx.db.patch(itemId, patch);
    }
    // Without items:read, which fields changed would tell a write-only key
    // whether its guess matched the stored value.
    return canRead ? { itemId, changed } : { itemId };
  }),
});

/**
 * Calculate the next due date based on recurrence settings.
 */
function calculateNextDueDate(
  currentDueDate: number | undefined,
  frequency: "daily" | "weekly" | "monthly",
  interval: number = 1
): number {
  // Start from current due date or now if not set
  const baseDate = new Date(currentDueDate ?? Date.now());
  
  switch (frequency) {
    case "daily":
      baseDate.setDate(baseDate.getDate() + interval);
      break;
    case "weekly":
      baseDate.setDate(baseDate.getDate() + (7 * interval));
      break;
    case "monthly":
      baseDate.setMonth(baseDate.getMonth() + interval);
      break;
  }
  
  return baseDate.getTime();
}

/**
 * Check (mark as complete) an item.
 * Supports legacy DID for migrated users.
 * If the item has recurrence settings, creates a new unchecked copy with the next due date.
 */
export const { public: checkItem, internal: checkItemInternal, replay: checkItemReplay } = actorMutation({
  offlineOperation: "checkItem",
  resources: args => ({ items: [args.itemId] }),
  scope: "items:write",
  args: {
    itemId: v.id("items"),
    checkedAt: v.number(),
    signed: v.optional(actionSignatureEnvelope),
  },
  handler: async (ctx, args) => withMutationObservability("items.checkItem", async () => {
    const item = await ctx.db.get(args.itemId);
    if (!item) {
      throw new Error("Item not found");
    }

    // Verify user is authorized (owner or editor)
    const canEdit = await canUserEditList(
      ctx,
      item.listId,
      ctx.actor.did,
      ctx.actor.legacyDid
    );
    if (!canEdit) {
      throw resourceUnavailable();
    }

    const now = Date.now();

    // Historical vcProofs stay as they are; new actions go to actionRecords.
    await ctx.db.patch(args.itemId, {
      checked: true,
      ...(item.checked ? preserveColumnTime(item) : { ...clearProgress, needsBrianTo: undefined }),
      checkedByDid: ctx.actor.did,
      checkedAt: args.checkedAt,
      updatedAt: now,
    });

    // Notify other list members about the completion
    const list = await ctx.db.get(item.listId);
    const listRef = list ?? { _id: item.listId };
    const actions = [itemCompleted(listRef, item, args.checkedAt)];
    await ctx.scheduler.runAfter(0, internal.notificationActions.sendListNotificationInternal, {
      listId: item.listId,
      excludeDid: ctx.actor.did,
      title: list?.name ?? "Your list",
      body: `"${item.name}" was completed`,
      data: { listId: item.listId },
    });

    // If item has recurrence, create a new unchecked copy with next due date
    if (item.recurrence) {
      const nextDueDate = calculateNextDueDate(
        item.dueDate,
        item.recurrence.frequency,
        item.recurrence.interval ?? 1
      );

      // Check if end date has passed - if so, don't create next occurrence
      const endDate = item.recurrence.endDate;
      if (!endDate || nextDueDate <= endDate) {
        // Get min order to add new item at the top
        const existingItems = await ctx.db
          .query("items")
          .withIndex("by_list", (q) => q.eq("listId", item.listId))
          .collect();
        const sameParentItems = existingItems.filter(i => i.parentId === item.parentId);
        const minOrder = sameParentItems.reduce(
          (min, i) => Math.min(min, i.order ?? 0),
          0
        );

        const { assigneeDids } = await withAssignments(ctx, item);
        // Create the new recurring item
        const nextId = await ctx.db.insert("items", {
          listId: item.listId,
          name: item.name,
          checked: false,
          createdByDid: ctx.actor.did,
          createdAt: now,
          columnEnteredAt: item.parentId ? undefined : now,
          order: minOrder - 1,
          updatedAt: now,
          description: item.description,
          dueDate: nextDueDate,
          url: item.url,
          recurrence: item.recurrence,
          priority: item.priority,
          ...inheritedAssignmentFields(assigneeDids, now),
          tags: item.tags,
          parentId: item.parentId,
        });
        await insertInheritedAssignments(ctx, { sourceId: item._id, targetId: nextId, listId: item.listId,
          assigneeDids, actorDid: ctx.actor.did, assignedAt: now, reason: "recurrence" });
        actions.push(itemCreated(listRef, nextId, item.name, { kind: "recurrence", sourceItemId: item._id }));
      }
    }
    await recordActions(ctx, actions, args.signed);
  }),
});

/**
 * Uncheck an item.
 * Supports legacy DID for migrated users.
 */
export const { public: uncheckItem, internal: uncheckItemInternal, replay: uncheckItemReplay } = actorMutation({
  offlineOperation: "uncheckItem",
  resources: args => ({ items: [args.itemId] }),
  scope: "items:write",
  args: {
    itemId: v.id("items"),
    signed: v.optional(actionSignatureEnvelope),
  },
  handler: async (ctx, args) => {
    const item = await ctx.db.get(args.itemId);
    if (!item) {
      throw new Error("Item not found");
    }

    // Verify user is authorized (owner or editor)
    const canEdit = await canUserEditList(
      ctx,
      item.listId,
      ctx.actor.did,
      ctx.actor.legacyDid
    );
    if (!canEdit) {
      throw resourceUnavailable();
    }

    await ctx.db.patch(args.itemId, {
      checked: false,
      ...(item.checked && !item.parentId ? enterColumn(Date.now()) : preserveColumnTime(item)),
      checkedByDid: undefined,
      checkedAt: undefined,
      updatedAt: Date.now(),
    });
    const list = await ctx.db.get(item.listId);
    await recordActions(ctx, [itemReopened(list ?? { _id: item.listId }, item)], args.signed);
  },
});

/**
 * Remove an item from a list.
 * Supports legacy DID for migrated users.
 */
export const { public: removeItem, internal: removeItemInternal, replay: removeItemReplay } = actorMutation({
  offlineOperation: "removeItem",
  resources: args => ({ items: [args.itemId] }),
  scope: "items:write",
  args: {
    itemId: v.id("items"),
  },
  handler: async (ctx, args) => {
    const item = await ctx.db.get(args.itemId);
    if (!item) {
      throw new Error("Item not found");
    }

    // Verify user is authorized (owner or editor)
    const canEdit = await canUserEditList(
      ctx,
      item.listId,
      ctx.actor.did,
      ctx.actor.legacyDid
    );
    if (!canEdit) {
      throw resourceUnavailable();
    }

    await deleteAssignments(ctx, args.itemId);
    await deleteActionRecords(ctx, { itemId: args.itemId });
    await ctx.db.delete(args.itemId);
  },
});

/**
 * Get all items for a list, ordered by position.
 */
export const { public: getListItems, internal: getListItemsInternal } = actorQuery({
  resources: args => ({ lists: [args.listId] }),
  scope: "items:read",
  args: { listId: v.id("lists") },
  handler: async (ctx, args) => {
    const items = await ctx.db
      .query("items")
      .withIndex("by_list", (q) => q.eq("listId", args.listId))
      .collect();

    // Sort by order (items without order fall back to createdAt)
    return withAssignmentsBatch(ctx, items.sort((a, b) => {
      const orderA = a.order ?? a.createdAt;
      const orderB = b.order ?? b.createdAt;
      return orderA - orderB;
    }));
  },
});

/**
 * Reorder items in a list.
 * Takes the full ordered list of item IDs and updates their order values.
 * Supports legacy DID for migrated users.
 */
export const { public: reorderItems, internal: reorderItemsInternal, replay: reorderItemsReplay } = actorMutation({
  offlineOperation: "reorderItem",
  resources: args => ({ lists: [args.listId], items: args.itemIds }),
  scope: "items:write",
  args: {
    listId: v.id("lists"),
    itemIds: v.array(v.id("items")),
  },
  handler: async (ctx, args) => {
    for (const id of args.itemIds) {
      if ((await ctx.db.get(id))?.listId !== args.listId) throw resourceUnavailable();
    }
    // Update order for each item
    for (let i = 0; i < args.itemIds.length; i++) {
      const itemId = args.itemIds[i];
      const item = await ctx.db.get(itemId);

      // Verify item belongs to this list
      if (item && item.listId === args.listId) {
        await ctx.db.patch(itemId, { ...preserveColumnTime(item), order: i, updatedAt: Date.now() });
      }
    }
  },
});

/**
 * Set the grocery aisle override for an item.
 * Allows users to manually classify items into a different aisle.
 * Pass null/undefined aisleId to clear the override.
 */
export const { public: setAisleOverride, internal: setAisleOverrideInternal } = actorMutation({
  resources: args => ({ items: [args.itemId] }),
  scope: "items:write",
  args: {
    itemId: v.id("items"),
    aisleId: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const item = await ctx.db.get(args.itemId);
    if (!item) throw new Error("Item not found");

    const canEdit = await canUserEditList(
      ctx,
      item.listId,
      ctx.actor.did,
      ctx.actor.legacyDid
    );
    if (!canEdit) throw resourceUnavailable();

    await ctx.db.patch(args.itemId, {
      ...await aisleUpdate(ctx, item, args.aisleId, Date.now()),
      updatedAt: Date.now(),
    });
  },
});

/**
 * Get an item by ID for sync conflict checking.
 * Missing and inaccessible items have the same response.
 */
export const { public: getItemForSync, internal: getItemForSyncInternal } = actorQuery({
  resources: () => ({}),
  scope: "items:read",
  args: { itemId: v.id("items") },
  handler: async (ctx, args) => {
    const item = await ctx.db.get(args.itemId);
    if (!item || !await canUserViewList(ctx, item.listId, ctx.actor.did, ctx.actor.legacyDid)) throw resourceUnavailable();
    return withAssignments(ctx, item);
  },
});

/**
 * Load a single item for the full-page note editor.
 * Returns null for missing or unreadable items; readable items include canEdit.
 */
export const { public: getItemForEditor, internal: getItemForEditorInternal } = actorQuery({
  resources: () => ({}),
  scope: "items:read",
  args: {
    itemId: v.id("items"),
  },
  handler: async (ctx, args) => {
    const item = await ctx.db.get(args.itemId);
    if (!item) return null;

    const canEdit = hasScope(ctx.actor.scopes, "items:write") && await canUserEditList(ctx, item.listId, ctx.actor.did, ctx.actor.legacyDid);
    if (!await canUserViewList(ctx, item.listId, ctx.actor.did, ctx.actor.legacyDid)) return null;

    return {
      itemId: item._id,
      accessCheckedAt: Date.now(),
      name: item.name,
      description: item.description ?? "",
      canEdit,
    };
  },
});

/**
 * Get sub-items for a parent item.
 */
export const { public: getSubItems, internal: getSubItemsInternal } = actorQuery({
  resources: args => ({ items: [args.parentId] }),
  scope: "items:read",
  args: { parentId: v.id("items") },
  handler: async (ctx, args) => {
    const items = await ctx.db.query("items").withIndex("by_parent", q => q.eq("parentId", args.parentId)).collect();
    return withAssignmentsBatch(ctx, items);
  },
});

/**
 * Batch check multiple items at once.
 * Handles recurring items by creating new copies with next due dates.
 */
export const { public: batchCheckItems, internal: batchCheckItemsInternal, replay: batchCheckItemsReplay } = actorMutation({
  offlineOperation: "batchCheckItems",
  resources: args => ({ items: [...args.itemIds] }),
  scope: "items:write",
  args: {
    itemIds: v.array(v.id("items")),
    signed: v.optional(actionSignatureEnvelope),
  },
  handler: async (ctx, args) => {
    const checkedAt = Date.now();
    const recurrenceLists = new Map<Id<"lists">, {
      assignments: Map<Id<"items">, string[]>;
      minOrders: Map<Id<"items"> | undefined, number>;
    }>();
    let listId: Id<"lists"> | null = null;
    const lists = new Map<Id<"lists">, ListRef>();
    const actions = [];

    for (const itemId of args.itemIds) {
      const item = await ctx.db.get(itemId);
      if (!item) continue;

      // Verify authorization once per list
      if (listId !== item.listId) {
        listId = item.listId;
        const canEdit = await canUserEditList(ctx, item.listId, ctx.actor.did, ctx.actor.legacyDid);
        if (!canEdit) {
          throw resourceUnavailable();
        }
      }
      const listRef = lists.get(item.listId) ?? await ctx.db.get(item.listId) ?? { _id: item.listId };
      lists.set(item.listId, listRef);

      await ctx.db.patch(itemId, {
        checked: true,
        ...(item.checked ? preserveColumnTime(item) : { ...clearProgress, needsBrianTo: undefined }),
        checkedByDid: ctx.actor.did,
        checkedAt,
        updatedAt: checkedAt,
      });
      actions.push(itemCompleted(listRef, item, checkedAt));

      // If item has recurrence, create a new unchecked copy with next due date
      if (item.recurrence) {
        const nextDueDate = calculateNextDueDate(
          item.dueDate,
          item.recurrence.frequency,
          item.recurrence.interval ?? 1
        );

        // Check if end date has passed
        const endDate = item.recurrence.endDate;
        if (!endDate || nextDueDate <= endDate) {
          let cached = recurrenceLists.get(item.listId);
          if (!cached) {
            const existingItems = await ctx.db.query("items").withIndex("by_list", q => q.eq("listId", item.listId)).collect();
            const hydrated = await withAssignmentsBatch(ctx, existingItems);
            const minOrders = new Map<Id<"items"> | undefined, number>();
            for (const existing of existingItems) {
              minOrders.set(existing.parentId, Math.min(minOrders.get(existing.parentId) ?? 0, existing.order ?? 0));
            }
            cached = { assignments: new Map(hydrated.map(i => [i._id, i.assigneeDids])), minOrders };
            recurrenceLists.set(item.listId, cached);
          }
          const minOrder = cached.minOrders.get(item.parentId) ?? 0;
          const assigneeDids = cached.assignments.get(item._id) ?? [];
          cached.minOrders.set(item.parentId, minOrder - 1);

          // Create the new recurring item
          const nextId = await ctx.db.insert("items", {
            listId: item.listId,
            name: item.name,
            checked: false,
            createdByDid: ctx.actor.did,
            createdAt: checkedAt,
            columnEnteredAt: item.parentId ? undefined : checkedAt,
            order: minOrder - 1,
            updatedAt: checkedAt,
            description: item.description,
            dueDate: nextDueDate,
            url: item.url,
            recurrence: item.recurrence,
            priority: item.priority,
            ...inheritedAssignmentFields(assigneeDids, checkedAt),
            tags: item.tags,
            parentId: item.parentId,
          });
          await insertInheritedAssignments(ctx, { sourceId: item._id, targetId: nextId, listId: item.listId,
            assigneeDids, actorDid: ctx.actor.did, assignedAt: checkedAt, reason: "recurrence" });
          actions.push(itemCreated(listRef, nextId, item.name, { kind: "recurrence", sourceItemId: item._id }));
        }
      }
    }
    await recordActions(ctx, actions, args.signed);
  },
});

/**
 * Batch uncheck multiple items at once.
 */
export const { public: batchUncheckItems, internal: batchUncheckItemsInternal, replay: batchUncheckItemsReplay } = actorMutation({
  offlineOperation: "batchUncheckItems",
  resources: args => ({ items: [...args.itemIds] }),
  scope: "items:write",
  args: {
    itemIds: v.array(v.id("items")),
    signed: v.optional(actionSignatureEnvelope),
  },
  handler: async (ctx, args) => {
    const now = Date.now();
    let listId: Id<"lists"> | null = null;
    const lists = new Map<Id<"lists">, ListRef>();
    const actions = [];

    for (const itemId of args.itemIds) {
      const item = await ctx.db.get(itemId);
      if (!item) continue;

      if (listId !== item.listId) {
        listId = item.listId;
        const canEdit = await canUserEditList(ctx, item.listId, ctx.actor.did, ctx.actor.legacyDid);
        if (!canEdit) {
          throw resourceUnavailable();
        }
      }
      const listRef = lists.get(item.listId) ?? await ctx.db.get(item.listId) ?? { _id: item.listId };
      lists.set(item.listId, listRef);

      await ctx.db.patch(itemId, {
        checked: false,
        ...(item.checked && !item.parentId ? enterColumn(Date.now()) : preserveColumnTime(item)),
        checkedByDid: undefined,
        checkedAt: undefined,
        updatedAt: now,
      });
      actions.push(itemReopened(listRef, item));
    }
    await recordActions(ctx, actions, args.signed);
  },
});

/**
 * Batch delete multiple items at once.
 */
export const { public: batchDeleteItems, internal: batchDeleteItemsInternal, replay: batchDeleteItemsReplay } = actorMutation({
  offlineOperation: "batchDeleteItems",
  resources: args => ({ items: [...args.itemIds] }),
  scope: "items:write",
  args: {
    itemIds: v.array(v.id("items")),
  },
  handler: async (ctx, args) => {
    let listId: Id<"lists"> | null = null;

    for (const itemId of args.itemIds) {
      const item = await ctx.db.get(itemId);
      if (!item) continue;

      if (listId !== item.listId) {
        listId = item.listId;
        const canEdit = await canUserEditList(ctx, item.listId, ctx.actor.did, ctx.actor.legacyDid);
        if (!canEdit) {
          throw resourceUnavailable();
        }
      }

      // Also delete any sub-items
      const subItems = await ctx.db
        .query("items")
        .withIndex("by_parent", (q) => q.eq("parentId", itemId))
        .collect();
      
      for (const subItem of subItems) {
        await deleteAssignments(ctx, subItem._id);
        await deleteActionRecords(ctx, { itemId: subItem._id });
        await ctx.db.delete(subItem._id);
      }

      await deleteAssignments(ctx, itemId);
      await deleteActionRecords(ctx, { itemId });
      await ctx.db.delete(itemId);
    }
  },
});

/**
 * Get items with due dates for calendar view.
 */
export const { public: getItemsWithDueDates, internal: getItemsWithDueDatesInternal } = actorQuery({
  resources: args => ({ lists: [args.listId] }),
  scope: "items:read",
  args: { 
    listId: v.id("lists"),
    startDate: v.optional(v.number()),
    endDate: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const items = await ctx.db
      .query("items")
      .withIndex("by_list", (q) => q.eq("listId", args.listId))
      .collect();

    // Filter items with due dates
    let filtered = items.filter((item) => item.dueDate !== undefined);

    // Apply date range filter if provided
    if (args.startDate !== undefined) {
      filtered = filtered.filter((item) => item.dueDate! >= args.startDate!);
    }
    if (args.endDate !== undefined) {
      filtered = filtered.filter((item) => item.dueDate! <= args.endDate!);
    }

    return withAssignmentsBatch(ctx, filtered.sort((a, b) => (a.dueDate ?? 0) - (b.dueDate ?? 0)));
  },
});

/**
 * Get all high-priority items across all lists the user has access to.
 * Used for Priority Focus mode.
 */
export const { public: getHighPriorityItems, internal: getHighPriorityItemsInternal } = actorQuery({
  resources: () => ({}),
  scope: "items:read",
  args: {},
  handler: async (ctx) => {
    // DIDs to check: current DID and optionally legacy DID
    const didsToCheck = [ctx.actor.did];
    if (ctx.actor.legacyDid) {
      didsToCheck.push(ctx.actor.legacyDid);
    }

    // Get all list IDs the user has access to (owned + bookmarked)
    const listIds = new Set<Id<"lists">>();

    for (const did of didsToCheck) {
      const ownedLists = await ctx.db
        .query("lists")
        .withIndex("by_owner", (q) => q.eq("ownerDid", did))
        .collect();

      for (const list of ownedLists) {
        listIds.add(list._id);
      }

      const bookmarks = await ctx.db
        .query("bookmarks")
        .withIndex("by_user", (q) => q.eq("userDid", did))
        .collect();

      for (const bm of bookmarks) {
        listIds.add(bm.listId);
      }
    }

    const grants = await ctx.db.query("listGrants")
      .withIndex("by_recipient", q => q.eq("recipientId", ctx.actor.userId)).collect();
    for (const grant of grants) listIds.add(grant.listId);

    // Now fetch high-priority items from all accessible lists
    const highPriorityItems: Array<{
      item: Awaited<ReturnType<typeof withAssignments>>;
      listName: string;
      listId: Id<"lists">;
    }> = [];

    for (const listId of listIds) {
      const list = await ctx.db.get(listId);
      if (!list || !(await canUserViewList(ctx, listId, ctx.actor.did, ctx.actor.legacyDid))) continue;

      const items = await ctx.db
        .query("items")
        .withIndex("by_list", (q) => q.eq("listId", listId))
        .collect();

      // Filter for high priority, unchecked items without a parent (top-level only)
      const highPriority = items.filter(
        (item) => item.priority === "high" && !item.checked && !item.parentId
      );

      for (const item of await withAssignmentsBatch(ctx, highPriority)) {
        highPriorityItems.push({
          item,
          listName: list.name,
          listId: list._id,
        });
      }
    }

    // Sort by due date (soonest first), then by creation date
    return highPriorityItems.sort((a, b) => {
      // Items with due dates come first
      if (a.item?.dueDate && !b.item?.dueDate) return -1;
      if (!a.item?.dueDate && b.item?.dueDate) return 1;
      if (a.item?.dueDate && b.item?.dueDate) {
        return a.item.dueDate - b.item.dueDate;
      }
      // Then by creation date (oldest first for backlog items)
      return (a.item?.createdAt ?? 0) - (b.item?.createdAt ?? 0);
    });
  },
});

/**
 * Promote an item to a top-level item (remove parent).
 */
export const { public: promoteItem, internal: promoteItemInternal } = actorMutation({
  resources: args => ({ items: [args.itemId] }),
  scope: "items:write",
  args: {
    itemId: v.id("items"),
  },
  handler: async (ctx, args) => {
    const item = await ctx.db.get(args.itemId);
    if (!item) {
      throw new Error("Item not found");
    }

    const canEdit = await canUserEditList(ctx, item.listId, ctx.actor.did, ctx.actor.legacyDid);
    if (!canEdit) {
      throw resourceUnavailable();
    }

    // Remove parent to make it top-level
    await ctx.db.patch(args.itemId, {
      parentId: undefined,
      ...(item.parentId ? enterColumn(Date.now()) : preserveColumnTime(item)),
      updatedAt: Date.now(),
    });
  },
});

/**
 * Demote an item to become a subtask of another item.
 * Ensures we don't exceed max nesting depth (2 levels).
 */
export const { public: demoteItem, internal: demoteItemInternal } = actorMutation({
  resources: args => ({ items: [args.itemId, args.newParentId] }),
  scope: "items:write",
  args: {
    itemId: v.id("items"),
    newParentId: v.id("items"),
  },
  handler: async (ctx, args) => {
    const item = await ctx.db.get(args.itemId);
    if (!item) {
      throw new Error("Item not found");
    }

    const newParent = await ctx.db.get(args.newParentId);
    if (!newParent) {
      throw new Error("Parent item not found");
    }

    // Verify both items are in the same list
    if (item.listId !== newParent.listId) {
      throw resourceUnavailable();
    }

    const canEdit = await canUserEditList(ctx, item.listId, ctx.actor.did, ctx.actor.legacyDid);
    if (!canEdit) {
      throw resourceUnavailable();
    }

    // Check nesting depth: new parent can't already have a parent (max 2 levels)
    if (newParent.parentId) {
      throw new Error("Cannot nest more than 2 levels deep");
    }

    // Prevent circular nesting: can't make an item a child of its own child
    const childItems = await ctx.db
      .query("items")
      .withIndex("by_parent", (q) => q.eq("parentId", args.itemId))
      .collect();
    
    if (childItems.some(child => child._id === args.newParentId)) {
      throw new Error("Cannot create circular dependency");
    }

    // Set the new parent
    await ctx.db.patch(args.itemId, {
      parentId: args.newParentId,
      ...clearProgress, columnEnteredAt: undefined, columnEnteredAtEstimated: undefined, needsBrianTo: undefined,
      updatedAt: Date.now(),
    });
  },
});

/** Items and receipts share one reactive snapshot. Seeing a receipt here proves
 * the snapshot includes its write (or a later collaborator edit), so the client
 * can retire exactly that overlay without comparing values or timestamps. */
export const { public: getListItemsForReplay } = actorQuery({
  resources: args => ({ lists: [args.listId] }), scope: "items:read",
  args: { listId: v.id("lists"), operationIds: v.array(v.string()) },
  handler: async (ctx, args) => {
    const items = await ctx.db.query("items").withIndex("by_list", q => q.eq("listId", args.listId)).collect();
    const acknowledgments = [];
    if (args.operationIds.length > 128) throw new Error("Too many replay receipts requested");
    for (const operationId of args.operationIds) {
      const receipt = await ctx.db.query("offlineReceipts").withIndex("by_account_operation", q => q.eq("accountId", ctx.actor.userId).eq("operationId", operationId)).unique();
      if (receipt) acknowledgments.push({ operationId, result: receipt.result, revisions: receipt.revisions, ...(receipt.sequence !== undefined ? { sequence: receipt.sequence } : {}) });
    }
    return { items: await withAssignmentsBatch(ctx, items.sort((a, b) => (a.order ?? a.createdAt) - (b.order ?? b.createdAt))), acknowledgments, sequence: (await getReplaySequence(ctx, ctx.actor.userId)).sequence };
  },
});

/** Verified identity for a deliberate export of identifiable legacy local work. */
export const { public: getOfflineAccount } = actorQuery({
  resources: () => ({}), scope: "items:read", args: {},
  handler: async ctx => ({ accountId: ctx.actor.turnkeySubOrgId, did: ctx.actor.did, legacyDid: ctx.actor.legacyDid }),
});

/** Reactive access manifest contains no resource content, including for missing IDs.
 * It stays subscribed when a content query is denied and its view unmounts. */
export const { public: getOfflineAccess } = actorQuery({
  resources: () => ({}), scope: "items:read",
  args: { listIds: v.array(v.id("lists")), items: v.optional(v.array(v.object({ itemId: v.id("items"), listId: v.id("lists") }))) },
  handler: async (ctx, args) => {
    if (args.listIds.length > 128 || (args.items?.length ?? 0) > 128) throw new Error("Too many resources");
    return Promise.all([...new Set([...args.listIds, ...(args.items ?? []).map(i => i.listId)])].map(async listId => {
      const canRead = await canUserViewList(ctx, listId, ctx.actor.did, ctx.actor.legacyDid);
      const canEdit = hasScope(ctx.actor.scopes, "items:write") && await canUserEditList(ctx, listId, ctx.actor.did, ctx.actor.legacyDid);
      const missingItemIds: Id<"items">[] = [];
      const presentItemIds: Id<"items">[] = [];
      for (const entry of (args.items ?? []).filter(item => item.listId === listId)) {
        // Never inspect membership of inaccessible items: all caller-supplied
        // locators receive the same unavailable answer, existing or otherwise.
        if (!canRead) { missingItemIds.push(entry.itemId); continue; }
        const item = await ctx.db.get(entry.itemId);
        if (!item || item.listId !== listId) missingItemIds.push(entry.itemId);
        else presentItemIds.push(entry.itemId);
      }
      return { listId, checkedAt: Date.now(), canRead, canEdit, missingItemIds, presentItemIds };
    }));
  },
});

/** Draft locators reveal no resource content and survive content-query denial. */
export const { public: getOfflineDraftAccess } = actorQuery({
  resources: () => ({}), scope: "items:read",
  args: { resources: v.array(v.object({ kind: v.union(v.literal("note"), v.literal("item")), id: v.string() })) },
  handler: async (ctx, args) => {
    if (args.resources.length > 128) throw new Error("Too many drafts");
    return Promise.all(args.resources.map(async resource => {
      const itemId = resource.kind === "item" ? ctx.db.normalizeId("items", resource.id) : null;
      const listId = resource.kind === "note" ? ctx.db.normalizeId("lists", resource.id) : itemId ? (await ctx.db.get(itemId))?.listId : null;
      return { ...resource, checkedAt: Date.now(), canEdit: hasScope(ctx.actor.scopes, "items:write") && !!listId && await canUserEditList(ctx, listId, ctx.actor.did, ctx.actor.legacyDid) };
    }));
  },
});
