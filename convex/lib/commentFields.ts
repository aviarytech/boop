export function validAgentName(value: unknown): value is string {
  return typeof value === "string" && /^[\p{L}\p{N}][\p{L}\p{M}\p{N} ._-]{0,63}$/u.test(value.trim());
}

// DNS and address checks run again on the actual outbound connection.
export function validWebhookUrl(value: unknown): value is string {
  if (typeof value !== "string" || value.length > 2048) return false;
  try {
    const u = new URL(value);
    return u.protocol === "https:" && !u.port && !u.username && !u.password && !u.hash
      && /^[a-z0-9.-]+\.[a-z]{2,}$/i.test(u.hostname) && !u.hostname.endsWith(".local");
  } catch {
    return false;
  }
}
