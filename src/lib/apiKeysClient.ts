/**
 * Browser client for the JWT-only key endpoints in convex/apiKeysHttp.ts
 * (POST/GET/DELETE /api/v1/keys). Settings → API keys uses it.
 *
 * The server stores only a key's SHA-256 hash. The raw key comes back once,
 * from create; this module hands it to the caller and never keeps, caches or
 * logs it.
 */
import { AGENT_SCOPES } from "./apiKeys";

export type AgentScope = (typeof AGENT_SCOPES)[number];

export interface ApiKeySummary {
  id: string;
  prefix: string;
  label: string;
  scopes: string[];
  createdAt: number;
}

export interface CreatedApiKey {
  id: string;
  /** The raw pa_live_ key. Returned once by the server; never stored. */
  key: string;
  prefix: string;
}

/** Longest label the form accepts. The server trims but doesn't cap it. */
export const API_KEY_LABEL_MAX = 64;

export class ApiKeysError extends Error {
  readonly status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = "ApiKeysError";
    this.status = status;
  }
}

type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

interface ClientOptions {
  baseUrl: string;
  token: string;
  fetch?: Fetch;
}

function friendlyMessage(status: number, serverMessage: string | null, fallback: string): string {
  if (status === 401) return "Your session has expired. Sign in again to manage API keys.";
  if (status === 404 && serverMessage === "API key not found") return "That key no longer exists.";
  return serverMessage && status < 500 ? serverMessage : fallback;
}

async function call<T>(options: ClientOptions, path: string, init: RequestInit, fallback: string): Promise<T> {
  const doFetch = options.fetch ?? fetch;
  let response: Response;
  try {
    response = await doFetch(`${options.baseUrl}${path}`, {
      ...init,
      // The key endpoints are JWT-only: never send cookies or an X-API-Key here.
      credentials: "omit",
      headers: { ...(init.headers ?? {}), Authorization: `Bearer ${options.token}` },
    });
  } catch {
    throw new ApiKeysError("Couldn't reach boop. Check your connection and try again.", 0);
  }
  let body: unknown = null;
  try {
    body = await response.json();
  } catch {
    body = null;
  }
  if (!response.ok) {
    const serverMessage =
      body && typeof body === "object" && "error" in body && typeof body.error === "string" ? body.error : null;
    throw new ApiKeysError(friendlyMessage(response.status, serverMessage, fallback), response.status);
  }
  return body as T;
}

function isSummary(value: unknown): value is ApiKeySummary {
  if (!value || typeof value !== "object") return false;
  const row = value as Record<string, unknown>;
  return typeof row.id === "string" && typeof row.prefix === "string" && typeof row.label === "string"
    && Array.isArray(row.scopes) && typeof row.createdAt === "number";
}

/** The caller's active keys, newest first. */
export async function listApiKeys(options: ClientOptions): Promise<ApiKeySummary[]> {
  const body = await call<{ keys?: unknown }>(options, "/api/v1/keys", { method: "GET" }, "Couldn't load your API keys.");
  const keys = Array.isArray(body?.keys) ? body.keys.filter(isSummary) : [];
  return [...keys].sort((a, b) => b.createdAt - a.createdAt);
}

export async function createApiKey(
  options: ClientOptions,
  input: { label: string; scopes: AgentScope[] },
): Promise<CreatedApiKey> {
  const label = input.label.trim();
  if (!label) throw new ApiKeysError("Give the key a label.", 400);
  if (label.length > API_KEY_LABEL_MAX) throw new ApiKeysError(`Keep the label under ${API_KEY_LABEL_MAX + 1} characters.`, 400);
  // Only known agent scopes, in a fixed order. The server filters again.
  const scopes = AGENT_SCOPES.filter(scope => input.scopes.includes(scope));
  if (scopes.length === 0) throw new ApiKeysError("Pick at least one permission.", 400);
  const body = await call<Partial<CreatedApiKey>>(options, "/api/v1/keys", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ label, scopes }),
  }, "Couldn't create the key. Try again.");
  if (typeof body?.id !== "string" || typeof body.key !== "string" || typeof body.prefix !== "string") {
    throw new ApiKeysError("Couldn't create the key. Try again.", 500);
  }
  return { id: body.id, key: body.key, prefix: body.prefix };
}

export async function revokeApiKey(options: ClientOptions, keyId: string): Promise<void> {
  await call(options, `/api/v1/keys?${new URLSearchParams({ keyId })}`, { method: "DELETE" }, "Couldn't revoke the key. Try again.");
}

/** Human labels for agent scopes, in AGENT_SCOPES order. */
export const SCOPE_LABELS: Record<AgentScope, string> = {
  "lists:read": "Read your lists and notes",
  "items:read": "Read items",
  "items:write": "Add, edit and delete items",
  "lists:write": "Create, edit and delete lists and notes",
};
