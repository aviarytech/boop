/**
 * Done (spec §9). Collapsed it is a 56px rail stuck to the right edge: a check
 * badge, a vertical "Done 38" and up to three recent stampers. Expanded it is
 * a 256px column of the ten most recently checked cards. Both are drop targets.
 */

import type { ReactNode } from "react";
import { Icon } from "../ui/Icon";
import { AssigneeMark, type BoardCardItem } from "./BoardCard";
import { DONE_RAIL_LIMIT } from "./boardModel";

interface BoardDoneRailProps {
  done: BoardCardItem[];
  names: Record<string, string>;
  expanded: boolean;
  /** Phone: Done is a full page in the pager, never a rail. */
  page?: boolean;
  isOver: boolean;
  renderCard: (item: BoardCardItem, columnName: string) => ReactNode;
  onToggle: () => void;
  onShowAll: () => void;
}

export function BoardDoneRail({ done, names, expanded, page, isOver, renderCard, onToggle, onShowAll }: BoardDoneRailProps) {
  const count = done.length;

  if (!expanded && !page) {
    const stampers: string[] = [];
    for (const item of done) {
      if (item.checkedByDid && !stampers.includes(item.checkedByDid)) stampers.push(item.checkedByDid);
      if (stampers.length === 3) break;
    }
    return (
      <aside
        data-board-done
        aria-label="Done"
        className={`board-done sticky right-0 z-[3] flex w-14 flex-none flex-col items-center rounded-2xl bg-[var(--board-lane)] py-2 shadow-[-12px_0_12px_-8px_var(--boop-bg)] transition-[background-color,box-shadow] duration-150 ${isOver ? "is-over" : ""}`}
      >
        <button
          type="button"
          onClick={onToggle}
          aria-expanded={false}
          aria-label={`Done, ${count} ${count === 1 ? "card" : "cards"}. Show done cards`}
          className="board-focus flex flex-col items-center gap-2 rounded-xl px-1 py-1"
        >
          <span className="inline-flex h-9 w-9 items-center justify-center rounded-xl bg-[var(--boop-ink)] text-[var(--boop-card)]">
            <Icon name="check" className="h-4 w-4" strokeWidth={2.5} />
          </span>
          <span className="board-vertical text-[14px] text-[var(--boop-ink)] tabular-nums" style={{ fontWeight: 650 }}>
            Done <span className="font-medium text-[var(--boop-muted)]">{count}</span>
          </span>
        </button>
        <span className="flex-1" />
        <span className="flex flex-col items-center gap-2 pb-1" aria-hidden="true">
          {stampers.map((did) => (
            <AssigneeMark key={did} name={names[did] ?? "?"} size={28} />
          ))}
        </span>
      </aside>
    );
  }

  const shown = page ? done : done.slice(0, DONE_RAIL_LIMIT);
  return (
    <section
      data-board-done
      aria-labelledby="board-col-done"
      className={`board-done ${page ? "" : "sticky right-0 z-[3] w-64 shadow-[-12px_0_12px_-8px_var(--boop-bg)]"} flex min-h-0 flex-none flex-col rounded-2xl bg-[var(--board-lane)] px-1.5 pb-1.5 pt-1 transition-[background-color,box-shadow] duration-150 ${isOver ? "is-over" : ""}`}
    >
      <header className={`sticky top-0 flex flex-none items-center gap-1.5 pl-2 pr-0.5 ${page ? "h-11" : "h-10"}`}>
        <h2 id="board-col-done" className="flex items-center gap-1.5 text-[14px] text-[var(--boop-ink)]" style={{ fontWeight: 650 }}>
          <span className="inline-flex h-5 w-5 items-center justify-center rounded-md bg-[var(--boop-ink)] text-[var(--boop-card)]" aria-hidden="true">
            <Icon name="check" className="h-3 w-3" strokeWidth={3} />
          </span>
          Done
        </h2>
        <span className="rounded-full bg-[var(--boop-panel)] px-1.5 text-[12px] font-semibold leading-5 tabular-nums text-[var(--boop-muted)]">{count}</span>
        <span className="flex-1" />
        {!page && (
          <button
            type="button"
            onClick={onToggle}
            aria-expanded={true}
            aria-label="Collapse done"
            className="board-focus relative inline-flex h-7 w-7 items-center justify-center rounded-lg text-[var(--boop-muted)] before:absolute before:-inset-2 before:content-[''] hover:bg-[var(--boop-card)] hover:text-[var(--boop-ink)]"
          >
            <Icon name="arrowRight" className="h-4 w-4" />
          </button>
        )}
      </header>
      <ul data-board-cards aria-labelledby="board-col-done" className={`board-cards flex min-h-0 flex-col ${page ? "gap-2" : "flex-1 gap-1.5 overflow-y-auto overscroll-y-contain"} -mx-1 px-1 pt-0.5 pb-1`}>
        {shown.map((item) => renderCard(item, "Done"))}
        {count === 0 && (
          <li className="flex min-h-[76px] items-center justify-center rounded-xl border border-dashed border-[var(--boop-line)] px-4 text-center text-[13px] text-[var(--boop-muted)]">
            Nothing done yet. Drop a card here to finish it.
          </li>
        )}
      </ul>
      {!page && count > DONE_RAIL_LIMIT && (
        <button
          type="button"
          onClick={onShowAll}
          className="board-focus mt-1 flex h-9 flex-none items-center gap-1.5 rounded-lg px-2 text-[14px] font-medium text-[var(--boop-muted)] hover:bg-[var(--boop-card)] hover:text-[var(--boop-ink)]"
        >
          Show all {count}
        </button>
      )}
    </section>
  );
}
