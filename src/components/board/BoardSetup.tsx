/**
 * First-time setup (spec §1.2): shown when Board is picked on a list that still
 * uses the built-in grocery aisles. Starter columns are editable before saving.
 * "Create board" makes them the list's categories and files every open item in
 * the first column; nothing is guessed.
 */

import { useEffect, useId, useRef, useState, type MouseEvent } from "react";
import { Icon } from "../ui/Icon";
import { errorText } from "./errorText";
import { MAX_BOARD_COLUMNS, MAX_CATEGORY_NAME_LENGTH } from "../../lib/categories";

export interface StarterColumn {
  key: number;
  name: string;
  emoji: string;
}

/**
 * A tap on Remove this soon after the last one, and this close to where it landed, is
 * the tail of a double-tap: the next column's Remove has slid under the finger. Touch
 * and pen report each tap as a single click, so they need this; a mouse double-click
 * already says so with detail 2, and the keyboard has nothing sliding under it.
 */
export const REMOVE_GUARD_MS = 500;
// A finger drifts; the nearest other Remove is a chip width across or a 52 px row down.
export const REMOVE_GUARD_PX = 24;

// Read only from the Remove click handler, never while rendering.
const clickTime = () => Date.now();

const STARTER_COLUMNS: Omit<StarterColumn, "key">[] = [
  { emoji: "👋", name: "Waiting on me" },
  { emoji: "👀", name: "In review" },
  { emoji: "🔨", name: "In progress" },
  { emoji: "🗓️", name: "Planned" },
  { emoji: "⏸️", name: "Held" },
];

interface BoardSetupProps {
  canEdit: boolean;
  onCreate: (columns: { name: string; emoji: string }[]) => Promise<void>;
  onUseGrocery: () => void;
}

export function BoardSetup({ canEdit, onCreate, onUseGrocery }: BoardSetupProps) {
  const [columns, setColumns] = useState<StarterColumn[]>(() => STARTER_COLUMNS.map((c, key) => ({ ...c, key })));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const createRef = useRef<HTMLButtonElement>(null);
  const alertRef = useRef<HTMLParagraphElement>(null);
  // Set before the first await so an edit in the same tick as the click is refused too.
  const creating = useRef(false);
  // When and where the last tapped Remove landed, so a double-tap's second tap is ignored.
  const lastRemove = useRef({ at: -Infinity, x: 0, y: 0 });
  // The pointer behind the click about to arrive: "mouse", "touch", "pen", or "" for none.
  const removePointer = useRef("");
  const addRef = useRef<HTMLButtonElement>(null);
  const removeRefs = useRef(new Map<number, HTMLButtonElement>());
  // Where focus goes once a removed column has left the page: a column's key, or "add".
  const focusAfterRemove = useRef<number | "add" | null>(null);

  // A refused create leaves focus on the (re-enabled) Create board button and the
  // reason in view, rather than dropping focus to the page on a phone. If the person
  // has already put focus somewhere else, such as a column name, it stays there.
  useEffect(() => {
    if (!error || busy) return;
    const active = document.activeElement;
    if (!active || active === document.body || active === createRef.current) createRef.current?.focus();
    alertRef.current?.scrollIntoView({ block: "nearest" });
  }, [error, busy]);

  // While creating, the names and emoji keep focus and caret but take no input. Not
  // readOnly: WebKit treats a read-only field as not editable, so Backspace or Cmd+←
  // there would navigate Back in the middle of a create. A native listener, because
  // React's onBeforeInput doesn't see deletions. edit() refuses anything that gets past.
  const listRef = useRef<HTMLUListElement>(null);
  useEffect(() => {
    const list = listRef.current;
    if (!list) return;
    const block = (e: Event) => {
      if (creating.current && e.cancelable) e.preventDefault();
    };
    list.addEventListener("beforeinput", block);
    return () => list.removeEventListener("beforeinput", block);
  }, [canEdit]);

  const alertId = useId();
  // Any edit to the columns makes an earlier refusal stale, so it gives way to the form's own reason.
  // While Create board runs the columns are locked: the board is made from what was
  // sent, so an edit then would be dropped without a word.
  const edit = (change: (cols: StarterColumn[]) => StarterColumn[]) => {
    if (creating.current) return;
    setError(null);
    setColumns(change);
  };
  // Removing a column takes its button with it, so focus moves to the next column's
  // Remove button, else the previous one's, else Add column, never to the page.
  const remove = (key: number) => {
    const i = columns.findIndex((c) => c.key === key);
    focusAfterRemove.current = columns[i + 1]?.key ?? columns[i - 1]?.key ?? "add";
    edit((cols) => cols.filter((c) => c.key !== key));
  };
  useEffect(() => {
    const target = focusAfterRemove.current;
    if (target === null) return;
    focusAfterRemove.current = null;
    (target === "add" ? addRef.current : removeRefs.current.get(target))?.focus();
  }, [columns]);
  const update = (key: number, patch: Partial<StarterColumn>) =>
    edit((cols) => cols.map((c) => (c.key === key ? { ...c, ...patch } : c)));
  // The next column's Remove slides under the pointer, so a fast double-click would
  // remove two columns. Ignore the second click of a multi-click, and a tap that lands
  // where the last tapped Remove did within REMOVE_GUARD_MS.
  const onRemoveClick = (e: MouseEvent, key: number) => {
    const pointer = removePointer.current;
    removePointer.current = "";
    if (creating.current || e.detail > 1) return;
    if (e.detail > 0 && (pointer === "touch" || pointer === "pen")) {
      const now = clickTime();
      const last = lastRemove.current;
      const samePlace = Math.abs(e.clientX - last.x) <= REMOVE_GUARD_PX && Math.abs(e.clientY - last.y) <= REMOVE_GUARD_PX;
      if (samePlace && now - last.at < REMOVE_GUARD_MS) return;
      lastRemove.current = { at: now, x: e.clientX, y: e.clientY };
    }
    remove(key);
  };

  const cleaned = columns.map((c) => ({ name: c.name.trim(), emoji: c.emoji.trim() })).filter((c) => c.name);
  const names = cleaned.map((c) => c.name.toLowerCase());
  const duplicate = names.find((n, i) => names.indexOf(n) !== i);
  const reserved = names.includes("other");
  const problem = cleaned.length === 0
    ? "Add at least one column."
    : duplicate
      ? `Two columns are called “${duplicate}”.`
      : reserved
        ? "“Other” is reserved. Pick another name."
        : null;

  const create = async () => {
    if (problem || creating.current) return;
    creating.current = true;
    setBusy(true);
    setError(null);
    try {
      await onCreate(cleaned);
    } catch (e) {
      creating.current = false;
      setError(errorText(e, "Couldn't create the board. Try again."));
      setBusy(false);
    }
  };

  return (
    <section
      aria-labelledby="board-setup-title"
      className="max-w-2xl rounded-[22px] bg-[var(--boop-card)] p-6 shadow-[var(--board-card-shadow)] sm:p-8"
    >
      <h2
        id="board-setup-title"
        className="text-[var(--boop-ink)]"
        style={{ fontWeight: 760, fontVariationSettings: '"wdth" 86', fontSize: 28, letterSpacing: "-0.03em", lineHeight: 1.05 }}
      >
        Show this list as a board
      </h2>
      <p className="mt-2 text-[15px] text-[var(--boop-muted)]">Columns are this list's categories. Start with these, rename any time.</p>

      {canEdit ? (
        <>
          <ul ref={listRef} className="mt-5 flex flex-wrap gap-2" aria-label="Starter columns" aria-busy={busy || undefined}>
            {columns.map((col, i) => (
              <li key={col.key} className={`flex h-11 items-center gap-1 rounded-xl bg-[var(--boop-panel)] pl-2 pr-1 focus-within:shadow-[0_0_0_2px_var(--boop-accent)] ${busy ? "opacity-60" : ""}`}>
                <input
                  value={col.emoji}
                  onChange={(e) => update(col.key, { emoji: e.target.value })}
                  aria-readonly={busy || undefined}
                  aria-label={`Column ${i + 1} emoji`}
                  maxLength={8}
                  className="w-7 bg-transparent text-center text-[16px] outline-none"
                />
                <input
                  value={col.name}
                  onChange={(e) => update(col.key, { name: e.target.value })}
                  aria-readonly={busy || undefined}
                  aria-label={`Column ${i + 1} name`}
                  maxLength={MAX_CATEGORY_NAME_LENGTH}
                  size={Math.max(6, col.name.length)}
                  placeholder="Column name"
                  className="bg-transparent text-[15px] font-semibold text-[var(--boop-ink)] outline-none placeholder:font-normal placeholder:text-[var(--boop-dim)]"
                />
                <button
                  ref={(el) => {
                    if (el) removeRefs.current.set(col.key, el);
                    else removeRefs.current.delete(col.key);
                  }}
                  type="button"
                  onPointerDown={(e) => { removePointer.current = e.pointerType; }}
                  onClick={(e) => onRemoveClick(e, col.key)}
                  disabled={busy}
                  aria-label={`Remove ${col.name || `column ${i + 1}`}`}
                  className="board-focus inline-flex h-9 w-9 items-center justify-center rounded-lg text-[var(--boop-muted)] hover:bg-[var(--boop-card)] hover:text-[var(--boop-ink)]"
                >
                  <Icon name="x" className="h-3.5 w-3.5" />
                </button>
              </li>
            ))}
            {columns.length < MAX_BOARD_COLUMNS && (
              <li>
                <button
                  ref={addRef}
                  type="button"
                  onClick={() => edit((cols) => [...cols, { key: Math.max(-1, ...cols.map((c) => c.key)) + 1, name: "", emoji: "" }])}
                  disabled={busy}
                  className="board-focus inline-flex h-11 items-center gap-1.5 rounded-xl px-3 text-[15px] font-semibold text-[var(--boop-ink)] shadow-[inset_0_0_0_1px_var(--boop-line)] hover:bg-[var(--boop-panel)] disabled:opacity-50"
                >
                  <Icon name="plus" className="h-4 w-4" />
                  Column
                </button>
              </li>
            )}
          </ul>

          {(problem || error) && (
            <p ref={alertRef} id={alertId} role="alert" className="mt-4 text-[14px] text-[var(--danger-ink)]">{error ?? problem}</p>
          )}
          <div className={`${problem || error ? "mt-3" : "mt-6"} flex flex-wrap items-center gap-2.5`}>
            <button
              ref={createRef}
              type="button"
              aria-describedby={problem || error ? alertId : undefined}
              onClick={create}
              disabled={!!problem || busy}
              className="board-focus h-12 rounded-xl bg-[var(--boop-accent)] px-5 text-[16px] font-semibold text-white hover:bg-[var(--boop-accent-deep)] disabled:opacity-50 dark:text-[var(--boop-bg)]"
            >
              {busy ? "Creating…" : "Create board"}
            </button>
            <button
              type="button"
              onClick={onUseGrocery}
              disabled={busy}
              className="board-focus h-12 rounded-xl px-5 text-[16px] font-semibold text-[var(--boop-ink)] shadow-[inset_0_0_0_1px_var(--boop-line)] hover:bg-[var(--boop-panel)] disabled:opacity-50"
            >
              Use grocery aisles
            </button>
          </div>
          <p className="mt-4 text-[14px] text-[var(--boop-muted)]">
            Done is always there: checked items go to it. Items you put in an aisle keep it as a column; everything else, including items only sorted by name, starts in the first column.
          </p>
        </>
      ) : (
        <p className="mt-4 text-[14px] text-[var(--boop-muted)]">Only people who can edit this list can set up its columns.</p>
      )}
    </section>
  );
}
