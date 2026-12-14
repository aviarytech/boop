/**
 * One card on the Board (spec §6). The body is a button labelled with the
 * whole card ("<title>. In review. Assigned to Loupe. Due today."), stretched
 * over the card so a click anywhere opens details. The checkbox, link chip and
 * ⋯ sit above the stretch and keep their own targets. In-card controls are
 * tabIndex -1: the board has one roving tab stop (§7.3), and X / M reach them.
 */

import { memo, useEffect, useState } from "react";
import { columnTiming } from "../../../shared/boardCard";
import { Icon } from "../ui/Icon";
import { Stamp } from "../Stamp";
import { cardStatus, cardLabel, dueChip, linkChip, assigneesOf, type BoardItem } from "./boardModel";

export type Density = "comfortable" | "compact";

/** A tag as a card shows it: its name and its colour dot. */
export interface CardTag {
  id: string;
  name: string;
  color: string;
}

export interface BoardCardItem extends BoardItem {
  checkedByDid?: string;
  _localKey?: string;
}

export function AssigneeMarks({ dids, names, max = 2, size = 22 }: { dids: string[]; names: Record<string, string>; max?: number; size?: number }) {
  if (dids.length === 0) return null;
  const shown = dids.slice(0, max);
  const extra = dids.length - shown.length;
  return (
    <span className="flex flex-none items-center" aria-hidden="true">
      {shown.map((did, i) => (
        <AssigneeMark key={did} name={names[did] ?? "?"} size={size} overlap={i > 0} />
      ))}
      {extra > 0 && (
        <span className="-ml-1 inline-flex items-center justify-center rounded-full bg-[var(--boop-panel)] px-1 text-[11px] font-semibold tabular-nums text-[var(--boop-muted)] ring-1 ring-[var(--boop-line)]" style={{ height: size, minWidth: size }}>
          +{extra}
        </span>
      )}
    </span>
  );
}

/**
 * Stamp grammar: a person is a round mark (accent-soft fill, accent ring); an
 * agent is a square, radius 5, agent-ink ring. Users carry no agent flag yet,
 * so every assignee renders as a person until one exists.
 */
export function AssigneeMark({ name, kind = "person", size = 22, overlap }: { name: string; kind?: "person" | "agent"; size?: number; overlap?: boolean }) {
  const initial = (name.trim()[0] ?? "?").toUpperCase();
  return (
    <span
      title={name}
      className={`inline-flex flex-none items-center justify-center text-[11px] font-bold ${overlap ? "-ml-1" : ""} ${
        kind === "agent"
          ? "rounded-[5px] bg-[var(--boop-card)] text-[var(--boop-agent)] shadow-[inset_0_0_0_1.6px_var(--boop-agent)]"
          : "rounded-full bg-[var(--boop-accent-soft)] text-[var(--boop-accent-ink)] shadow-[inset_0_0_0_1.6px_var(--boop-accent)]"
      }`}
      style={{ width: size, height: size }}
    >
      {initial}
    </span>
  );
}

const CHIP = "inline-flex h-5 items-center gap-1 rounded-md px-1.5 text-[12px] font-medium tabular-nums whitespace-nowrap";

interface BoardCardProps {
  item: BoardCardItem;
  columnName: string;
  needsLabel: string;
  names: Record<string, string>;
  progress?: { done: number; total: number };
  /** The card's tags, resolved to names (stable array per item, so memo holds). */
  tags?: CardTag[];
  density: Density;
  /** This card holds the board's single tab stop. */
  tabbable: boolean;
  isSource?: boolean;
  isPicked?: boolean;
  menuOpen?: boolean;
  canEdit: boolean;
  now: number;
  onPointerDown?: (e: React.PointerEvent<HTMLElement>) => void;
  onOpen: () => void;
  onToggleDone: () => void;
  onMenu?: (anchor: HTMLElement) => void;
  onKeyDown?: (e: React.KeyboardEvent<HTMLButtonElement>) => void;
  onFocus?: () => void;
  onBlur?: () => void;
  /** Play the stamp-down once (the card was marked done in this session). */
  stampFresh?: boolean;
}

export const BoardCard = memo(function BoardCard({
  item,
  columnName,
  needsLabel,
  names,
  progress,
  tags,
  density,
  tabbable,
  isSource,
  isPicked,
  menuOpen,
  canEdit,
  now,
  onPointerDown,
  onOpen,
  onToggleDone,
  onMenu,
  onKeyDown,
  onFocus,
  onBlur,
  stampFresh,
}: BoardCardProps) {
  const assignees = assigneesOf(item);
  const assigneeNames = assignees.map((did) => names[did] ?? "someone");
  const tagList = tags ?? [];
  const label = cardLabel(item, columnName, assigneeNames, progress && progress.total > 0 ? progress : undefined, now, tagList.map((t) => t.name));
  // Only recent cards need a faster clock than the board's minute refresh.
  const [tick, setTick] = useState(() => Date.now());
  const entered = columnTiming(item).columnEnteredAt;
  useEffect(() => {
    if (item.checked) return;
    const current = Date.now();
    const elapsed = Math.max(0, current - entered);
    if (elapsed >= 3_600_000) return;
    const unit = elapsed < 60_000 ? 1000 : 60_000;
    const timer = window.setTimeout(() => setTick(Date.now()), unit - elapsed % unit);
    return () => window.clearTimeout(timer);
  }, [entered, item.checked, tick]);
  const status = cardStatus(item, columnName, Math.max(now, tick));
  const link = linkChip(item.url);
  const due = dueChip(item.dueDate, now);
  const high = item.priority === "high";
  const compact = density === "compact";
  const done = item.checked;
  const hasChips = !!(link || high || due || (progress && progress.total > 0) || tagList.length > 0);

  return (
    <li
      data-card-id={item._id}
      className={`board-card relative grid select-none grid-cols-[28px_1fr_auto] items-start gap-x-1.5 rounded-xl bg-[var(--boop-card)] ${
        compact ? "py-2.5 pl-2 pr-2.5" : "pt-2.5 pb-2.5 pl-2 pr-2.5"
      } ${isSource ? "is-source" : ""} ${isPicked ? "is-picked" : ""} ${canEdit && !done ? "cursor-grab" : ""}`}
      onPointerDown={onPointerDown}
      style={{ touchAction: "manipulation" }}
    >
      {/* Checkbox: the whole 28px lane down the card's left edge is the target. */}
      <button
        type="button"
        role="checkbox"
        aria-checked={done}
        aria-label={done ? `Mark ‘${item.name}’ not done` : `Mark ‘${item.name}’ done`}
        tabIndex={-1}
        data-no-drag
        disabled={!canEdit}
        onClick={(e) => {
          e.stopPropagation();
          onToggleDone();
        }}
        className="board-card-raised absolute inset-y-0 left-0 flex w-9 min-h-11 items-start justify-center rounded-l-xl pt-3 disabled:cursor-default"
      >
        <span className={`board-check ${done ? "is-checked" : ""} inline-flex items-center justify-center text-[var(--boop-card)]`}>
          {done && <Icon name="check" className="h-3 w-3" strokeWidth={3} />}
        </span>
      </button>
      <span aria-hidden="true" />

      <button
        type="button"
        className={`board-card-body min-w-0 text-left text-[14.5px] leading-[1.3] ${done ? "text-[var(--boop-muted)]" : "text-[var(--boop-ink)]"}`}
        style={{ fontWeight: 540 }}
        tabIndex={tabbable ? 0 : -1}
        aria-label={[label, status?.label, status?.needs && `${needsLabel} ${status.needs}`].filter(Boolean).join(" ")}
        title={item.name}
        onClick={onOpen}
        onKeyDown={onKeyDown}
        onFocus={onFocus}
        onBlur={onBlur}
      >
        <span className={`${compact ? "line-clamp-1" : "line-clamp-2"} break-words`}>
          {item.name}
          {compact && link?.kind === "pr" && (
            <span className="ml-1.5 font-mono text-[11.5px] text-[var(--boop-muted)]">#{link.number}</span>
          )}
          {compact && high && <span className="ml-1 text-[var(--danger-ink)]">▲</span>}
        </span>
      </button>

      <span className="flex items-center gap-1 pl-1" aria-hidden="true">
        {done && item.checkedByDid ? (
          <Stamp name={names[item.checkedByDid] ?? "someone"} size={24} fresh={stampFresh} />
        ) : (
          <AssigneeMarks dids={assignees} names={names} />
        )}
      </span>

      {status && (
        <div aria-hidden="true" className="pointer-events-none col-start-2 col-end-4 mt-1.5 min-w-0 pr-7 [overflow-wrap:anywhere]">
          {status.needs && (
            <div className="mb-1.5 text-[13px] leading-snug text-[var(--boop-ink)]">
              <strong className="font-semibold text-[var(--boop-accent-deep)]">{needsLabel}</strong>{" "}{status.needs}
            </div>
          )}
          <span data-column-age={status.tone} className={`inline-block rounded-md px-1.5 py-0.5 align-top text-[12px] font-medium leading-4 tabular-nums ${
            status.tone === "red" ? "bg-[var(--danger-soft)] text-[var(--danger-ink)]"
              : status.tone === "amber" ? "bg-[var(--board-amber-soft)] text-[var(--board-amber-ink)]"
              : "bg-[var(--boop-panel)] text-[var(--boop-muted)]"
          }`}>{status.label}</span>
        </div>
      )}

      {!compact && hasChips && (
        <div className="col-start-2 col-end-4 mt-1.5 flex flex-wrap items-center gap-1.5 pr-7" aria-hidden={!link}>
          {link && (
            <a
              href={link.href}
              target="_blank"
              rel="noopener noreferrer"
              tabIndex={-1}
              data-no-drag
              onClick={(e) => e.stopPropagation()}
              aria-label={link.kind === "pr" ? `Pull request ${link.label}` : `Link to ${link.label}`}
              className={`board-card-raised board-focus ${CHIP} text-[var(--boop-muted)] shadow-[inset_0_0_0_1px_var(--boop-line)] hover:text-[var(--boop-ink)] ${
                link.kind === "pr" ? "font-mono text-[11.5px]" : ""
              }`}
            >
              <Icon name={link.kind === "pr" ? "pullRequest" : "link"} className="h-3 w-3 flex-none" />
              <span className="max-w-[9rem] truncate">{link.label}</span>
            </a>
          )}
          {tagList.map((tag) => (
            <span key={tag.id} data-card-tag className={`${CHIP} pointer-events-none text-[var(--boop-muted)] shadow-[inset_0_0_0_1px_var(--boop-line)]`}>
              <span className="h-2 w-2 flex-none rounded-full" style={{ backgroundColor: tag.color }} />
              <span className="max-w-[8rem] truncate">{tag.name}</span>
            </span>
          ))}
          {high && (
            <span className={`${CHIP} pointer-events-none bg-[var(--danger-soft)] text-[var(--danger-ink)]`}>
              <Icon name="chevronUp" className="h-3 w-3" strokeWidth={2.5} />
              High
            </span>
          )}
          {due && (
            <span
              className={`${CHIP} pointer-events-none ${
                due.tone === "today"
                  ? "bg-[var(--boop-accent-soft)] text-[var(--boop-accent-ink)]"
                  : due.tone === "overdue"
                    ? "bg-[var(--danger-soft)] text-[var(--danger-ink)]"
                    : "bg-[var(--boop-panel)] text-[var(--boop-muted)]"
              }`}
            >
              <Icon name="calendar" className="h-3 w-3" />
              {due.label}
            </span>
          )}
          {progress && progress.total > 0 && (
            <span className={`${CHIP} pointer-events-none px-0.5 ${progress.done === progress.total ? "text-[var(--boop-accent-ink)]" : "text-[var(--boop-muted)]"}`}>
              <span className="relative h-1 w-[22px] overflow-hidden rounded-full bg-[var(--boop-line)]">
                <span className="absolute inset-y-0 left-0 rounded-full bg-[var(--boop-accent)]" style={{ width: `${(progress.done / progress.total) * 100}%` }} />
              </span>
              {progress.done}/{progress.total}
            </span>
          )}
        </div>
      )}

      {onMenu && canEdit && (
        <button
          type="button"
          tabIndex={-1}
          data-no-drag
          aria-label={`Move ‘${item.name}’`}
          aria-haspopup="menu"
          aria-expanded={!!menuOpen}
          onClick={(e) => {
            e.stopPropagation();
            onMenu(e.currentTarget);
          }}
          className="board-card-more board-card-raised absolute bottom-1 right-1 inline-flex h-[26px] w-[26px] items-center justify-center rounded-lg text-[var(--boop-muted)] hover:bg-[var(--boop-panel)] hover:text-[var(--boop-ink)] before:absolute before:-inset-2 before:content-[''] [@media(hover:none)]:h-9 [@media(hover:none)]:w-9"
        >
          <Icon name="moreHorizontal" className="h-4 w-4" />
        </button>
      )}
    </li>
  );
});
