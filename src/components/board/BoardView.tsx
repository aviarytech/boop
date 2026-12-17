import { botLabel } from "../../../shared/boardBots";
/**
 * Board: a list shown as columns of its item categories, with a Done rail
 * (spec: boop-board-view-spec, Maquette 2026-12-12).
 *
 * Owns grouping, filters, density, the pointer drag, the keyboard map (one
 * roving tab stop, Space to carry, ⇧+arrows to move), "Move to…", the
 * composer, column edits and the polite live region. Every write goes through
 * the offline queue, so moves are optimistic; a denied move drops out of the
 * projection (the card springs back) and gets a toast.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { errorText } from "./errorText";
import { useMutation, useQuery } from "../../lib/authenticatedConvex";
import { MAX_ATTRIBUTION_DIDS } from "../../../shared/attribution";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import type { OptimisticItem } from "../../hooks/useOptimisticItems";
import { showGlobalToast } from "../../lib/toast";
import { type Category, OTHER_CATEGORY_ID, hasOwnCategories, MAX_CATEGORY_NAME_LENGTH } from "../../lib/categories";
import { Icon } from "../ui/Icon";
import { ConfirmDialog } from "../ConfirmDialog";
import {
  assigneesOf,
  doneItems,
  groupBoard,
  orderAt,
  placeAt,
  subItemProgress,
  tagCounts,
  type BoardColumnData,
  NO_COLUMN_LABEL,
} from "./boardModel";
import { BoardCard, type BoardCardItem, type CardTag, type Density } from "./BoardCard";
import { BoardCardMenu } from "./BoardCardMenu";
import { BoardColumn, type ComposerPlace } from "./BoardColumn";
import { BoardColumnPicker } from "./BoardColumnPicker";
import { BoardDoneRail } from "./BoardDoneRail";
import { BoardSetup } from "./BoardSetup";
import { useBoardDrag, type DropTarget } from "./useBoardDrag";

type Item = OptimisticItem & BoardCardItem;
type Column = BoardColumnData<Item>;

export interface BoardViewProps {
  listId: Id<"lists">;
  itemCategories: Category[] | undefined;
  needsLabel: string;
  items: OptimisticItem[];
  did: string;
  legacyDid?: string;
  canEdit: boolean;
  addItem: (args: { name: string; createdByDid: string; legacyDid?: string; createdAt: number; groceryAisle?: string; order?: number; tagIds?: Id<"tags">[] }) => Promise<void>;
  updateItem: (args: { itemId: Id<"items">; userDid: string; legacyDid?: string; [key: string]: unknown }) => Promise<void>;
  checkItem: (itemId: Id<"items">, did: string, legacyDid?: string) => Promise<void>;
  uncheckItem: (itemId: Id<"items">, did: string, legacyDid?: string) => Promise<void>;
  onOpenDetails: (itemId: Id<"items">) => void;
  onShowAllDone: () => void;
  /** Called after the setup card creates the board, or picks grocery aisles. */
  onBoardReady?: () => void;
  /** True once the server has answered for this list's items (not just a cache or a gap). */
  itemsReady?: boolean;
  haptic: (style?: "light" | "medium" | "heavy" | "success" | "error") => void;
}

const DENSITY_KEY = "boop.board.density";
const doneKey = (listId: string) => `boop.board.done.${listId}`;
const groceryKey = (listId: string) => `boop.board.grocery.${listId}`;
/** The tag filter chosen on this device for this list (a tag id), kept across reloads. */
const tagKey = (listId: string) => `boop.board.tag.${listId}`;

function readStorage(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}
function writeStorage(key: string, value: string | null) {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    /* private mode */
  }
}

function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState(() => typeof window !== "undefined" && window.matchMedia(query).matches);
  useEffect(() => {
    const mq = window.matchMedia(query);
    const on = () => setMatches(mq.matches);
    on();
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, [query]);
  return matches;
}

function position(index: number, total: number) {
  return `position ${index + 1} of ${total}`;
}

/** A visible-cards index (moving card excluded) mapped to an index in the full column. */
function toFullIndex(col: Column, itemId: string, visibleIndex: number): number {
  const full = col.items.filter((i) => i._id !== itemId);
  const vis = col.visible.filter((i) => i._id !== itemId);
  if (vis.length === 0) return 0;
  if (visibleIndex < vis.length) return full.indexOf(vis[visibleIndex]);
  return full.indexOf(vis[vis.length - 1]) + 1;
}

function DoneToast({ cardKey, item, dismiss, undo, focusCard }: {
  cardKey: string;
  item?: Item;
  dismiss: (key: string) => void;
  undo: () => void;
  focusCard: (id: string) => void;
}) {
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const shownId = useRef<string | undefined>(undefined);
  useEffect(() => {
    // A collaborator can reopen the card while its Undo button has focus.
    // Retire this toast so a later completion can't revive it.
    if (shownId.current && !item) {
      if (focused && document.activeElement === document.body) focusCard(shownId.current);
      dismiss(cardKey);
    }
    shownId.current = item?._id;
  }, [cardKey, item, focused, focusCard, dismiss]);

  const paused = !!item && (hovered || focused);
  useEffect(() => {
    if (paused) return;
    const timer = window.setTimeout(() => dismiss(cardKey), 6000);
    return () => window.clearTimeout(timer);
  }, [cardKey, dismiss, paused]);

  if (!item) return null;
  return (
    <div
      className="flex shrink-0 items-center gap-3 rounded-xl bg-[var(--boop-ink)] py-1 pl-4 pr-1 text-sm text-[var(--boop-card)] shadow-lg"
      onPointerEnter={e => setHovered(e.pointerType === "mouse")}
      onPointerLeave={() => setHovered(false)}
    >
      <span id={`done-${cardKey}`} className="min-w-0 flex-1 truncate">Marked done · {item.name}</span>
      <button
        type="button"
        aria-describedby={`done-${cardKey}`}
        className="board-focus h-11 rounded-lg px-4 font-semibold underline underline-offset-2"
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        onClick={undo}
      >
        Undo
      </button>
    </div>
  );
}

export function BoardView({
  listId,
  itemCategories,
  needsLabel,
  items: rawItems,
  did,
  legacyDid,
  canEdit,
  addItem,
  updateItem,
  checkItem,
  uncheckItem,
  onOpenDetails,
  onShowAllDone,
  onBoardReady,
  itemsReady = true,
  haptic,
}: BoardViewProps) {
  const items = rawItems as Item[];
  const phone = useMediaQuery("(max-width: 639px)");
  const boardRef = useRef<HTMLDivElement>(null);
  const scrollerRef = useRef<HTMLDivElement>(null);
  const [mountedAt] = useState(() => Date.now());
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(t);
  }, []);

  // ── Per-device / per-list preferences ────────────────────────────────────
  const [density, setDensity] = useState<Density>(() => (readStorage(DENSITY_KEY) === "compact" ? "compact" : "comfortable"));
  const [doneExpanded, setDoneExpanded] = useState(() => readStorage(doneKey(listId)) === "1");
  const [groceryChosen, setGroceryChosen] = useState(() => readStorage(groceryKey(listId)) === "1");

  const ownColumns = hasOwnCategories(itemCategories);
  const showSetup = canEdit && !ownColumns && !groceryChosen;

  // ── Filters ──────────────────────────────────────────────────────────────
  const [mine, setMine] = useState(false);
  const [text, setText] = useState("");
  const [filterOpen, setFilterOpen] = useState(false);
  const myDids = useMemo(() => [did, legacyDid].filter((d): d is string => !!d), [did, legacyDid]);
  // Tag filter: one tag at a time (a project), stored per list on this device.
  const listTags = useQuery(api.tags.getListTags, { listId });
  const [chosenTag, setChosenTag] = useState<string | null>(() => readStorage(tagKey(listId)));
  // The stored choice applies only once the list's tags have loaded and still
  // include it. Before that (offline, signing in) the chip row isn't shown, so a
  // filter there would hide cards with nothing on screen to clear it.
  const activeTag = chosenTag && listTags?.some((t) => t._id === chosenTag) ? chosenTag : null;
  const chooseTag = useCallback((id: string | null) => {
    setChosenTag(id);
    writeStorage(tagKey(listId), id);
  }, [listId]);
  // On a phone the chip row scrolls sideways; its edge fades only while more chips are off to the right.
  const chipRowRef = useRef<HTMLDivElement | null>(null);
  const [chipsMoreRight, setChipsMoreRight] = useState(false);
  const measureChips = useCallback(() => {
    const el = chipRowRef.current;
    setChipsMoreRight(!!el && el.scrollLeft + el.clientWidth < el.scrollWidth - 1);
  }, []);
  const moveChipFocus = useCallback((e: React.KeyboardEvent<HTMLDivElement>) => {
    const keys = ["ArrowLeft", "ArrowRight", "Home", "End"];
    if (!keys.includes(e.key)) return;
    const chips = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>("button"));
    const at = chips.indexOf(document.activeElement as HTMLButtonElement);
    if (at < 0) return;
    e.preventDefault();
    const next = e.key === "Home" ? 0 : e.key === "End" ? chips.length - 1
      : Math.min(chips.length - 1, Math.max(0, at + (e.key === "ArrowRight" ? 1 : -1)));
    chips[next].focus();
    chips[next].scrollIntoView({ block: "nearest", inline: "nearest" });
  }, []);
  const filter = useMemo(
    () => ({ assignedTo: mine ? myDids : undefined, text, tagId: activeTag ?? undefined }),
    [mine, myDids, text, activeTag]
  );
  const filtered = mine || text.trim().length > 0 || !!activeTag;

  // ── Data ─────────────────────────────────────────────────────────────────
  const columns = useMemo(() => groupBoard(items, ownColumns ? itemCategories : undefined, filter), [items, ownColumns, itemCategories, filter]);
  // Done follows the tag filter too, so a project view shows that project's done cards.
  const done = useMemo(
    () => doneItems(items).filter((i) => !activeTag || (i.tags as string[] | undefined)?.includes(activeTag)),
    [items, activeTag]
  );
  const progress = useMemo(() => subItemProgress(items), [items]);
  const mineCount = useMemo(
    () => items.filter((i) => !i.checked && !i.parentId && assigneesOf(i).some((d) => myDids.includes(d))).length,
    [items, myDids]
  );
  const checkedCount = items.filter((i) => i.checked).length;
  const countsByTag = useMemo(() => tagCounts(items), [items]);
  const sortedTags = useMemo(
    () => [...(listTags ?? [])].sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base", numeric: true })),
    [listTags]
  );
  // Each card's tags as names and colours. The array for a card is reused while
  // its tags are unchanged, so a memoised card does not re-render for nothing.
  const cardTagCache = useRef(new Map<string, { key: string; tags: CardTag[] }>());
  const cardTagsOf = useCallback((item: Item): CardTag[] | undefined => {
    if (!item.tags?.length || !listTags) return undefined;
    const tags = item.tags.flatMap((id) => {
      const tag = listTags.find((t) => t._id === id);
      return tag ? [{ id: tag._id as string, name: tag.name, color: tag.color }] : [];
    });
    const key = tags.map((t) => `${t.id}\u0000${t.name}\u0000${t.color}`).join("\u0001");
    const cached = cardTagCache.current.get(item._id);
    if (cached && cached.key === key) return cached.tags;
    cardTagCache.current.set(item._id, { key, tags });
    return tags;
  }, [listTags]);
  const userColumns = columns.filter((c) => c.category.id !== OTHER_CATEGORY_ID);
  useEffect(() => {
    const el = chipRowRef.current;
    if (!el || !phone || typeof ResizeObserver === "undefined") return;
    // Fires once on observe, then on resize; re-observed when the chips change.
    const observer = new ResizeObserver(measureChips);
    observer.observe(el);
    // The row's box doesn't resize when the web font arrives, but its chips widen: measure again then.
    let live = true;
    document.fonts?.ready.then(() => { if (live) measureChips(); }).catch(() => {});
    return () => { live = false; observer.disconnect(); };
  }, [measureChips, phone, sortedTags]);

  const dids = useMemo(() => {
    const set = new Set<string>();
    for (const i of items) {
      if (i.parentId) continue;
      for (const d of assigneesOf(i)) set.add(d);
      if (i.checked && i.checkedByDid) set.add(i.checkedByDid);
    }
    return [...set].sort();
  }, [items]);
  // dids is sorted, so the same people get names on every render.
  const people = useMemo(() => dids.filter(d => !botLabel(d)).slice(0, MAX_ATTRIBUTION_DIDS), [dids]);
  const users = useQuery(api.users.getUsersByDids, people.length ? { dids: people } : "skip");
  const names = useMemo(() => {
    const out: Record<string, string> = {};
    for (const d of dids) out[d] = botLabel(d) ?? users?.[d]?.displayName ?? "someone";
    return out;
  }, [dids, users]);

  const columnById = useCallback((id: string) => columns.find((c) => c.category.id === id), [columns]);
  const columnOfItem = useCallback(
    (itemId: string) => columns.find((c) => c.items.some((i) => i._id === itemId)),
    [columns]
  );
  const itemById = useCallback((id: string) => items.find((i) => i._id === id), [items]);

  // ── Live region ──────────────────────────────────────────────────────────
  const [message, setMessage] = useState("");
  const announce = useCallback((text: string) => {
    // Alternate a trailing no-break space so a repeated message is re-read.
    setMessage((prev) => (prev === text ? `${text}\u00a0` : text));
  }, []);

  // A stored tag that no longer exists (deleted, perhaps on another device)
  // already filters nothing (activeTag is null). Forget it and say so, once.
  useEffect(() => {
    if (!chosenTag || listTags === undefined || listTags.some((t) => t._id === chosenTag)) return;
    if (readStorage(tagKey(listId)) !== chosenTag) return;
    // Queued, like any live-region message; a re-run before it fires starts over.
    const timer = setTimeout(() => {
      writeStorage(tagKey(listId), null);
      announce("That tag no longer exists, so the tag filter is off.");
    }, 0);
    return () => clearTimeout(timer);
  }, [chosenTag, listTags, listId, announce]);

  // ── Focus (roving tab stop) ──────────────────────────────────────────────
  const [activeId, setActiveId] = useState<string | null>(null);
  const pendingFocus = useRef<{ id: string; column?: string; until: number } | null>(null);
  const focusCard = useCallback((id: string, column?: string) => {
    setActiveId(id);
    pendingFocus.current = { id, column, until: Date.now() + 3000 };
  }, []);
  useEffect(() => {
    const want = pendingFocus.current;
    if (!want) return;
    if (Date.now() > want.until) {
      pendingFocus.current = null;
      return;
    }
    const card = boardRef.current?.querySelector<HTMLElement>(`[data-card-id="${CSS.escape(want.id)}"]`);
    if (!card) return;
    const col = card.closest<HTMLElement>("[data-board-column]")?.dataset.boardColumn;
    if (want.column && col !== want.column) return;
    pendingFocus.current = null;
    card.querySelector<HTMLElement>(".board-card-body")?.focus({ preventScroll: false });
    card.scrollIntoView({ block: "nearest", inline: "nearest" });
  });

  const allVisible = useMemo(() => columns.flatMap((c) => c.visible), [columns]);
  // Only a card that is on screen can hold the tab stop: a card that went to the
  // collapsed Done rail is not rendered, and keeping its id would leave none.
  const renderedDone = doneExpanded || phone ? (phone ? done : done.slice(0, 10)) : [];
  const tabbableId = activeId && (allVisible.some((i) => i._id === activeId) || renderedDone.some((i) => i._id === activeId))
    ? activeId
    : allVisible[0]?._id ?? null;

  /** Focuses a column's "+" (when there is no card left to focus). */
  const focusColumnAdd = useCallback((columnId: string) => {
    requestAnimationFrame(() => {
      const col = boardRef.current?.querySelector<HTMLElement>(`[data-board-column="${CSS.escape(columnId)}"]`);
      col?.querySelector<HTMLElement>('button[aria-label^="Add card to"]')?.focus();
    });
  }, []);

  // ── Writes ───────────────────────────────────────────────────────────────
  const watched = useRef(new Map<string, "move" | "done">());
  useEffect(() => {
    for (const [id, kind] of watched.current) {
      const item = itemById(id);
      if (item?._syncError) {
        watched.current.delete(id);
        showGlobalToast(kind === "move" ? "Couldn't move. Try again." : "Couldn't mark done. Try again.", "error");
      } else if (item && !item._isOptimistic) {
        watched.current.delete(id);
      }
    }
  }, [items, itemById]);

  const moveCard = useCallback(
    async (itemId: string, columnId: string, fullIndex: number, how: "drag" | "key" | "menu") => {
      const item = itemById(itemId);
      const target = columnById(columnId);
      if (!item || !target || !canEdit) return;
      const siblings = target.items.filter((i) => i._id !== itemId);
      const index = Math.max(0, Math.min(fullIndex, siblings.length));
      const from = columnOfItem(itemId);
      const fromIndex = from?.items.findIndex((i) => i._id === itemId) ?? -1;
      const targetName = target.category.name;
      // Positions are spoken among the cards the person can see.
      const seen = new Set(target.visible.map((i) => i._id));
      const visibleIndex = siblings.slice(0, index).filter((i) => seen.has(i._id)).length;
      const visibleTotal = siblings.filter((i) => seen.has(i._id)).length + 1;
      const where = position(visibleIndex, visibleTotal);
      if (from?.category.id === columnId && fromIndex === index) {
        if (how !== "drag") announce(`‘${item.name}’ stays in ${targetName}, ${where}.`);
        return;
      }
      haptic("medium");
      if (how !== "drag") focusCard(itemId, columnId);
      watched.current.set(itemId, "move");
      const place = placeAt(siblings, index);
      try {
        // Tied neighbours leave no gap: open one first, so the card lands in its slot.
        await Promise.all(place.renumber.map((r) => updateItem({ itemId: r.id as Id<"items">, userDid: did, legacyDid, order: r.order })));
        await updateItem({
          itemId: item._id,
          userDid: did,
          legacyDid,
          groceryAisle: columnId,
          order: place.order,
        });
        announce(`‘${item.name}’ moved to ${targetName}, ${where}.`);
      } catch {
        watched.current.delete(itemId);
        showGlobalToast("Couldn't move. Try again.", "error");
      }
    },
    [itemById, columnById, columnOfItem, canEdit, haptic, focusCard, updateItem, did, legacyDid, announce]
  );

  const [undoable, setUndoable] = useState<string[]>([]);
  const dismissUndo = useCallback((key: string) => {
    setUndoable(keys => keys.filter(k => k !== key));
  }, []);
  const reopening = useRef(new Set<string>());

  const markDone = useCallback(
    async (itemId: string) => {
      const item = itemById(itemId);
      if (!item || !canEdit || item.checked) return;
      // Keep the board's tab stop next door, not in the Done rail.
      const col = columnOfItem(itemId);
      const at = col?.visible.findIndex((i) => i._id === itemId) ?? -1;
      // Next card in the column, else the next (or previous) card on the board.
      const flat = allVisible.findIndex((i) => i._id === itemId);
      const neighbour = (col && at >= 0 ? col.visible[at + 1] ?? col.visible[at - 1] : undefined)
        ?? (flat >= 0 ? allVisible[flat + 1] ?? allVisible[flat - 1] : undefined);
      haptic("success");
      watched.current.set(itemId, "done");
      try {
        await checkItem(item._id, did, legacyDid);
        const key = item._localKey ?? item._id;
        setUndoable(keys => [...keys.filter(k => k !== key), key]);
        announce(`‘${item.name}’ marked done. Press Control or Command Z to undo within six seconds.`);
        if (neighbour) focusCard(neighbour._id);
        else if (col) focusColumnAdd(col.category.id);
      } catch {
        watched.current.delete(itemId);
        showGlobalToast("Couldn't mark done. Try again.", "error");
      }
    },
    [itemById, canEdit, columnOfItem, allVisible, haptic, checkItem, did, legacyDid, announce, focusCard, focusColumnAdd]
  );

  const markNotDone = useCallback(
    async (itemId: string, placement: "top" | "original" = "top") => {
      const item = itemById(itemId);
      if (!item || !canEdit || !item.checked) return;
      const key = item._localKey ?? item._id;
      if (reopening.current.has(key)) return;
      reopening.current.add(key);
      dismissUndo(key);
      const home = columns.find((c) => c.category.id === (item.groceryAisle ?? OTHER_CATEGORY_ID)) ?? columnById(OTHER_CATEGORY_ID);
      const homeName = home?.category.name ?? NO_COLUMN_LABEL;
      haptic("light");
      try {
        await uncheckItem(item._id, did, legacyDid);
        // Checking leaves the column and order intact. Only a manual reopen moves it to the top.
        if (placement === "top") {
          await updateItem({ itemId: item._id, userDid: did, legacyDid, order: orderAt(home?.items ?? [], 0) });
        }
        announce(`‘${item.name}’ moved back to ${homeName}.`);
        focusCard(item._id, home?.category.id);
      } catch {
        showGlobalToast("Couldn't update. Try again.", "error");
      }
      reopening.current.delete(key);
    },
    [itemById, canEdit, dismissUndo, columns, columnById, haptic, uncheckItem, updateItem, did, legacyDid, announce, focusCard]
  );

  const addCard = useCallback(
    async (columnId: string, name: string, place: ComposerPlace) => {
      const col = columnById(columnId);
      const siblings = col?.items ?? [];
      try {
        await addItem({
          name,
          createdByDid: did,
          legacyDid,
          createdAt: Date.now(),
          groceryAisle: columnId,
          order: orderAt(siblings, place === "top" ? 0 : siblings.length),
          // A card added under a tag filter gets that tag, so it stays in view.
          ...(activeTag ? { tagIds: [activeTag as Id<"tags">] } : {}),
        });
        announce(`Added ‘${name}’ to ${col?.category.name ?? "the board"}.`);
      } catch (e) {
        showGlobalToast(errorText(e, "Couldn't add the card. Try again."), "error");
      }
    },
    [columnById, addItem, did, legacyDid, announce, activeTag]
  );

  // ── Column edits ─────────────────────────────────────────────────────────
  const addCategory = useMutation(api.itemCategories.addListCategory);
  const renameCategory = useMutation(api.itemCategories.renameListCategory);
  const setCategoryEmoji = useMutation(api.itemCategories.setListCategoryEmoji);
  const moveCategory = useMutation(api.itemCategories.moveListCategory);
  const deleteCategory = useMutation(api.itemCategories.deleteListCategory);
  const setUpBoard = useMutation(api.itemCategories.setUpBoard);
  const columnEdit = useCallback(
    (run: () => Promise<unknown>, fallback: string) => {
      run().catch((e) => showGlobalToast(errorText(e, fallback), "error"));
    },
    []
  );
  const [confirmDelete, setConfirmDelete] = useState<Column | null>(null);
  const [addingColumn, setAddingColumn] = useState(false);
  const [newColumn, setNewColumn] = useState("");
  const submitNewColumn = () => {
    const name = newColumn.trim();
    if (!name) return;
    columnEdit(() => addCategory({ listId, name, emoji: "" }), "Couldn't add the column.");
    setNewColumn("");
    setAddingColumn(false);
    announce(`Added column ${name}.`);
  };

  // ── Composer / menu / keyboard carry ─────────────────────────────────────
  const [composer, setComposer] = useState<{ columnId: string; place: ComposerPlace } | null>(null);
  const [menu, setMenu] = useState<{ itemId: string; anchor: DOMRect } | null>(null);
  const [carry, setCarry] = useState<{ itemId: string; columnId: string; index: number } | null>(null);

  // Empty board: the composer opens in the first column.
  // Only once the server has answered: a cache miss can look empty for a moment.
  const emptyBoard = canEdit && !showSetup && itemsReady && items.length === 0;
  const autoComposer = useRef(false);
  useEffect(() => {
    if (emptyBoard && !autoComposer.current && userColumns[0]) {
      autoComposer.current = true;
      // One-off: an empty board opens straight into typing (spec §11).
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setComposer({ columnId: userColumns[0].category.id, place: "top" });
    }
  }, [emptyBoard, userColumns]);

  // ── Pointer drag ─────────────────────────────────────────────────────────
  const drag = useBoardDrag({
    boardRef,
    enabled: canEdit && !showSetup,
    onStart: (itemId) => {
      haptic("light");
      setMenu(null);
      const item = itemById(itemId);
      const col = columnOfItem(itemId);
      if (item && col) {
        announce(`Picked up ‘${item.name}’. ${col.category.name}, ${position(Math.max(0, col.visible.indexOf(item)), col.visible.length)}.`);
      }
    },
    onDrop: (itemId, target: DropTarget) => {
      if (target.kind === "done") return void markDone(itemId);
      const col = columnById(target.columnId);
      if (col) void moveCard(itemId, target.columnId, toFullIndex(col, itemId, target.index), "drag");
    },
    onCancel: () => announce("Move cancelled."),
    onLongPress: (itemId, el) => {
      haptic("medium");
      setMenu({ itemId, anchor: el.getBoundingClientRect() });
    },
  });
  const dragTarget = drag.state?.target ?? null;
  const movingId = drag.state?.itemId ?? carry?.itemId ?? null;

  // ── Keyboard map (spec §7.3) ─────────────────────────────────────────────
  const navColumns = useMemo(() => {
    const cols: { id: string; cards: Item[] }[] = columns.map((c) => ({ id: c.category.id, cards: c.visible }));
    if (doneExpanded || phone) cols.push({ id: "done", cards: phone ? done : done.slice(0, 10) });
    return cols.filter((c) => c.cards.length > 0);
  }, [columns, done, doneExpanded, phone]);

  const openMenuFor = useCallback((itemId: string) => {
    const card = boardRef.current?.querySelector<HTMLElement>(`[data-card-id="${CSS.escape(itemId)}"]`);
    const anchor = (card?.querySelector(".board-card-more") ?? card)?.getBoundingClientRect();
    if (anchor) setMenu({ itemId, anchor });
  }, []);

  const carryAnnounce = useCallback(
    (columnId: string, index: number, itemId: string) => {
      const col = columnById(columnId);
      if (!col) return;
      const total = col.visible.filter((i) => i._id !== itemId).length + 1;
      announce(`${col.category.name}, ${position(index, total)}.`);
    },
    [columnById, announce]
  );

  const onCardKey = useCallback(
    (item: Item, columnId: string, e: React.KeyboardEvent<HTMLButtonElement>) => {
      const key = e.key;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.repeat && (key === "x" || key === "X")) return;
      const real = columns.findIndex((c) => c.category.id === columnId);
      const col = columns[real];

      // Carrying with Space: arrows move the slot, Space/Enter drops, Esc cancels.
      if (carry && carry.itemId === item._id && col) {
        const target = columnById(carry.columnId)!;
        const len = target.visible.filter((i) => i._id !== item._id).length;
        const at = columns.findIndex((c) => c.category.id === carry.columnId);
        e.preventDefault();
        if (key === "ArrowUp" || key === "ArrowDown") {
          const index = Math.max(0, Math.min(len, carry.index + (key === "ArrowUp" ? -1 : 1)));
          setCarry({ ...carry, index });
          carryAnnounce(carry.columnId, index, item._id);
        } else if (key === "ArrowLeft" || key === "ArrowRight") {
          const next = columns[at + (key === "ArrowLeft" ? -1 : 1)];
          if (!next) return;
          const nextLen = next.visible.filter((i) => i._id !== item._id).length;
          const index = Math.min(carry.index, nextLen);
          setCarry({ itemId: item._id, columnId: next.category.id, index });
          carryAnnounce(next.category.id, index, item._id);
        } else if (key === "Home" || key === "End") {
          const index = key === "Home" ? 0 : len;
          setCarry({ ...carry, index });
          carryAnnounce(carry.columnId, index, item._id);
        } else if (key === " " || key === "Enter") {
          setCarry(null);
          void moveCard(item._id, carry.columnId, toFullIndex(target, item._id, carry.index), "key");
        } else if (key === "Escape" || key === "Tab") {
          setCarry(null);
          announce("Move cancelled.");
        }
        return;
      }

      const nav = navColumns.findIndex((c) => c.id === columnId);
      const cards = navColumns[nav]?.cards ?? [];
      const index = cards.findIndex((i) => i._id === item._id);
      const go = (target?: Item) => {
        if (!target) return;
        e.preventDefault();
        focusCard(target._id);
      };

      if (!e.shiftKey) {
        if (key === "ArrowUp") return go(cards[index - 1]);
        if (key === "ArrowDown") return go(cards[index + 1]);
        if (key === "Home") return go(cards[0]);
        if (key === "End") return go(cards[cards.length - 1]);
        if (key === "ArrowLeft" || key === "ArrowRight") {
          const next = navColumns[nav + (key === "ArrowLeft" ? -1 : 1)];
          return go(next?.cards[Math.min(index, next.cards.length - 1)]);
        }
      }
      if (!canEdit) return;
      if (item.checked) {
        if (key === "x" || key === "X") {
          e.preventDefault();
          void markNotDone(item._id);
        }
        return;
      }
      if (e.shiftKey && col) {
        const full = col.items.filter((i) => i._id !== item._id);
        const fullIndex = col.items.indexOf(item);
        if (key === "ArrowUp" || key === "ArrowDown") {
          e.preventDefault();
          // Step past the neighbouring visible card, so a filtered move is still one visible step.
          const vis = col.visible.filter((i) => i._id !== item._id);
          const visIndex = col.visible.indexOf(item) + (key === "ArrowUp" ? -1 : 1);
          if (visIndex < 0 || visIndex > vis.length) {
            announce(`‘${item.name}’ is already at the ${visIndex < 0 ? "top" : "bottom"} of ${col.category.name}.`);
            return;
          }
          return void moveCard(item._id, columnId, toFullIndex(col, item._id, visIndex), "key");
        }
        if (key === "ArrowLeft" || key === "ArrowRight") {
          e.preventDefault();
          const next = columns[real + (key === "ArrowLeft" ? -1 : 1)];
          if (!next) {
            announce(`‘${item.name}’ is already in the ${key === "ArrowLeft" ? "first" : "last"} column.`);
            return;
          }
          const visIndex = Math.min(col.visible.indexOf(item), next.visible.length);
          return void moveCard(item._id, next.category.id, toFullIndex(next, item._id, visIndex), "key");
        }
        if (key === "T") {
          e.preventDefault();
          return void moveCard(item._id, columnId, 0, "key");
        }
        void full;
        void fullIndex;
      }
      if (key === " ") {
        e.preventDefault();
        if (!col) return;
        const vIndex = col.visible.indexOf(item);
        setCarry({ itemId: item._id, columnId, index: vIndex });
        announce(`Picked up ‘${item.name}’. ${col.category.name}, ${position(vIndex, col.visible.length)}. Use the arrow keys to move, Space to drop, Escape to cancel.`);
      } else if (key === "m" || key === "M") {
        e.preventDefault();
        openMenuFor(item._id);
      } else if (key === "x" || key === "X") {
        e.preventDefault();
        void markDone(item._id);
      } else if ((key === "n" || key === "N") && col) {
        e.preventDefault();
        setComposer({ columnId, place: "top" });
      }
    },
    [carry, columns, columnById, navColumns, canEdit, carryAnnounce, moveCard, announce, focusCard, markDone, markNotDone, openMenuFor]
  );

  // A carry ends if focus leaves its card (a click elsewhere, Tab).
  const cancelCarryOnBlur = useCallback(() => {
    setCarry((c) => {
      if (c) announce("Move cancelled.");
      return null;
    });
  }, [announce]);

  // Some platforms send Shift+wheel as a vertical delta. Leave native horizontal
  // gestures alone. React's wheel listener is passive, so bind to the row itself.
  useEffect(() => {
    const row = scrollerRef.current;
    if (!row) return;
    const onWheel = (event: WheelEvent) => {
      if (!event.shiftKey || event.ctrlKey || event.metaKey || event.deltaX || !event.deltaY) return;
      if (!event.cancelable || row.scrollWidth <= row.clientWidth) return;
      event.preventDefault();
      const unit = event.deltaMode === WheelEvent.DOM_DELTA_PAGE ? row.clientWidth
        : event.deltaMode === WheelEvent.DOM_DELTA_LINE ? 16 : 1;
      row.scrollBy({ left: event.deltaY * unit });
    };
    row.addEventListener("wheel", onWheel, { passive: false });
    return () => row.removeEventListener("wheel", onWheel);
  }, [phone, showSetup]);

  // ── Phone pager ──────────────────────────────────────────────────────────
  const pageIds = useMemo(() => [...columns.map((c) => c.category.id), "done"], [columns]);
  const [page, setPage] = useState<string>(() => pageIds[0]);
  const currentPage = pageIds.includes(page) ? page : pageIds[0];
  const scrollToPage = useCallback((id: string) => {
    setPage(id);
    const pager = scrollerRef.current;
    const el = pager?.querySelector<HTMLElement>(`[data-page="${CSS.escape(id)}"]`);
    if (pager && el) pager.scrollTo({ left: el.offsetLeft - pager.offsetLeft - 16, behavior: "smooth" });
  }, []);
  const onPagerScroll = useCallback(() => {
    const pager = scrollerRef.current;
    if (!pager) return;
    const pages = [...pager.querySelectorAll<HTMLElement>("[data-page]")];
    const left = pager.scrollLeft;
    let best = pages[0];
    for (const p of pages) {
      if (Math.abs(p.offsetLeft - pager.offsetLeft - 16 - left) < Math.abs((best?.offsetLeft ?? 0) - pager.offsetLeft - 16 - left)) best = p;
    }
    if (best?.dataset.page) setPage(best.dataset.page);
  }, []);
  const [quickAdd, setQuickAdd] = useState("");

  // ── Render helpers ───────────────────────────────────────────────────────
  const renderCard = (card: BoardCardItem, columnName: string) => {
    const item = card as Item;
    const columnId = item.checked ? "done" : columnOfItem(item._id)?.category.id ?? OTHER_CATEGORY_ID;
    return (
      <BoardCard
        key={item._localKey ?? item._id}
        item={item}
        columnName={columnName}
        needsLabel={needsLabel}
        names={names}
        progress={progress.get(item._id)}
        tags={cardTagsOf(item)}
        density={density}
        tabbable={tabbableId === item._id}
        isSource={drag.state?.itemId === item._id}
        isPicked={carry?.itemId === item._id}
        menuOpen={menu?.itemId === item._id}
        canEdit={canEdit}
        now={now}
        stampFresh={!!item.checkedAt && item.checkedAt > mountedAt}
        onPointerDown={item.checked ? undefined : (e) => drag.onPointerDown(item._id, e)}
        onOpen={() => onOpenDetails(item._id)}
        onToggleDone={() => void (item.checked ? markNotDone(item._id) : markDone(item._id))}
        onMenu={item.checked ? undefined : (anchor) => setMenu({ itemId: item._id, anchor: anchor.getBoundingClientRect() })}
        onKeyDown={(e) => onCardKey(item, columnId, e)}
        onFocus={() => setActiveId(item._id)}
        onBlur={carry?.itemId === item._id ? cancelCarryOnBlur : undefined}
      />
    );
  };

  const slotFor = (columnId: string): number | null => {
    if (dragTarget?.kind === "column" && dragTarget.columnId === columnId) return dragTarget.index;
    if (carry && carry.columnId === columnId) return carry.index;
    return null;
  };

  const renderColumn = (col: Column) => {
    const id = col.category.id;
    const isOther = id === OTHER_CATEGORY_ID;
    const userIndex = userColumns.indexOf(col);
    return (
      <BoardColumn
        key={id}
        category={col.category}
        items={col.items}
        visible={col.visible}
        filtered={filtered}
        protectedColumn={isOther}
        isFirst={userIndex === 0}
        isLast={userIndex === userColumns.length - 1}
        canEdit={canEdit}
        phone={phone}
        movingId={movingId}
        slotIndex={slotFor(id)}
        isOver={(dragTarget?.kind === "column" && dragTarget.columnId === id) || carry?.columnId === id}
        composer={composer?.columnId === id ? composer.place : null}
        renderCard={renderCard}
        onOpenComposer={(place) => setComposer({ columnId: id, place })}
        onCloseComposer={() => {
          setComposer(null);
          // Back to the card it was opened from, else the column's "+".
          if (activeId && col.visible.some((i) => i._id === activeId)) focusCard(activeId, id);
          else focusColumnAdd(id);
        }}
        onAdd={(name, place) => void addCard(id, name, place)}
        onRename={(name) => columnEdit(() => renameCategory({ listId, categoryId: id, name }), "Couldn't rename the column.")}
        onSetEmoji={(emoji) => columnEdit(() => setCategoryEmoji({ listId, categoryId: id, emoji }), "Couldn't change the emoji.")}
        onMoveColumn={(direction) => {
          columnEdit(() => moveCategory({ listId, categoryId: id, direction }), "Couldn't move the column.");
          announce(`${col.category.name} moved ${direction === "up" ? "left" : "right"}.`);
        }}
        onDelete={() => setConfirmDelete(col)}
        haptic={haptic}
      />
    );
  };

  // ── Setup card ───────────────────────────────────────────────────────────
  if (showSetup) {
    return (
      <BoardSetup
        canEdit={canEdit}
        onCreate={async (cols) => {
          await setUpBoard({ listId, columns: cols });
          announce("Board created.");
          onBoardReady?.();
        }}
        onUseGrocery={() => {
          writeStorage(groceryKey(listId), "1");
          setGroceryChosen(true);
          onBoardReady?.();
        }}
      />
    );
  }

  const menuItem = menu ? itemById(menu.itemId) : undefined;
  const menuColumn = menuItem ? columnOfItem(menuItem._id) : undefined;
  const total = items.length;
  const pageColumn = columnById(currentPage);
  const completions = undoable.map(key => {
    const item = items.find(i => (i._localKey ?? i._id) === key);
    const available = item?.checked && !item._syncError && (!item.checkedByDid || myDids.includes(item.checkedByDid));
    return { key, item: available ? item : undefined };
  });

  // Only board buttons handle undo. Text fields keep their native editing history.
  const onUndoKey = (e: React.KeyboardEvent) => {
    if (!canEdit || e.defaultPrevented || !(e.target instanceof HTMLButtonElement)) return;
    if (!(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey || e.key.toLowerCase() !== "z") return;
    const latest = completions.filter(entry => entry.item).at(-1)?.item;
    if (!latest) return;
    e.preventDefault();
    if (!e.repeat) void markNotDone(latest._id, "original");
  };

  return (
    <div
      ref={boardRef}
      className="relative"
      onKeyDown={onUndoKey}
      onPointerDownCapture={drag.onPointerDownCapture}
      onClickCapture={drag.onClickCapture}
    >
      <div aria-live="polite" aria-atomic="true" className="sr-only">{message}</div>

      {/* Toolbar: filters, progress, density */}
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <div role="group" aria-label="Show cards" className="inline-flex items-center gap-1.5">
          {!phone && (
            <button
              type="button"
              aria-pressed={!mine}
              onClick={() => setMine(false)}
              className={`board-focus h-9 rounded-full px-3.5 text-[14px] font-semibold transition-colors ${!mine ? "bg-[var(--boop-ink)] text-[var(--boop-card)]" : "text-[var(--boop-ink)] shadow-[inset_0_0_0_1px_var(--boop-line)] hover:bg-[var(--boop-panel)]"}`}
            >
              Everyone
            </button>
          )}
          <button
            type="button"
            aria-pressed={mine}
            onClick={() => setMine((m) => (phone ? !m : true))}
            className={`board-focus inline-flex h-9 items-center gap-1.5 rounded-full pl-1.5 pr-3.5 text-[14px] font-semibold transition-colors ${mine ? "bg-[var(--boop-ink)] text-[var(--boop-card)]" : "text-[var(--boop-ink)] shadow-[inset_0_0_0_1px_var(--boop-line)] hover:bg-[var(--boop-panel)]"}`}
          >
            <span className="inline-flex h-6 w-6 items-center justify-center rounded-full bg-[var(--boop-accent-soft)] text-[11px] font-bold text-[var(--boop-accent-ink)] shadow-[inset_0_0_0_1.6px_var(--boop-accent)]" aria-hidden="true">
              <Icon name="user" className="h-3 w-3" />
            </span>
            {phone ? "Mine" : "Assigned to me"}
            <span className={`tabular-nums ${mine ? "opacity-80" : "text-[var(--boop-muted)]"}`}>{mineCount}</span>
          </button>
          {filterOpen || text ? (
            <label className="inline-flex h-9 items-center gap-1.5 rounded-full pl-3 pr-1 shadow-[inset_0_0_0_1px_var(--boop-line)] focus-within:shadow-[inset_0_0_0_2px_var(--boop-accent)]">
              <Icon name="search" className="h-4 w-4 text-[var(--boop-muted)]" />
              <input
                autoFocus
                value={text}
                onChange={(e) => setText(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Escape") {
                    setText("");
                    setFilterOpen(false);
                  }
                }}
                onBlur={() => !text && setFilterOpen(false)}
                placeholder="Filter cards"
                aria-label="Filter cards"
                className="w-36 bg-transparent text-[16px] text-[var(--boop-ink)] outline-none placeholder:text-[var(--boop-dim)] sm:w-44 sm:text-[14px]"
              />
              {text && (
                <button type="button" onClick={() => { setText(""); setFilterOpen(false); }} aria-label="Clear filter" className="board-focus inline-flex h-7 w-7 items-center justify-center rounded-full text-[var(--boop-muted)] hover:text-[var(--boop-ink)]">
                  <Icon name="x" className="h-3.5 w-3.5" />
                </button>
              )}
            </label>
          ) : (
            <button
              type="button"
              onClick={() => setFilterOpen(true)}
              className="board-focus inline-flex h-9 items-center gap-1.5 rounded-full px-3.5 text-[14px] font-semibold text-[var(--boop-ink)] shadow-[inset_0_0_0_1px_var(--boop-line)] hover:bg-[var(--boop-panel)]"
            >
              <Icon name="search" className="h-4 w-4 text-[var(--boop-muted)]" />
              Filter
            </button>
          )}
        </div>
        <span className="flex-1" />
        {!phone && total > 0 && (
          <div className="flex items-center gap-3 text-[14px] tabular-nums text-[var(--boop-muted)]">
            <div className="h-[5px] w-40 overflow-hidden rounded-full bg-[var(--boop-line)]" role="progressbar" aria-label="Items done" aria-valuemin={0} aria-valuemax={total} aria-valuenow={checkedCount}>
              <div className="h-full rounded-full bg-[var(--boop-accent)] transition-[width] duration-300" style={{ width: `${Math.round((checkedCount / total) * 100)}%` }} />
            </div>
            <span className="whitespace-nowrap">
              <span className="font-semibold text-[var(--boop-ink)]">{checkedCount}</span> of {total} done
            </span>
          </div>
        )}
        {!phone && (
          <button
            type="button"
            onClick={() => {
              const next = density === "comfortable" ? "compact" : "comfortable";
              setDensity(next);
              writeStorage(DENSITY_KEY, next);
            }}
            aria-label={`Density: ${density === "comfortable" ? "Comfortable" : "Compact"}. Switch to ${density === "comfortable" ? "compact" : "comfortable"}`}
            className="board-focus inline-flex h-9 items-center gap-1.5 rounded-full px-3.5 text-[14px] font-semibold text-[var(--boop-ink)] shadow-[inset_0_0_0_1px_var(--boop-line)] hover:bg-[var(--boop-panel)]"
          >
            <Icon name="density" className="h-4 w-4 text-[var(--boop-muted)]" />
            {density === "comfortable" ? "Comfortable" : "Compact"}
          </button>
        )}
      </div>

      {/* Tag filter: one chip per tag (a project, say). Tap one to show only its
          cards; tap it again, or All cards, to clear. Combines with Mine and the text filter.
          One Tab stop: arrow keys, Home and End move between chips. */}
      {sortedTags.length > 0 && (
        <div
          ref={chipRowRef}
          role="toolbar"
          aria-label="Filter by tag"
          data-board-tag-filter
          onKeyDown={moveChipFocus}
          onScroll={phone ? measureChips : undefined}
          className={`mb-4 flex items-center gap-1.5 ${phone ? `-mx-4 overflow-x-auto px-4 pb-1 [scrollbar-width:none] ${chipsMoreRight ? "[mask-image:linear-gradient(to_right,black_calc(100%-28px),transparent)]" : ""}` : "flex-wrap"}`}
        >
          <button
            type="button"
            aria-pressed={!activeTag}
            tabIndex={!activeTag ? 0 : -1}
            onClick={() => {
              chooseTag(null);
              announce("Showing all cards.");
            }}
            className={`board-focus inline-flex h-9 flex-none items-center gap-1.5 rounded-full px-3.5 text-[14px] font-semibold transition-colors ${!activeTag ? "bg-[var(--boop-ink)] text-[var(--boop-card)]" : "text-[var(--boop-ink)] shadow-[inset_0_0_0_1px_var(--boop-line)] hover:bg-[var(--boop-panel)]"}`}
          >
            All cards
          </button>
          {sortedTags.map((tag) => {
            const pressed = activeTag === tag._id;
            const count = countsByTag.get(tag._id) ?? 0;
            return (
              <button
                key={tag._id}
                type="button"
                aria-pressed={pressed}
                tabIndex={pressed ? 0 : -1}
                aria-label={`${tag.name}, ${count} open ${count === 1 ? "card" : "cards"}`}
                title={tag.name}
                onClick={() => {
                  const next = pressed ? null : tag._id;
                  chooseTag(next);
                  announce(next ? `Showing cards tagged ${tag.name}.` : "Showing all cards.");
                }}
                className={`board-focus inline-flex h-9 flex-none items-center gap-1.5 rounded-full px-3.5 text-[14px] font-semibold transition-colors pl-3 ${pressed ? "bg-[var(--boop-ink)] text-[var(--boop-card)]" : "text-[var(--boop-ink)] shadow-[inset_0_0_0_1px_var(--boop-line)] hover:bg-[var(--boop-panel)]"}`}
              >
                <span aria-hidden="true" className="h-2.5 w-2.5 flex-none rounded-full" style={{ backgroundColor: tag.color }} />
                <span className="max-w-[10rem] truncate">{tag.name}</span>
                <span aria-hidden="true" className={`tabular-nums ${pressed ? "opacity-80" : "text-[var(--boop-muted)]"}`}>{count}</span>
              </button>
            );
          })}
        </div>
      )}

      {phone ? (
        <>
          <BoardColumnPicker
            tabs={[
              ...columns.map((c) => ({ id: c.category.id, name: c.category.name, emoji: c.category.emoji, count: filtered ? c.visible.length : c.items.length })),
              { id: "done", name: "Done", emoji: "✓", count: done.length },
            ]}
            selected={currentPage}
            onSelect={scrollToPage}
          />
          <div
            ref={scrollerRef}
            data-board-scroller
            data-board-pager
            onScroll={onPagerScroll}
            className="board-pager board-row -mx-4 mt-3 flex items-start gap-2.5 overflow-x-auto px-4 pb-24"
          >
            {columns.map((col) => (
              <div key={col.category.id} data-page={col.category.id} id={`board-page-${col.category.id}`} role="tabpanel" aria-labelledby={`board-tab-${col.category.id}`} className="w-[calc(100%-24px)] flex-none">
                {renderColumn(col)}
              </div>
            ))}
            <div data-page="done" id="board-page-done" role="tabpanel" aria-labelledby="board-tab-done" className="w-[calc(100%-24px)] flex-none">
              <BoardDoneRail
                done={done}
                names={names}
                expanded
                page
                isOver={dragTarget?.kind === "done"}
                renderCard={renderCard}
                onToggle={() => undefined}
                onShowAll={onShowAllDone}
              />
            </div>
            {/* The last page needs room past it to snap to the same 16px edge as the others:
                24px (the peek) less the 10px gap. Not a snap point itself. */}
            <div aria-hidden="true" className="w-3.5 flex-none" style={{ scrollSnapAlign: "none" }} />
          </div>
          {canEdit && pageColumn && (
            <form
              className="fixed inset-x-0 bottom-0 z-20 bg-gradient-to-t from-[var(--boop-bg)] via-[var(--boop-bg)] to-transparent px-4 pt-3 pb-[max(12px,env(safe-area-inset-bottom))]"
              onSubmit={(e) => {
                e.preventDefault();
                const name = quickAdd.trim();
                if (!name) return;
                void addCard(pageColumn.category.id, name, "top");
                setQuickAdd("");
              }}
            >
              <div className="flex h-[52px] items-center gap-2 rounded-2xl bg-[var(--boop-card)] pl-4 pr-1.5 shadow-[var(--board-card-shadow)] focus-within:shadow-[var(--board-card-shadow),0_0_0_2px_var(--boop-accent)]">
                <Icon name="plus" className="h-5 w-5 flex-none text-[var(--boop-accent)]" />
                <input
                  value={quickAdd}
                  onChange={(e) => setQuickAdd(e.target.value)}
                  placeholder={`Add to ${pageColumn.category.name}`}
                  aria-label={`Add to ${pageColumn.category.name}`}
                  enterKeyHint="send"
                  className="min-w-0 flex-1 bg-transparent text-[16px] text-[var(--boop-ink)] outline-none placeholder:text-[var(--boop-dim)]"
                />
                <button
                  type="submit"
                  disabled={!quickAdd.trim()}
                  aria-label="Add card"
                  className="board-focus inline-flex h-11 w-11 flex-none items-center justify-center rounded-xl bg-[var(--boop-accent-soft)] text-[var(--boop-accent-ink)] disabled:opacity-50"
                >
                  <Icon name="arrowUp" className="h-5 w-5" />
                </button>
              </div>
            </form>
          )}
        </>
      ) : (
        <div
          ref={scrollerRef}
          data-board-scroller
          className="board-row -mx-4 flex items-stretch gap-3 overflow-x-auto px-4 pb-4"
        >
          {columns.map((col) => (
            <div key={col.category.id} className="flex w-64 flex-none flex-col self-start" style={{ maxHeight: "max(22rem, calc(100dvh - 15rem))" }}>
              {renderColumn(col)}
            </div>
          ))}
          {canEdit && (
            <div className="w-64 flex-none self-start rounded-2xl border border-dashed border-[var(--boop-line)] p-1.5">
              {addingColumn ? (
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    submitNewColumn();
                  }}
                  className="flex flex-col gap-2"
                >
                  <input
                    autoFocus
                    value={newColumn}
                    maxLength={MAX_CATEGORY_NAME_LENGTH}
                    onChange={(e) => setNewColumn(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Escape") {
                        setAddingColumn(false);
                        setNewColumn("");
                      }
                    }}
                    placeholder="Column name"
                    aria-label="New column name"
                    className="h-10 rounded-xl bg-[var(--boop-card)] px-3 text-[14px] font-semibold text-[var(--boop-ink)] outline-none shadow-[0_0_0_2px_var(--boop-accent)] placeholder:font-normal placeholder:text-[var(--boop-dim)]"
                  />
                  <div className="flex items-center gap-2">
                    <button type="submit" disabled={!newColumn.trim()} className="board-focus h-9 rounded-lg bg-[var(--boop-accent)] px-3 text-[14px] font-semibold text-white disabled:opacity-50 dark:text-[var(--boop-bg)]">
                      Add column
                    </button>
                    <span className="text-[13px] text-[var(--boop-muted)]">Esc to cancel</span>
                  </div>
                </form>
              ) : (
                <button
                  type="button"
                  onClick={() => setAddingColumn(true)}
                  className="board-focus flex h-9 w-full items-center gap-1.5 rounded-lg px-2 text-[14px] font-medium text-[var(--boop-muted)] hover:bg-[var(--boop-panel)] hover:text-[var(--boop-ink)]"
                >
                  <Icon name="plus" className="h-4 w-4" />
                  Add column
                </button>
              )}
            </div>
          )}
          <span className="flex-1" aria-hidden="true" />
          {/* Collapsed, the rail is pinned to the scroller's right edge (spec §9); expanded, it scrolls like a column. */}
          <div
            className={`flex flex-none flex-col ${doneExpanded ? "" : "sticky -right-4 z-[3] -mr-4 bg-[var(--boop-bg)] pr-4 pl-1"}`}
            style={{ minHeight: "22rem", maxHeight: "max(22rem, calc(100dvh - 15rem))" }}
          >
            <BoardDoneRail
              done={done}
              names={names}
              expanded={doneExpanded}
              isOver={dragTarget?.kind === "done"}
              renderCard={renderCard}
              onToggle={() => {
                const next = !doneExpanded;
                setDoneExpanded(next);
                writeStorage(doneKey(listId), next ? "1" : null);
              }}
              onShowAll={onShowAllDone}
            />
          </div>
        </div>
      )}

      {canEdit && undoable.length > 0 && (
        <div className="fixed inset-x-4 bottom-[calc(5rem+env(safe-area-inset-bottom))] z-30 mx-auto flex max-h-[50dvh] max-w-sm flex-col gap-2 overflow-y-auto sm:bottom-4">
          {completions.map(({ key, item }) => (
            <DoneToast
              key={key}
              cardKey={key}
              item={item}
              dismiss={dismissUndo}
              focusCard={focusCard}
              undo={() => { if (item) void markNotDone(item._id, "original"); }}
            />
          ))}
        </div>
      )}

      {menu && menuItem && (
        <BoardCardMenu
          title={menuItem.name}
          subtitle={menuColumn ? `In ${menuColumn.category.name}` : undefined}
          columns={columns.map((c) => ({ id: c.category.id, name: c.category.name, emoji: c.category.emoji, count: c.items.length }))}
          currentColumnId={menuColumn?.category.id ?? ""}
          anchor={menu.anchor}
          sheet={phone}
          canMoveToTop={!!menuColumn && menuColumn.items[0]?._id !== menuItem._id}
          onMove={(columnId) => {
            setMenu(null);
            void moveCard(menuItem._id, columnId, 0, "menu");
          }}
          onMoveToTop={() => {
            setMenu(null);
            if (menuColumn) void moveCard(menuItem._id, menuColumn.category.id, 0, "menu");
          }}
          onDone={() => {
            setMenu(null);
            void markDone(menuItem._id);
          }}
          onDetails={() => {
            setMenu(null);
            onOpenDetails(menuItem._id);
          }}
          onClose={() => {
            setMenu(null);
            focusCard(menuItem._id);
          }}
        />
      )}

      {confirmDelete && (
        <ConfirmDialog
          title={`Delete ‘${confirmDelete.category.name}’?`}
          message={
            confirmDelete.items.length === 0
              ? "It has no cards."
              : `Its ${confirmDelete.items.length} ${confirmDelete.items.length === 1 ? "card moves" : "cards move"} to No column.`
          }
          confirmLabel="Delete column"
          confirmVariant="danger"
          onConfirm={async () => {
            const col = confirmDelete;
            setConfirmDelete(null);
            try {
              await deleteCategory({ listId, categoryId: col.category.id });
              announce(`Deleted column ${col.category.name}.`);
            } catch (e) {
              showGlobalToast(errorText(e, "Couldn't delete the column. Try again."), "error");
            }
          }}
          onCancel={() => setConfirmDelete(null)}
        />
      )}
    </div>
  );
}
