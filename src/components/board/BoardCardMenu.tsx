/**
 * "Move to…" (spec §7.2): the accessible way to move a card. A 236px popover
 * anchored to the card's ⋯ on desktop, a bottom sheet on phones. Each column
 * has a 1–9 shortcut; the current one is marked and disabled. Moves from here
 * go to the top of the target column.
 */

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Icon } from "../ui/Icon";

export interface MenuColumn {
  id: string;
  name: string;
  emoji: string;
  count: number;
}

interface BoardCardMenuProps {
  title: string;
  subtitle?: string;
  columns: MenuColumn[];
  currentColumnId: string;
  anchor: DOMRect | null;
  sheet: boolean;
  canMoveToTop: boolean;
  onMove: (columnId: string) => void;
  onMoveToTop: () => void;
  onDone: () => void;
  onDetails: () => void;
  onClose: () => void;
}

const ROW = "flex w-full items-center gap-3 text-left text-[var(--boop-ink)] outline-none transition-colors hover:bg-[var(--boop-panel)] focus-visible:bg-[var(--boop-panel)] focus-visible:shadow-[inset_0_0_0_2px_var(--boop-accent)] disabled:cursor-default disabled:hover:bg-transparent";

export function BoardCardMenu({
  title,
  subtitle,
  columns,
  currentColumnId,
  anchor,
  sheet,
  canMoveToTop,
  onMove,
  onMoveToTop,
  onDone,
  onDetails,
  onClose,
}: BoardCardMenuProps) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);

  useLayoutEffect(() => {
    if (sheet || !anchor || !ref.current) return;
    const w = 236;
    const h = ref.current.offsetHeight;
    const left = Math.max(8, Math.min(anchor.right - w, window.innerWidth - w - 8));
    const below = anchor.bottom + 6;
    const top = below + h > window.innerHeight - 8 ? Math.max(8, anchor.top - h - 6) : below;
    // Measure-then-place needs the rendered height, so this has to run after layout.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setPos({ left, top });
  }, [anchor, sheet]);

  useEffect(() => {
    const first = ref.current?.querySelector<HTMLButtonElement>('[role="menuitem"]:not([disabled])');
    first?.focus();
    const onDown = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node)) onClose();
    };
    document.addEventListener("pointerdown", onDown, true);
    return () => document.removeEventListener("pointerdown", onDown, true);
  }, [onClose]);

  const onKeyDown = (e: React.KeyboardEvent) => {
    e.stopPropagation();
    const items = [...(ref.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not([disabled])') ?? [])];
    const at = items.indexOf(document.activeElement as HTMLButtonElement);
    if (e.key === "Escape") {
      e.preventDefault();
      onClose();
    } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const next = e.key === "ArrowDown" ? (at + 1) % items.length : (at - 1 + items.length) % items.length;
      items[next]?.focus();
    } else if (e.key === "Home" || e.key === "End") {
      e.preventDefault();
      items[e.key === "Home" ? 0 : items.length - 1]?.focus();
    } else if (e.key === "Tab") {
      e.preventDefault();
      onClose();
    } else if (/^[1-9]$/.test(e.key) && !e.metaKey && !e.ctrlKey && !e.altKey) {
      const col = columns[Number(e.key) - 1];
      if (col && col.id !== currentColumnId) {
        e.preventDefault();
        onMove(col.id);
      }
    } else if ((e.key === "T" || e.key === "t") && e.shiftKey && canMoveToTop) {
      e.preventDefault();
      onMoveToTop();
    } else if ((e.key === "x" || e.key === "X") && !e.ctrlKey && !e.metaKey && !e.altKey) {
      e.preventDefault();
      onDone();
    }
  };

  const rowH = sheet ? "min-h-[52px] px-4 text-[16px]" : "min-h-9 px-3 py-1.5 text-[14px]";
  const kbd = "ml-auto font-mono text-[11.5px] text-[var(--boop-dim)]";

  const body = (
    <div
      ref={ref}
      role="menu"
      aria-label={`Move ‘${title}’`}
      onKeyDown={onKeyDown}
      className={
        sheet
          ? "fixed inset-x-0 bottom-0 z-50 max-h-[85dvh] overflow-y-auto rounded-t-[22px] bg-[var(--boop-card)] pb-[max(12px,env(safe-area-inset-bottom))] shadow-[0_-12px_40px_-8px_oklch(0%_0_0/.35)] animate-slide-up"
          : "fixed z-50 max-h-[calc(100dvh-16px)] w-[236px] overflow-y-auto rounded-[14px] bg-[var(--boop-card)] py-1.5 shadow-[var(--board-lift-shadow)]"
      }
      style={sheet ? undefined : { left: pos?.left ?? -9999, top: pos?.top ?? -9999 }}
    >
      {sheet && (
        <div className="px-4 pt-2.5 pb-2">
          <div className="mx-auto mb-3 h-1 w-9 rounded-full bg-[var(--boop-line)]" aria-hidden="true" />
          <p className="text-[17px] font-semibold leading-tight text-[var(--boop-ink)]">Move ‘{title}’</p>
          {subtitle && <p className="mt-0.5 text-[13px] text-[var(--boop-muted)]">{subtitle}</p>}
        </div>
      )}
      <p className={`${sheet ? "px-4 pt-1 pb-1.5 text-[13px]" : "px-3 pt-1 pb-1 text-[12px]"} font-semibold text-[var(--boop-muted)]`}>Move to</p>
      {columns.map((col, i) => {
        const current = col.id === currentColumnId;
        return (
          <button
            key={col.id}
            type="button"
            role="menuitem"
            disabled={current}
            aria-disabled={current}
            aria-current={current ? "true" : undefined}
            onClick={() => onMove(col.id)}
            className={`${ROW} ${rowH} ${current ? "bg-[var(--boop-panel)]" : ""}`}
          >
            <span className="w-5 text-center" aria-hidden="true">{col.emoji}</span>
            <span className="min-w-0 flex-1 truncate">{col.name}</span>
            {current ? (
              <span className="text-[12.5px] font-medium text-[var(--boop-muted)]">Current</span>
            ) : sheet ? (
              <span className="text-[13px] tabular-nums text-[var(--boop-muted)]">{col.count}</span>
            ) : i < 9 ? (
              <kbd className={kbd} aria-hidden="true">{i + 1}</kbd>
            ) : null}
          </button>
        );
      })}
      <div className="my-1.5 h-px bg-[var(--boop-line)]" role="separator" />
      {canMoveToTop && (
        <button type="button" role="menuitem" onClick={onMoveToTop} className={`${ROW} ${rowH}`}>
          <Icon name="arrowUp" className="h-4 w-4 text-[var(--boop-muted)]" />
          Move to top
          {!sheet && <kbd className={kbd} aria-hidden="true">⇧T</kbd>}
        </button>
      )}
      <button type="button" role="menuitem" onClick={onDetails} className={`${ROW} ${rowH}`}>
        <Icon name="file" className="h-4 w-4 text-[var(--boop-muted)]" />
        Open details
        {!sheet && <kbd className={kbd} aria-hidden="true">↵</kbd>}
      </button>
      <div className="my-2 h-px bg-[var(--boop-line)]" role="separator" />
      <button type="button" role="menuitem" onClick={onDone} className={`${ROW} ${rowH} pointer-coarse:min-h-12`}>
        <Icon name="check" className="h-4 w-4 text-[var(--boop-muted)]" />
        Mark done
        {!sheet && <kbd className={kbd} aria-hidden="true">X</kbd>}
      </button>
      {sheet && (
        <div className="px-4 pt-2">
          <button
            type="button"
            onClick={onClose}
            className="board-focus h-12 w-full rounded-xl bg-[var(--boop-panel)] text-[16px] font-semibold text-[var(--boop-ink)]"
          >
            Cancel
          </button>
        </div>
      )}
    </div>
  );

  return createPortal(
    <>
      {sheet && <div className="fixed inset-0 z-40 bg-[oklch(0%_0_0/.35)]" aria-hidden="true" />}
      {body}
    </>,
    document.body
  );
}
