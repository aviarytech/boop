/** HTTP adapter; authentication and authorization run in the shared operation. */

import { httpAction } from "./_generated/server";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { authenticatedRequest, requireScope } from "./lib/actor";
import { jsonResponse, errorResponse, handlerErrorResponse } from "./lib/httpResponses";
import { MAX_BOARD_COLUMNS, MAX_CATEGORY_NAME_LENGTH } from "./lib/itemCategories";

/**
 * POST /api/lists/create
 *
 * Create a new list. Requires authentication.
 *
 * Request: { "name": "...", "categoryId": "..." (optional) }
 * The list's Original is minted by the owner's device, not by this endpoint.
 * Response: { "listId": "..." }
 */
export const createList = httpAction(async (ctx, request) => {
  try {
    // Accept a JWT session or an agent API key with lists:write scope.

    // Parse request body
    const body = await request.json();
    const { name, categoryId } = body as {
      name: string;
      categoryId?: string;
    };

    if (!name) {
      return errorResponse(request, "name is required");
    }

    // Call the mutation with server-verified DID
    const listId = await ctx.runMutation(internal.lists.createListInternal, {
      ...await authenticatedRequest(ctx, request),
      name,
      categoryId: categoryId as unknown as undefined, // Optional category ID
      createdAt: Date.now(),
    });

    return jsonResponse(request, { listId });
  } catch (error) {
    console.error("[listsHttp] createList error:", error);
    return handlerErrorResponse(
      request,
      error,
      "Failed to create list"
    );
  }
});

/**
 * POST /api/lists/delete
 *
 * Delete a list. Requires authentication and ownership.
 *
 * Request: { "listId": "..." }
 * Response: { "success": true }
 */
export const deleteList = httpAction(async (ctx, request) => {
  try {
    // Accept a JWT session or an agent API key with lists:write scope.

    // Parse request body
    const body = await request.json();
    const { listId } = body as { listId: string };

    if (!listId) {
      return errorResponse(request, "listId is required");
    }

    // Call the mutation with server-verified DID
    await ctx.runMutation(internal.lists.deleteListInternal, {
      ...await authenticatedRequest(ctx, request),
      listId: listId as Id<"lists">,
    });

    return jsonResponse(request, { success: true });
  } catch (error) {
    console.error("[listsHttp] deleteList error:", error);
    return handlerErrorResponse(
      request,
      error,
      "Failed to delete list"
    );
  }
});

/** Longest column emoji the request may carry; the mutation keeps the first 8 characters. */
const COLUMN_EMOJI_MAX = 32;

/**
 * POST /api/lists/board/setup
 *
 * Turn a list into a Board with these columns, in this order (the app's
 * "Set up board" card). Requires lists:write and edit access; the list's view
 * becomes Board only when the caller owns the list.
 *
 * The same rules as the app (convex/itemCategories.ts setUpBoard): refused with
 * 400 on a list that already has its own columns, so a retry or a second agent
 * can never overwrite columns someone has since edited. Open top-level items
 * with no category are filed into the first column; an item already in an
 * aisle keeps it, and that aisle stays as a column after the new ones.
 *
 * Request: { "listId": "...", "columns": [{ "name": "Planned", "emoji"?: "🗓️" }, ...] }
 * Response: { "columns": [{ "id", "name", "emoji", "order" }, ...], "filed": n, "kept": n }
 * `columns` is the list's whole set after setup, "other" ("No column") last.
 * Without items:read the response is only { "isBoard": true }.
 */
export const setUpBoard = httpAction(async (ctx, request) => {
  try {
    // Credentials and scope first, so an anonymous or under-scoped caller gets
    // 401/403 rather than a 400 that describes the body this route expects.
    const credentials = await authenticatedRequest(ctx, request);
    requireScope(await ctx.runQuery(internal.actorSession.resolve, credentials), "lists:write");

    let body: unknown;
    try { body = await request.json(); } catch { body = null; }
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return errorResponse(request, "Request body must be a JSON object");
    }
    const { listId, columns } = body as { listId?: unknown; columns?: unknown };
    if (typeof listId !== "string" || !listId) return errorResponse(request, "listId is required");
    if (!Array.isArray(columns) || columns.length === 0 || columns.length > MAX_BOARD_COLUMNS) {
      return errorResponse(request, `columns must be an array of 1 to ${MAX_BOARD_COLUMNS} { name, emoji? } objects`);
    }
    const parsed: { name: string; emoji: string }[] = [];
    for (const column of columns) {
      if (!column || typeof column !== "object" || Array.isArray(column)) {
        return errorResponse(request, "each column must be an object { name, emoji? }");
      }
      const { name, emoji } = column as { name?: unknown; emoji?: unknown };
      if (typeof name !== "string" || name.trim() === "" || name.trim().length > MAX_CATEGORY_NAME_LENGTH) {
        return errorResponse(request, `each column name must be a non-empty string of at most ${MAX_CATEGORY_NAME_LENGTH} characters`);
      }
      if (emoji !== undefined && (typeof emoji !== "string" || emoji.length > COLUMN_EMOJI_MAX)) {
        return errorResponse(request, `column emoji must be a string of at most ${COLUMN_EMOJI_MAX} characters`);
      }
      parsed.push({ name, emoji: emoji ?? "" });
    }

    const result = await ctx.runMutation(internal.itemCategories.setUpBoardInternal, {
      ...credentials,
      listId: listId as Id<"lists">,
      columns: parsed,
    });
    return jsonResponse(request, result);
  } catch (error) {
    console.error("[listsHttp] setUpBoard error:", error);
    return handlerErrorResponse(request, error, "Failed to set up board");
  }
});
