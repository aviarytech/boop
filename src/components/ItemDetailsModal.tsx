import { canonical } from "../../shared/replay";
import { preserveColumnTime } from "../../shared/boardCard";
import { botLabel } from "../../shared/boardBots";
import { localMidnight } from "../lib/localDate";
import { retainItemDraft } from "../lib/offline";
import { randomId } from "../lib/randomId";
/**
 * Panel for viewing and editing item details.
 * Uses Panel component for slide-up drawer experience.
 * Supports notes, due dates, URLs/links, and recurrence settings.
 */

import { useItemDetailsDraft } from "../hooks/useItemDetailsDraft";
import { useState, useEffect, useMemo, useRef } from "react";
import { useConvexConnectionState } from "convex/react";
import { useQuery } from "../lib/authenticatedConvex";
import { useNavigate } from "react-router-dom";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { api } from "../../convex/_generated/api";
import type { Doc } from "../../convex/_generated/dataModel";
import { useSettings } from "../hooks/useSettings";
import { useOffline } from "../hooks/useOffline";
import { useCategories } from "../hooks/useCategories";
import { AISLES, classifyItem } from "../lib/groceryAisles";
import type { GroceryAisle } from "../lib/groceryAisles";
import { TagSelector } from "./TagSelector";
import { SubItems } from "./SubItems";
import { Attachments } from "./Attachments";
import { Comments } from "./Comments";
import { Panel } from "./ui/Panel";
import { ItemProvenanceInfo } from "./ProvenanceInfo";
import { NaturalDateInput } from "./ui/NaturalDateInput";
import { recordLatencyMs } from "../lib/observability";

interface ItemDetailsModalProps {
  item: Doc<"items"> & { assigneeDids?: string[] };
  userDid: string;
  legacyDid?: string;
  canEdit: boolean;
  onClose: () => void;
}

type RecurrenceFrequency = "daily" | "weekly" | "monthly";
type Priority = "high" | "medium" | "low" | "";

const PRIORITY_COLORS = {
  high: "bg-red-100 dark:bg-red-900/30 text-red-700 dark:text-red-400 border-red-300 dark:border-red-700",
  medium: "bg-yellow-100 dark:bg-yellow-900/30 text-yellow-700 dark:text-yellow-400 border-yellow-300 dark:border-yellow-700",
  low: "bg-amber-100 dark:bg-amber-900/30 text-amber-800 dark:text-amber-400 border-amber-300 dark:border-amber-700",
};

// Tag changes and the notes editor save independently of this form. Use
// the live revision only when those writes explain the entire difference.
// Keep the original for concurrent edits, optimistic chains and ID changes.
function saveSource(source: ItemDetailsModalProps["item"], live: typeof source, editingNotes: boolean) {
  if (source === live || source._id.startsWith("temp-")) return source;
  const expected = {
    ...source,
    ...(live.columnEnteredAt !== undefined ? preserveColumnTime(source) : {}),
    updatedAt: live.updatedAt,
    tags: live.tags,
    ...(!editingNotes ? { description: live.description } : {}),
  };
  return canonical(expected) === canonical(live) ? live : source;
}

export function ItemDetailsModal({
  item,
  userDid,
  legacyDid,
  canEdit,
  onClose,
}: ItemDetailsModalProps) {
  const { haptic } = useSettings();
  const { queueMutation, accountId, isOnline } = useOffline();
  const { isWebSocketConnected } = useConvexConnectionState();
  const navigate = useNavigate();
  // Queued creates have no server document yet, even during reconnect.
  const hasServerItem = !item._id.startsWith("temp-");

  const { draft, set: setDraft, source: draftSource, getUnsent, reset } = useItemDetailsDraft(item);
  const [recoveryId] = useState(randomId);
  const abandon = useRef<(() => void) | undefined>(undefined);
  abandon.current = () => { void retainItemDraft(accountId, recoveryId, item.listId, item._id, getUnsent()); };
  useEffect(() => () => { abandon.current?.(); }, []);
  useEffect(() => {
    if (!canEdit) { abandon.current?.(); reset(); }
    // Reset only on permission transition, not on each local keystroke.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [canEdit]);
  const close = () => { abandon.current = undefined; onClose(); };
  const { name, description, url, dueDate, hasRecurrence, recurrenceFrequency,
    recurrenceInterval, recurrenceEndDate, priority, selectedCategory, assigneeDids } = draft;
  // Convex holds tag writes until reconnect. Never make a local save wait
  // for that promise. Multiple tag writes can be pending after a disconnect.
  const [pendingTags, setPendingTags] = useState(0);
  const connected = isOnline && isWebSocketConnected;
  const waitingForTag = pendingTags > 0 && connected;
  const [isSaving, setIsSaving] = useState(false);

  useEffect(() => {
    const startedAt = performance.now();
    requestAnimationFrame(() => {
      recordLatencyMs("activity_panel_open_latency_ms", performance.now() - startedAt, {
        route: window.location.pathname,
        env: import.meta.env.MODE,
      });
    });
  }, [item._id]);

  // Load list to get custom aisles
  const list = useQuery(api.lists.getList, { listId: item.listId });
  const { categories } = useCategories();

  const comments = useQuery(api.comments.getItemComments, hasServerItem ? { itemId: item._id } : "skip");

  const participantDids = useMemo(() => {
    const dids = new Set<string>([userDid, item.createdByDid]);
    if (item.checkedByDid) dids.add(item.checkedByDid);
    for (const did of assigneeDids) if (!botLabel(did)) dids.add(did);
    (comments ?? []).forEach((comment) => dids.add(comment.userDid));
    return Array.from(dids);
  }, [comments, assigneeDids, item.checkedByDid, item.createdByDid, userDid]);

  const participantProfiles = useQuery(
    api.users.getUsersByDids,
    participantDids.length > 0 ? { dids: participantDids } : "skip"
  );

  // Determine if this is a grocery list (for auto-classification hint)
  const isGroceryList = useMemo(() => {
    if (!list || !list.categoryId) return false;
    const cat = categories.find((c: { _id: string; name: string }) => c._id === list.categoryId);
    if (cat) return cat.name.toLowerCase().includes("grocer");
    return list.name?.toLowerCase().includes("grocer") ?? false;
  }, [list, categories]);

  // Available categories: built-in aisles + custom aisles from the list
  const availableCategories: GroceryAisle[] = useMemo(() => {
    const customAisles = list?.customAisles as GroceryAisle[] | undefined;
    const all = customAisles?.length
      ? [...AISLES, ...customAisles].sort((a, b) => a.order - b.order)
      : [...AISLES];
    return all;
  }, [list]);

  // Auto-classified category (what the system would pick)
  const autoCategory = useMemo(() => {
    return isGroceryList ? classifyItem(item.name) : "other";
  }, [item.name, isGroceryList]);

  // Effective category (user override or auto)
  const effectiveCategory = selectedCategory || autoCategory;

  // Reset state when item changes


  const handleSave = async () => {
    if (!canEdit || isSaving || waitingForTag) return;
    // Notes and tags save separately. Closing a clean form needs no replay.
    const changed = getUnsent();
    if (!Object.keys(changed).length) {
      close();
      return;
    }

    haptic("medium");
    setIsSaving(true);

    try {
      const payload: Record<string, unknown> = { itemId: item._id };
      if ('name' in changed) payload.name = name;
      if ('description' in changed) payload.description = description;
      if ('url' in changed) Object.assign(payload, url ? { url } : { clearUrl: true });
      if ('dueDate' in changed) Object.assign(payload, dueDate ? { dueDate: localMidnight(dueDate) } : { clearDueDate: true });
      if ('priority' in changed) Object.assign(payload, priority ? { priority } : { clearPriority: true });
      if ('selectedCategory' in changed) Object.assign(payload, selectedCategory ? { groceryAisle: selectedCategory } : { clearGroceryAisle: true });
      if ('assigneeDids' in changed) payload.assigneeDids = assigneeDids;
      if (['hasRecurrence', 'recurrenceFrequency', 'recurrenceInterval', 'recurrenceEndDate'].some(key => key in changed)) {
        Object.assign(payload, hasRecurrence ? { recurrence: {
          frequency: recurrenceFrequency, interval: recurrenceInterval || 1,
          ...(recurrenceEndDate ? { endDate: new Date(recurrenceEndDate).getTime() } : {}),
        } } : { clearRecurrence: true });
      }
      
      await queueMutation({
        type: "updateItem",
        payload,
        // A tag can also be added after reopening this card offline. Pin
        // the comparison now so a later click never rewrites a queued edit.
        allowTagChanges: !connected,
        timestamp: Date.now(),
        retryCount: 0,
      }, [saveSource(draftSource.current, item, "description" in changed)]);
      
      haptic("success");
      close();
    } catch (err) {
      console.error("Failed to update item:", err);
      haptic("error");
    } finally {
      setIsSaving(false);
    }
  };

  const header = (
    <>
      <h2 id="item-details-title" className="text-lg font-semibold text-[var(--boop-ink)]">
        {canEdit ? "Edit Item" : "Item Details"}
      </h2>
      <button
        onClick={close}
        className="p-2 text-gray-400 hover:text-[var(--boop-muted)] rounded-lg transition-colors"
        aria-label="Close panel"
      >
        <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
        </svg>
      </button>
    </>
  );

  const footer = canEdit ? (
    <div className="flex justify-end gap-2 px-5 py-4">
      <button
        onClick={close}
        className="px-4 py-2 text-sm text-[var(--boop-muted)] hover:bg-[var(--boop-panel)] rounded-lg transition-colors"
      >
        Cancel
      </button>
      <button
        onClick={handleSave}
        disabled={isSaving || waitingForTag || !name.trim()}
        className="px-4 py-2 text-sm bg-amber-500 hover:bg-amber-600 text-white rounded-lg font-medium transition-colors disabled:opacity-50"
      >
        {isSaving ? "Saving..." : "Save"}
      </button>
    </div>
  ) : undefined;

  return (
    <Panel
      isOpen={true}
      onClose={close}
      header={header}
      footer={footer}
      ariaLabelledBy="item-details-title"
    >
      {/* Content */}
      <div className="p-5 space-y-4 overflow-x-hidden">
        {/* Name */}
        <div>
          <label className="block text-xs font-medium text-[var(--boop-muted)] mb-1">
            Title
          </label>
          <input
            type="text"
            value={name}
            onChange={(e) => setDraft("name", e.target.value)}
            disabled={!canEdit}
            className="w-full px-3 py-2 bg-[var(--boop-panel)] border border-[var(--boop-line)] rounded-lg text-sm text-[var(--boop-ink)] focus:outline-none focus:ring-2 focus:ring-amber-500 disabled:opacity-50"
          />
        </div>

        {/* Description/Notes */}
        <div>
          <label className="block text-xs font-medium text-[var(--boop-muted)] mb-1">
            Notes
          </label>
          {canEdit ? (
            <button
              type="button"
              disabled={!hasServerItem}
              onClick={() => { haptic("light"); navigate(`/note/${item._id}`); }}
              className="w-full text-left px-3 py-2 min-h-[3.5rem] bg-[var(--boop-panel)] border border-[var(--boop-line)] rounded-lg text-sm text-[var(--boop-ink)] focus:outline-none focus:ring-2 focus:ring-amber-500"
            >
              {description.trim() ? (
                <div className="prose prose-sm dark:prose-invert max-w-none line-clamp-3">
                  <ReactMarkdown remarkPlugins={[remarkGfm]}>{description}</ReactMarkdown>
                </div>
              ) : (
                <span className="text-gray-400">Add notes or details…</span>
              )}
            </button>
          ) : description.trim() ? (
            <div className="px-3 py-2 bg-[var(--boop-panel)] border border-[var(--boop-line)] rounded-lg text-sm prose prose-sm dark:prose-invert max-w-none">
              <ReactMarkdown remarkPlugins={[remarkGfm]}>{description}</ReactMarkdown>
            </div>
          ) : (
            <p className="px-3 py-2 text-sm text-gray-400">No notes</p>
          )}
        </div>

        {/* URL/Link */}
        <div>
          <label className="block text-xs font-medium text-[var(--boop-muted)] mb-1">
            Link (PR, URL, etc.)
          </label>
          <input
            type="url"
            value={url}
            onChange={(e) => setDraft("url", e.target.value)}
            disabled={!canEdit}
            placeholder={canEdit ? "https://..." : "No link"}
            className="w-full px-3 py-2 bg-[var(--boop-panel)] border border-[var(--boop-line)] rounded-lg text-sm text-[var(--boop-ink)] placeholder:text-[var(--boop-dim)] focus:outline-none focus:ring-2 focus:ring-amber-500 disabled:opacity-50"
          />
        </div>

        {/* Assignee */}
        <div>
          <label className="block text-xs font-medium text-[var(--boop-muted)] mb-1">
            Assignees
          </label>
          <select
            aria-label="Add assignee"
            value=""
            onChange={(e) => { if (e.target.value) setDraft("assigneeDids", [...new Set([...assigneeDids, e.target.value])]); }}
            disabled={!canEdit}
            className="w-full px-3 py-2 bg-[var(--boop-panel)] border border-[var(--boop-line)] rounded-lg text-sm text-[var(--boop-ink)] focus:outline-none focus:ring-2 focus:ring-amber-500 disabled:opacity-50"
          >
            <option value="">Add assignee…</option>
            {[...participantDids, ...(list?.boardBots ?? []).map(bot => bot.assigneeDid)].filter(did => !assigneeDids.includes(did)).map((did) => {
              const label = botLabel(did) ?? participantProfiles?.[did]?.displayName ?? `${did.slice(0, 8)}…`;
              return (
                <option key={did} value={did}>
                  {label}
                </option>
              );
            })}
          </select>
          <div className="flex flex-wrap gap-2 mt-2">
            {assigneeDids.length === 0 && <span className="text-xs text-gray-500">Unassigned</span>}
            {assigneeDids.map(did => <span key={did} className="inline-flex max-w-full min-w-0 items-center text-xs rounded-full bg-[var(--boop-panel)] px-2 py-1" title={did}>
              <span className="min-w-0 truncate" title={botLabel(did) ?? participantProfiles?.[did]?.displayName ?? did}>{botLabel(did) ?? participantProfiles?.[did]?.displayName ?? (did.length > 28 ? `${did.slice(0, 16)}…${did.slice(-8)}` : did)}</span>
              {canEdit && <button type="button" aria-label={`Remove assignee ${botLabel(did) ?? did}`} className="ml-2 shrink-0" onClick={() => setDraft("assigneeDids", assigneeDids.filter(value => value !== did))}>×</button>}
            </span>)}
          </div>
        </div>

        {/* Presence */}
        {participantDids.length > 1 && (
          <div>
            <label className="block text-xs font-medium text-[var(--boop-muted)] mb-2">
              Presence
            </label>
            <div className="flex flex-wrap gap-2">
              {participantDids.map((did) => {
                const recentComment = (comments ?? [])
                  .filter((comment) => comment.userDid === did)
                  .sort((a, b) => b.createdAt - a.createdAt)[0]?.createdAt ?? 0;
                const recentActivity = Math.max(
                  did === item.createdByDid ? item.createdAt : 0,
                  did === item.checkedByDid ? item.checkedAt ?? 0 : 0,
                  recentComment
                );
                const minutesAgo = recentActivity ? Math.floor((Date.now() - recentActivity) / 60000) : null;
                const isActive = minutesAgo !== null && minutesAgo <= 10;
                return (
                  <span
                    key={`presence-${did}`}
                    className={`inline-flex items-center gap-1.5 px-2 py-1 rounded-full text-xs border ${
                      isActive
                        ? "bg-[var(--boop-accent-soft)] text-[var(--boop-accent-ink)] border-[var(--boop-accent)]"
                        : "bg-[var(--boop-panel)] text-[var(--boop-muted)] border-[var(--boop-line)]"
                    }`}
                  >
                    <span className={`w-2 h-2 rounded-full ${isActive ? "bg-[var(--boop-accent)]" : "bg-gray-400"}`} />
                    {participantProfiles?.[did]?.displayName ?? `${did.slice(0, 8)}…`}
                  </span>
                );
              })}
            </div>
          </div>
        )}

        {/* Priority */}
        <div>
          <label className="block text-xs font-medium text-[var(--boop-muted)] mb-2">
            Priority
          </label>
          <div className="flex gap-2">
            {(["", "low", "medium", "high"] as Priority[]).map((p) => (
              <button
                key={p || "none"}
                type="button"
                onClick={() => canEdit && setDraft("priority", p)}
                disabled={!canEdit}
                className={`flex-1 px-3 py-2 text-xs font-medium rounded-lg border transition-all ${
                  priority === p
                    ? p
                      ? PRIORITY_COLORS[p]
                      : "bg-[var(--boop-panel)] text-[var(--boop-ink)] border-gray-400 dark:border-gray-500"
                    : "bg-[var(--boop-panel)] text-[var(--boop-muted)] border-[var(--boop-line)] hover:bg-[color-mix(in_oklch,var(--boop-ink)_7%,var(--boop-panel))]"
                } disabled:opacity-50`}
              >
                {p ? p.charAt(0).toUpperCase() + p.slice(1) : "None"}
              </button>
            ))}
          </div>
        </div>

        {/* Category / Aisle */}
        <div>
          <label className="block text-xs font-medium text-[var(--boop-muted)] mb-2">
            Category
          </label>
          <div className="flex flex-wrap gap-1.5">
            {/* "Auto" chip - clears override */}
            <button
              type="button"
              onClick={() => canEdit && setDraft("selectedCategory", "")}
              disabled={!canEdit}
              className={`px-2.5 py-1.5 text-xs font-medium rounded-lg border transition-all ${
                !selectedCategory
                  ? "bg-amber-100 dark:bg-amber-900/40 text-amber-700 dark:text-amber-400 border-amber-300 dark:border-amber-700"
                  : "bg-[var(--boop-panel)] text-[var(--boop-muted)] border-[var(--boop-line)] hover:bg-[color-mix(in_oklch,var(--boop-ink)_7%,var(--boop-panel))]"
              } disabled:opacity-50`}
            >
              Auto{isGroceryList && !selectedCategory ? ` (${availableCategories.find(a => a.id === autoCategory)?.name ?? "Other"})` : ""}
            </button>
            {availableCategories.map((cat) => (
              <button
                key={cat.id}
                type="button"
                onClick={() => canEdit && setDraft("selectedCategory", cat.id)}
                disabled={!canEdit}
                className={`px-2.5 py-1.5 text-xs font-medium rounded-lg border transition-all ${
                  selectedCategory === cat.id
                    ? "bg-amber-100 dark:bg-amber-900/40 text-amber-700 dark:text-amber-400 border-amber-300 dark:border-amber-700"
                    : effectiveCategory === cat.id && !selectedCategory
                      ? "bg-amber-50 dark:bg-amber-900/20 text-amber-600 dark:text-amber-500 border-amber-200 dark:border-amber-800"
                      : "bg-[var(--boop-panel)] text-[var(--boop-muted)] border-[var(--boop-line)] hover:bg-[color-mix(in_oklch,var(--boop-ink)_7%,var(--boop-panel))]"
                } disabled:opacity-50`}
              >
                {cat.emoji} {cat.name}
              </button>
            ))}
          </div>
        </div>

        {/* Due Date */}
        <div>
          <label className="block text-xs font-medium text-[var(--boop-muted)] mb-1">
            Due Date
          </label>
          <NaturalDateInput
            value={dueDate}
            onChange={value => setDraft("dueDate", value)}
            disabled={!canEdit}
          />
        </div>

        {/* Recurrence */}
        <div>
          <label className="flex items-center gap-2 text-xs font-medium text-[var(--boop-muted)] mb-2">
            <input
              type="checkbox"
              checked={hasRecurrence}
              onChange={(e) => setDraft("hasRecurrence", e.target.checked)}
              disabled={!canEdit}
              className="rounded border-[var(--boop-line)] text-amber-500 focus:ring-amber-500"
            />
            Recurring
          </label>
          {hasRecurrence && (
            <div className="space-y-3 pl-1">
              {/* Frequency + Interval row */}
              <div className="flex items-center gap-2">
                <span className="text-xs text-[var(--boop-muted)] flex-shrink-0">Every</span>
                <input
                  type="number"
                  min={1}
                  max={99}
                  value={recurrenceInterval}
                  onChange={(e) => setDraft("recurrenceInterval", Math.max(1, parseInt(e.target.value) || 1))}
                  disabled={!canEdit}
                  className="w-16 px-2 py-1.5 bg-[var(--boop-panel)] border border-[var(--boop-line)] rounded-lg text-sm text-center text-[var(--boop-ink)] focus:outline-none focus:ring-2 focus:ring-amber-500 disabled:opacity-50"
                />
                <select
                  value={recurrenceFrequency}
                  onChange={(e) => setDraft("recurrenceFrequency", e.target.value as RecurrenceFrequency)}
                  disabled={!canEdit}
                  className="flex-1 px-3 py-1.5 bg-[var(--boop-panel)] border border-[var(--boop-line)] rounded-lg text-sm text-[var(--boop-ink)] focus:outline-none focus:ring-2 focus:ring-amber-500 disabled:opacity-50"
                >
                  <option value="daily">{recurrenceInterval === 1 ? "day" : "days"}</option>
                  <option value="weekly">{recurrenceInterval === 1 ? "week" : "weeks"}</option>
                  <option value="monthly">{recurrenceInterval === 1 ? "month" : "months"}</option>
                </select>
              </div>
              {/* End date (optional) */}
              <div>
                <label className="block text-xs text-[var(--boop-dim)] mb-1">
                  End date (optional)
                </label>
                <input
                  type="date"
                  value={recurrenceEndDate}
                  onChange={(e) => setDraft("recurrenceEndDate", e.target.value)}
                  disabled={!canEdit}
                  className="w-full px-3 py-1.5 bg-[var(--boop-panel)] border border-[var(--boop-line)] rounded-lg text-sm text-[var(--boop-ink)] focus:outline-none focus:ring-2 focus:ring-amber-500 disabled:opacity-50"
                />
              </div>
            </div>
          )}
        </div>

        {hasServerItem && <>
        {/* Tags */}
        <div>
          <label className="block text-xs font-medium text-[var(--boop-muted)] mb-2">
            Tags
          </label>
          <TagSelector
            listId={item.listId}
            itemId={item._id}
            selectedTagIds={item.tags ?? []}
            onSaving={pending => setPendingTags(count => count + (pending ? 1 : -1))}
            userDid={userDid}
            legacyDid={legacyDid}
            canEdit={canEdit && !isSaving && !waitingForTag}
          />
        </div>

        {/* Sub-items */}
        <div>
          <label className="block text-xs font-medium text-[var(--boop-muted)] mb-2">
            Sub-items / Checklist
          </label>
          <SubItems
            parentId={item._id}
            listId={item.listId}
            userDid={userDid}
            legacyDid={legacyDid}
            canEdit={canEdit}
          />
        </div>

        {/* Attachments */}
        <div>
          <label className="block text-xs font-medium text-[var(--boop-muted)] mb-2">
            Attachments
          </label>
          <Attachments
            itemId={item._id}
            userDid={userDid}
            legacyDid={legacyDid}
            canEdit={canEdit}
          />
        </div>

        </>}

        {/* Activity */}
        <div>
          <label className="block text-xs font-medium text-[var(--boop-muted)] mb-2">
            Activity
          </label>
          <div className="space-y-1.5 max-h-40 overflow-y-auto rounded-lg border border-[var(--boop-line)] bg-[var(--boop-panel)] p-2">
            {[
              { type: "created", at: item.createdAt, did: item.createdByDid, text: "Created item" },
              ...(item.checkedAt
                ? [{ type: "checked", at: item.checkedAt, did: item.checkedByDid ?? item.createdByDid, text: item.checked ? "Checked off" : "Updated check status" }]
                : []),
              ...((comments ?? []).map((comment) => ({
                type: "comment",
                at: comment.createdAt,
                did: comment.userDid,
                agentName: comment.agentName,
                text: `Commented: ${comment.text.slice(0, 60)}`,
              }))),
            ]
              .sort((a, b) => b.at - a.at)
              .map((entry, index) => (
                <div key={`${entry.type}-${entry.at}-${index}`} className="text-xs text-[var(--boop-muted)]">
                  <span className="font-medium text-[var(--boop-ink)]">
                    {"agentName" in entry && entry.agentName ? `${entry.agentName} (bot)`
                      : participantProfiles?.[entry.did]?.displayName ?? `${entry.did.slice(0, 8)}…`}
                  </span>{" "}
                  {entry.text}
                  <span className="text-[var(--boop-dim)]"> · {new Date(entry.at).toLocaleString()}</span>
                </div>
              ))}
          </div>
        </div>

        {hasServerItem && <>
        {/* Comments */}
        <div>
          <label className="block text-xs font-medium text-[var(--boop-muted)] mb-2">
            Comments
          </label>
          <Comments
            itemId={item._id}
            canEdit={canEdit}
          />
        </div>

        </>}

        {/* Originals Provenance Info */}
        {hasServerItem && <div>
          <ItemProvenanceInfo item={item} />
        </div>}
      </div>
    </Panel>
  );
}
