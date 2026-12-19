import { isWaitingColumn } from "../../shared/boardCard";
/**
 * Per-list item categories.
 *
 * A list either uses the built-in grocery set (the default, and what every list
 * started as) or owns an explicit set of its own. The moment someone edits
 * categories on a list, the set is MATERIALISED onto that list — from then on it
 * is the complete truth for that list and grocery aisles are no longer offered.
 * That is what lets a packing list stop being asked about Produce and Deli.
 *
 * Keyword auto-classification is kept, but gated on the guess being reachable:
 * a guessed category is used only if the list's set still contains it. So a
 * grocery list keeps auto-filing even after adding a category of its own, while
 * a packing list that has removed the grocery aisles stops guessing rather than
 * filing "Sunglasses" into Produce.
 *
 * Pure module — no Convex, no DOM, no keyword map — so both the client and the
 * mutations share one implementation of the rules.
 */

import { ConvexError } from "convex/values";



export interface Category {
  id: string;
  name: string;
  emoji: string;
  order: number;
}

/** Every set ends with this bucket. It cannot be renamed away or deleted. */
export const OTHER_CATEGORY_ID = "other";

export const MAX_CATEGORY_NAME_LENGTH = 40;

/** Ids come from categoryIdFor (≤32 chars plus a short -n suffix). */
export const MAX_CATEGORY_ID_LENGTH = 64;

/** A board set is small; this keeps one setup call bounded. */
export const MAX_BOARD_COLUMNS = 20;

/** The built-in grocery set, used until a list materialises its own. */
export const DEFAULT_CATEGORIES: Category[] = [
  { id: "produce", name: "Produce", emoji: "🥬", order: 0 },
  { id: "bakery", name: "Bakery", emoji: "🍞", order: 1 },
  { id: "deli", name: "Deli", emoji: "🥪", order: 2 },
  { id: "meat", name: "Meat & Seafood", emoji: "🥩", order: 3 },
  { id: "dairy", name: "Dairy & Eggs", emoji: "🥛", order: 4 },
  { id: "frozen", name: "Frozen", emoji: "🧊", order: 5 },
  { id: "beverages", name: "Beverages", emoji: "🥤", order: 6 },
  { id: "snacks", name: "Snacks", emoji: "🍿", order: 7 },
  { id: "canned", name: "Canned & Jarred", emoji: "🥫", order: 8 },
  { id: "pasta", name: "Pasta, Rice & Grains", emoji: "🍝", order: 9 },
  { id: "condiments", name: "Condiments & Sauces", emoji: "🫙", order: 10 },
  { id: "baking", name: "Baking", emoji: "🧁", order: 11 },
  { id: "breakfast", name: "Breakfast & Cereal", emoji: "🥣", order: 12 },
  { id: "household", name: "Household", emoji: "🧹", order: 13 },
  { id: "health", name: "Health & Personal Care", emoji: "🧴", order: 14 },
  { id: "other", name: "Other", emoji: "🛒", order: 99 },
];

/**
 * True for a built-in category the user has never touched.
 *
 * Drives visibility: an untouched default is hidden while empty (so a short
 * grocery list is not buried under 15 unused aisle headers), but anything the
 * user added, renamed or re-emoji'd stays visible even with no items — you
 * cannot drag an item into a category you cannot see.
 */
export function isPristineDefault(category: Category): boolean {
  const original = DEFAULT_CATEGORIES.find((d) => d.id === category.id);
  return !!original && original.name === category.name && original.emoji === category.emoji;
}

/** True once a list owns its categories and should not be offered grocery aisles. */
export function hasOwnCategories(categories: Category[] | undefined | null): boolean {
  return Array.isArray(categories) && categories.length > 0;
}

/** The set in effect for a list, always in display order. */
export function resolveCategories(categories: Category[] | undefined | null): Category[] {
  const set = hasOwnCategories(categories) ? categories! : DEFAULT_CATEGORIES;
  return [...set].sort((a, b) => a.order - b.order);
}

/**
 * The set a list should be given the first time its categories are edited.
 * Folds any legacy per-list aisles in after the defaults, preserving what the
 * list already displayed.
 */
export function materialiseCategories(
  categories: Category[] | undefined | null,
  legacyCustomAisles?: Category[] | null
): Category[] {
  if (hasOwnCategories(categories)) return resolveCategories(categories);

  const merged = [...DEFAULT_CATEGORIES];
  for (const aisle of legacyCustomAisles ?? []) {
    if (!merged.some((c) => c.id === aisle.id)) merged.push(aisle);
  }
  return normaliseOrder(withOtherLast(merged));
}

/** Renumbers `order` to 0..n-1 so it never drifts or collides. */
export function normaliseOrder(categories: Category[]): Category[] {
  return categories.map((category, index) => ({ ...category, order: index }));
}

/** Other always sorts last, wherever it ended up. */
function withOtherLast(categories: Category[]): Category[] {
  const rest = categories.filter((c) => c.id !== OTHER_CATEGORY_ID);
  const other = categories.find((c) => c.id === OTHER_CATEGORY_ID);
  return other ? [...rest, other] : [...rest, { id: OTHER_CATEGORY_ID, name: "Other", emoji: "🛒", order: rest.length }];
}

type CategoryErrorData = { code: "CATEGORY"; message: string };

/**
 * A rule a person broke while editing columns. Its message is written for them,
 * so it is a ConvexError: production keeps its text, where a plain Error's is redacted.
 */
export class CategoryError extends ConvexError<CategoryErrorData> {
  constructor(message: string) {
    super({ code: "CATEGORY", message });
    this.message = message;
  }
}

/** The person-facing message of a CategoryError that crossed the wire, if this is one. */
export function categoryErrorMessage(error: unknown): string | null {
  if (!error || typeof error !== "object" || !("data" in error)) return null;
  const data = (error as { data: unknown }).data;
  if (!data || typeof data !== "object" || !("code" in data) || !("message" in data)) return null;
  return data.code === "CATEGORY" && typeof data.message === "string" ? data.message : null;
}

function assertEditable(id: string, action: string): void {
  if (id === OTHER_CATEGORY_ID) {
    throw new CategoryError(`The Other category cannot be ${action} — items need somewhere to land.`);
  }
}

function cleanName(name: string): string {
  const trimmed = name.trim();
  if (trimmed.length === 0) throw new CategoryError("Category name cannot be empty");
  if (trimmed.length > MAX_CATEGORY_NAME_LENGTH) {
    throw new CategoryError(`Category name cannot exceed ${MAX_CATEGORY_NAME_LENGTH} characters`);
  }
  return trimmed;
}

/** Slug derived from the name, kept unique within the set. */
export function categoryIdFor(name: string, existing: Category[]): string {
  const base =
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 32) || "category";

  let candidate = base;
  let n = 2;
  while (existing.some((c) => c.id === candidate)) candidate = `${base}-${n++}`;
  return candidate;
}

export function addCategory(categories: Category[], name: string, emoji: string): Category[] {
  const clean = cleanName(name);
  if (categories.some((c) => c.name.toLowerCase() === clean.toLowerCase())) {
    throw new CategoryError(`A category named "${clean}" already exists`);
  }
  const added: Category = {
    id: categoryIdFor(clean, categories),
    name: clean,
    emoji: emoji.trim() || "🏷️",
    order: categories.length,
  };
  return normaliseOrder(withOtherLast([...categories, added]));
}

export function renameCategory(categories: Category[], id: string, name: string): Category[] {
  assertEditable(id, "renamed");
  const clean = cleanName(name);
  if (!categories.some((c) => c.id === id)) throw new CategoryError(`No category ${id}`);
  if (categories.some((c) => c.id !== id && c.name.toLowerCase() === clean.toLowerCase())) {
    throw new CategoryError(`A category named "${clean}" already exists`);
  }
  return categories.map((c) => (c.id === id ? { ...c, name: clean } : c));
}

export function setCategoryEmoji(categories: Category[], id: string, emoji: string): Category[] {
  if (!categories.some((c) => c.id === id)) throw new CategoryError(`No category ${id}`);
  const clean = emoji.trim() || "🏷️";
  return categories.map((c) => (c.id === id ? { ...c, emoji: clean } : c));
}

/**
 * Removes a category. Callers must reassign its items to OTHER_CATEGORY_ID —
 * this module only owns the category list.
 */
export function deleteCategory(categories: Category[], id: string): Category[] {
  assertEditable(id, "deleted");
  if (!categories.some((c) => c.id === id)) throw new CategoryError(`No category ${id}`);
  return normaliseOrder(withOtherLast(categories.filter((c) => c.id !== id)));
}

/** Moves a category one slot up or down. Other stays pinned last. */
export function moveCategory(categories: Category[], id: string, direction: "up" | "down"): Category[] {
  assertEditable(id, "reordered");
  const ordered = resolveCategories(categories);
  const movable = ordered.filter((c) => c.id !== OTHER_CATEGORY_ID);
  const index = movable.findIndex((c) => c.id === id);
  if (index === -1) throw new CategoryError(`No category ${id}`);

  const target = direction === "up" ? index - 1 : index + 1;
  if (target < 0 || target >= movable.length) return ordered; // already at the edge

  const next = [...movable];
  [next[index], next[target]] = [next[target], next[index]];
  return normaliseOrder(withOtherLast(next));
}

export interface BoardPlan {
  categories: Category[];
  /** Where each open item's current aisle goes; anything missing is filed into the first column. */
  columnFor: (aisle: string | undefined) => string;
}

/**
 * Plans turning a list into a board without losing anyone's filing.
 * `previous` is what the list shows today; `inUse` are aisles open items sit in;
 * `legacy` are the list's old custom aisles.
 * - An aisle in use keeps its place as a column, after the new columns.
 * - An aisle whose name matches a new column is merged into it (its items move with it).
 * - Unused legacy aisles are kept only while there is room under MAX_BOARD_COLUMNS.
 * - If the aisles in use don't fit beside the new columns, it refuses rather than refile them.
 */
export function planBoard(
  columns: { name: string; emoji: string }[],
  previous: Category[],
  inUse: Set<string>,
  legacy: Set<string>
): BoardPlan {
  const fresh = boardCategories(columns);
  const freshIds = new Set(fresh.map((c) => c.id));
  // Old data can hold names that differ only in case or spaces: those are one column.
  const key = (name: string) => name.trim().toLowerCase();
  const byName = new Map(fresh.map((c) => [key(c.name), c.id]));
  const alias = new Map<string, string>();
  const candidates: Category[] = [];
  for (const c of previous) {
    if (c.id === OTHER_CATEGORY_ID || !(inUse.has(c.id) || legacy.has(c.id))) continue;
    if (freshIds.has(c.id)) continue;
    // A blank legacy name reads as "Untitled" rather than its internal id.
    const name = c.name.trim() || "Untitled";
    const same = byName.get(key(name));
    if (same) {
      alias.set(c.id, same);
      continue;
    }
    byName.set(key(name), c.id);
    candidates.push({ ...c, name });
  }
  // An aisle that only merged into another is still "in use" through it.
  const used = (c: Category) => inUse.has(c.id) || [...alias].some(([from, to]) => to === c.id && inUse.has(from));
  const room = MAX_BOARD_COLUMNS - columns.length;
  const needed = candidates.filter(used);
  if (needed.length > room) {
    const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
    const uses = `This list already uses ${plural(needed.length, "other aisle")}`;
    throw new CategoryError(
      needed.length >= MAX_BOARD_COLUMNS
        ? `${uses}, and a board holds at most ${MAX_BOARD_COLUMNS} columns. Put items in fewer aisles first.`
        : `${uses}, so the board would have more than ${MAX_BOARD_COLUMNS} columns. Start with ${plural(MAX_BOARD_COLUMNS - needed.length, "column")} or fewer.`
    );
  }
  let spare = room - needed.length;
  const keep = candidates.filter((c) => used(c) || (spare-- > 0));
  const categories = boardCategories(columns, keep);
  const ids = new Set(categories.map((c) => c.id));
  const first = categories[0].id;
  return {
    categories,
    columnFor: (aisle) => {
      if (!aisle || aisle === OTHER_CATEGORY_ID) return first;
      const target = alias.get(aisle) ?? aisle;
      return ids.has(target) ? target : first;
    },
  };
}

/**
 * The set a list gets when it is first shown as a board: these columns, in this
 * order, then any categories in `keep` (aisles the list's items are already
 * filed in, and legacy per-list aisles, so nothing loses its place), then Other.
 * A kept category whose id or name matches a new column is folded into it.
 */
export function boardCategories(columns: { name: string; emoji: string }[], keep: Category[] = []): Category[] {
  if (columns.length === 0) throw new CategoryError("A board needs at least one column");
  if (columns.length > MAX_BOARD_COLUMNS) {
    throw new CategoryError(`A board can start with at most ${MAX_BOARD_COLUMNS} columns`);
  }
  let set: Category[] = [];
  for (const column of columns) {
    const name = cleanName(column.name);
    if (name.toLowerCase() === "other") throw new CategoryError("\"Other\" is reserved for cards with no column");
    if (set.some((c) => c.name.toLowerCase() === name.toLowerCase())) {
      throw new CategoryError(`A category named "${name}" already exists`);
    }
    set = [...set, { id: categoryIdFor(name, [...set, { id: OTHER_CATEGORY_ID, name: "Other", emoji: "", order: 0 }]), name, emoji: [...column.emoji.trim()].slice(0, 8).join(""), order: set.length }];
  }
  for (const category of keep) {
    if (category.id === OTHER_CATEGORY_ID) continue;
    if (set.some((c) => c.id === category.id || c.name.toLowerCase() === category.name.toLowerCase())) continue;
    set = [...set, { ...category, order: set.length }];
  }
  return normaliseOrder(withOtherLast(set));
}

/**
 * The column a card sits in on a Board: its explicit category when the list's
 * set still has it, otherwise Other ("No column"). No keyword guessing, so the
 * server and the Board (src/lib/categories explicitItemCategory) agree.
 */
export function boardColumnOf(aisle: string | undefined | null, categories: Category[]): string {
  return aisle && categories.some((c) => c.id === aisle) ? aisle : OTHER_CATEGORY_ID;
}

/**
 * Checks a column id an API caller sent against the list's set. `null` means
 * "No column" and resolves to Other. Throws a CategoryError (HTTP 400) for an
 * id the list does not have, naming no other column, so a write-only key
 * learns nothing about the set beyond whether its guess exists.
 */
export function requireColumn(column: string | null, categories: Category[]): string {
  const id = column ?? OTHER_CATEGORY_ID;
  if (!categories.some((c) => c.id === id)) {
    throw new CategoryError(`Unknown column "${column}". Use a column id from GET /api/v1/lists/items (columns[].id), or null for no column.`);
  }
  return id;
}

/** The starter board and the original team board have different stable ids. */
export function validateNeedsBrianTo(value: string, column: string) {
  if (!isWaitingColumn(column)) throw new CategoryError("needsBrianTo requires a waiting-on-me or waiting-on-brian card");
  if (!value.trim() || value.length > 240 || /[\r\n\u2028\u2029]/.test(value)) {
    throw new CategoryError("needsBrianTo must be one non-empty line of at most 240 characters");
  }
  return value.trim();
}
