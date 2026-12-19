// A board-local assignment label, never a login, grant or acting credential.
export type BoardBot = { name: string; assigneeDid: string };
export const BOT_PREFIX = "boop:bot:";

export function boardBot(listId: string, name: string): BoardBot {
  return { name, assigneeDid: BOT_PREFIX + listId + ":" + name };
}

// For display only. Writes and deliveries must check the owner's roster.
export function botLabel(did: string) {
  return did.startsWith(BOT_PREFIX) ? did.slice(did.lastIndexOf(":") + 1) + " (bot)" : undefined;
}
