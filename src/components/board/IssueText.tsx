import { useLayoutEffect, useRef, useState } from "react";
import { IssueMarkdown } from "./IssueMarkdown";
import { showGlobalToast } from "../../lib/toast";

interface Props {
  label: string;
  value: string;
  placeholder?: string;
  multiline?: boolean;
  required?: boolean;
  readOnly: boolean;
  maxLength: number;
  onSave: (value: string) => Promise<unknown>;
}

// Keep the save callback from the start of the edit. Its snapshot is the
// revision the author actually saw, even if another editor changes the card.
export function IssueText({ label, value, placeholder, multiline, required, readOnly, maxLength, onSave }: Props) {
  const [draft, setDraft] = useState<string>();
  const [saving, setSaving] = useState(false);
  const [retry, setRetry] = useState<() => Promise<unknown>>();
  const mounted = useRef(true);
  const editButton = useRef<HTMLButtonElement>(null);
  const editor = useRef<HTMLTextAreaElement>(null);
  const keyboardSave = useRef(false);
  const pending = useRef<(() => Promise<unknown>) | null>(null);

  function commit(save = pending.current) {
    if (!save) return;
    pending.current = null;
    setSaving(true);
    save().then(() => {
      setDraft(undefined);
      setRetry(undefined);
    }).catch(() => {
      setRetry(() => save);
      if (!mounted.current) showGlobalToast("Couldn’t save the card edit.", "error");
    }).finally(() => setSaving(false));
  }

  // Back can unmount a focused textarea without a blur event.
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      const save = pending.current;
      pending.current = null;
      if (save) void save().catch(() => showGlobalToast("Couldn’t save the card edit.", "error"));
    };
  }, []);

  useLayoutEffect(() => {
    if (readOnly) pending.current = null;
  }, [readOnly]);

  // Ctrl/Command+Enter blurs the editor. Restore keyboard focus unless the
  // author already moved to another control while the save was pending.
  useLayoutEffect(() => {
    if (!keyboardSave.current || saving) return;
    keyboardSave.current = false;
    if (document.activeElement === document.body) (editButton.current ?? editor.current)?.focus();
  }, [draft, saving]);

  const start = useRef({ value, onSave });
  if (multiline && (readOnly || (draft === undefined && value.trim()))) {
    return (
      <div>
        <div className="mb-2 flex items-center justify-between text-sm font-semibold">
          <span>{label}</span>
          {!readOnly && (
            <button
              ref={editButton}
              type="button"
              aria-label={`Edit ${label.toLowerCase()}`}
              className="board-focus min-h-11 rounded-lg px-3 text-[var(--boop-accent-deep)] hover:bg-[var(--boop-panel)]"
              onClick={() => {
                start.current = { value, onSave };
                setDraft(value);
              }}
            >
              Edit
            </button>
          )}
        </div>
        {value.trim() ? <IssueMarkdown text={value} /> : <p className="text-[var(--boop-dim)]">{placeholder}</p>}
      </div>
    );
  }

  const text = draft ?? value;
  return (
    <div>
      <div className="grid">
        <span aria-hidden className="invisible col-start-1 row-start-1 whitespace-pre-wrap [overflow-wrap:anywhere]">{text || placeholder} </span>
        <textarea
          ref={editor}
          aria-label={label}
          autoFocus={multiline && draft !== undefined}
          placeholder={placeholder}
          readOnly={readOnly || saving}
          required={required}
          rows={1}
          maxLength={maxLength}
          value={text}
          className="col-start-1 row-start-1 h-full min-w-0 resize-none overflow-hidden rounded-md bg-transparent [font:inherit] [overflow-wrap:anywhere] placeholder:text-[var(--boop-dim)] read-write:hover:bg-[var(--boop-panel)] focus:outline-2 focus:outline-offset-4 focus:outline-[var(--boop-accent)]"
          onFocus={() => { if (draft === undefined) start.current = { value, onSave }; }}
          onChange={event => {
            if (readOnly || saving) return;
            const next = multiline ? event.target.value : event.target.value.replace(/[\r\n\u2028\u2029]+/g, " ");
            const cleaned = multiline ? next : next.trim();
            const original = start.current;
            pending.current = cleaned !== original.value && (!required || cleaned)
              ? () => original.onSave(cleaned) : null;
            setRetry(undefined);
            setDraft(next);
          }}
          onKeyDown={event => {
            if (event.key === "Enter" && !event.nativeEvent.isComposing && (!multiline || event.metaKey || event.ctrlKey)) {
              event.preventDefault();
              if (multiline) {
                if (draft === undefined || saving || retry) return;
                keyboardSave.current = true;
              }
              event.currentTarget.blur();
            }
          }}
          onBlur={() => {
            if (pending.current && !readOnly) commit();
            else if (!saving && !retry) setDraft(undefined);
          }}
        />
      </div>
      {retry && (
        <div role="alert" className="text-sm text-[var(--danger-ink)]">
          Couldn’t save.{" "}
          <button className="underline" onClick={() => commit(retry)} disabled={readOnly || saving}>Try again</button>
        </div>
      )}
    </div>
  );
}
