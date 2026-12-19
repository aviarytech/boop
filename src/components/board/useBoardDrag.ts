/**
 * Pointer drag for Board cards, with no library.
 *
 * Mouse/pen start after 4px of movement. Touch starts after a 300ms press that
 * moves less than 6px, so a normal swipe still scrolls the pager. While a drag
 * is live a fixed-position clone follows the pointer, the column under it is
 * found from live rects, and the insertion index comes from card midpoints
 * measured at drag start (so the slot opening up never feeds back into the
 * hit test). Esc, a pointercancel (the browser taking the gesture), a lost
 * pointerup and the window losing focus all cancel: only a real pointerup can
 * drop. On the phone pager, holding at the screen edge pages over one column at
 * a time, since the pager's scroll snap would undo a continuous scroll.
 * Keyboard and "Move to…" are the accessible paths; this is the pointer path only.
 */

import { useCallback, useEffect, useRef, useState } from "react";

export type DropTarget = { kind: "column"; columnId: string; index: number } | { kind: "done" };

export interface DragState {
  itemId: string;
  target: DropTarget | null;
}

interface Options {
  boardRef: React.RefObject<HTMLElement | null>;
  enabled: boolean;
  onDrop: (itemId: string, target: DropTarget) => void;
  onCancel: (itemId: string) => void;
  onStart?: (itemId: string) => void;
  /** A touch hold that never moved: open "Move to…" instead of dropping in place. */
  onLongPress?: (itemId: string, el: HTMLElement) => void;
}

const MOUSE_THRESHOLD = 4;
const TOUCH_HOLD_MS = 300;
const TOUCH_SLOP = 6;
const EDGE = 48;
const MAX_SPEED = 18;
/** How long the pointer rests at the pager's edge before it pages over, and between pages. */
const PAGE_DWELL_MS = 450;
const PAGE_REPEAT_MS = 700;

interface Pending {
  pointerId: number;
  itemId: string;
  el: HTMLElement;
  startX: number;
  startY: number;
  touch: boolean;
  timer?: number;
}

interface Live {
  pointerId: number;
  itemId: string;
  clone: HTMLElement;
  offsetX: number;
  offsetY: number;
  x: number;
  y: number;
  startX: number;
  startY: number;
  touch: boolean;
  moved: boolean;
  source: HTMLElement;
  /** Per column: each other card's vertical midpoint in list-content coordinates. */
  mids: Map<string, number[]>;
  raf?: number;
  /** Phone pager: when the pointer entered the edge zone, and on which side. */
  edgeSince?: number;
  edgeDir?: number;
  lastScrollLeft?: number;
  /** What scrolls the page vertically (on a phone, card lists don't scroll on their own). */
  page?: HTMLElement | null;
}

function columnEls(board: HTMLElement) {
  return [...board.querySelectorAll<HTMLElement>("[data-board-column]")];
}

function measure(board: HTMLElement, draggedId: string): Map<string, number[]> {
  const mids = new Map<string, number[]>();
  for (const column of columnEls(board)) {
    const list = column.querySelector<HTMLElement>("[data-board-cards]");
    const id = column.dataset.boardColumn!;
    if (!list) { mids.set(id, []); continue; }
    const top = list.getBoundingClientRect().top - list.scrollTop;
    mids.set(id, [...list.querySelectorAll<HTMLElement>("[data-card-id]")]
      .filter((card) => card.dataset.cardId !== draggedId)
      .map((card) => {
        const r = card.getBoundingClientRect();
        return r.top - top + r.height / 2;
      }));
  }
  return mids;
}

function contains(r: DOMRect, x: number, y: number) {
  return x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;
}

/** The nearest ancestor that scrolls vertically, else the document's scroller. */
function pageScroller(el: HTMLElement): HTMLElement | null {
  for (let n = el.parentElement; n; n = n.parentElement) {
    const y = getComputedStyle(n).overflowY;
    if ((y === "auto" || y === "scroll") && n.scrollHeight > n.clientHeight) return n;
  }
  return document.scrollingElement as HTMLElement | null;
}

/** Scrolls a snapping pager one page left or right of the page nearest its start edge. */
function pageOver(pager: HTMLElement, dir: number) {
  const pages = [...pager.querySelectorAll<HTMLElement>("[data-page]")];
  if (pages.length === 0) return;
  const origin = pager.getBoundingClientRect().left + (parseFloat(getComputedStyle(pager).paddingLeft) || 0);
  const lefts = pages.map((p) => p.getBoundingClientRect().left - origin + pager.scrollLeft);
  let current = 0;
  lefts.forEach((l, i) => { if (Math.abs(l - pager.scrollLeft) < Math.abs(lefts[current] - pager.scrollLeft)) current = i; });
  const next = Math.max(0, Math.min(pages.length - 1, current + dir));
  if (next === current) return;
  const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
  pager.scrollTo({ left: lefts[next], behavior: reduce ? "auto" : "smooth" });
}

export function useBoardDrag({ boardRef, enabled, onDrop, onCancel, onStart, onLongPress }: Options) {
  const [state, setState] = useState<DragState | null>(null);
  const pending = useRef<Pending | null>(null);
  const live = useRef<Live | null>(null);
  const suppressClick = useRef(false);
  const callbacks = useRef({ onDrop, onCancel, onStart, onLongPress });
  useEffect(() => {
    callbacks.current = { onDrop, onCancel, onStart, onLongPress };
  });

  const hitTest = useCallback((x: number, y: number): DropTarget | null => {
    const board = boardRef.current;
    const drag = live.current;
    if (!board || !drag) return null;
    const done = board.querySelector<HTMLElement>("[data-board-done]");
    if (done && contains(done.getBoundingClientRect(), x, y)) return { kind: "done" };
    for (const column of columnEls(board)) {
      if (!contains(column.getBoundingClientRect(), x, y)) continue;
      const id = column.dataset.boardColumn!;
      const list = column.querySelector<HTMLElement>("[data-board-cards]");
      const mids = drag.mids.get(id) ?? [];
      if (!list) return { kind: "column", columnId: id, index: 0 };
      const localY = y - (list.getBoundingClientRect().top - list.scrollTop);
      const index = mids.filter((m) => m < localY).length;
      return { kind: "column", columnId: id, index };
    }
    return null;
  }, [boardRef]);

  const teardown = useCallback(() => {
    const drag = live.current;
    if (drag) {
      if (drag.raf) cancelAnimationFrame(drag.raf);
      drag.clone.remove();
    }
    live.current = null;
    document.documentElement.style.removeProperty("cursor");
    setState(null);
  }, []);

  // The frame loop calls itself through a ref, so the callback can stay memoised.
  const tick = useRef<() => void>(() => undefined);
  const autoScroll = useCallback(() => {
    const drag = live.current;
    const board = boardRef.current;
    if (!drag || !board) return;
    const scroller = board.querySelector<HTMLElement>("[data-board-scroller]");
    let moved = false;
    if (scroller) {
      const r = scroller.getBoundingClientRect();
      const speed = drag.x < r.left + EDGE ? -(r.left + EDGE - drag.x) : drag.x > r.right - EDGE ? drag.x - (r.right - EDGE) : 0;
      if (scroller.dataset.boardPager !== undefined) {
        // Snap would pull a small scroll straight back, so page over after a dwell.
        const dir = Math.sign(speed);
        const now = performance.now();
        if (!dir) drag.edgeSince = undefined;
        else if (drag.edgeSince === undefined || drag.edgeDir !== dir) {
          drag.edgeSince = now;
          drag.edgeDir = dir;
        } else if (now - drag.edgeSince >= PAGE_DWELL_MS) {
          pageOver(scroller, dir);
          drag.edgeSince = now - PAGE_DWELL_MS + PAGE_REPEAT_MS;
        }
      } else if (speed) {
        scroller.scrollLeft += Math.sign(speed) * Math.min(MAX_SPEED, Math.abs(speed) / 2 + 2);
      }
      // A smooth page-over keeps moving after this frame: re-hit-test while it does.
      if (scroller.scrollLeft !== drag.lastScrollLeft) {
        drag.lastScrollLeft = scroller.scrollLeft;
        moved = true;
      }
    }
    for (const list of board.querySelectorAll<HTMLElement>("[data-board-cards]")) {
      const r = list.getBoundingClientRect();
      if (drag.x < r.left || drag.x > r.right) continue;
      const speed = drag.y < r.top + EDGE && drag.y > r.top - EDGE ? -(r.top + EDGE - drag.y) : drag.y > r.bottom - EDGE && drag.y < r.bottom + EDGE ? drag.y - (r.bottom - EDGE) : 0;
      if (speed && list.scrollHeight > list.clientHeight) {
        list.scrollTop += Math.sign(speed) * Math.min(MAX_SPEED, Math.abs(speed) / 2 + 2);
        moved = true;
      }
    }
    // No card list scrolled: scroll the page when the pointer is near the top or bottom of the screen.
    if (!moved) {
      if (drag.page === undefined) drag.page = pageScroller(board);
      const page = drag.page;
      if (page) {
        const r = page === document.scrollingElement ? { top: 0, bottom: window.innerHeight } : page.getBoundingClientRect();
        const top = Math.max(r.top, 0);
        const bottom = Math.min(r.bottom, window.innerHeight);
        const speed = drag.y < top + EDGE ? -(top + EDGE - drag.y) : drag.y > bottom - EDGE ? drag.y - (bottom - EDGE) : 0;
        if (speed) {
          const before = page.scrollTop;
          page.scrollTop += Math.sign(speed) * Math.min(MAX_SPEED, Math.abs(speed) / 2 + 2);
          if (page.scrollTop !== before) moved = true;
        }
      }
    }
    if (moved) {
      const target = hitTest(drag.x, drag.y);
      setState((s) => (s ? { ...s, target } : s));
    }
    drag.raf = requestAnimationFrame(() => tick.current());
  }, [boardRef, hitTest]);
  useEffect(() => {
    tick.current = autoScroll;
  }, [autoScroll]);

  const begin = useCallback((p: Pending, x: number, y: number) => {
    const board = boardRef.current;
    if (!board) return;
    const rect = p.el.getBoundingClientRect();
    const clone = p.el.cloneNode(true) as HTMLElement;
    clone.removeAttribute("data-card-id");
    clone.removeAttribute("id");
    clone.querySelectorAll("[id]").forEach((n) => n.removeAttribute("id"));
    clone.inert = true; // Raised links in the copy must never receive the release.
    clone.setAttribute("aria-hidden", "true");
    clone.classList.add("board-lift");
    clone.classList.remove("is-source");
    Object.assign(clone.style, { width: `${rect.width}px`, left: `${rect.left}px`, top: `${rect.top}px` });
    document.body.appendChild(clone);
    document.documentElement.style.cursor = "grabbing";
    live.current = {
      pointerId: p.pointerId,
      itemId: p.itemId,
      clone,
      offsetX: x - rect.left,
      offsetY: y - rect.top,
      x,
      y,
      startX: p.startX,
      startY: p.startY,
      touch: p.touch,
      moved: false,
      source: p.el,
      mids: measure(board, p.itemId),
    };
    suppressClick.current = true;
    pending.current = null;
    try { navigator.vibrate?.(10); } catch { /* not supported */ }
    callbacks.current.onStart?.(p.itemId);
    setState({ itemId: p.itemId, target: hitTest(x, y) });
    live.current.raf = requestAnimationFrame(autoScroll);
  }, [boardRef, hitTest, autoScroll]);

  // After Escape or a touch hold, a click can arrive well after the drag ends.
  // Only a new press starts a new gesture. Keyboard activation has no click count.
  const onPointerDownCapture = useCallback(() => {
    if (!live.current) suppressClick.current = false;
  }, []);
  const onClickCapture = useCallback((event: React.MouseEvent) => {
    if (suppressClick.current && event.detail > 0) {
      event.preventDefault();
      event.stopPropagation();
    }
  }, []);

  const cancel = useCallback(() => {
    if (pending.current?.timer) clearTimeout(pending.current.timer);
    pending.current = null;
    const drag = live.current;
    if (!drag) return false;
    teardown();
    callbacks.current.onCancel(drag.itemId);
    return true;
  }, [teardown]);

  useEffect(() => {
    if (!enabled) return;
    const onMove = (e: PointerEvent) => {
      const p = pending.current;
      if (p && e.pointerId === p.pointerId) {
        const dist = Math.hypot(e.clientX - p.startX, e.clientY - p.startY);
        if (p.touch) {
          if (dist > TOUCH_SLOP) {
            clearTimeout(p.timer);
            pending.current = null;
            suppressClick.current = true;
          }
        } else if (dist >= MOUSE_THRESHOLD) {
          begin(p, e.clientX, e.clientY);
        }
      }
      const drag = live.current;
      if (drag && e.pointerId === drag.pointerId) {
        // No button held means the pointerup went somewhere we never heard it.
        if (e.buttons === 0) {
          cancel();
          return;
        }
        e.preventDefault();
        if (Math.hypot(e.clientX - drag.startX, e.clientY - drag.startY) > TOUCH_SLOP) drag.moved = true;
        drag.x = e.clientX;
        drag.y = e.clientY;
        drag.clone.style.left = `${e.clientX - drag.offsetX}px`;
        drag.clone.style.top = `${e.clientY - drag.offsetY}px`;
        const target = hitTest(e.clientX, e.clientY);
        setState((s) => (s && JSON.stringify(s.target) !== JSON.stringify(target) ? { ...s, target } : s));
      }
    };
    const onUp = (e: PointerEvent) => {
      const p = pending.current;
      if (p && e.pointerId === p.pointerId) {
        clearTimeout(p.timer);
        pending.current = null;
      }
      const drag = live.current;
      if (!drag || e.pointerId !== drag.pointerId) return;
      const target = hitTest(e.clientX, e.clientY);
      const itemId = drag.itemId;
      const longPress = drag.touch && !drag.moved && callbacks.current.onLongPress;
      const source = drag.source;
      teardown();
      if (longPress) callbacks.current.onLongPress!(itemId, source);
      else if (target) callbacks.current.onDrop(itemId, target);
      else callbacks.current.onCancel(itemId);
    };
    // The browser took the gesture (a pan, a system swipe, a call): never a drop.
    const onCancelPointer = (e: PointerEvent) => {
      const p = pending.current;
      if (p && e.pointerId === p.pointerId) {
        clearTimeout(p.timer);
        pending.current = null;
      }
      const drag = live.current;
      if (!drag || e.pointerId !== drag.pointerId) return;
      cancel();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && live.current) {
        e.preventDefault();
        e.stopPropagation();
        cancel();
      }
    };
    const onLoseFocus = () => {
      if (document.visibilityState === "visible" && document.hasFocus()) return;
      cancel();
    };
    const onBlur = () => {
      cancel();
    };
    // Once a touch drag is live the page must not scroll under it.
    const onTouchMove = (e: TouchEvent) => { if (live.current) e.preventDefault(); };
    window.addEventListener("pointermove", onMove, { passive: false });
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onCancelPointer);
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("touchmove", onTouchMove, { passive: false });
    window.addEventListener("blur", onBlur);
    document.addEventListener("visibilitychange", onLoseFocus);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onCancelPointer);
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("touchmove", onTouchMove);
      window.removeEventListener("blur", onBlur);
      document.removeEventListener("visibilitychange", onLoseFocus);
    };
  }, [enabled, begin, hitTest, teardown, cancel]);

  useEffect(() => () => { teardown(); }, [teardown]);

  /** Attach to a card's onPointerDown. The checkbox and menu opt out. */
  const onPointerDown = useCallback((itemId: string, e: React.PointerEvent<HTMLElement>) => {
    if (!enabled || live.current) return;
    if (e.button !== 0) return;
    if ((e.target as HTMLElement).closest("[data-no-drag]")) return;
    const el = e.currentTarget;
    const touch = e.pointerType === "touch";
    const p: Pending = { pointerId: e.pointerId, itemId, el, startX: e.clientX, startY: e.clientY, touch };
    if (touch) p.timer = window.setTimeout(() => { if (pending.current === p) begin(p, p.startX, p.startY); }, TOUCH_HOLD_MS);
    pending.current = p;
  }, [enabled, begin]);

  return { state, onPointerDown, onPointerDownCapture, onClickCapture, cancel };
}
