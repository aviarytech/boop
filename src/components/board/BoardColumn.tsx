/**
 * A Board column (spec §5, §8, §11): sticky header, its own scrolling card
 * list with a bottom fade, the drop slot, the composer and "Add card".
 */

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Icon } from "../ui/Icon";
import { CategoryHeaderMenu } from "../CategoryHeaderMenu";
import type { Category } from "../../lib/categories";
import { BoardComposer } from "./BoardComposer";
import type { BoardCardItem } from "./BoardCard";

export type ComposerPlace = "top" | "bottom";

interface BoardColumnProps {
  category: Category;
  items: BoardCardItem[];
  visible: BoardCardItem[];
  filtered: boolean;
  /** "No column": no menu, no rename. */
  protectedColumn: boolean;
  isFirst: boolean;
  isLast: boolean;
  canEdit: boolean;
  phone: boolean;
  /** The id of the card being dragged or carried by keyboard, if any. */
  movingId: string | null;
  /** Where the slot opens, counted among visible cards other than the moving one. */
  slotIndex: number | null;
  isOver: boolean;
  composer: ComposerPlace | null;
  renderCard: (item: BoardCardItem, columnName: string) => ReactNode;
  onOpenComposer: (place: ComposerPlace) => void;
  onCloseComposer: () => void;
  onAdd: (name: string, place: ComposerPlace) => void;
  onRename: (name: string) => void;
  onSetEmoji: (emoji: string) => void;
  onMoveColumn: (direction: "up" | "down") => void;
  onDelete: () => void;
  haptic: (style?: "light" | "medium" | "heavy") => void;
}

export function BoardColumn({
  category,
  items,
  visible,
  filtered,
  protectedColumn,
  isFirst,
  isLast,
  canEdit,
  phone,
  movingId,
  slotIndex,
  isOver,
  composer,
  renderCard,
  onOpenComposer,
  onCloseComposer,
  onAdd,
  onRename,
  onSetEmoji,
  onMoveColumn,
  onDelete,
  haptic,
}: BoardColumnProps) {
  const [editing, setEditing] = useState(false);
  const listRef = useRef<HTMLUListElement>(null);
  const [fade, setFade] = useState(false);
  const headingId = `board-col-${category.id}`;

  const updateFade = useCallback(() => {
    const el = listRef.current;
    if (!el || phone) return setFade(false);
    setFade(el.scrollHeight - el.clientHeight - el.scrollTop > 2);
  }, [phone]);

  useEffect(() => {
    // The fade depends on measured overflow, which only exists after render.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    updateFade();
    const el = listRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(updateFade);
    ro.observe(el);
    return () => ro.disconnect();
  }, [updateFade, visible.length, composer]);

  const noMatches = filtered && items.length > 0 && visible.length === 0;
  const slot = <li key="__slot" className="board-slot flex-none" aria-hidden="true" />;

  const cards: ReactNode[] = [];
  let n = 0;
  for (const item of visible) {
    if (item._id !== movingId) {
      if (slotIndex === n) cards.push(slot);
      n += 1;
    }
    cards.push(renderCard(item, category.name));
  }
  if (slotIndex !== null && slotIndex >= n) cards.push(slot);

  return (
    <section
      data-board-column={category.id}
      aria-labelledby={headingId}
      className={`board-column flex min-h-0 flex-col rounded-2xl bg-[var(--board-lane)] px-1.5 pb-1.5 pt-1 transition-[background-color,box-shadow] duration-150 ${isOver ? "is-over" : ""} ${noMatches ? "self-start" : ""}`}
    >
      <header className={`sticky top-0 z-[2] flex flex-none items-center gap-1.5 pl-2 pr-0.5 ${phone ? "h-11" : "h-10"}`}>
        {!editing && (
          <h2 id={headingId} className="flex min-w-0 items-center gap-1.5 text-[14px] text-[var(--boop-ink)]" style={{ fontWeight: 650 }}>
            <span className="text-[16px] leading-none" aria-hidden="true">{category.emoji}</span>
            <span className="truncate">{category.name}</span>
          </h2>
        )}
        {!editing && (
          <span
            className="flex-none rounded-full bg-[var(--boop-panel)] px-1.5 text-[12px] font-semibold leading-5 tabular-nums text-[var(--boop-muted)]"
            aria-label={filtered ? `${visible.length} of ${items.length} cards` : `${items.length} ${items.length === 1 ? "card" : "cards"}`}
          >
            {filtered ? `${visible.length} of ${items.length}` : items.length}
          </span>
        )}
        <span className={editing ? "hidden" : "flex-1"} />
        {canEdit && !editing && (
          <button
            type="button"
            onClick={() => {
              haptic("light");
              onOpenComposer("top");
            }}
            aria-label={`Add card to ${category.name}`}
            data-llm-label="Add"
            className="board-focus relative inline-flex h-7 w-7 flex-none items-center justify-center rounded-lg text-[var(--boop-muted)] transition-colors before:absolute before:-inset-2 before:content-[''] hover:bg-[var(--boop-card)] hover:text-[var(--boop-ink)]"
          >
            <Icon name="plus" className="h-4 w-4" />
          </button>
        )}
        {canEdit && !protectedColumn && (
          <div className={editing ? "flex flex-1 items-center" : "flex-none"}>
            <CategoryHeaderMenu
              variant="board"
              category={category}
              itemCount={items.length}
              isFirst={isFirst}
              isLast={isLast}
              haptic={haptic}
              onRename={onRename}
              onSetEmoji={onSetEmoji}
              onMove={onMoveColumn}
              onDelete={onDelete}
              onEditingChange={setEditing}
            />
          </div>
        )}
      </header>

      {noMatches ? (
        <p className="px-2 pb-2 text-[13px] text-[var(--boop-muted)]">No matches</p>
      ) : (
        <>
          <ul
            ref={listRef}
            data-board-cards
            // A scrolling list is a tab stop in Chrome; the cards' roving focus is the only one.
            tabIndex={-1}
            onScroll={updateFade}
            aria-labelledby={headingId}
            className={`board-cards flex min-h-0 flex-col ${phone ? "gap-2" : "flex-1 gap-1.5 overflow-y-auto"} -mx-1 px-1 pt-0.5 pb-1 ${fade ? "has-fade" : ""}`}
          >
            {composer === "top" && (
              <li className="flex-none">
                <BoardComposer columnName={category.name} onAdd={(name) => onAdd(name, "top")} onClose={onCloseComposer} />
              </li>
            )}
            {cards}
            {items.length === 0 && slotIndex === null && !composer && (
              <li className="flex min-h-[76px] items-center justify-center rounded-xl border border-dashed border-[var(--boop-line)] px-4 text-center text-[13px] text-[var(--boop-muted)]">
                Nothing here. Drag a card in or press +
              </li>
            )}
            {composer === "bottom" && (
              <li className="flex-none">
                <BoardComposer columnName={category.name} onAdd={(name) => onAdd(name, "bottom")} onClose={onCloseComposer} />
              </li>
            )}
          </ul>
          {canEdit && !phone && composer === null && (
            <button
              type="button"
              onClick={() => onOpenComposer("bottom")}
              className="board-focus mt-1 flex h-9 flex-none items-center gap-1.5 rounded-lg px-2 text-[14px] font-medium text-[var(--boop-muted)] hover:bg-[var(--boop-card)] hover:text-[var(--boop-ink)]"
            >
              <Icon name="plus" className="h-4 w-4" />
              Add card
            </button>
          )}
        </>
      )}
    </section>
  );
}
