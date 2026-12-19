import { botLabel, type BoardBot } from "../../../shared/boardBots";
import { useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { api } from "../../../convex/_generated/api";
import { EDIT_DESCRIPTION_MAX, NAME_MAX } from "../../../convex/lib/itemFields";
import { isWaitingColumn } from "../../../shared/boardCard";
import { useOffline } from "../../hooks/useOffline";
import type { OptimisticItem } from "../../hooks/useOptimisticItems";
import { useMutation, useQuery } from "../../lib/authenticatedConvex";
import { MAX_ATTRIBUTION_DIDS } from "../../../shared/attribution";
import type { Category } from "../../lib/categories";
import { Comments } from "../Comments";
import { TagSelector } from "../TagSelector";
import { Icon, type IconName } from "../ui/Icon";
import { useCardStatus } from "./useCardStatus";
import { AssigneeMark, CardBadges } from "./BoardCard";
import { assigneesOf, groupBoard, linkChip, orderAt, NO_COLUMN_LABEL } from "./boardModel";
import { IssueDueDate } from "./IssueDueDate";
import { IssueText } from "./IssueText";

interface Props {
  item: OptimisticItem;
  items: OptimisticItem[];
  categories?: Category[];
  boardName: string;
  bots?: BoardBot[];
  manageBots: boolean;
  did: string;
  ownerDid: string;
  needsLabel: string;
  canEdit: boolean;
  onMore: () => void;
  onClose: () => void;
}

const control = "min-h-11 w-full min-w-0 rounded-lg bg-transparent px-2 py-2 text-sm font-medium enabled:hover:bg-[var(--boop-panel)] disabled:opacity-100";
const action = "grid size-11 shrink-0 place-items-center rounded-lg hover:bg-[var(--boop-panel)]";

function Property({ label, icon, children }: { label: string; icon: IconName; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[6.5rem_minmax(0,1fr)] items-baseline gap-1">
      <span className="flex items-center gap-2 text-sm text-[var(--boop-muted)]">
        <Icon name={icon} />{label}
      </span>
      {children}
    </div>
  );
}

export default function BoardIssuePanel({
  item, items, categories, boardName, bots = [], manageBots, did, ownerDid, needsLabel, canEdit, onMore, onClose,
}: Props) {
  const backdropPress = useRef(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const [now, setNow] = useState(() => Date.now());
  const [notice, setNotice] = useState("");
  const { queueMutation, isOnline } = useOffline();
  const editItem = useMutation(api.items.editItem);
  const tags = useQuery(api.tags.getListTags, { listId: item.listId });
  const setBoardBot = useMutation(api.assignees.setBoardBot);
  const [botName, setBotName] = useState("");
  const [savingBot, setSavingBot] = useState(false);
  const assigned = assigneesOf(item);
  const participants = [...new Set([
    did, ownerDid, item.createdByDid, ...items.flatMap(assigneesOf), ...bots.map(bot => bot.assigneeDid),
    ...(item.checkedByDid ? [item.checkedByDid] : []),
  ])];
  // You, the owner and this card's people come first, so they keep their names past the cap.
  const users = useQuery(api.users.getUsersByDids, { dids: participants.filter(id => !botLabel(id)).slice(0, MAX_ATTRIBUTION_DIDS) });
  const display = (id: string) => botLabel(id) || users?.[id]?.displayName || (id === did ? "You" : id.slice(-8));
  const columns = useMemo(() => groupBoard(items, categories), [items, categories]);
  const column = columns.find(c => c.items.includes(item))?.category;
  const status = useCardStatus(item, column?.name ?? NO_COLUMN_LABEL, now);
  const link = linkChip(item.url);
  const local = item._id.startsWith("temp-");
  const requestLabel = needsLabel.replace(/:$/, "");
  const selectedTags = tags?.filter(tag => item.tags?.includes(tag._id));

  useLayoutEffect(() => {
    const el = dialog.current!;
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    el.showModal();
    el.focus();
    const timer = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => {
      window.clearInterval(timer);
      el.close();
      document.body.style.overflow = overflow;
    };
  }, []);

  const save = (fields: Record<string, unknown>) =>
    queueMutation({ type: "updateItem", payload: { itemId: item._id, ...fields } }, [item]);

  function change(fields: Record<string, unknown>) {
    if (!canEdit) return;
    setNotice("");
    void save(fields).catch(() => setNotice("Couldn’t update this card. Try again."));
  }

  async function updateBot(name: string, remove = false) {
    setSavingBot(true);
    try {
      const { error } = await setBoardBot({ listId: item.listId, name, remove });
      setNotice(error ?? (remove ? "Bot removed" : "Bot added. Select it to assign this card."));
      if (!remove && !error) setBotName("");
    } catch {
      setNotice("Couldn’t update the board bots. Try again.");
    } finally {
      setSavingBot(false);
    }
  }

  async function copyLink() {
    try {
      await navigator.clipboard.writeText(window.location.href);
      setNotice("Card link copied");
    } catch {
      setNotice("Copy the link from the address bar.");
    }
  }

  const choices = assigned.map(id => (
    <span key={id} className="flex min-w-0 items-center gap-2">
      <AssigneeMark name={display(id)} kind={botLabel(id) ? "agent" : "person"} /><span className="truncate">{display(id)}</span>
    </span>
  ));

  return (
    <dialog
      ref={dialog}
      aria-label={`Board card: ${item.name}`}
      onCancel={event => { event.preventDefault(); onClose(); }}
      onPointerDown={event => {
        backdropPress.current = event.target === event.currentTarget && event.clientX < event.currentTarget.getBoundingClientRect().left;
      }}
      onClick={event => {
        if (backdropPress.current && event.target === event.currentTarget && event.clientX < event.currentTarget.getBoundingClientRect().left) onClose();
        backdropPress.current = false;
      }}
      className="fixed inset-y-0 right-0 left-auto m-0 h-dvh max-h-none w-full max-w-none bg-[var(--boop-card)] p-0 text-[var(--boop-ink)] shadow-2xl outline-none! backdrop:bg-black/15 sm:w-[min(94vw,64rem)] lg:w-[min(76vw,64rem)]"
    >
      <div className="flex h-full flex-col pt-[var(--safe-area-top)]">
        <header className="flex items-center gap-1 border-b border-[var(--boop-line)] px-3 py-2 text-[var(--boop-muted)] sm:px-6">
          <Icon name="columns" className="mx-2 size-4 shrink-0 text-[var(--boop-accent)]" />
          <span className="mr-auto truncate text-sm font-semibold">{boardName}</span>
          {!canEdit && <span className="text-xs">View only</span>}
          {!local && <button aria-label="Copy card link" title="Copy card link" className={action} onClick={copyLink}><Icon name="link" /></button>}
          <button aria-label="More item details" title="More item details" className={action} onClick={onMore}><Icon name="moreHorizontal" /></button>
          <button aria-label="Close card" title="Close card (Esc)" className={action} onClick={onClose}><Icon name="x" className="size-5" /></button>
        </header>
        {notice && <p role="status" className="bg-[var(--boop-panel)] px-6 py-2 text-sm">{notice}</p>}
        <div className="grid min-h-0 grow overflow-y-auto overscroll-contain pb-[var(--safe-area-bottom)] md:grid-cols-[minmax(0,1fr)_21rem] max-md:grid-rows-[auto_1fr]">
          <section className="min-w-0 px-6 py-7 sm:p-10">
            <div className="text-[1.75rem] leading-tight font-bold tracking-tight sm:text-[2rem]">
              <IssueText label="Title" required value={item.name} readOnly={!canEdit} maxLength={NAME_MAX} onSave={name => save({ name })} />
            </div>
            <div className="mt-6 text-base leading-7">
              <IssueText label="Description" multiline value={item.description ?? ""} readOnly={!canEdit}
                placeholder={canEdit ? "Add a description…" : "No description"} maxLength={EDIT_DESCRIPTION_MAX}
                onSave={description => save({ description })} />
            </div>
            {link && (
              <a href={link.href} target="_blank" rel="noopener noreferrer" className="mt-5 inline-flex max-w-full items-center gap-2 text-sm font-semibold text-[var(--boop-accent-deep)] hover:underline">
                <Icon name={link.kind === "pr" ? "pullRequest" : "link"} /><span className="truncate">{link.label}</span><Icon name="externalLink" />
              </a>
            )}
            <section aria-label="Activity" className="mt-8 border-t border-[var(--boop-line)] pt-5">
              <h2 className="mb-4 text-sm font-semibold">Activity</h2>
              {local ? (
                <p className="text-sm text-[var(--boop-muted)]">Comments will be available after this card syncs.</p>
              ) : (
                <Comments itemId={item._id} canEdit={canEdit} variant="activity" offline={!isOnline} />
              )}
            </section>
          </section>
          <aside aria-label="Properties" className="min-w-0 border-t border-[var(--boop-line)] bg-[var(--boop-bg)] p-6 md:border-t-0 md:border-l md:pt-9">
            <Property label="Status" icon="columns">
              <select aria-label="Status" className={control} value={item.checked ? "" : column?.id} disabled={!canEdit || item.checked}
                onChange={event => {
                  const target = columns.find(c => c.category.id === event.target.value);
                  if (target) change({ groceryAisle: target.category.id, order: orderAt(target.items, 0) });
                }}>
                {item.checked && <option value="">Done</option>}
                {columns.map(({ category }) => <option key={category.id} value={category.id}>{category.name}</option>)}
              </select>
            </Property>
            {status && (
              <div className="mb-4 [overflow-wrap:anywhere]">
                <CardBadges status={status} />
                {status.work && item.note && <p className="mt-2 text-sm text-[var(--boop-ink)]">{item.note}</p>}
              </div>
            )}
            {isWaitingColumn(column?.id) && (
              <div className="my-4 rounded-xl bg-[var(--boop-accent-soft)] p-4 text-sm leading-5 text-[var(--boop-accent-ink)]">
                <div className="mb-2 font-bold">{requestLabel}</div>
                <IssueText label={requestLabel} value={item.needsBrianTo ?? ""} maxLength={240}
                  readOnly={!canEdit || local || !isOnline || !!item._isOptimistic} placeholder="Add a request…"
                  onSave={request => editItem({ itemId: item._id, expectedColumn: column?.id, needsBrianTo: request || null })} />
                {canEdit && (!isOnline || item._isOptimistic) && <p className="mt-2 text-xs">Editable after sync</p>}
              </div>
            )}
            <Property label="Assignee" icon="user">
              <details>
                <summary aria-label={`Assignee, ${assigned.map(display).join(", ") || "Unassigned"}`} className={`${control} list-none cursor-pointer hover:bg-[var(--boop-panel)]`}>
                  {choices.length ? choices : "Unassigned"}
                </summary>
                {participants.map(id => (
                  <label className="flex min-h-11 items-center gap-2 px-2 text-sm" key={id}>
                    <input type="checkbox" disabled={!canEdit} checked={assigned.includes(id)}
                      onChange={event => change({ assigneeDids: event.target.checked ? [...assigned, id] : assigned.filter(d => d !== id) })} />
                    <span className="truncate">{display(id)}</span>
                  </label>
                ))}
                {manageBots && (
                  <details className="mt-1 border-t border-[var(--boop-line)] text-sm">
                    <summary className="cursor-pointer px-2 py-3 font-medium">Manage bots</summary>
                    <form className="flex gap-1" onSubmit={event => { event.preventDefault(); void updateBot(botName); }}>
                      <input aria-label="Bot name" placeholder="Bot name" value={botName} disabled={!isOnline || savingBot}
                        onChange={event => setBotName(event.target.value)}
                        className="min-w-0 flex-1 rounded-lg border border-[var(--boop-line)] bg-transparent px-2" />
                      <button disabled={!botName.trim() || !isOnline || savingBot}
                        className="min-h-11 px-2 font-medium text-[var(--boop-accent-deep)] disabled:opacity-50">Add</button>
                    </form>
                    {!isOnline && <p>Connect to manage bots.</p>}
                    {bots.map(bot => (
                      <div key={bot.assigneeDid} className="flex items-center justify-between gap-1 pl-2">
                        <span className="truncate">{bot.name}</span>
                        <button type="button" aria-label={`Remove ${bot.name} from board`} disabled={!isOnline || savingBot}
                          className={action} onClick={() => void updateBot(bot.name, true)}><Icon name="x" /></button>
                      </div>
                    ))}
                  </details>
                )}
              </details>
            </Property>
            <details>
              <summary className="list-none cursor-pointer rounded-lg hover:bg-[var(--boop-panel)]">
                <Property label="Tags" icon="tag">
                  <span className={`${control} flex flex-wrap items-center gap-2`}>
                    {selectedTags === undefined ? "Loading tags…" : selectedTags.length ? selectedTags.map(tag => (
                      <span key={tag._id} className="flex min-w-0 items-center gap-1.5">
                        <span className="size-2 shrink-0 rounded-full" style={{ backgroundColor: tag.color }} /><span className="truncate">{tag.name}</span>
                      </span>
                    )) : "No tags"}
                  </span>
                </Property>
              </summary>
              {local ? <span className="text-xs">Available after sync</span> :
                <TagSelector listId={item.listId} itemId={item._id} selectedTagIds={item.tags ?? []} userDid={did} canEdit={canEdit} />}
            </details>
            <Property label="Due date" icon="calendar">
              <IssueDueDate timestamp={item.dueDate} disabled={!canEdit} className={control} onChange={change} />
            </Property>
            <Property label="Priority" icon="chart">
              <select aria-label="Priority" className={control} value={item.priority ?? ""} disabled={!canEdit}
                onChange={event => change(event.target.value ? { priority: event.target.value } : { clearPriority: true })}>
                <option value="">None</option><option value="low">Low</option><option value="medium">Medium</option><option value="high">High</option>
              </select>
            </Property>
            {item._syncError && <p role="alert" className="mt-3 text-sm text-[var(--danger-ink)]">This card has unsynced changes.</p>}
          </aside>
        </div>
      </div>
    </dialog>
  );
}
