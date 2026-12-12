/** HTTP adapter; authentication and authorization run in the shared operation. */

import { httpAction } from "./_generated/server";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { authenticatedRequest } from "./lib/actor";
import { jsonResponse, errorResponse, handlerErrorResponse } from "./lib/httpResponses";

const PRIORITIES = ["high", "medium", "low"] as const;
type Priority = (typeof PRIORITIES)[number];

/** Parsed optional detail fields, or the reason the request is malformed. */
type Details = { description?: string | null; priority?: Priority | null; url?: string | null; dueDate?: number | null };

/**
 * Validate the optional detail fields shared by add and update. `null` clears a
 * field and is accepted only where `allowNull` (update); add just omits it.
 */
function parseDetails(body: Record<string, unknown>, allowNull: boolean): Details | string {
  const details: Details = {};
  const nullable = (field: string) => allowNull && body[field] === null;
  for (const field of ["description", "url"] as const) {
    const value = body[field];
    if (value === undefined) continue;
    if (nullable(field)) { details[field] = null; continue; }
    if (typeof value !== "string") return `${field} must be a string${allowNull ? " or null" : ""}`;
    if (value.length > 2000) return `${field} cannot exceed 2000 characters`;
    details[field] = value;
  }
  if (body.priority !== undefined) {
    if (nullable("priority")) details.priority = null;
    else if (!PRIORITIES.includes(body.priority as Priority)) return `priority must be one of ${PRIORITIES.join(", ")}${allowNull ? " or null" : ""}`;
    else details.priority = body.priority as Priority;
  }
  if (body.dueDate !== undefined) {
    if (nullable("dueDate")) details.dueDate = null;
    else if (typeof body.dueDate !== "number" || !Number.isFinite(body.dueDate)) return `dueDate must be a Unix time in milliseconds${allowNull ? " or null" : ""}`;
    else details.dueDate = body.dueDate;
  }
  return details;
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
 *   "priority"?: "high" | "medium" | "low", "url"?: "...", "dueDate"?: <ms> }
 * Response: { "itemId": "..." }
 */
export const addItem = httpAction(async (ctx, request) => {
  try {
    // Accept a JWT session or an agent API key with items:write scope.

    const body = await readJsonObject(request);
    if (!body) return errorResponse(request, "Request body must be a JSON object");
    const { listId, name } = body as { listId?: unknown; name?: unknown };

    if (typeof listId !== "string" || typeof name !== "string" || !listId || !name.trim()) {
      return errorResponse(request, "listId and name are required");
    }
    if (name.length > 500) return errorResponse(request, "name cannot exceed 500 characters");
    const details = parseDetails(body, false);
    if (typeof details === "string") return errorResponse(request, details);

    // Call the mutation with server-verified acting DID
    const itemId = await ctx.runMutation(internal.items.addItemInternal, {
      ...await authenticatedRequest(ctx, request),
      listId: listId as Id<"lists">,
      name,
      createdAt: Date.now(),
      ...(details as { description?: string; priority?: Priority; url?: string; dueDate?: number }),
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
 *   "dueDate"?: <ms> | null }   (null clears a field)
 * Response: { "success": true, "changed": ["name", ...] }
 */
export const updateItem = httpAction(async (ctx, request) => {
  try {
    const body = await readJsonObject(request);
    if (!body) return errorResponse(request, "Request body must be a JSON object");
    const { itemId, name } = body as { itemId?: unknown; name?: unknown };
    if (typeof itemId !== "string" || !itemId) return errorResponse(request, "itemId is required");
    if (name !== undefined && (typeof name !== "string" || !name.trim())) return errorResponse(request, "name must be a non-empty string");
    if (typeof name === "string" && name.length > 500) return errorResponse(request, "name cannot exceed 500 characters");
    const details = parseDetails(body, true);
    if (typeof details === "string") return errorResponse(request, details);
    if (name === undefined && Object.keys(details).length === 0) {
      return errorResponse(request, "Provide at least one of name, description, priority, url, dueDate");
    }

    const result = await ctx.runMutation(internal.items.editItemInternal, {
      ...await authenticatedRequest(ctx, request),
      itemId: itemId as Id<"items">,
      ...(name !== undefined ? { name: name as string } : {}),
      ...details,
    });
    return jsonResponse(request, { success: true, changed: result.changed });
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
