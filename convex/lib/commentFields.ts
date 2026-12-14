export function validAgentName(value: unknown): value is string {
  return typeof value === "string" && /^[\p{L}\p{N}][\p{L}\p{M}\p{N} ._-]{0,63}$/u.test(value.trim());
}

// DNS and address checks run again on the actual outbound connection.
export function validWebhookUrl(value: unknown): value is string {
  if (typeof value !== "string" || value.length > 2048 || !/^https:\/\//i.test(value)) return false;
  try {
    const u = new URL(value);
    return u.protocol === "https:" && !u.port && !u.username && !u.password && !u.hash
      && /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i.test(u.hostname)
      && !/\.(?:local|localhost|internal|home\.arpa)$/i.test(u.hostname)
      && u.hostname !== "metadata.google.com";
  } catch {
    return false;
  }
}
