import { authErrorData } from "./authError";
import { isConflictError } from "./itemFields";
import { categoryErrorMessage } from "./itemCategories";
import { tagErrorMessage } from "./itemTags";
/**
 * Shared HTTP response helpers for Convex HTTP actions.
 *
 * IMPORTANT: Browsers require CORS headers on the *actual* response, not just
 * the OPTIONS preflight. These helpers ensure all JSON/error responses include
 * the correct CORS headers for the requesting Origin.
 */
type HeaderMap = Record<string, string>;

/**
 * Compute CORS headers for a request.
 *
 * - If an Origin is present (browser requests), echo it back and allow credentials.
 * - If no Origin is present (non-browser), omit credential headers.
 * - For preflight, echo requested headers when provided.
 */
export function getCorsHeaders(request: Request): HeaderMap {
  const origin = request.headers.get("Origin");
  const requestedHeaders = request.headers.get("Access-Control-Request-Headers");

  const headers: HeaderMap = {
    "Access-Control-Allow-Origin": origin ?? "*",
    "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
    "Access-Control-Allow-Headers":
      requestedHeaders ?? "Content-Type, Authorization, X-API-Key",
  };

  // Only allow credentials when we can echo a concrete Origin.
  if (origin) {
    headers["Access-Control-Allow-Credentials"] = "true";
    // Prevent caches from reusing a response across different origins.
    headers["Vary"] = "Origin";
  }

  return headers;
}

export function jsonResponse(
  request: Request,
  data: unknown,
  status = 200,
  extraHeaders: HeaderMap = {}
): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json",
      ...getCorsHeaders(request),
      ...extraHeaders,
    },
  });
}

/** A 400 for a broken tag rule, with code "tag" like the ones thrown from mutations. */
export function tagErrorResponse(request: Request, message: string): Response {
  return jsonResponse(request, { error: message, code: "tag" }, 400);
}

export function errorResponse(
  request: Request,
  message: string,
  status = 400,
  extraHeaders: HeaderMap = {}
): Response {
  return jsonResponse(request, { error: message }, status, extraHeaders);
}

/**
 * Turn a thrown mutation/query error into a client response.
 *
 * Convex wraps handler throws with a stack trace naming internal source files,
 * so never echo the raw message to an API client: authorization failures become
 * a clean 401 or 403, everything else a generic 500 (details go to the server log).
 */
export function handlerErrorResponse(
  request: Request,
  error: unknown,
  fallbackMessage: string
): Response {
  const auth = authErrorData(error);
  if (auth?.code === "FORBIDDEN") {
    // Scopes are checked before any resource is read (lib/authenticated.ts), so
    // naming the missing scope discloses nothing about whether a resource exists.
    const scope = /^Missing scope: ([a-z]+:[a-z]+)$/.exec(auth.message)?.[1];
    return scope
      ? jsonResponse(request, { error: "Not authorized", code: "missing_scope", requiredScope: scope }, 403)
      : errorResponse(request, "Not authorized", 403);
  }
  if (auth) return errorResponse(request, "Authentication required", 401);
  if (isConflictError(error)) return jsonResponse(request, { error: "Item has changed", code: "conflict" }, 409);
  // A broken column rule (lib/itemCategories CategoryError): its message is written for the caller.
  const category = categoryErrorMessage(error);
  if (category) return jsonResponse(request, { error: category, code: "column" }, 400);
  // A broken tag rule (lib/itemTags TagError), e.g. the list's tag cap.
  const tag = tagErrorMessage(error);
  if (tag) return jsonResponse(request, { error: tag, code: "tag" }, 400);
  const message = error instanceof Error ? error.message : "";
  if (/Authentication required|Invalid or expired token|Invalid API key|User not found/i.test(message)) return errorResponse(request, "Authentication required", 401);
  if (/not authorized|Only the list|Missing scope|Identity assertion/i.test(message)) {
    return errorResponse(request, "Not authorized", 403);
  }
  return errorResponse(request, fallbackMessage, 500);
}

export function emptyResponse(
  request: Request,
  status = 204,
  extraHeaders: HeaderMap = {}
): Response {
  return new Response(null, {
    status,
    headers: {
      ...getCorsHeaders(request),
      ...extraHeaders,
    },
  });
}
