import { httpAction } from "./_generated/server";
import type { ActionCtx } from "./_generated/server";
import type { Id } from "./_generated/dataModel";
import { internal } from "./_generated/api";
import { authenticatedRequest, requireScope } from "./lib/actor";
import { resourceUnavailable } from "./lib/authError";
import { validAgentName, validWebhookUrl } from "./lib/commentFields";
import { errorResponse, handlerErrorResponse, jsonResponse } from "./lib/httpResponses";

async function parse(ctx: ActionCtx, request: Request, scope: "items:read" | "items:write" | "*") {
  const credentials = await authenticatedRequest(ctx, request);
  const actor = await ctx.runQuery(internal.actorSession.resolve, credentials);
  requireScope(actor, scope);
  if (scope === "*" && actor.viaApiKey) throw resourceUnavailable();
  const value = await request.json().catch(() => null);
  const body: Record<string, unknown> = value && typeof value === "object" && !Array.isArray(value) ? value : {};
  return { credentials, body, agent: actor.viaApiKey };
}

export const listCommentsHttp = httpAction(async (ctx, request) => {
  try {
    const { credentials, body } = await parse(ctx, request, "items:read");
    if (typeof body.itemId !== "string" || !body.itemId) return errorResponse(request, "itemId required");
    const comments = await ctx.runQuery(internal.comments.getItemCommentsInternal, {
      ...credentials, itemId: body.itemId as Id<"items">,
    });
    return jsonResponse(request, { comments });
  } catch (error) {
    return handlerErrorResponse(request, error, "Failed to read comments");
  }
});

export const addCommentHttp = httpAction(async (ctx, request) => {
  try {
    const { credentials, body, agent } = await parse(ctx, request, "items:write");
    const { itemId, text, agentName, needsBrian, needsBrianTo } = body;
    if (typeof itemId !== "string" || !itemId || typeof text !== "string" || !text.trim() || text.length > 8000) {
      return errorResponse(request, "Provide itemId and a comment of 1–8000 characters");
    }
    if (!agent && (agentName !== undefined || needsBrian !== undefined || needsBrianTo !== undefined)) throw resourceUnavailable();
    if (agent && !validAgentName(agentName)) return errorResponse(request, "Provide a bot name of 1–64 characters");
    if (needsBrian !== undefined && typeof needsBrian !== "boolean") return errorResponse(request, "needsBrian must be boolean");
    if (needsBrianTo !== undefined && (needsBrian !== true || typeof needsBrianTo !== "string")) {
      return errorResponse(request, "needsBrianTo requires needsBrian true and a one-line request");
    }
    const commentId = await ctx.runMutation(internal.comments.addCommentInternal, {
      ...credentials, itemId: itemId as Id<"items">, text,
      ...(typeof agentName === "string" ? { agentName } : {}),
      ...(needsBrian === true ? { needsBrian } : {}),
      ...(typeof needsBrianTo === "string" ? { needsBrianTo } : {}),
    });
    return jsonResponse(request, { commentId });
  } catch (error) {
    return handlerErrorResponse(request, error, "Failed to add comment");
  }
});

export const setCommentWebhookHttp = httpAction(async (ctx, request) => {
  try {
    // Reject mixed credentials as well as key-only calls, including wildcard keys.
    if (request.headers.has("X-API-Key")) throw resourceUnavailable();
    const { credentials, body } = await parse(ctx, request, "*");
    const { listId, url, secret } = body;
    if (typeof listId !== "string" || !listId) return errorResponse(request, "listId required");
    if (url !== null && (!validWebhookUrl(url) || typeof secret !== "string" || secret.length < 32 || secret.length > 512)) {
      return errorResponse(request, "Provide an HTTPS URL and a 32–512 character secret, or url null to disable");
    }
    if (url !== null) {
      // Authorize before DNS, then recheck ownership inside the write transaction.
      await ctx.runQuery(internal.actorSession.authorize, {
        ...credentials, scope: "*", authority: "owner", resources: { lists: [listId as Id<"lists">] },
      });
      const hostname = new URL(url).hostname;
      if (!await ctx.runAction(internal.commentDelivery.isPublicHost, { hostname })) {
        return errorResponse(request, "Webhook must resolve to public IPv4 addresses");
      }
    }
    const result = await ctx.runMutation(internal.comments.setWebhookInternal, {
      ...credentials, listId: listId as Id<"lists">, url,
      ...(url && typeof secret === "string" ? { secret } : {}),
    });
    return jsonResponse(request, result);
  } catch (error) {
    return handlerErrorResponse(request, error, "Could not update webhook");
  }
});

export const progressHttp = httpAction(async (ctx, request) => {
  try {
    const { credentials, body, agent } = await parse(ctx, request, "items:write");
    if (!agent) throw resourceUnavailable();
    const { itemId, agentName = "Agent", start, clear, step, totalSteps, minutesLeft, note } = body;
    if (typeof itemId !== "string" || !itemId.trim()) return errorResponse(request, "itemId required");
    if (!validAgentName(agentName)) return errorResponse(request, "Provide a bot name of 1–64 characters");
    if ((start !== undefined && start !== true) || (clear !== undefined && clear !== true)) {
      return errorResponse(request, "Use true or omit start and clear");
    }
    const hasUpdate = [start, step, totalSteps, minutesLeft, note].some(value => value !== undefined);
    if (!!clear === hasUpdate) return errorResponse(request, "Supply a progress update or clear alone");
    if (step !== undefined && (typeof step !== "number" || !Number.isSafeInteger(step) || step < 0)) {
      return errorResponse(request, "step must be a non-negative integer");
    }
    if (totalSteps !== undefined && (typeof totalSteps !== "number" || !Number.isSafeInteger(totalSteps) || totalSteps < 1)) {
      return errorResponse(request, "totalSteps must be a positive integer");
    }
    if (minutesLeft !== undefined && (typeof minutesLeft !== "number" || !Number.isSafeInteger(minutesLeft)
        || minutesLeft < 0 || minutesLeft > 525600)) {
      return errorResponse(request, "minutesLeft must be a whole number from 0 to 525600");
    }
    if (note !== undefined && (typeof note !== "string" || !note.trim() || note.length > 240 || /[\r\n\u2028\u2029]/.test(note))) {
      return errorResponse(request, "Provide a one-line note of 1–240 characters");
    }
    const result = await ctx.runMutation(internal.comments.progressInternal, {
      ...credentials, itemId: itemId as Id<"items">, agentName: agentName.trim(),
      start, clear, step, totalSteps, minutesLeft, note: note?.trim(),
    });
    if (result.error) return errorResponse(request, result.error);
    return jsonResponse(request, result);
  } catch (error) {
    return handlerErrorResponse(request, error, "Failed to update progress");
  }
});
