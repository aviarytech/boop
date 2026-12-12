/**
 * Pure Board rules: which column a card is in, card order, the order value a
 * move should write, and how chips read. No React, no Convex, so it is tested
 * directly (boardModel.test.ts).
 */

import {
  type Category,
  OTHER_CATEGORY_ID,
  explicitItemCategory,
  resolveCategories,
} from "../../lib/categories";

export interface BoardItem {
  _id: string;
  name: string;
  checked: boolean;
  checkedAt?: number;
  createdAt: number;
  order?: number;
  groceryAisle?: string;
  parentId?: string;
  url?: string;
  priority?: "high" | "medium" | "low";
  dueDate?: number;
  assigneeDid?: string;
  assigneeDids?: string[];
}

export interface BoardColumnData<T extends BoardItem> {
  category: Category;
  /** Every open card in the column, in board order. */
  items: T[];
  /** The cards that pass the current filter (equal to items when unfiltered). */
  visible: T[];
}

export const NO_COLUMN_LABEL = "No column";
export const DONE_RAIL_LIMIT = 10;

/** Lower order is higher; ties fall back to createdAt, then id for stability. */
export function compareCards(a: BoardItem, b: BoardItem): number {
  const oa = a.order ?? a.createdAt;
  const ob = b.order ?? b.createdAt;
  if (oa !== ob) return oa - ob;
  if (a.createdAt !== b.createdAt) return a.createdAt - b.createdAt;
  return a._id < b._id ? -1 : a._id > b._id ? 1 : 0;
}

export function assigneesOf(item: BoardItem): string[] {
  return item.assigneeDids ?? (item.assigneeDid ? [item.assigneeDid] : []);
}

export interface BoardFilter {
  /** Only cards assigned to one of these DIDs (the viewer's current and legacy DID). */
  assignedTo?: string[];
  text?: string;
}

export function matchesFilter(item: BoardItem, filter: BoardFilter): boolean {
  if (filter.assignedTo?.length) {
    const mine = assigneesOf(item);
    if (!filter.assignedTo.some((did) => mine.includes(did))) return false;
  }
  const text = filter.text?.trim().toLowerCase();
  if (text && !item.name.toLowerCase().includes(text)) return false;
  return true;
}

/**
 * Groups the open top-level cards into the list's columns. Placement is
 * explicit only (no keyword guess). "No column" (Other) is kept only when it
 * has cards, always last.
 */
export function groupBoard<T extends BoardItem>(
  items: T[],
  categories: Category[] | undefined | null,
  filter: BoardFilter = {}
): BoardColumnData<T>[] {
  const resolved = resolveCategories(categories);
  const buckets = new Map<string, T[]>(resolved.map((c) => [c.id, []]));
  if (!buckets.has(OTHER_CATEGORY_ID)) buckets.set(OTHER_CATEGORY_ID, []);

  for (const item of items) {
    if (item.checked || item.parentId) continue;
    buckets.get(explicitItemCategory(item, resolved))!.push(item);
  }

  const columns: BoardColumnData<T>[] = [];
  for (const category of resolved) {
    if (category.id === OTHER_CATEGORY_ID) continue;
    const cards = buckets.get(category.id)!.sort(compareCards);
    columns.push({ category, items: cards, visible: cards.filter((i) => matchesFilter(i, filter)) });
  }
  const other = buckets.get(OTHER_CATEGORY_ID)!.sort(compareCards);
  if (other.length > 0) {
    const category = resolved.find((c) => c.id === OTHER_CATEGORY_ID) ?? { id: OTHER_CATEGORY_ID, name: "Other", emoji: "🛒", order: 999 };
    columns.push({
      category: { ...category, name: NO_COLUMN_LABEL },
      items: other,
      visible: other.filter((i) => matchesFilter(i, filter)),
    });
  }
  return columns;
}

/** Checked top-level items, most recently checked first. */
export function doneItems<T extends BoardItem>(items: T[]): T[] {
  return items
    .filter((i) => i.checked && !i.parentId)
    .sort((a, b) => (b.checkedAt ?? 0) - (a.checkedAt ?? 0));
}

/**
 * The order value for a card placed at `index` among `siblings` (the target
 * column's cards with the moving card already removed). Midpoint between the
 * neighbours, so one move writes one item.
 */
export function orderAt(siblings: BoardItem[], index: number): number {
  const key = (i: BoardItem) => i.order ?? i.createdAt;
  const clamped = Math.max(0, Math.min(index, siblings.length));
  const before = clamped > 0 ? key(siblings[clamped - 1]) : undefined;
  const after = clamped < siblings.length ? key(siblings[clamped]) : undefined;
  if (before === undefined && after === undefined) return 0;
  if (before === undefined) return after! - 1;
  if (after === undefined) return before + 1;
  const mid = (before + after) / 2;
  // Equal neighbours (legacy ties) or exhausted precision: step just past the
  // card above. Display ties fall back to createdAt, which can only be close.
  return mid === before || mid === after ? before + Number.EPSILON * Math.max(1, Math.abs(before)) * 4 : mid;
}

/** Sub-item progress from the children already in the list's item set. */
export function subItemProgress(items: BoardItem[]): Map<string, { done: number; total: number }> {
  const progress = new Map<string, { done: number; total: number }>();
  for (const item of items) {
    if (!item.parentId) continue;
    const entry = progress.get(item.parentId) ?? { done: 0, total: 0 };
    entry.total += 1;
    if (item.checked) entry.done += 1;
    progress.set(item.parentId, entry);
  }
  return progress;
}

export type LinkChip =
  | { kind: "pr"; label: string; repo: string; number: string; href: string }
  | { kind: "link"; label: string; href: string };

/** github.com/<org>/<repo>/pull/<n> reads "repo #n"; anything else reads its bare domain. */
export function linkChip(url: string | undefined): LinkChip | null {
  if (!url) return null;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  // Only web links become clickable chips; javascript:, data: etc. never render.
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;
  const host = parsed.hostname.replace(/^www\./, "");
  const pr = host === "github.com" ? parsed.pathname.match(/^\/[^/]+\/([^/]+)\/pull\/(\d+)/) : null;
  if (pr) return { kind: "pr", repo: pr[1], number: pr[2], label: `${pr[1]} #${pr[2]}`, href: parsed.href };
  return { kind: "link", label: host, href: parsed.href };
}

const MONTH_DAY = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric" });

function startOfDay(t: number): number {
  const d = new Date(t);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

export type DueChip = { tone: "today" | "overdue" | "plain"; label: string; spoken: string };

export function dueChip(dueDate: number | undefined, now: number = Date.now()): DueChip | null {
  if (dueDate === undefined) return null;
  const due = startOfDay(dueDate);
  const today = startOfDay(now);
  const date = MONTH_DAY.format(new Date(dueDate));
  if (due === today) return { tone: "today", label: "Today", spoken: "Due today" };
  if (due < today) return { tone: "overdue", label: `Overdue · ${date}`, spoken: `Overdue since ${date}` };
  return { tone: "plain", label: date, spoken: `Due ${date}` };
}

/** "<title>. In review. Assigned to Loupe. Due today. 3 of 4 sub-items." */
export function cardLabel(
  item: BoardItem,
  columnName: string,
  names: string[],
  progress?: { done: number; total: number },
  now: number = Date.now()
): string {
  const parts = [item.name, columnName];
  if (names.length) parts.push(`Assigned to ${names.join(", ")}`);
  if (item.priority === "high") parts.push("High priority");
  const due = dueChip(item.dueDate, now);
  if (due) parts.push(due.spoken);
  if (progress) parts.push(`${progress.done} of ${progress.total} sub-items`);
  return parts.join(". ") + ".";
}
