import { botLabel } from "../../shared/boardBots";
/**
 * Component for a single item in a list.
 *
 * Shows checkbox, name, attribution, and remove button.
 * Features improved design, dark mode, and haptic feedback.
 * Supports notes, due dates, URLs, and recurrence.
 */

import { Icon } from "./ui/Icon";
import { useState, useRef, lazy, Suspense, memo } from "react";
import type { Id } from "../../convex/_generated/dataModel";
import { ItemAttribution, ItemStamp } from "./ItemAttribution";
import { useSettings } from "../hooks/useSettings";
import { useOffline } from "../hooks/useOffline";
import type { OptimisticItem } from "../hooks/useOptimisticItems";
import { useSubItemProgress } from "./SubItems";
import { shareItem } from "../lib/share";

// Lazy load the details modal
const ItemDetailsModal = lazy(() => import("./ItemDetailsModal").then(m => ({ default: m.ItemDetailsModal })));

interface ListItemProps {
  item: OptimisticItem;
  userDid: string;
  legacyDid?: string;
  canEdit?: boolean;
  isDragging?: boolean;
  isDragOver?: boolean;
  isFocused?: boolean;
  reserveDragSpace?: boolean;
  onDragStart?: () => void;
  onDragOver?: (e: React.DragEvent) => void;
  onDragEnd?: () => void;
  onTouchStart?: (e: React.TouchEvent, itemId: string, element: HTMLElement) => void;
  onCheck?: (itemId: Id<"items">, checkedByDid: string, legacyDid?: string) => Promise<void>;
  onUncheck?: (itemId: Id<"items">, userDid: string, legacyDid?: string) => Promise<void>;
  onRemove?: (itemId: Id<"items">, userDid: string, legacyDid?: string) => Promise<void>;
  // Selection mode props
  isSelectMode?: boolean;
  isSelected?: boolean;
  onToggleSelect?: () => void;
  onLongPress?: () => void;
}

export const ListItem = memo(function ListItem({
  item,
  userDid,
  legacyDid,
  canEdit: canUserEdit = true,
  isDragging = false,
  isDragOver = false,
  isFocused = false,
  reserveDragSpace,
  onDragStart,
  onDragOver,
  onDragEnd,
  onTouchStart,
  onCheck,
  onUncheck,
  onRemove,
  isSelectMode = false,
  isSelected = false,
  onToggleSelect,
  onLongPress,
}: ListItemProps) {
  const { haptic } = useSettings();
  const { queueMutation } = useOffline();
  
  const [isUpdating, setIsUpdating] = useState(false);
  const [showDetails, setShowDetails] = useState(false);
  const itemRef = useRef<HTMLDivElement>(null);
  const longPressTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  
  // Get sub-item progress (only for top-level items)
  const subItemProgress = useSubItemProgress(item._id);
  const assigneeDids = item.assigneeDids ?? (item.assigneeDid ? [item.assigneeDid] : []);

  // Long-press handling for entering select mode
  const handlePointerDown = () => {
    if (!canUserEdit || isSelectMode) return;
    longPressTimeoutRef.current = setTimeout(() => {
      onLongPress?.();
    }, 500); // 500ms long press
  };

  const handlePointerUp = () => {
    if (longPressTimeoutRef.current) {
      clearTimeout(longPressTimeoutRef.current);
      longPressTimeoutRef.current = null;
    }
  };

  const handlePointerLeave = () => {
    if (longPressTimeoutRef.current) {
      clearTimeout(longPressTimeoutRef.current);
      longPressTimeoutRef.current = null;
    }
  };
  
  // Format due date for display
  const dueDateStr = item.dueDate 
    ? new Date(item.dueDate).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
    : null;
  
  // Check if overdue
  const isOverdue = item.dueDate && !item.checked && item.dueDate < Date.now();

  const handleToggleCheck = async () => {
    if (isUpdating) return;
    haptic(item.checked ? 'light' : 'success');
    setIsUpdating(true);
    try {
      if (item.checked) {
        if (onUncheck) await onUncheck(item._id, userDid, legacyDid);
        else await queueMutation({ type: "uncheckItem", payload: { itemId: item._id, userDid, legacyDid } });
      } else {
        if (onCheck) await onCheck(item._id, userDid, legacyDid);
        else await queueMutation({ type: "checkItem", payload: { itemId: item._id, checkedByDid: userDid, legacyDid, checkedAt: Date.now() } });
      }
    } catch (err) {
      console.error("Failed to toggle item:", err);
      haptic('error');
    } finally {
      setIsUpdating(false);
    }
  };

  const handleRemove = async () => {
    if (isUpdating) return;
    haptic('medium');
    setIsUpdating(true);
    try {
      if (onRemove) await onRemove(item._id, userDid, legacyDid);
      else await queueMutation({ type: "removeItem", payload: { itemId: item._id, userDid, legacyDid } });
    } catch (err) {
      console.error("Failed to remove item:", err);
      haptic('error');
      setIsUpdating(false);
    }
  };

  const handleShare = async () => {
    haptic('light');
    
    const listUrl = `${window.location.origin}/d/${item.listId}`;
    const listName = "My List"; // We don't have the list name here, so use a generic name
    
    try {
      await shareItem(item.name, listName, listUrl);
      haptic('success');
    } catch (error) {
      console.error('Share failed:', error);
      haptic('error');
    }
  };

  const canDrag = canUserEdit && !isSelectMode && !!onDragStart;
  const showDragHandle = canDrag || (canUserEdit && !isSelectMode && !!onTouchStart);

  return (
    <div
      ref={itemRef}
      draggable={canDrag}
      onDragStart={(e) => {
        if (!canDrag) return;
        e.dataTransfer.effectAllowed = "move";
        onDragStart();
      }}
      onDragOver={canDrag ? onDragOver : undefined}
      onDragEnd={canDrag ? onDragEnd : undefined}
      onPointerDown={handlePointerDown}
      onPointerUp={handlePointerUp}
      onPointerLeave={handlePointerLeave}
      onClick={isSelectMode ? onToggleSelect : undefined}
      data-boop-item=""
      data-state={item.checked ? "done" : "open"}
      className={`flex items-center gap-2 px-4 py-2.5 min-h-[60px] transition-all touch-manipulation ${
        isDragging 
          ? "opacity-50 bg-[var(--boop-panel)] scale-[1.02]" 
          : "hover:bg-[var(--boop-panel)]/60"
      } ${
        isDragOver 
          ? "border-t-2 border-amber-500 -mt-0.5" 
          : ""
      } ${
        item._isOptimistic 
          ? "opacity-60" 
          : ""
      } ${
        ""
      } ${
        isSelected
          ? "bg-amber-50 dark:bg-amber-900/30 ring-2 ring-amber-400 dark:ring-amber-600"
          : ""
      } ${
        isFocused && !isSelected
          ? "bg-amber-50 dark:bg-amber-900/20 ring-2 ring-amber-300 dark:ring-amber-700"
          : ""
      } ${
        isSelectMode
          ? "cursor-pointer"
          : ""
      }`}
    >
      {/* Selection checkbox - show in select mode */}
      {isSelectMode && canUserEdit && (
        <div
          className={`flex-shrink-0 w-8 h-8 rounded-lg flex items-center justify-center transition-all -ml-2`}
          role="checkbox"
          aria-checked={isSelected}
          aria-label={`Select ${item.name}`}
        >
          <div className={`w-6 h-6 rounded-full flex items-center justify-center transition-all ${
            isSelected
              ? "bg-[var(--boop-accent)] text-white"
              : "bg-[var(--boop-panel)]"
          }`}>
            {isSelected && (
              <svg className="w-4 h-4" fill="currentColor" viewBox="0 0 20 20" aria-hidden="true">
                <path
                  fillRule="evenodd"
                  d="M16.707 5.293a1 1 0 010 1.414l-8 8a1 1 0 01-1.414 0l-4-4a1 1 0 011.414-1.414L8 12.586l7.293-7.293a1 1 0 011.414 0z"
                  clipRule="evenodd"
                />
              </svg>
            )}
          </div>
        </div>
      )}

      {reserveDragSpace && canUserEdit && !isSelectMode && !showDragHandle && (
        <span aria-hidden="true" className="flex-shrink-0 w-6 sm:w-8 -ml-2" />
      )}
      {showDragHandle && (
        <button
          data-llm-label="off"
          className="flex-shrink-0 w-6 sm:w-8 h-8 flex items-center justify-center text-[color-mix(in_oklch,var(--boop-ink)_25%,transparent)] cursor-grab active:cursor-grabbing hover:text-[var(--boop-dim)] transition-colors touch-none select-none -ml-2"
          aria-label="Drag to reorder"
          onTouchStart={(e) => {
            if (itemRef.current && onTouchStart) {
              onTouchStart(e, item._id, itemRef.current);
            }
          }}
          tabIndex={-1}
        >
          <svg className="w-5 h-5" fill="currentColor" viewBox="0 0 20 20" aria-hidden="true">
            <path d="M7 2a2 2 0 1 0 .001 4.001A2 2 0 0 0 7 2zm0 6a2 2 0 1 0 .001 4.001A2 2 0 0 0 7 8zm0 6a2 2 0 1 0 .001 4.001A2 2 0 0 0 7 14zm6-8a2 2 0 1 0-.001-4.001A2 2 0 0 0 13 6zm0 2a2 2 0 1 0 .001 4.001A2 2 0 0 0 13 8zm0 6a2 2 0 1 0 .001 4.001A2 2 0 0 0 13 14z" />
          </svg>
        </button>
      )}

      {/* Checkbox - larger touch target (hidden in select mode) */}
      {!isSelectMode && (canUserEdit ? (
        <button
          onClick={(e) => {
            e.stopPropagation();
            handleToggleCheck();
          }}
          disabled={isUpdating}
          className={`flex-shrink-0 w-10 h-10 rounded-lg flex items-center justify-center transition-all active:scale-90 disabled:opacity-50 -ml-2`}
          aria-label={item.checked ? `Uncheck ${item.name}` : `Check ${item.name}`}
        >
          <div
            className={`w-6 h-6 rounded-[7px] flex items-center justify-center transition-all ${
              item.checked
                ? "bg-[var(--boop-ink)] text-[var(--boop-card)]"
                : "bg-[var(--boop-card)] border-[1.8px] border-[color-mix(in_oklch,var(--boop-ink)_45%,transparent)] hover:border-[var(--boop-accent)]"
            }`}
          >
            {item.checked && (
              <svg className="w-3 h-3" viewBox="0 0 12 12" fill="none" aria-hidden="true">
                <path
                  d="M2.5 6.5l2.5 2.5 5-6"
                  stroke="currentColor"
                  strokeWidth="1.8"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            )}
          </div>
        </button>
      ) : (
        // Read-only checkbox display for viewers
        <div
          className={`flex-shrink-0 w-6 h-6 rounded-[7px] flex items-center justify-center ${
            item.checked
              ? "bg-[var(--boop-ink)] text-[var(--boop-card)]"
              : "border-[1.8px] border-[color-mix(in_oklch,var(--boop-ink)_45%,transparent)]"
          }`}
          role="checkbox"
          aria-checked={item.checked}
          aria-label={`${item.name} is ${item.checked ? 'checked' : 'unchecked'}`}
        >
          {item.checked && (
            <svg className="w-3 h-3" viewBox="0 0 12 12" fill="none" aria-hidden="true">
              <path
                d="M2.5 6.5l2.5 2.5 5-6"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          )}
        </div>
      ))}

      {/* Item content - clickable to open details (or toggle selection in select mode) */}
      <div
        onClick={(e) => {
          e.stopPropagation();
          if (isSelectMode) {
            return;
          }
          haptic('selection');
          setShowDetails(true);
        }}
        className={`flex-1 min-w-0 text-left rounded px-1 -mx-1 transition-colors ${
          isSelectMode ? "" : "hover:bg-[color-mix(in_oklch,var(--boop-panel)_50%,transparent)] cursor-pointer"
        }`}
      >
        <div className="item-heading flex items-center gap-1.5">
          {/* LLM mode: state and priority as words, not only colour or shape */}
          <span className="llm-only llm-tag" data-tone={item.checked ? "done" : "open"}>
            {item.checked ? "Done" : "Open"}
          </span>
          {item.priority && !item.checked && (
            <span className="llm-only llm-tag" aria-hidden="true">{`Priority: ${item.priority}`}</span>
          )}
          {/* Priority indicator */}
          {item.priority && !item.checked && (
            <span 
              className={`flex-shrink-0 w-2 h-2 rounded-full ${
                item.priority === "high" ? "bg-red-500" :
                item.priority === "medium" ? "bg-yellow-500" :
                "bg-amber-500"
              }`}
              role="img"
              aria-label={`${item.priority} priority`}
            />
          )}
          <p
            className={`text-[16px] sm:text-[15px] leading-snug transition-all truncate ${
              item.checked 
                ? "text-[var(--boop-muted)]" 
                : "text-[var(--boop-ink)]"
            }`}
          >
            {item.name}
          </p>
          {/* Indicators for extras */}
          {item.url && (
            <span className="text-[var(--boop-muted)] flex-shrink-0 inline-flex items-center" role="img" aria-label="Has link">
              <Icon name="link" className="w-3.5 h-3.5" />
              <span className="sr-only">Link attached</span>
            </span>
          )}
          {item.recurrence && (
            <span 
              className="text-[var(--boop-muted)] flex-shrink-0 inline-flex items-center text-[12px] leading-none gap-0.5 px-1 py-0.5 rounded" 
              role="img" 
              aria-label={`Repeats every ${item.recurrence.interval && item.recurrence.interval > 1 ? `${item.recurrence.interval} ` : ""}${item.recurrence.frequency.replace("ly", item.recurrence.interval && item.recurrence.interval > 1 ? "s" : "")}`}
              title={`Repeats every ${item.recurrence.interval && item.recurrence.interval > 1 ? `${item.recurrence.interval} ` : ""}${item.recurrence.frequency === "daily" ? (item.recurrence.interval && item.recurrence.interval > 1 ? "days" : "day") : item.recurrence.frequency === "weekly" ? (item.recurrence.interval && item.recurrence.interval > 1 ? "weeks" : "week") : (item.recurrence.interval && item.recurrence.interval > 1 ? "months" : "month")}`}
            >
              <Icon name="refresh" className="w-3.5 h-3.5" />
            </span>
          )}
        </div>
        <div className="flex items-center gap-2 min-w-0 whitespace-nowrap overflow-hidden">
          <ItemAttribution item={item} />
          {/* Due date badge */}
          {dueDateStr && (
            <span className={`text-[10px] px-1.5 py-0.5 rounded-full flex-shrink-0 inline-flex items-center gap-0.5 ${
              isOverdue 
                ? 'bg-red-100 dark:bg-red-900/30 text-red-600 dark:text-red-400'
                : 'bg-[var(--boop-panel)] text-[var(--boop-muted)]'
            }`}>
              <Icon name="calendar" className="w-3 h-3" /> {dueDateStr}
            </span>
          )}
          {/* Notes indicator */}
          {item.description && (
            <span className="text-[var(--boop-dim)] flex-shrink-0 inline-flex items-center" title="Has notes" role="img" aria-label="Has notes"><Icon name="file" className="w-3 h-3" /></span>
          )}
          {/* Assignee indicator */}
          {assigneeDids.map(assigneeDid => (
            <span
              className="text-[10px] px-1.5 py-0.5 rounded-full flex-shrink-0 inline-flex items-center gap-0.5 bg-[var(--boop-panel)] text-[var(--boop-muted)]"
              key={assigneeDid}
              title={`Assigned to ${botLabel(assigneeDid) ?? assigneeDid}`}
            >
              <Icon name="user" className="w-3 h-3" />
              {botLabel(assigneeDid) ?? (assigneeDid === userDid ? "You" : assigneeDid.length > 12 ? `…${assigneeDid.slice(-8)}` : assigneeDid)}
            </span>
          ))}
          {/* Attachments indicator */}
          {item.attachments && item.attachments.length > 0 && (
            <span className="text-[10px] text-[var(--boop-dim)] flex-shrink-0 inline-flex items-center gap-0.5" title={`${item.attachments.length} attachment${item.attachments.length > 1 ? 's' : ''}`}>
              <Icon name="paperclip" className="w-3 h-3" /> {item.attachments.length}
            </span>
          )}
          {/* Sub-items indicator */}
          {subItemProgress && (
            <span 
              className={`text-[10px] px-1.5 py-0.5 rounded-full flex-shrink-0 inline-flex items-center gap-0.5 ${
                subItemProgress.checked === subItemProgress.total
                  ? 'bg-[var(--boop-accent-soft)] text-[var(--boop-accent-ink)]'
                  : 'border border-[var(--boop-line)] text-[var(--boop-muted)]'
              }`}
              title={`${subItemProgress.checked} of ${subItemProgress.total} sub-items done`}
            >
              <Icon name="list" className="w-3 h-3" /> {subItemProgress.checked}/{subItemProgress.total}
            </span>
          )}
        </div>
      </div>

      {/* Decorative stamp; LLM mode hides it ("Checked by" text carries the same facts). */}
      {item.checked && <span className="contents llm-hide"><ItemStamp item={item} /></span>}

      {/* Share button - only show if not in select mode */}
      {!isSelectMode && (
        <button
          onClick={(e) => {
            e.stopPropagation();
            handleShare();
          }}
          className="hidden sm:flex flex-shrink-0 w-8 h-8 items-center justify-center text-[var(--boop-dim)] hover:text-amber-600 dark:hover:text-amber-400 hover:bg-amber-50 dark:hover:bg-amber-900/20 rounded-lg transition-all active:scale-90"
          aria-label="Share item"
          data-llm-label="Share"
        >
          <svg
            className="w-4 h-4"
            fill="none"
            stroke="currentColor"
            viewBox="0 0 24 24"
          >
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              strokeWidth={2}
              d="M8.684 13.342C8.886 12.938 9 12.482 9 12c0-.482-.114-.938-.316-1.342m0 2.684a3 3 0 110-2.684m0 2.684l6.632 3.316m-6.632-6l6.632-3.316m0 0a3 3 0 105.367-2.684 3 3 0 00-5.367 2.684zm0 9.316a3 3 0 105.368 2.684 3 3 0 00-5.368-2.684z"
            />
          </svg>
        </button>
      )}

      {/* Remove button - only show if user can edit and not in select mode */}
      {canUserEdit && !isSelectMode && (
        <button
          onClick={(e) => {
            e.stopPropagation();
            handleRemove();
          }}
          disabled={isUpdating}
          className="flex-shrink-0 w-8 h-8 flex items-center justify-center text-[var(--boop-dim)] hover:text-red-600 dark:hover:text-red-400 hover:bg-red-50 dark:hover:bg-red-900/20 rounded-lg disabled:opacity-50 transition-all active:scale-90 -mr-2"
          aria-label={`Remove ${item.name}`}
          data-llm-label="Remove"
        >
          <svg
            className="w-4 h-4"
            fill="none"
            stroke="currentColor"
            viewBox="0 0 24 24"
            aria-hidden="true"
          >
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              strokeWidth={2}
              d="M6 18L18 6M6 6l12 12"
            />
          </svg>
        </button>
      )}

      {/* Details Modal */}
      {showDetails && (
        <Suspense fallback={null}>
          <ItemDetailsModal
            item={item}
            userDid={userDid}
            legacyDid={legacyDid}
            canEdit={canUserEdit}
            onClose={() => setShowDetails(false)}
          />
        </Suspense>
      )}
    </div>
  );
});
