/**
 * Inline add-card textarea (spec §8). Enter adds and stays open for the next
 * card, Shift+Enter is a newline, Esc closes.
 */

import { useEffect, useRef, useState } from "react";

interface BoardComposerProps {
  columnName: string;
  onAdd: (name: string) => void;
  onClose: () => void;
}

export function BoardComposer({ columnName, onAdd, onClose }: BoardComposerProps) {
  const [value, setValue] = useState("");
  const ref = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    ref.current?.focus();
  }, []);

  const submit = () => {
    const name = value.trim();
    if (!name) return;
    onAdd(name);
    setValue("");
    ref.current?.focus();
  };

  return (
    <div className="rounded-xl bg-[var(--boop-card)] p-2 shadow-[var(--board-card-shadow),0_0_0_2px_var(--boop-accent)]">
      <textarea
        ref={ref}
        rows={2}
        value={value}
        maxLength={500}
        placeholder="Add card"
        aria-label={`New card in ${columnName}`}
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault();
            submit();
          } else if (e.key === "Escape") {
            e.preventDefault();
            onClose();
          }
        }}
        className="block w-full resize-none bg-transparent px-1 text-[16px] leading-[1.3] text-[var(--boop-ink)] outline-none placeholder:text-[var(--boop-dim)] sm:text-[14.5px]"
      />
      <div className="mt-1.5 flex items-center gap-1.5">
        <button
          type="button"
          onClick={submit}
          disabled={!value.trim()}
          className="board-focus h-8 rounded-lg bg-[var(--boop-accent)] px-3 text-[13px] font-semibold text-white disabled:opacity-50 dark:text-[var(--boop-bg)]"
        >
          Add
        </button>
        <button
          type="button"
          onClick={onClose}
          className="board-focus h-8 rounded-lg px-3 text-[13px] font-semibold text-[var(--boop-muted)] hover:bg-[var(--boop-panel)] hover:text-[var(--boop-ink)]"
        >
          Cancel
        </button>
      </div>
    </div>
  );
}
