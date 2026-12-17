import { columnTiming, isWaitingColumn, type ColumnTiming, type WorkProgress } from "../../../shared/boardCard";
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

export interface BoardItem extends ColumnTiming, WorkProgress {
  _id: string;
  name: string;
  checked: boolean;
  checkedAt?: number;
  needsBrianTo?: string;
  order?: number;
  groceryAisle?: string;
  parentId?: string;
  url?: string;
  priority?: "high" | "medium" | "low";
  dueDate?: number;
  assigneeDid?: string;
  assigneeDids?: string[];
  /** Tag ids (the list's `tags` rows). */
  tags?: string[];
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
  /** Only cards carrying this tag id. */
  tagId?: string;
}

export function matchesFilter(item: BoardItem, filter: BoardFilter): boolean {
  if (filter.assignedTo?.length) {
    const mine = assigneesOf(item);
    if (!filter.assignedTo.some((did) => mine.includes(did))) return false;
  }
  const text = filter.text?.trim().toLowerCase();
  if (text && !item.name.toLowerCase().includes(text)) return false;
  if (filter.tagId && !item.tags?.includes(filter.tagId)) return false;
  return true;
}

/** Open top-level cards per tag id, for the tag chips' counts. */
export function tagCounts(items: readonly BoardItem[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const item of items) {
    if (item.checked || item.parentId) continue;
    for (const id of new Set(item.tags ?? [])) counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  return counts;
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

const orderKey = (i: BoardItem) => i.order ?? i.createdAt;

/**
 * The order value for a card placed at an end of `siblings` (the target
 * column's cards with the moving card already removed). Ends always have room,
 * so this never needs a renumber: use it for "add to top/bottom".
 */
export function orderAt(siblings: BoardItem[], index: number): number {
  return placeAt(siblings, index).order;
}

export interface Placement {
  /** The order value for the moving card. */
  order: number;
  /** Siblings that must be rewritten first, because their neighbours left no gap. */
  renumber: { id: string; order: number }[];
}

/**
 * Where a card placed at `index` among `siblings` goes. Normally the midpoint
 * between its neighbours, so one move writes one item. When the neighbours tie
 * (concurrent or offline "add to top", legacy data) or the gap has run out of
 * float precision, the column is renumbered 0..n with the card's slot left
 * open, so the card always lands exactly where it was dropped.
 */
export function placeAt(siblings: BoardItem[], index: number): Placement {
  const clamped = Math.max(0, Math.min(index, siblings.length));
  const before = clamped > 0 ? orderKey(siblings[clamped - 1]) : undefined;
  const after = clamped < siblings.length ? orderKey(siblings[clamped]) : undefined;
  if (before === undefined && after === undefined) return { order: 0, renumber: [] };
  if (before === undefined) return { order: after! - 1, renumber: [] };
  if (after === undefined) return { order: before + 1, renumber: [] };
  const mid = (before + after) / 2;
  if (before < mid && mid < after) return { order: mid, renumber: [] };
  const renumber = siblings
    .map((s, i) => ({ id: s._id, order: i < clamped ? i : i + 1, was: orderKey(s) }))
    .filter((r) => r.was !== r.order)
    .map(({ id, order }) => ({ id, order }));
  return { order: clamped, renumber };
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

/** Only absolute HTTP(S) URLs can leave the board or an issue. */
export function webUrl(value: string | undefined): URL | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" || url.protocol === "http:" ? url : null;
  } catch {
    return null;
  }
}

/** github.com/<org>/<repo>/pull/<n> reads "repo #n"; anything else reads its bare domain. */
export function linkChip(url: string | undefined): LinkChip | null {
  const parsed = webUrl(url);
  if (!parsed) return null;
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

function elapsedWork(ms: number) {
  const minutes = Math.max(0, Math.floor(ms / 60_000));
  if (minutes < 60) return `${minutes}m`;
  const remainder = minutes % 60;
  return `${Math.floor(minutes / 60)}h${remainder ? ` ${remainder}m` : ""}`;
}

function workBadge(item: WorkProgress, now: number) {
  if (item.workStartedAt === undefined) return null;
  const parts = [`working ${elapsedWork(now - item.workStartedAt)}`];
  if (item.step !== undefined || item.totalSteps !== undefined) {
    parts.push(`step ${item.step ?? 0}${item.totalSteps === undefined ? "" : " of " + item.totalSteps}`);
  }
  const overdue = item.etaAt !== undefined && now > item.etaAt;
  if (item.etaAt !== undefined) {
    const minutes = overdue ? Math.max(1, Math.floor((now - item.etaAt) / 60_000))
      : Math.ceil((item.etaAt - now) / 60_000);
    parts.push(overdue ? `over by ${minutes} min` : `~${minutes} min left`);
  }
  const sinceUpdate = now - (item.progressUpdatedAt ?? item.workStartedAt);
  const stale = sinceUpdate >= 2 * 60 * 60_000;
  if (stale) parts.push(`no update ${elapsedWork(sinceUpdate)}`);
  return { parts, label: parts.join(" · "), tone: stale ? "red" : overdue ? "amber" : "active" };
}

export function cardStatus(item: BoardItem, columnName: string, now: number) {
  if (item.checked || item.parentId) return null;
  const { columnEnteredAt, columnEnteredAtEstimated } = columnTiming(item);
  const seconds = Math.max(0, Math.floor((now - columnEnteredAt) / 1000));
  const minutes = Math.floor(seconds / 60);
  const days = Math.floor(minutes / 1440);
  const age = days ? `${days}d` : minutes >= 60 ? `${Math.floor(minutes / 60)}h` : minutes ? `${minutes}m` : `${seconds}s`;
  return {
    work: workBadge(item, Math.max(now, item.progressUpdatedAt ?? 0)),
    tone: days >= 7 ? "red" : days >= 2 ? "amber" : "neutral",
    label: `${columnEnteredAtEstimated ? "at least " : ""}${age} ${/^in\s/i.test(columnName) ? "·" : "in"} ${columnName}`,
    needs: isWaitingColumn(item.groceryAisle) && columnName !== NO_COLUMN_LABEL ? item.needsBrianTo : undefined,
  };
}

/** "<title>. In review. Assigned to Loupe. Due today. 3 of 4 sub-items." */
export function cardLabel(
  item: BoardItem,
  columnName: string,
  names: string[],
  progress?: { done: number; total: number },
  now: number = Date.now(),
  tagNames: string[] = []
): string {
  const parts = [item.name, columnName];
  if (tagNames.length) parts.push(`Tagged ${tagNames.join(", ")}`);
  if (names.length) parts.push(`Assigned to ${names.join(", ")}`);
  if (item.priority === "high") parts.push("High priority");
  const due = dueChip(item.dueDate, now);
  if (due) parts.push(due.spoken);
  if (progress) parts.push(`${progress.done} of ${progress.total} sub-items`);
  return parts.join(". ") + ".";
}
