/**
 * Item tags by name, for the API (POST /api/items/add and /api/items/update
 * take `tags: ["1Keep"]`; GET /api/v1/lists/items returns them by name).
 *
 * Scope rule: tags belong to one list (the `tags` table is per list). A name
 * is matched against that list's tags case-insensitively, after trimming, and
 * the stored spelling wins ("1keep" files the card under an existing "1Keep").
 * A name the list does not have yet is created on that list, by the caller,
 * with the next colour in TAG_COLORS. Nothing is shared across lists: the same
 * name on two lists is two tags. Creating needs what tagging needs (items:write
 * and edit access to the list), and a list holds at most MAX_TAGS_PER_LIST
 * tags, so an agent's typo loop cannot grow it without bound. The app's own
 * tag editor (convex/tags.ts) keeps the same caps.
 *
 * A new name is at most TAG_NAME_MAX characters (code points, so an emoji is
 * one) and may not hold control or invisible formatting characters (a
 * zero-width space, a right-to-left override), which would let two different
 * tags look the same on a card. Emoji keep what they are built from: the
 * zero-width joiner between two emoji, and the tag characters of a subdivision
 * flag such as England's. The app's tag editor applies the same rule. A name
 * the list already has is always accepted as it is stored, so "send the
 * read's tags plus one" works for tags made before this rule.
 */

import { ConvexError } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";

export const TAG_NAME_MAX = 40;
export const MAX_TAGS_PER_ITEM = 10;
export const MAX_TAGS_PER_LIST = 50;

// Predefined tag colors (the app's TagSelector offers the same set).
export const TAG_COLORS = [
  "#ef4444", // red
  "#f97316", // orange
  "#eab308", // yellow
  "#22c55e", // green
  "#14b8a6", // teal
  "#3b82f6", // blue
  "#8b5cf6", // purple
  "#ec4899", // pink
  "#6b7280", // gray
];

type TagErrorData = { code: "TAG"; message: string };

/** A tag rule the caller broke. Its message is written for them (HTTP 400, code "tag"). */
export class TagError extends ConvexError<TagErrorData> {
  constructor(message: string) {
    super({ code: "TAG", message });
    this.message = message;
  }
}

/** The caller-facing message of a TagError that crossed the wire, if this is one. */
export function tagErrorMessage(error: unknown): string | null {
  if (!error || typeof error !== "object" || !("data" in error)) return null;
  const data = (error as { data: unknown }).data;
  if (!data || typeof data !== "object" || !("code" in data) || !("message" in data)) return null;
  return data.code === "TAG" && typeof data.message === "string" ? data.message : null;
}

/**
 * The matching key of a tag name: compatibility-normalized (NFKC, so a built-in
 * "é" and "e" plus an accent, or full-width "Ｐｒｉｎｔ" and "Print", are one name),
 * runs of whitespace (a non-breaking space too) collapsed to one space, trimmed,
 * lower-cased. toLowerCase is locale-free, so "Straße"/"STRASSE" and
 * "İstanbul"/"istanbul" stay two names.
 */
export const tagNameKey = (name: string) => name.normalize("NFKC").replace(/\s+/gu, " ").trim().toLowerCase();
const key = tagNameKey;

/**
 * One list never holds two tags whose names differ only in case ("Print" and
 * "print"): the API files a name under the first match, and the Board would
 * show two chips that look the same. The tag in `tags` that `name` matches
 * this way, other than `exceptId` (the tag being renamed), if there is one.
 */
export function findTagNamed<T extends { _id: string; name: string }>(
  tags: readonly T[],
  name: string,
  exceptId?: string
): T | undefined {
  const wanted = key(name);
  if (!wanted) return undefined;
  return tags.find((tag) => tag._id !== exceptId && key(tag.name) === wanted);
}

// No stored spelling here: a key that may write but not read learns nothing about the list's tags.
export const duplicateTagMessage = () =>
  "This list already has a tag with that name (tag names ignore capitals). Use that tag, or pick another name.";

// Control (Cc) and format (Cf) characters, once the emoji sequences below are set aside.
const HIDDEN_CHARACTER = /[\p{Cc}\p{Cf}]/u;
// A zero-width joiner between two emoji (an optional variation selector or skin tone before it).
// (A capture, not a lookbehind: lookbehind across surrogate pairs differs between engines.)
const EMOJI_JOINER = /(\p{Extended_Pictographic}(?:\u{FE0F}|\p{Emoji_Modifier})?)\u200d(?=\p{Extended_Pictographic})/gu;
// The tag characters of a subdivision flag: 🏴 then tag letters, then CANCEL TAG.
const FLAG_TAGS = /(\u{1F3F4})[\u{E0020}-\u{E007E}]+\u{E007F}/gu;
// A sanity bound for names sent in a request; new names keep to TAG_NAME_MAX.
const SENT_NAME_MAX = 200;

/** Whether a trimmed name is one a new tag may have (length in characters, no hidden characters). */
export function validTagName(name: string): boolean {
  if (name.length === 0 || [...name].length > TAG_NAME_MAX) return false;
  return !HIDDEN_CHARACTER.test(name.replace(EMOJI_JOINER, "$1").replace(FLAG_TAGS, "$1"));
}

export const tagNameMessage = () =>
  `A new tag name must be at most ${TAG_NAME_MAX} characters, with no control or invisible formatting characters`;

/**
 * The request's `tags`: an array of names, each trimmed, non-empty and at most
 * SENT_NAME_MAX characters, at most MAX_TAGS_PER_ITEM of them. (TAG_NAME_MAX
 * and the rest of the name rule apply later, in resolveTagNames, and only to
 * names the list doesn't have yet.) Duplicates
 * (ignoring case) collapse to the first. On update `null` clears, like `[]`.
 * Returns undefined when the field is absent, or an error string.
 */
export function parseTagNames(value: unknown, editing: boolean): string[] | undefined | { error: string } {
  if (value === undefined) return undefined;
  if (value === null && editing) return [];
  const shape = `tags must be an array of at most ${MAX_TAGS_PER_ITEM} tag names (non-empty strings)${editing ? " or null" : ""}`;
  if (!Array.isArray(value)) return { error: shape };
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of value) {
    if (typeof raw !== "string") return { error: shape };
    const name = raw.trim();
    // A name the list doesn't have yet is checked against the name rule when it
    // is created (resolveTagNames); one it has is accepted as stored.
    if (!name || [...name].length > SENT_NAME_MAX) return { error: shape };
    if (seen.has(key(name))) continue;
    seen.add(key(name));
    out.push(name);
  }
  if (out.length > MAX_TAGS_PER_ITEM) return { error: shape };
  return out;
}

/** Checks a names array inside a mutation (internal callers skip the HTTP parser). */
export function requireTagNames(names: string[]): string[] {
  const parsed = parseTagNames(names, false);
  if (!Array.isArray(parsed)) throw new TagError(parsed?.error ?? "tags must be an array");
  return parsed;
}

/**
 * The tag ids for these names on this list, creating the ones it lacks (see
 * the scope rule above). Ids come back in the order of `names`.
 */
export async function resolveTagNames(
  ctx: MutationCtx,
  listId: Id<"lists">,
  names: string[],
  actorDid: string
): Promise<Id<"tags">[]> {
  if (names.length === 0) return [];
  const existing = await ctx.db.query("tags").withIndex("by_list", (q) => q.eq("listId", listId)).collect();
  const byKey = new Map<string, Doc<"tags">>();
  for (const tag of existing) if (!byKey.has(key(tag.name))) byKey.set(key(tag.name), tag);
  const missing = names.filter((name) => !byKey.has(key(name)));
  const invalid = missing.find((name) => !validTagName(name));
  if (invalid !== undefined) throw new TagError(`${tagNameMessage()}: ${JSON.stringify(invalid)}`);
  if (missing.length > 0 && existing.length + missing.length > MAX_TAGS_PER_LIST) {
    // No count or names here: a key that may write but not read learns nothing about the list's tags.
    throw new TagError(tagCapMessage());
  }
  const ids: Id<"tags">[] = [];
  let count = existing.length;
  for (const name of names) {
    const found = byKey.get(key(name));
    if (found) { ids.push(found._id); continue; }
    const id = await ctx.db.insert("tags", {
      listId,
      name,
      color: TAG_COLORS[count % TAG_COLORS.length],
      createdByDid: actorDid,
      createdAt: Date.now(),
    });
    count += 1;
    byKey.set(key(name), { _id: id, name } as Doc<"tags">);
    ids.push(id);
  }
  return ids;
}

export const tagCapMessage = () =>
  `This list can't take a new tag: a list holds at most ${MAX_TAGS_PER_LIST}. Reuse a tag name the list already has.`;
export const itemTagCapMessage = () => `An item can have at most ${MAX_TAGS_PER_ITEM} tags`;

/** An item's tags as names, in the item's order; ids whose tag is gone are skipped. */
export function tagNamesOf(tagIds: readonly string[] | undefined, byId: ReadonlyMap<string, { name: string }>): string[] {
  const out: string[] = [];
  for (const id of tagIds ?? []) {
    const tag = byId.get(id);
    if (tag) out.push(tag.name);
  }
  return out;
}
