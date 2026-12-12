import { categoryErrorMessage } from "../../lib/categories";

/**
 * What to tell the person when a board mutation fails: a column rule's own
 * message (a CategoryError keeps its text in production), else the first line
 * of the error without Convex's prefixes, else the fallback.
 */
export function errorText(e: unknown, fallback: string): string {
  const known = categoryErrorMessage(e);
  if (known) return known;
  if (!(e instanceof Error)) return fallback;
  const m = e.message.match(/(?:Uncaught \w*Error: )?([^\n]+?)(?:\s+at\s|\n|$)/);
  return m?.[1]?.replace(/^\[.*?\]\s*/, "").replace(/^.*Uncaught \w*Error: /, "") || fallback;
}
