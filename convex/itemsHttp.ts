/** HTTP adapter; authentication and authorization run in the shared operation. */

import { httpAction } from "./_generated/server";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { authenticatedRequest } from "./lib/actor";
import { jsonResponse, errorResponse, handlerErrorResponse, tagErrorResponse } from "./lib/httpResponses";
import { ADD_DESCRIPTION_MAX, EDIT_DESCRIPTION_MAX, NAME_MAX, URL_MAX, isValidDueDate, isWebUrl } from "./lib/itemFields";
import { MAX_CATEGORY_ID_LENGTH } from "./lib/itemCategories";
import { parseTagNames } from "./lib/itemTags";

const PRIORITIES = ["high", "medium", "low"] as const;
type Priority = (typeof PRIORITIES)[number];

/** Parsed optional detail fields, or the reason the request is malformed. */
type Details = { needsBrianTo?: string | null; description?: string | null; priority?: Priority | null; url?: string | null; dueDate?: number | null };

/**
 * Validate the optional detail fields shared by add and update. On update
 * (`editing`), `null` or an empty string clears a field; on add an empty
 * string is the same as leaving the field out.
 */
function parseDetails(body: Record<string, unknown>, editing: boolean): Details | string {
  const details: Details = {};
  const orNull = editing ? " or null" : "";
  const nullable = (field: string) => editing && body[field] === null;
  for (const field of ["description", "url"] as const) {
    const value = body[field];
    if (value === undefined) continue;
    if (nullable(field)) { details[field] = null; continue; }
    if (typeof value !== "string") return `${field} must be a string${orNull}`;
    if (value === "") { if (editing) details[field] = null; continue; }
    const max = field === "url" ? URL_MAX : editing ? EDIT_DESCRIPTION_MAX : ADD_DESCRIPTION_MAX;
    if (value.length > max) return `${field} cannot exceed ${max} characters`;
    if (field === "url" && !isWebUrl(value)) return "url must be an http or https link";
    details[field] = value;
  }
  if (body.needsBrianTo !== undefined) {
    if (nullable("needsBrianTo")) details.needsBrianTo = null;
    else if (typeof body.needsBrianTo !== "string") return `needsBrianTo must be a string${orNull}`;
    else details.needsBrianTo = body.needsBrianTo;
  }
  if (body.priority !== undefined) {
    if (nullable("priority")) details.priority = null;
    else if (!PRIORITIES.includes(body.priority as Priority)) return `priority must be one of ${PRIORITIES.join(", ")}${orNull}`;
    else details.priority = body.priority as Priority;
  }
  if (body.dueDate !== undefined) {
    if (nullable("dueDate")) details.dueDate = null;
    else if (!isValidDueDate(body.dueDate)) return `dueDate must be a whole Unix time in milliseconds between 2000 and 9999${orNull}`;
    else details.dueDate = body.dueDate;
  }
  return details;
}

/**
 * A Board column id, as GET /api/v1/lists/items returns it in `columns[].id`.
 * Ids, not names: they survive a column being renamed, and never collide.
 * `null` (update only) moves the card to "No column". Whether the list has the
 * column is checked in the mutation, which answers 400 when it does not.
 */
function parseColumn(value: unknown, editing: boolean): string | null | undefined | { error: string } {
  if (value === undefined) return undefined;
  if (value === null && editing) return null;
  if (typeof value !== "string" || value.trim() === "" || value.length > MAX_CATEGORY_ID_LENGTH) {
    return { error: `column must be a column id (a non-empty string of at most ${MAX_CATEGORY_ID_LENGTH} characters)${editing ? " or null" : ""}` };
  }
  return value;
}

/** A name to store: trimmed, non-empty, at most NAME_MAX characters. */
function parseName(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const name = value.trim();
  return name && name.length <= NAME_MAX ? name : null;
}

async function readJsonObject(request: Request): Promise<Record<string, unknown> | null> {
  try {
    const body: unknown = await request.json();
    return body && typeof body === "object" && !Array.isArray(body) ? body as Record<string, unknown> : null;
  } catch {
    return null;
  }
}

/**
 * POST /api/items/add
 *
 * Add an item to a list. Requires authentication and edit access.
 *
 * Request: { "listId": "...", "name": "...", "description"?: "...",
 *   "priority"?: "high" | "medium" | "low", "url"?: "...", "dueDate"?: <ms>,
 *   "column"?: "<column id>", "tags"?: ["<tag name>", ...] }
 * `column` files the card in that Board column; 400 if the list has no such column.
 * `tags` labels it by name (e.g. its project). Names match the list's tags
 * ignoring case; a name the list lacks becomes a new tag on that list
 * (convex/lib/itemTags.ts has the rule and limits).
 * Response: { "itemId": "..." }
 */
export const addItem = httpAction(async (ctx, request) => {
  try {
    // Accept a JWT session or an agent API key with items:write scope.

    const body = await readJsonObject(request);
    if (!body) return errorResponse(request, "Request body must be a JSON object");
    const { listId } = body as { listId?: unknown };
    if (typeof listId !== "string" || !listId || body.name === undefined) {
      return errorResponse(request, "listId and name are required");
    }
    const name = parseName(body.name);
    if (!name) return errorResponse(request, `name must be a non-empty string of at most ${NAME_MAX} characters`);
    const details = parseDetails(body, false);
    if (typeof details === "string") return errorResponse(request, details);
    const column = parseColumn(body.column, false);
    if (column && typeof column === "object") return errorResponse(request, column.error);
    const tagNames = parseTagNames(body.tags, false);
    if (tagNames && !Array.isArray(tagNames)) return tagErrorResponse(request, tagNames.error);

    // Call the mutation with server-verified acting DID
    const itemId = await ctx.runMutation(internal.items.addItemInternal, {
      ...await authenticatedRequest(ctx, request),
      listId: listId as Id<"lists">,
      name,
      createdAt: Date.now(),
      ...(details as { needsBrianTo?: string; description?: string; priority?: Priority; url?: string; dueDate?: number }),
      ...(typeof column === "string" ? { column } : {}),
      ...(tagNames ? { tagNames } : {}),
    });

    return jsonResponse(request, { itemId });
  } catch (error) {
    console.error("[itemsHttp] addItem error:", error);
    return handlerErrorResponse(
      request,
      error,
      "Failed to add item"
    );
  }
});

/**
 * POST /api/items/update
 *
 * Edit an item's details. Requires authentication and edit access; an API key
 * needs items:write. Writes an `item.updated` action record naming the changed
 * fields (unsigned, like every write made through an API key).
 *
 * Request: { "itemId": "...", "name"?: "...", "description"?: "..." | null,
 *   "priority"?: "high" | "medium" | "low" | null, "url"?: "..." | null,
 *   "dueDate"?: <ms> | null, "column"?: "<column id>" | null,
 *   "tags"?: ["<tag name>", ...] | null,
 *   "expectedName"?: "...", "expectedColumn"?: "<column id>" }
 *   (null clears a field; a null column is "No column")
 * `tags` replaces the item's whole tag set ([] or null clears); send the
 * current tags from the read plus the new one to add a tag. New names become
 * tags on the list, as on add. A tag change is recorded as `tags` (names).
 * An unknown column is 400. A column change is recorded like any other field.
 * `expectedName` / `expectedColumn` apply the edit only if the item's name /
 * Board column is still that, otherwise 409 { code: "conflict" }: how an agent
 * claims an item (e.g. move it to "in-progress" only if it is still "planned").
 * Response: { "success": true, "changed": ["name", ...] }; `changed` only for
 * callers that can read items (a write-only key could otherwise test guesses).
 */
export const updateItem = httpAction(async (ctx, request) => {
  try {
    const body = await readJsonObject(request);
    if (!body) return errorResponse(request, "Request body must be a JSON object");
    const { itemId, expectedName, expectedColumn } = body as { itemId?: unknown; expectedName?: unknown; expectedColumn?: unknown };
    if (typeof itemId !== "string" || !itemId) return errorResponse(request, "itemId is required");
    const name = body.name === undefined ? undefined : parseName(body.name);
    if (name === null) return errorResponse(request, `name must be a non-empty string of at most ${NAME_MAX} characters`);
    if (expectedName !== undefined && typeof expectedName !== "string") return errorResponse(request, "expectedName must be a string");
    if (expectedColumn !== undefined && typeof expectedColumn !== "string") return errorResponse(request, "expectedColumn must be a column id string (sub-items have no column)");
    const details = parseDetails(body, true);
    if (typeof details === "string") return errorResponse(request, details);
    const column = parseColumn(body.column, true);
    if (column && typeof column === "object") return errorResponse(request, column.error);
    const tagNames = parseTagNames(body.tags, true);
    if (tagNames && !Array.isArray(tagNames)) return tagErrorResponse(request, tagNames.error);
    if (name === undefined && column === undefined && tagNames === undefined && Object.keys(details).length === 0) {
      return errorResponse(request, "Provide at least one of name, description, priority, url, dueDate, column, needsBrianTo, tags");
    }

    const result = await ctx.runMutation(internal.items.editItemInternal, {
      ...await authenticatedRequest(ctx, request),
      itemId,
      ...(name !== undefined ? { name } : {}),
      ...(expectedName !== undefined ? { expectedName } : {}),
      ...(expectedColumn !== undefined ? { expectedColumn } : {}),
      ...(column !== undefined ? { column } : {}),
      ...(tagNames !== undefined ? { tagNames } : {}),
      ...details,
    });
    return jsonResponse(request, result.changed ? { success: true, changed: result.changed } : { success: true });
  } catch (error) {
    console.error("[itemsHttp] updateItem error:", error);
    return handlerErrorResponse(request, error, "Failed to update item");
  }
});

/**
 * POST /api/items/check
 *
 * Check (mark as complete) an item. Requires authentication and edit access.
 *
 * Request: { "itemId": "..." }
 * Response: { "success": true }
 */
export const checkItem = httpAction(async (ctx, request) => {
  try {
    // Accept a JWT session or an agent API key with items:write scope.

    // Parse request body
    const body = await request.json();
    const { itemId } = body as { itemId: string };

    if (!itemId) {
      return errorResponse(request, "itemId is required");
    }

    // Call the mutation with server-verified acting DID
    await ctx.runMutation(internal.items.checkItemInternal, {
      ...await authenticatedRequest(ctx, request),
      itemId: itemId as Id<"items">,
      checkedAt: Date.now(),
    });

    return jsonResponse(request, { success: true });
  } catch (error) {
    console.error("[itemsHttp] checkItem error:", error);
    return handlerErrorResponse(
      request,
      error,
      "Failed to check item"
    );
  }
});

/**
 * POST /api/items/uncheck
 *
 * Uncheck an item. Requires authentication and edit access.
 *
 * Request: { "itemId": "..." }
 * Response: { "success": true }
 */
export const uncheckItem = httpAction(async (ctx, request) => {
  try {
    // Accept a JWT session or an agent API key with items:write scope.

    // Parse request body
    const body = await request.json();
    const { itemId } = body as { itemId: string };

    if (!itemId) {
      return errorResponse(request, "itemId is required");
    }

    // Call the mutation with server-verified acting DID
    await ctx.runMutation(internal.items.uncheckItemInternal, {
      ...await authenticatedRequest(ctx, request),
      itemId: itemId as Id<"items">,
    });

    return jsonResponse(request, { success: true });
  } catch (error) {
    console.error("[itemsHttp] uncheckItem error:", error);
    return handlerErrorResponse(
      request,
      error,
      "Failed to uncheck item"
    );
  }
});

/**
 * POST /api/items/remove
 *
 * Remove an item. Requires authentication and edit access.
 *
 * Request: { "itemId": "..." }
 * Response: { "success": true }
 */
export const removeItem = httpAction(async (ctx, request) => {
  try {
    // Accept a JWT session or an agent API key with items:write scope.

    // Parse request body
    const body = await request.json();
    const { itemId } = body as { itemId: string };

    if (!itemId) {
      return errorResponse(request, "itemId is required");
    }

    // Call the mutation with server-verified acting DID
    await ctx.runMutation(internal.items.removeItemInternal, {
      ...await authenticatedRequest(ctx, request),
      itemId: itemId as Id<"items">,
    });

    return jsonResponse(request, { success: true });
  } catch (error) {
    console.error("[itemsHttp] removeItem error:", error);
    return handlerErrorResponse(
      request,
      error,
      "Failed to remove item"
    );
  }
});

/**
 * POST /api/items/reorder
 *
 * Reorder items in a list. Requires authentication and edit access.
 *
 * Request: { "listId": "...", "itemIds": ["...", "..."] }
 * Response: { "success": true }
 */
export const reorderItems = httpAction(async (ctx, request) => {
  try {
    // Accept a JWT session or an agent API key with items:write scope.

    // Parse request body
    const body = await request.json();
    const { listId, itemIds } = body as { listId: string; itemIds: string[] };

    if (!listId || !itemIds || !Array.isArray(itemIds)) {
      return errorResponse(request, "listId and itemIds array are required");
    }

    // Call the mutation with server-verified acting DID
    await ctx.runMutation(internal.items.reorderItemsInternal, {
      ...await authenticatedRequest(ctx, request),
      listId: listId as Id<"lists">,
      itemIds: itemIds as Id<"items">[],
    });

    return jsonResponse(request, { success: true });
  } catch (error) {
    console.error("[itemsHttp] reorderItems error:", error);
    return handlerErrorResponse(
      request,
      error,
      "Failed to reorder items"
    );
  }
});
