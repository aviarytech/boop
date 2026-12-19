import { botLabel } from "../../../shared/boardBots";
/**
 * One card on the Board (spec §6). The body is a button labelled with the
 * whole card ("<title>. In review. Assigned to Loupe. Due today."), stretched
 * over the card so a click anywhere opens details. The checkbox, link chip and
 * ⋯ sit above the stretch and keep their own targets. In-card controls are
 * tabIndex -1: the board has one roving tab stop (§7.3), and X / M reach them.
 */

import { memo, type ReactNode } from "react";
import { useCardStatus } from "./useCardStatus";
import { Icon } from "../ui/Icon";
import { Stamp } from "../Stamp";
import { cardLabel, dueChip, linkChip, webUrl, assigneesOf, type BoardItem } from "./boardModel";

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
        <AssigneeMark key={did} kind={botLabel(did) ? "agent" : "person"} name={names[did] ?? "?"} size={size} overlap={i > 0} />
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
 * agent is a square, radius 5, agent-ink ring.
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

function badgeStyle(tone: string) {
  if (tone === "red") return "bg-[var(--danger-soft)] text-[var(--danger-ink)]";
  if (tone === "amber") return "bg-[var(--board-amber-soft)] text-[var(--board-amber-ink)]";
  if (tone === "active") return "bg-[var(--boop-accent-soft)] text-[var(--boop-accent-ink)]";
  return "bg-[var(--boop-panel)] text-[var(--boop-muted)]";
}

export function CardBadges({ status }: { status: NonNullable<ReturnType<typeof useCardStatus>> }) {
  const badge = "rounded-md px-1.5 py-0.5 text-[12px] font-medium leading-4 tabular-nums";
  return (
    <span className="flex flex-wrap gap-1">
      {status.work && (
        <span data-work-progress={status.work.tone} className={`${badge} min-w-0 ${badgeStyle(status.work.tone)}`}>
          {/* Keep each phrase together and clip separators at the start of wrapped lines. */}
          <span className="flex flex-wrap gap-x-3 overflow-hidden">
            {status.work.parts.map((part, i) => (
              <span key={i} className="relative max-w-full">
                {i > 0 && <span className="absolute -left-2"> · </span>}{part}
              </span>
            ))}
          </span>
        </span>
      )}
      <span data-column-age={status.tone} className={`${badge} ${badgeStyle(status.tone)}`}>{status.label}</span>
    </span>
  );
}

const CHIP = "inline-flex h-5 items-center gap-1 rounded-md px-1.5 text-[12px] font-medium tabular-nums whitespace-nowrap";

function CardLink({ href, label, className, children }: {
  href: string; label?: string; className: string; children: ReactNode;
}) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      aria-label={label}
      tabIndex={-1}
      className={`board-card-raised board-focus pointer-events-auto ${className}`}
    >
      {children}
    </a>
  );
}

// Titles and requests are plain text. Keep their punctuation outside the link.
function CardText({ text, title = false }: { text: string; title?: boolean }) {
  const parts: ReactNode[] = [];
  let end = 0;
  for (const match of text.matchAll(/\b(?:https?:\/\/|www\.)[^\s<>"']+/gi)) {
    if (match.index && /[:/@]/.test(text[match.index - 1])) continue;
    const raw = match[0].replace(/[.,;:!?\]}]+$/, "");
    let label = raw;
    if (raw.endsWith(")")) {
      let extra = (raw.match(/\)/g)?.length ?? 0) - (raw.match(/\(/g)?.length ?? 0);
      while (extra > 0 && label.endsWith(")")) {
        label = label.slice(0, -1);
        extra--;
      }
    }
    const url = webUrl(/^www\./i.test(label) ? `https://${label}` : label);
    if (!url) continue;
    // The card button already announces the text. Only links need their own names.
    if (match.index > end) parts.push(<span key={`text-${end}`} aria-hidden>{text.slice(end, match.index)}</span>);
    if (title && text.trim() === match[0]) {
      parts.push(
        <span key="open" data-open-card aria-hidden className="mr-2 whitespace-nowrap text-xs font-semibold">
          Open card
        </span>
      );
    }
    parts.push(
      <CardLink key={match.index} href={url.href} className="text-[var(--boop-accent-deep)] underline">
        {label}
      </CardLink>
    );
    end = match.index + label.length;
  }
  return <>{parts}{end < text.length && <span aria-hidden>{text.slice(end)}</span>}</>;
}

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
  const status = useCardStatus(item, columnName, now);
  const link = linkChip(item.url);
  const due = dueChip(item.dueDate, now);
  const high = item.priority === "high";
  const compact = density === "compact";
  const done = item.checked;
  const hasChips = !!link || (!compact && (high || due || (progress && progress.total > 0) || tagList.length > 0));

  return (
    <li
      data-card-id={item._id}
      className={`board-card relative grid select-none grid-cols-[28px_1fr_auto] items-start gap-x-1.5 rounded-xl bg-[var(--boop-card)] ${
        compact ? "py-2.5 pl-2 pr-2.5" : "pt-2.5 pb-2.5 pl-2 pr-2.5"
      } ${isSource ? "is-source" : ""} ${isPicked ? "is-picked" : ""} ${canEdit && !done ? "cursor-grab" : ""}`}
      onPointerDown={onPointerDown}
      onDragStart={canEdit && !done ? event => event.preventDefault() : undefined}
      style={{ touchAction: "manipulation" }}
    >
      {/* Only the box and its padding toggle Done. The rest of the gutter opens the card. */}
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
        className="board-card-check board-card-raised absolute left-1.5 top-1.5 flex size-7 items-center justify-center rounded-lg hover:bg-[var(--boop-panel)] disabled:cursor-default"
      >
        <span className={`board-check ${done ? "is-checked" : ""} inline-flex items-center justify-center text-[var(--boop-card)]`}>
          {done && <Icon name="check" className="h-3 w-3" strokeWidth={3} />}
        </span>
      </button>
      <span aria-hidden="true" />

      <button
        type="button"
        className="board-card-body absolute inset-0 rounded-xl"
        tabIndex={tabbable ? 0 : -1}
        aria-label={[label, status?.work && `${status.work.label}.`, status?.label, status?.needs && `${needsLabel} ${status.needs}`].filter(Boolean).join(" ")}
        title={item.name}
        onClick={onOpen}
        onKeyDown={onKeyDown}
        onFocus={onFocus}
        onBlur={onBlur}
      />
      <span
        className={`pointer-events-none min-w-0 break-words text-[14.5px] leading-[1.3] ${compact ? "line-clamp-1" : "line-clamp-2"} ${done ? "text-[var(--boop-muted)]" : "text-[var(--boop-ink)]"}`}
        style={{ fontWeight: 540 }}
      >
        <CardText text={item.name} title />
        {compact && high && <span aria-hidden className="ml-1 text-[var(--danger-ink)]">▲</span>}
      </span>

      <span className="flex items-center gap-1 pl-1" aria-hidden="true">
        {done && item.checkedByDid ? (
          <Stamp name={names[item.checkedByDid] ?? "someone"} size={24} fresh={stampFresh} />
        ) : (
          <AssigneeMarks dids={assignees} names={names} />
        )}
      </span>

      {status && (
        <div className="pointer-events-none col-start-2 col-end-4 mt-1.5 min-w-0 pr-7 [overflow-wrap:anywhere]">
          {status.needs && (
            <div className="mb-1.5 text-[13px] leading-snug text-[var(--boop-ink)]">
              <strong aria-hidden className="font-semibold text-[var(--boop-accent-deep)]">{needsLabel}{" "}</strong><CardText text={status.needs} />
            </div>
          )}
          <span aria-hidden="true"><CardBadges status={status} /></span>
        </div>
      )}

      {hasChips && (
        <div className="col-start-2 col-end-4 mt-1.5 flex flex-wrap items-center gap-1.5 pr-7" aria-hidden={!link}>
          {link && (
            <CardLink
              href={link.href}
              label={link.kind === "pr" ? `Pull request ${link.label}` : `Link to ${link.label}`}
              className={`${CHIP} text-[var(--boop-muted)] shadow-[inset_0_0_0_1px_var(--boop-line)] hover:text-[var(--boop-ink)] ${
                link.kind === "pr" ? "font-mono text-[11.5px]" : ""
              }`}
            >
              <Icon name={link.kind === "pr" ? "pullRequest" : "link"} className="h-3 w-3 flex-none" />
              <span className="max-w-[9rem] truncate">{link.label}</span>
            </CardLink>
          )}
          {!compact && tagList.map((tag) => (
            <span key={tag.id} data-card-tag className={`${CHIP} pointer-events-none text-[var(--boop-muted)] shadow-[inset_0_0_0_1px_var(--boop-line)]`}>
              <span className="h-2 w-2 flex-none rounded-full" style={{ backgroundColor: tag.color }} />
              <span className="max-w-[8rem] truncate">{tag.name}</span>
            </span>
          ))}
          {!compact && high && (
            <span className={`${CHIP} pointer-events-none bg-[var(--danger-soft)] text-[var(--danger-ink)]`}>
              <Icon name="chevronUp" className="h-3 w-3" strokeWidth={2.5} />
              High
            </span>
          )}
          {!compact && due && (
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
          {!compact && progress && progress.total > 0 && (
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
          data-llm-label="Move"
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
