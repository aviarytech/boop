import { useLayoutEffect, useRef, useState } from "react";
import { isValidDueDate } from "../../../convex/lib/itemFields";
import { localDateValue, localMidnight } from "../../lib/localDate";

interface Props {
  timestamp?: number;
  disabled: boolean;
  className: string;
  onChange: (fields: { dueDate: number } | { clearDueDate: true }) => void;
}

export function IssueDueDate({ timestamp, disabled, className, onChange }: Props) {
  const input = useRef<HTMLInputElement>(null);
  const [invalid, setInvalid] = useState(false);
  const value = localDateValue(timestamp);
  // A native date input emits intermediate years and months while typing.
  // Leave its segments under browser control until focus leaves the field.
  const edit = useRef<{ value: string; onChange: Props["onChange"] } | null>(null);

  function finish(el: HTMLInputElement) {
    const start = edit.current;
    edit.current = null;
    if (!start || el.disabled) return;
    const next = el.value;
    const date = localMidnight(next);
    if (!el.validity.valid || (next && (!isValidDueDate(date) || localDateValue(date) !== next))) {
      return false;
    }
    if (next === start.value) return;
    start.onChange(next ? { dueDate: date } : { clearDueDate: true });
    return true;
  }

  useLayoutEffect(() => {
    const el = input.current!;
    return () => { finish(el); }; // Back may unmount without blur.
  }, []);

  useLayoutEffect(() => {
    if (disabled) edit.current = null;
    if (!edit.current) input.current!.value = value;
  }, [disabled, value]);

  return (
    <div className="min-w-0">
      <input ref={input} type="date" aria-label="Due date" className={className} disabled={disabled}
        min="2000-01-01" max="9999-12-31"
        onChange={() => {
          edit.current ??= { value, onChange };
          setInvalid(false);
        }}
        onKeyDown={event => {
          if (event.key === "Enter") {
            event.preventDefault();
            event.currentTarget.blur();
          }
        }}
        onBlur={event => {
          const saved = finish(event.currentTarget);
          setInvalid(saved === false);
          if (!saved) event.currentTarget.value = value;
        }} />
      {invalid && <span role="alert" className="text-xs text-[var(--danger-ink)]">Enter a complete date from 2000 to 9999.</span>}
    </div>
  );
}
