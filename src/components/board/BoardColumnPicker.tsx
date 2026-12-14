/**
 * Phone only (spec §10): a chip strip that works as a tablist over the pager.
 * Arrow keys move between chips; the selected chip is ink on card.
 */

import { useEffect, useRef } from "react";

export interface PickerTab {
  id: string;
  name: string;
  emoji: string;
  count: number;
}

interface BoardColumnPickerProps {
  tabs: PickerTab[];
  selected: string;
  onSelect: (id: string) => void;
}

export function BoardColumnPicker({ tabs, selected, onSelect }: BoardColumnPickerProps) {
  const ref = useRef<HTMLDivElement>(null);

  // Scroll only the strip. scrollIntoView also pulls the page up to the tabs.
  useEffect(() => {
    const strip = ref.current;
    const chip = strip?.querySelector<HTMLElement>(`[data-tab="${CSS.escape(selected)}"]`);
    if (!strip || !chip) return;
    const bounds = strip.getBoundingClientRect();
    const tab = chip.getBoundingClientRect();
    const inset = parseFloat(getComputedStyle(strip).paddingLeft);
    const left = tab.left - bounds.left - inset;
    const right = tab.right - bounds.right + inset;
    if (left < 0) strip.scrollLeft += left;
    else if (right > 0) strip.scrollLeft += right;
  }, [selected]);

  const onKeyDown = (e: React.KeyboardEvent) => {
    const at = tabs.findIndex((t) => t.id === selected);
    let next = -1;
    if (e.key === "ArrowRight") next = Math.min(tabs.length - 1, at + 1);
    else if (e.key === "ArrowLeft") next = Math.max(0, at - 1);
    else if (e.key === "Home") next = 0;
    else if (e.key === "End") next = tabs.length - 1;
    if (next < 0) return;
    e.preventDefault();
    onSelect(tabs[next].id);
    ref.current?.querySelector<HTMLElement>(`[data-tab="${CSS.escape(tabs[next].id)}"]`)?.focus();
  };

  return (
    <div
      ref={ref}
      role="tablist"
      aria-label="Columns"
      onKeyDown={onKeyDown}
      className="board-row -mx-4 flex gap-2 overflow-x-auto px-4 pb-1 [scrollbar-width:none]"
    >
      {tabs.map((tab) => {
        const active = tab.id === selected;
        return (
          <button
            key={tab.id}
            type="button"
            role="tab"
            data-tab={tab.id}
            id={`board-tab-${tab.id}`}
            aria-selected={active}
            aria-controls={`board-page-${tab.id}`}
            tabIndex={active ? 0 : -1}
            onClick={() => onSelect(tab.id)}
            className={`board-focus inline-flex h-11 flex-none items-center gap-1.5 rounded-full px-3.5 text-[15px] font-medium transition-colors ${
              active
                ? "bg-[var(--boop-ink)] text-[var(--boop-card)]"
                : "bg-[var(--boop-card)] text-[var(--boop-ink)] shadow-[inset_0_0_0_1px_var(--boop-line)]"
            }`}
          >
            <span aria-hidden="true">{tab.emoji}</span>
            {tab.name}
            <span className={`tabular-nums ${active ? "opacity-80" : "text-[var(--boop-muted)]"}`}>{tab.count}</span>
          </button>
        );
      })}
    </div>
  );
}
