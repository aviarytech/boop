/** Settings and the HTTP API both require explicit opt-in for each write scope. */
export const DEFAULT_AGENT_SCOPES = ["lists:read", "items:read"] as const;
export const AGENT_SCOPES = [...DEFAULT_AGENT_SCOPES, "items:write", "lists:write"] as const;
