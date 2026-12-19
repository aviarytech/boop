/**
 * List view page showing items in a single list.
 *
 * Displays list header with actions, items, and add item input.
 * Features improved design, dark mode, and better empty states.
 * Supports list view and calendar view modes.
 */

import { listRows } from "../lib/listOrder";
import { matchesItemId } from "../lib/optimisticItems";
import React, { useState, useCallback, useRef, lazy, Suspense, useEffect, useMemo } from "react";
import { useParams, useNavigate, useLocation, Link, Navigate } from "react-router-dom";
import { useQuery, useMutation } from "../lib/authenticatedConvex";
import { api } from "../../convex/_generated/api";
import type { Id, Doc } from "../../convex/_generated/dataModel";
import { useCurrentUser } from "../hooks/useCurrentUser";
import { useOptimisticItems, type OptimisticItem } from "../hooks/useOptimisticItems";
import { useOffline } from "../hooks/useOffline";
import { useSettings } from "../hooks/useSettings";
import { useTouchDrag } from "../hooks/useTouchDrag";
import { useNotifications } from "../hooks/useNotifications";
import { useKeyboardShortcuts, KeyboardShortcutsHelp, type Shortcut } from "../hooks/useKeyboardShortcuts";
import { classifyItem } from "../lib/groceryAisles";
import { groupByCategory, hasOwnCategories, resolveCategories, type Category } from "../lib/categories";
import { CategoryHeaderMenu } from "../components/CategoryHeaderMenu";
import { useCategories } from "../hooks/useCategories";
import { shareList } from "../lib/share";
import { buildListResourceUrl } from "../lib/webvh";
import { recordLatencyMs, setGaugeMetric } from "../lib/observability";
import { AddItemInput } from "../components/AddItemInput";
import { NestedListItem } from "../components/NestedListItem";
import { useStreaks } from "../hooks/useStreaks";
import { StreakBadge } from "../components/StreakBadge";
import { LegacyBadge } from "../components/LegacyBadge";
import { RemintListModal } from "../components/RemintListModal";
import { useListOriginal } from "../hooks/useListOriginal";
import { badgeSignature, useListVerification } from "../hooks/useListVerification";
import { buildListSnapshot } from "../lib/originals";
import { StreakCelebration } from "../components/StreakCelebration";
import { NoItemsEmptyState } from "../components/ui/EmptyState";
import { ListViewSkeleton } from "../components/ui/Skeleton";
import { CalendarView } from "../components/CalendarView";
import { useBoardIssue } from "../components/board/useBoardIssue";
import { BoardView } from "../components/board/BoardView";
import { BoardSkeleton } from "../components/board/BoardSkeleton";
import { BatchOperations } from "../components/BatchOperations";
import { HeaderActionsMenu, TOOLBAR_BUTTON } from "../components/HeaderActionsMenu";
import { Icon } from "../components/ui/Icon";
import { ListVerificationBadge, type VerificationState } from "../components/VerificationBadge";
import { isNote } from "../../convex/lib/noteBody";

// Lazy-loaded modals for better bundle splitting
const DeleteListDialog = lazy(() => import("../components/DeleteListDialog").then(m => ({ default: m.DeleteListDialog })));
const ShareModal = lazy(() => import("../components/ShareModal").then(m => ({ default: m.ShareModal })));
const PublishModal = lazy(() => import("../components/publish/PublishModal").then(m => ({ default: m.PublishModal })));
const BoardIssuePanel = lazy(() => import("../components/board/BoardIssuePanel"));
const ItemDetailsModal = lazy(() => import("../components/ItemDetailsModal").then(m => ({ default: m.ItemDetailsModal })));
const SaveAsTemplateModal = lazy(() => import("../components/SaveAsTemplateModal").then(m => ({ default: m.SaveAsTemplateModal })));
const RenameListDialog = lazy(() => import("../components/RenameListDialog").then(m => ({ default: m.RenameListDialog })));
const ChangeCategoryDialog = lazy(() => import("../components/ChangeCategoryDialog").then(m => ({ default: m.ChangeCategoryDialog })));

type ViewMode = "list" | "calendar" | "board";
type ItemViewMode = "alphabetical" | "categorized" | "board";

export function ListView() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const location = useLocation();
  const { did, legacyDid, isLoading: userLoading } = useCurrentUser();
  const { haptic } = useSettings();
  const { scheduleItemsNotifications, isEnabled: notificationsEnabled } = useNotifications({ userDid: did });

  const [isDeleteDialogOpen, setIsDeleteDialogOpen] = useState(false);
  const [isShareModalOpen, setIsShareModalOpen] = useState(
    () => !!(location.state as { openShare?: boolean } | null)?.openShare
  );
  const [isPublishModalOpen, setIsPublishModalOpen] = useState(false);
  const [isSaveTemplateModalOpen, setIsSaveTemplateModalOpen] = useState(false);
  const [isRenameDialogOpen, setIsRenameDialogOpen] = useState(false);
  const [isCategoryDialogOpen, setIsCategoryDialogOpen] = useState(false);
  const [draggedItemId, setDraggedItemId] = useState<Id<"items"> | null>(null);
  const [dragOverItemId, setDragOverItemId] = useState<Id<"items"> | null>(null);
  const [selectedView, setViewMode] = useState<ViewMode>(() => new URLSearchParams(location.search).has("card") ? "board" : "list");
  const [doneCollapsed, setDoneCollapsed] = useState(true);
  // Store only IDs to avoid stale snapshots - we'll look up live items from the reactive items array
  const [selectedCalendarItemId, setSelectedCalendarItemId] = useState<Id<"items"> | null>(null);
  const itemsContainerRef = useRef<HTMLDivElement>(null);
  
  // Multi-select state
  const [isSelectMode, setIsSelectMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<Id<"items">>>(new Set());
  
  // Keyboard navigation state
  const [focusedIndex, setFocusedIndex] = useState<number | null>(null);
  // Store only ID to avoid stale snapshots - we'll look up live item from the reactive items array
  const [editingItemId, setEditingItemId] = useState<Id<"items"> | null>(
    () => new URLSearchParams(location.search).get("itemId") as Id<"items"> | null
  );
  const addItemInputRef = useRef<HTMLInputElement>(null);

  const listId = id as Id<"lists">;
  const list = useQuery(api.lists.getList, { listId });
  const access = useQuery(api.listGrants.getMyListAccess, list ? { listId } : "skip");
  // getList already enforces read authority, including accepted private grants.
  // Publication alone never confers content-editing or management capabilities.
  const userIsOwner = access?.role === "owner";
  const canUserEdit = userIsOwner || access?.role === "editor";

  const listLoadStartedAtRef = useRef(performance.now());
  const hasRecordedRenderLatencyRef = useRef(false);

  // Use optimistic items hook (with offline cache fallback)
  const {
    items,
    addItem,
    checkItem,
    uncheckItem,
    reorderItems,
    removeItem,
    queueBatch,
    updateItem,
    isLoading: itemsLoading,
    usingCache,
    serverReady: itemsServerReady,
  } = useOptimisticItems(listId);

  const { issue, openIssue, closeIssue } = useBoardIssue(items);
  const viewMode = issue ? "board" : selectedView;
  const needsLabel = userIsOwner ? "Needs you to:" : `Waiting on ${access?.ownerName ?? "the list owner"}:`;

  // Genesis commits to the list as it is when minted, so wait for its items.
  const { isOnline } = useOffline();
  const originalContent = useMemo(
    () => list && !itemsLoading && !usingCache
      ? { kind: "list" as const, snapshot: buildListSnapshot(list.name, items) }
      : null,
    [list, items, itemsLoading, usingCache]
  );
  const original = useListOriginal(list, userIsOwner, originalContent, isOnline);
  const isLegacyList = original.isLegacy;
  const verification = useListVerification(list);
  
  // Streak tracking
  const { streak, recordTaskCompletion } = useStreaks(did ?? undefined);
  const [celebrationMilestone, setCelebrationMilestone] = useState<number | null>(null);

  useEffect(() => {
    if (hasRecordedRenderLatencyRef.current) return;
    if (!list || itemsLoading) return;

    hasRecordedRenderLatencyRef.current = true;
    recordLatencyMs("list_render_latency_ms", performance.now() - listLoadStartedAtRef.current, {
      route: `/list/${listId}`,
      env: import.meta.env.MODE,
    });
  }, [list, itemsLoading, listId]);

  useEffect(() => {
    setGaugeMetric("active_presence_sessions", 1, {
      route: `/list/${listId}`,
      env: import.meta.env.MODE,
    });

    return () => {
      setGaugeMetric("active_presence_sessions", 0, {
        route: `/list/${listId}`,
        env: import.meta.env.MODE,
      });
    };
  }, [listId]);

  // Wrap checkItem to also record streak
  const checkItemWithStreak = useCallback(
    async (itemId: Id<"items">, checkedByDid: string, legacyDid?: string) => {
      if (!canUserEdit) return;
      await checkItem(itemId, checkedByDid, legacyDid);
      const milestone = recordTaskCompletion();
      if (milestone !== null) {
        setCelebrationMilestone(milestone);
      }
    },
    [canUserEdit, checkItem, recordTaskCompletion]
  );

  // Mutation for removing items via keyboard

  // Custom aisle state
  const addCategoryMutation = useMutation(api.itemCategories.addListCategory);
  const renameCategoryMutation = useMutation(api.itemCategories.renameListCategory);
  const setCategoryEmojiMutation = useMutation(api.itemCategories.setListCategoryEmoji);
  const moveCategoryMutation = useMutation(api.itemCategories.moveListCategory);
  const deleteCategoryMutation = useMutation(api.itemCategories.deleteListCategory);
  const [showAddAisle, setShowAddAisle] = useState(false);
  const [newAisleName, setNewAisleName] = useState("");
  const [newAisleEmoji, setNewAisleEmoji] = useState("🏷️");

  // Multi-select callbacks (after items is defined)
  const toggleSelection = useCallback((itemId: Id<"items">) => {
    if (!canUserEdit) return;
    haptic('light');
    setSelectedIds(prev => {
      const newSet = new Set(prev);
      if (newSet.has(itemId)) {
        newSet.delete(itemId);
      } else {
        newSet.add(itemId);
      }
      // Exit select mode if no items selected
      if (newSet.size === 0) {
        setIsSelectMode(false);
      }
      return newSet;
    });
  }, [canUserEdit, haptic]);

  const enterSelectMode = useCallback((itemId: Id<"items">) => {
    if (!canUserEdit) return;
    haptic('medium');
    setIsSelectMode(true);
    setSelectedIds(new Set([itemId]));
  }, [canUserEdit, haptic]);

  const selectAll = useCallback(() => {
    haptic('light');
    setSelectedIds(new Set(items.map(item => item._id)));
  }, [items, haptic]);

  const clearSelection = useCallback(() => {
    haptic('light');
    setSelectedIds(new Set());
    setIsSelectMode(false);
  }, [haptic]);

  const { categories } = useCategories();

  // Detect grocery lists by category name
  const isGroceryList = useMemo(() => {
    if (!list || !list.categoryId) return false;
    const cat = categories.find((c: { _id: Id<"categories">; name: string }) => c._id === list.categoryId);
    if (cat) return cat.name.toLowerCase().includes("grocer");
    // Fallback: for shared lists, the category belongs to the owner's data,
    // so check the list name instead.
    return list.name?.toLowerCase().includes("grocer") ?? false;
  }, [list, categories]);

  // Item view mode (alphabetical vs categorized) — local state for instant feedback, persisted to list doc
  const updateItemViewModeMutation = useMutation(api.lists.updateItemViewMode);
  const serverItemViewMode: ItemViewMode = list?.itemViewMode ?? (isGroceryList ? "categorized" : "alphabetical");
  const [localItemViewMode, setLocalItemViewMode] = useState<ItemViewMode | null>(null);
  const itemViewMode: ItemViewMode = localItemViewMode ?? serverItemViewMode;
  // "board" is a whole-page mode; the list view under it sorts as it did before.
  const listSortMode: "alphabetical" | "categorized" =
    itemViewMode === "board" ? (isGroceryList ? "categorized" : "alphabetical") : itemViewMode;

  // A local display preference only. Never overwrite the list's shared order or view.
  const [priorityListId, setPriorityListId] = useState<Id<"lists"> | null>(null);
  const flatList = viewMode === "list" && listSortMode === "alphabetical";
  const byPriority = flatList && priorityListId === listId;
  const canReorder = canUserEdit && flatList && !byPriority;
  const rows = useMemo(() => listRows(items, byPriority), [items, byPriority]);
  const activeItems = useMemo(() => rows.filter(item => !item.checked), [rows]);
  const doneItems = useMemo(() => rows.filter(item => item.checked), [rows]);
  // Keyboard shortcuts must follow the displayed rows and skip collapsed Done items.
  const sortedItems = flatList && doneCollapsed ? activeItems : rows;

  // A list saved as a board opens as one (once; the toggle is free after that).
  const openedAsBoardRef = useRef(false);
  useEffect(() => {
    if (openedAsBoardRef.current || list === undefined) return;
    openedAsBoardRef.current = true;
    if (list?.itemViewMode === "board") setViewMode("board");
  }, [list]);

  // Sync local override back to null when server catches up
  useEffect(() => {
    if (localItemViewMode && localItemViewMode === serverItemViewMode) {
      setLocalItemViewMode(null);
    }
  }, [localItemViewMode, serverItemViewMode]);

  const listItemCategories = (list as unknown as { itemCategories?: Category[] } | null | undefined)?.itemCategories;

  // Grocery aisle grouping when in categorized mode - only top-level items
  const aisleGroups = useMemo(() => {
    if (listSortMode !== "categorized") return null;
    const listRow = list as unknown as { itemCategories?: Category[]; customAisles?: Category[] } | undefined;
    // A list that has not been edited yet has no itemCategories and falls back
    // to the grocery defaults; customAisles are only folded in on first edit.
    const categories = resolveCategories(listRow?.itemCategories);
    return {
      groups: groupByCategory(activeItems.map(item => ({ ...item, name: item.name ?? "" })), categories),
      checked: doneItems,
      categories,
    };
  }, [listSortMode, activeItems, doneItems, list]);

  // Look up live items by ID to avoid stale snapshots in modals
  // This ensures tags and other fields update in real-time
  const editingItem = useMemo(() => {
    if (!editingItemId) return null;
    return items.find(item => matchesItemId(item, editingItemId)) as Doc<"items"> | undefined ?? null;
  }, [items, editingItemId]);

  const selectedCalendarItem = useMemo(() => {
    if (!selectedCalendarItemId) return null;
    return items.find(item => item._id === selectedCalendarItemId) as Doc<"items"> | undefined ?? null;
  }, [items, selectedCalendarItemId]);

  // Get publication status
  const publicationStatus = useQuery(api.publication.getPublicationStatus, { listId });

  // Favourite (bookmark) state
  const bookmarkMutation = useMutation(api.publication.bookmarkList);
  const unbookmarkMutation = useMutation(api.publication.unbookmarkList);
  const isBookmarked = useQuery(
    api.publication.isBookmarked,
    did ? { listId } : "skip"
  );
  const [favouritePending, setFavouritePending] = useState(false);

  const handleToggleFavourite = useCallback(async () => {
    if (!did || favouritePending) return;
    setFavouritePending(true);
    haptic("light");
    try {
      if (isBookmarked) {
        await unbookmarkMutation({ listId });
      } else {
        await bookmarkMutation({ listId });
      }
    } catch (err) {
      console.error("Failed to toggle favourite:", err);
      haptic("error");
    } finally {
      setFavouritePending(false);
    }
  }, [did, favouritePending, haptic, isBookmarked, unbookmarkMutation, listId, bookmarkMutation]);


  // Schedule notifications for items with due dates
  // Note: The actual items array type from useOptimisticItems includes Doc<"items"> properties
  useEffect(() => {
    if (notificationsEnabled && items.length > 0) {
      // Filter items that have dueDate and pass them to the scheduler
      const itemsWithDueDates = items.filter(item => 'dueDate' in item && item.dueDate);
      if (itemsWithDueDates.length > 0) {
        // Cast to the expected type - items from the query have the full Doc<"items"> shape
        scheduleItemsNotifications(itemsWithDueDates as unknown as import("../../convex/_generated/dataModel").Doc<"items">[]);
      }
    }
  }, [items, notificationsEnabled, scheduleItemsNotifications]);

  const handleDragStart = useCallback((itemId: Id<"items">) => {
    if (!canReorder) return;
    haptic('light');
    setDraggedItemId(itemId);
  }, [canReorder, haptic]);

  const handleDragOver = useCallback(
    (e: React.DragEvent, itemId: Id<"items">) => {
      e.preventDefault();
      if (draggedItemId && draggedItemId !== itemId) {
        setDragOverItemId(itemId);
      }
    },
    [draggedItemId]
  );

  const handleDragEnd = useCallback(async () => {
    if (!canReorder || !draggedItemId || !dragOverItemId || items.length === 0 || !did) {
      setDraggedItemId(null);
      setDragOverItemId(null);
      return;
    }

    const itemIds = items.map((item) => item._id);
    const draggedIndex = itemIds.indexOf(draggedItemId);
    const targetIndex = itemIds.indexOf(dragOverItemId);

    if (
      draggedIndex !== -1 &&
      targetIndex !== -1 &&
      draggedIndex !== targetIndex
    ) {
      haptic('medium');
      const newItemIds = [...itemIds];
      newItemIds.splice(draggedIndex, 1);
      newItemIds.splice(targetIndex, 0, draggedItemId);
      await reorderItems(newItemIds, did, legacyDid ?? undefined);
    }

    setDraggedItemId(null);
    setDragOverItemId(null);
  }, [canReorder, draggedItemId, dragOverItemId, items, did, legacyDid, reorderItems, haptic]);

  // Touch drag reorder handler
  const handleTouchReorder = useCallback(async (draggedId: string, targetId: string) => {
    if (!canReorder || items.length === 0 || !did) return;

    const itemIds = items.map((item) => item._id);
    const draggedIndex = itemIds.indexOf(draggedId as Id<"items">);
    const targetIndex = itemIds.indexOf(targetId as Id<"items">);

    if (draggedIndex !== -1 && targetIndex !== -1 && draggedIndex !== targetIndex) {
      haptic('medium');
      const newItemIds = [...itemIds];
      newItemIds.splice(draggedIndex, 1);
      newItemIds.splice(targetIndex, 0, draggedId as Id<"items">);
      await reorderItems(newItemIds, did, legacyDid ?? undefined);
    }
  }, [canReorder, items, did, legacyDid, reorderItems, haptic]);

  // Touch drag hook for mobile support
  const touchDrag = useTouchDrag({
    onReorder: handleTouchReorder,
    containerRef: itemsContainerRef,
  });

  // Grocery aisle drag — detect which aisle section a dragged item lands in
  const handleGroceryTouchReorder = useCallback(async (draggedId: string, _targetId: string) => {
    if (!canUserEdit || !did || !itemsContainerRef.current) return;
    // Find which aisle the target item belongs to by walking up the DOM
    const targetEl = itemsContainerRef.current.querySelector(`[data-item-id="${_targetId}"]`);
    if (!targetEl) return;
    const aisleContainer = targetEl.closest('[data-aisle-id]');
    if (!aisleContainer) return;
    const targetAisleId = aisleContainer.getAttribute('data-aisle-id');
    if (!targetAisleId) return;

    // Find the dragged item's current aisle
    const draggedItem = sortedItems.find(i => i._id === draggedId);
    if (!draggedItem) return;
    const currentAisleId = (draggedItem as OptimisticItem & { groceryAisle?: string }).groceryAisle || classifyItem(draggedItem.name);

    if (targetAisleId === currentAisleId) return; // Same aisle, nothing to do

    haptic('medium');
    await updateItem({
      userDid: did,
      itemId: draggedId as Id<"items">,
      groceryAisle: targetAisleId,
    });
  }, [canUserEdit, did, sortedItems, haptic, updateItem]);

  const groceryTouchDrag = useTouchDrag({
    onReorder: handleGroceryTouchReorder,
    containerRef: itemsContainerRef,
  });

  // Determine which aisle is being dragged over (for header highlighting)
  const dragOverAisleId = useMemo(() => {
    if (!aisleGroups) return null;
    const overId = groceryTouchDrag.state.dragOverId;
    if (!overId) return null;
    for (const { category: aisle, items: aisleItems } of aisleGroups.groups) {
      if (aisleItems.some(i => i._id === overId)) return aisle.id;
    }
    return null;
  }, [aisleGroups, groceryTouchDrag.state.dragOverId]);

  // Native share handler
  const handleNativeShare = useCallback(async () => {
    if (!list || publicationStatus?.status !== "active") return;

    const listUrl = buildListResourceUrl(publicationStatus.webvhDid.replace(/\/resources\/list-.+$/, ""), list._id);
    
    try {
      await shareList(list.name, listUrl);
      haptic('success');
    } catch (error) {
      console.error('Share failed:', error);
      haptic('error');
    }
  }, [list, publicationStatus, haptic]);

  // Keyboard shortcuts for power users
  const shortcuts: Shortcut[] = useMemo(() => {
    const canUserEditNow = canUserEdit;
    
    return [
      {
        key: "n",
        description: "New item (focus input)",
        action: () => {
          if (canUserEditNow) {
            addItemInputRef.current?.focus();
          }
        },
      },
      {
        key: "/",
        description: "Focus add item input",
        action: () => {
          if (canUserEditNow) {
            addItemInputRef.current?.focus();
          }
        },
      },
      {
        key: "j",
        description: "Move focus down",
        action: () => {
          if (sortedItems.length === 0) return;
          setFocusedIndex((prev) => {
            if (prev === null) return 0;
            return Math.min(prev + 1, sortedItems.length - 1);
          });
        },
      },
      {
        key: "k",
        description: "Move focus up",
        action: () => {
          if (sortedItems.length === 0) return;
          setFocusedIndex((prev) => {
            if (prev === null) return sortedItems.length - 1;
            return Math.max(prev - 1, 0);
          });
        },
      },
      {
        key: "ArrowDown",
        description: "Move focus down",
        action: () => {
          if (sortedItems.length === 0) return;
          setFocusedIndex((prev) => {
            if (prev === null) return 0;
            return Math.min(prev + 1, sortedItems.length - 1);
          });
        },
      },
      {
        key: "ArrowUp",
        description: "Move focus up",
        action: () => {
          if (sortedItems.length === 0) return;
          setFocusedIndex((prev) => {
            if (prev === null) return sortedItems.length - 1;
            return Math.max(prev - 1, 0);
          });
        },
      },
      {
        key: "x",
        description: "Toggle check on focused item",
        action: () => {
          if (!canUserEditNow || focusedIndex === null || !did) return;
          const item = sortedItems[focusedIndex];
          if (item) {
            if (item.checked) {
              uncheckItem(item._id, did, legacyDid ?? undefined);
            } else {
              checkItemWithStreak(item._id, did, legacyDid ?? undefined);
            }
          }
        },
      },
      {
        key: " ",
        description: "Toggle check on focused item",
        action: () => {
          if (!canUserEditNow || focusedIndex === null || !did) return;
          const item = sortedItems[focusedIndex];
          if (item) {
            if (item.checked) {
              uncheckItem(item._id, did, legacyDid ?? undefined);
            } else {
              checkItemWithStreak(item._id, did, legacyDid ?? undefined);
            }
          }
        },
      },
      {
        key: "e",
        description: canUserEdit ? "Edit focused item" : "View focused item",
        action: () => {
          if (focusedIndex === null) return;
          const item = sortedItems[focusedIndex];
          if (item) {
            setEditingItemId(item._id);
          }
        },
      },
      {
        key: "Enter",
        description: canUserEdit ? "Edit focused item" : "View focused item",
        action: () => {
          if (focusedIndex === null) return;
          const item = sortedItems[focusedIndex];
          if (item) {
            setEditingItemId(item._id);
          }
        },
      },
      {
        key: "d",
        description: "Delete focused item",
        action: () => {
          if (!canUserEditNow || focusedIndex === null || !did) return;
          const item = sortedItems[focusedIndex];
          if (item) {
            haptic('medium');
            void removeItem(item._id, did, legacyDid ?? undefined);
            // Move focus up if at end of list
            if (focusedIndex >= sortedItems.length - 1) {
              setFocusedIndex(Math.max(0, sortedItems.length - 2));
            }
          }
        },
      },
      {
        key: "Delete",
        description: "Delete focused item",
        action: () => {
          if (!canUserEditNow || focusedIndex === null || !did) return;
          const item = sortedItems[focusedIndex];
          if (item) {
            haptic('medium');
            void removeItem(item._id, did, legacyDid ?? undefined);
            // Move focus up if at end of list
            if (focusedIndex >= sortedItems.length - 1) {
              setFocusedIndex(Math.max(0, sortedItems.length - 2));
            }
          }
        },
      },
      {
        key: "Backspace",
        description: "Delete focused item",
        action: () => {
          if (!canUserEditNow || focusedIndex === null || !did) return;
          const item = sortedItems[focusedIndex];
          if (item) {
            haptic('medium');
            void removeItem(item._id, did, legacyDid ?? undefined);
            // Move focus up if at end of list
            if (focusedIndex >= sortedItems.length - 1) {
              setFocusedIndex(Math.max(0, sortedItems.length - 2));
            }
          }
        },
      },
      {
        key: "Escape",
        description: "Clear focus / close modals",
        action: () => {
          setFocusedIndex(null);
          setEditingItemId(null);
          if (isSelectMode) {
            clearSelection();
          }
        },
      },
    ];
  }, [canUserEdit, sortedItems, focusedIndex, did, legacyDid, checkItemWithStreak, uncheckItem, removeItem, haptic, isSelectMode, clearSelection]);

  const { showHelp, setShowHelp } = useKeyboardShortcuts({
    enabled: viewMode === "list" && !editingItem,
    shortcuts,
  });

  // Reset focus when items change significantly
  useEffect(() => {
    if (focusedIndex !== null && focusedIndex >= sortedItems.length) {
      setFocusedIndex(sortedItems.length > 0 ? sortedItems.length - 1 : null);
    }
  }, [sortedItems.length, focusedIndex]);

  // Loading state
  if (
    userLoading ||
    !did ||
    list === undefined ||
    (list !== null && access === undefined) ||
    (list !== null && itemsLoading)
  ) {
    if (list?.itemViewMode === "board") {
      return (
        <div className="w-full">
          <BoardSkeleton />
        </div>
      );
    }
    return <ListViewSkeleton />;
  }

  if (list === null) {
    return (
      <div className="text-center py-16">
        <div className="mx-auto mb-5 flex h-16 w-16 items-center justify-center rounded-full bg-[var(--boop-panel)] text-[var(--boop-muted)]">
          <Icon name="search" className="w-7 h-7" />
        </div>
        <h2 className="text-xl font-semibold text-[var(--boop-ink)] mb-2">
          List not found
        </h2>
        <p className="text-[var(--boop-muted)] mb-6">
          This list may have been deleted or you don't have access.
        </p>
        <Link 
          to="/d"
          className="inline-flex items-center gap-2 px-6 py-3 bg-[var(--boop-accent)] hover:bg-[var(--boop-accent-deep)] text-white dark:text-[var(--boop-bg)] rounded-xl font-semibold transition-colors"
        >
          <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M10 19l-7-7m0 0l7-7m-7 7h18" />
          </svg>
          Back to lists
        </Link>
      </div>
    );
  }

  if (isNote(list)) return <Navigate to={`/n/${list._id}`} replace />;

  const isPublished = publicationStatus?.status === "active";
  const canUserInvite = userIsOwner;
  const canUserDelete = userIsOwner;

  // Count checked/unchecked items
  const checkedCount = items.filter(item => item.checked).length;
  const totalCount = items.length;

  return (
    <div

      // The board uses the page's full width; <main> clips horizontal overflow, so it cannot bleed past it.
      className={viewMode === "board" ? "w-full" : "max-w-3xl mx-auto"}
    >
      {(access?.role === "viewer" || access?.role === "editor") && <Link to="/shared" className="inline-block mb-4 underline">Your access · Shared with me</Link>}
      {/* Header: back link, title row with toolbar, one progress line. */}
      <div className="mb-5">
        <Link
          to="/d"
          onClick={() => haptic('light')}
          className="-ml-1.5 mb-2 inline-flex items-center gap-0.5 rounded-lg py-1 pl-0.5 pr-2 text-[14px] font-medium text-[var(--boop-muted)] hover:text-[var(--boop-ink)] hover:bg-[var(--boop-panel)] transition-colors"
          aria-label="Back to lists"
        >
          <Icon name="chevronLeft" className="w-[18px] h-[18px]" />
          Lists
        </Link>

        <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-3">
          <div className="min-w-0 flex-1 basis-64">
            <div className="flex items-center gap-2 flex-wrap">
              <h1
                className="text-[var(--boop-ink)] break-words min-w-0"
                style={{
                  fontFamily: 'var(--font-sans)',
                  fontWeight: 760,
                  fontVariationSettings: '"wdth" 86',
                  fontSize: 'clamp(28px, 4.5vw, 40px)',
                  letterSpacing: '-0.035em',
                  lineHeight: 1,
                  margin: 0,
                }}
              >
                {list.name}
              </h1>
              {streak > 0 && <StreakBadge streak={streak} size="sm" />}
              {isLegacyList && <LegacyBadge />}
              <ListVerificationBadge
                anchorStatus={(publicationStatus?.anchorStatus as VerificationState) ?? "none"}
                did={list.assetDid}
                anchorBlockHeight={publicationStatus?.anchorBlockHeight}
                anchorTxId={publicationStatus?.anchorTxId}
                signature={badgeSignature(verification)}
              />
            </div>
          </div>

          <div className="flex items-center gap-2 flex-shrink-0">
          {/* View toggle - compact on mobile */}
          <div className="inline-flex items-center h-9 bg-[var(--boop-panel)] rounded-full p-0.5">
            <button
              onClick={() => {
                haptic('light');
                setViewMode("list");
                if (itemViewMode !== "alphabetical") {
                  setLocalItemViewMode("alphabetical");
                  if (userIsOwner) updateItemViewModeMutation({ listId, itemViewMode: "alphabetical" });
                }
              }}
              className={`h-8 w-9 inline-flex items-center justify-center rounded-full transition-all active:scale-95 ${
                viewMode === "list" && listSortMode === "alphabetical"
                  ? "bg-[var(--boop-card)] text-[var(--boop-accent)] shadow-[0_0_0_1px_var(--boop-line)]"
                  : "text-[var(--boop-muted)] hover:text-[var(--boop-ink)]"
              }`}
              aria-label="Alphabetical view"
              title="Alphabetical view (A-Z)"
            >
              <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 6h16M4 10h16M4 14h16M4 18h16" />
              </svg>
            </button>
            <button
              onClick={() => {
                haptic('light');
                setViewMode("list");
                if (itemViewMode !== "categorized") {
                  setLocalItemViewMode("categorized");
                  if (userIsOwner) updateItemViewModeMutation({ listId, itemViewMode: "categorized" });
                }
              }}
              className={`h-8 w-9 inline-flex items-center justify-center rounded-full transition-all active:scale-95 ${
                viewMode === "list" && listSortMode === "categorized"
                  ? "bg-[var(--boop-card)] text-[var(--boop-accent)] shadow-[0_0_0_1px_var(--boop-line)]"
                  : "text-[var(--boop-muted)] hover:text-[var(--boop-ink)]"
              }`}
              aria-label="Categorized view"
              title="Categorized view (grouped by category)"
            >
              <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 11H5m14 0a2 2 0 012 2v6a2 2 0 01-2 2H5a2 2 0 01-2-2v-6a2 2 0 012-2m14 0V9a2 2 0 00-2-2M5 11V9a2 2 0 012-2m0 0V5a2 2 0 012-2h6a2 2 0 012 2v2M7 7h10" />
              </svg>
            </button>
            <button
              onClick={() => {
                haptic('light');
                setViewMode("calendar");
              }}
              className={`h-8 w-9 inline-flex items-center justify-center rounded-full transition-all active:scale-95 ${
                viewMode === "calendar"
                  ? "bg-[var(--boop-card)] text-[var(--boop-accent)] shadow-[0_0_0_1px_var(--boop-line)]"
                  : "text-[var(--boop-muted)] hover:text-[var(--boop-ink)]"
              }`}
              aria-label="Calendar view"
              title="Calendar view"
            >
              <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z" />
              </svg>
            </button>
            <button
              onClick={() => {
                haptic('light');
                setViewMode("board");
                // Remember it for the list once the board has columns to show.
                if (userIsOwner && itemViewMode !== "board" && hasOwnCategories(listItemCategories)) {
                  setLocalItemViewMode("board");
                  updateItemViewModeMutation({ listId, itemViewMode: "board" });
                }
              }}
              className={`h-8 w-9 inline-flex items-center justify-center rounded-full transition-all active:scale-95 ${
                viewMode === "board"
                  ? "bg-[var(--boop-card)] text-[var(--boop-accent)] shadow-[0_0_0_1px_var(--boop-line)]"
                  : "text-[var(--boop-muted)] hover:text-[var(--boop-ink)]"
              }`}
              aria-label="Board"
              aria-pressed={viewMode === "board"}
              title="Board"
            >
              <Icon name="columns" className="w-4 h-4" />
            </button>
          </div>

          {canUserEdit && totalCount > 0 && (
            <button
              onClick={() => {
                haptic('light');
                if (isSelectMode) clearSelection();
                else setIsSelectMode(true);
              }}
              className={`${TOOLBAR_BUTTON} ${isSelectMode ? "!bg-[var(--boop-accent-soft)] !text-[var(--boop-accent-ink)]" : ""}`}
              aria-label="Select"
              aria-pressed={isSelectMode}
              title="Select items"
            >
              <svg className="w-[18px] h-[18px]" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2m-6 9l2 2 4-4" />
              </svg>
            </button>
          )}

          {did && (
            <button
              onClick={handleToggleFavourite}
              disabled={favouritePending}
              className={`${TOOLBAR_BUTTON} ${isBookmarked ? "!text-[var(--boop-accent)]" : ""}`}
              aria-label={isBookmarked ? "Remove from favourites" : "Add to favourites"}
              aria-pressed={!!isBookmarked}
              title={isBookmarked ? "Remove from favourites" : "Add to favourites"}
            >
              <Icon name="star" className="w-[18px] h-[18px]" fill={isBookmarked ? "currentColor" : "none"} />
            </button>
          )}

          {canUserInvite && (
            <button
              onClick={() => {
                haptic('light');
                setIsShareModalOpen(true);
              }}
              className={TOOLBAR_BUTTON}
              aria-label="Share"
              title="Share list"
            >
              <svg className="w-[18px] h-[18px]" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8.684 13.342C8.886 12.938 9 12.482 9 12c0-.482-.114-.938-.316-1.342m0 2.684a3 3 0 110-2.684m0 2.684l6.632 3.316m-6.632-6l6.632-3.316m0 0a3 3 0 105.367-2.684 3 3 0 00-5.367 2.684zm0 9.316a3 3 0 105.368 2.684 3 3 0 00-5.368-2.684z" />
              </svg>
            </button>
          )}

          <HeaderActionsMenu
            canShare={canUserInvite}
            canPublish={canUserDelete}
            canSaveTemplate={canUserEdit}
            canDelete={canUserDelete}
            canRename={canUserDelete}
            isOnline={isOnline}
            isPublished={publicationStatus?.status === "active"}
            onShare={() => navigate(`/invitations?listId=${encodeURIComponent(listId)}`)}
            onNativeShare={isPublished ? handleNativeShare : undefined}
            onPublish={() => setIsPublishModalOpen(true)}
            onSaveTemplate={() => setIsSaveTemplateModalOpen(true)}
            onDelete={() => setIsDeleteDialogOpen(true)}
            onRename={() => setIsRenameDialogOpen(true)}
            canChangeCategory={canUserDelete}
            onChangeCategory={() => setIsCategoryDialogOpen(true)}
            onKeyboardShortcuts={() => setShowHelp(true)}
            haptic={haptic}
          />
          </div>
        </div>

        {/* One progress line: bar, count, publication state. */}
        {viewMode !== "board" && (totalCount > 0 || isPublished) && (
          <div className="mt-4 flex flex-wrap items-center gap-3 text-[13px] tabular-nums text-[var(--boop-muted)]">
            {totalCount > 0 && (
              <>
                <div
                  className="flex-1 min-w-10 h-[5px] rounded-full overflow-hidden bg-[var(--boop-line)]"
                  role="progressbar"
                  aria-label="Items done"
                  aria-valuemin={0}
                  aria-valuemax={totalCount}
                  aria-valuenow={checkedCount}
                >
                  <div
                    className="h-full rounded-full bg-[var(--boop-accent)] transition-[width] duration-300"
                    style={{ width: `${Math.round((checkedCount / totalCount) * 100)}%` }}
                  />
                </div>
                <span className="whitespace-nowrap">
                  <span className="font-semibold text-[var(--boop-ink)]">{checkedCount}</span> of {totalCount} done
                </span>
              </>
            )}
            {isPublished && (
              <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
                {totalCount > 0 && <span aria-hidden="true">·</span>}
                <span className="w-1.5 h-1.5 rounded-full bg-[var(--boop-accent)]" aria-hidden="true" />
                public
              </span>
            )}
            {flatList && totalCount > 0 && (
              <button
                type="button"
                aria-pressed={byPriority}
                title={byPriority ? "Restore manual order" : "Show high priority items first"}
                className="inline-flex min-h-9 items-center gap-1.5 rounded-full bg-[var(--boop-panel)] px-3 font-medium hover:text-[var(--boop-ink)] aria-pressed:bg-[var(--boop-accent-soft)] aria-pressed:text-[var(--boop-accent-ink)]"
                onKeyDown={event => {
                  // Let the button handle activation before the list's window shortcuts.
                  if (event.key === " " || event.key === "Enter") event.stopPropagation();
                }}
                onClick={() => {
                  haptic("light");
                  setFocusedIndex(null);
                  setPriorityListId(byPriority ? null : listId);
                }}
              >
                <Icon name={byPriority ? "check" : "arrowUp"} className="h-4 w-4" />
                Sort by priority
              </button>
            )}
          </div>
        )}
      </div>

      {/* Cached data indicator */}
      {usingCache && (
        <div className="mb-4 px-4 py-3 bg-[var(--boop-panel)] border border-[var(--boop-line)] rounded-xl text-[var(--boop-muted)] text-sm flex items-center gap-3 animate-slide-up">
          <Icon name="clock" className="w-[18px] h-[18px]" />
          <span>Showing cached items. Some info may be outdated.</span>
        </div>
      )}

      {/* Select mode header */}
      {isSelectMode && canUserEdit && (
        <div className="mb-4 px-4 py-2.5 bg-[var(--boop-accent-soft)] rounded-xl flex items-center justify-between animate-slide-up">
          <span className="text-sm font-semibold text-[var(--boop-accent-ink)] tabular-nums">
            {selectedIds.size} of {totalCount} selected
          </span>
          <div className="flex items-center gap-2">
            <button
              onClick={selectAll}
              className="px-3 py-1.5 text-[13px] font-semibold text-[var(--boop-accent-ink)] hover:bg-[var(--boop-card)] rounded-lg transition-colors"
            >
              Select all
            </button>
            <button
              onClick={clearSelection}
              className="px-3 py-1.5 text-[13px] font-semibold text-[var(--boop-accent-ink)] hover:bg-[var(--boop-card)] rounded-lg transition-colors"
            >
              Cancel
            </button>
          </div>
        </div>
      )}

      {/* Items - List View */}
      {viewMode === "list" && (
        <div className="overflow-hidden">
          {rows.length === 0 ? (
            <div className="boop-sheet">
              <NoItemsEmptyState />
            </div>
          ) : aisleGroups ? (
            /* Categorized view — items grouped by category/aisle */
            <div
              ref={itemsContainerRef}
              onTouchMove={canUserEdit ? groceryTouchDrag.handleTouchMove : undefined}
              onTouchEnd={canUserEdit ? groceryTouchDrag.handleTouchEnd : undefined}
            >
              {canUserEdit && <div className="flex items-center justify-center gap-1.5 px-3 py-1.5 mb-2 text-xs text-[var(--boop-dim)]">
                <span>Drag items between aisles to reclassify</span>
              </div>}
              {aisleGroups.groups.map(({ category: aisle, items: aisleItems }, groupIndex) => (
                <div key={aisle.id} className="mb-3" data-aisle-id={aisle.id}>
                  {/* Aisle section header — highlights when dragging over */}
                  <div className={`flex items-center gap-2 px-3 py-2 rounded-t-xl border-b transition-colors duration-150 ${
                    dragOverAisleId === aisle.id && groceryTouchDrag.state.draggedId
                      ? "bg-[var(--boop-accent-soft)] border-[var(--boop-accent)] ring-2 ring-[var(--boop-accent)]"
                      : "bg-[var(--boop-panel)] border-[var(--boop-line)]"
                  }`}>
                    <span className="text-lg">{aisle.emoji}</span>
                    <span className="font-semibold text-sm text-[var(--boop-ink)]">{aisle.name}</span>
                    {canUserEdit ? (
                      <CategoryHeaderMenu
                        category={aisle}
                        itemCount={aisleItems.length}
                        isFirst={groupIndex === 0}
                        isLast={groupIndex === aisleGroups.groups.length - 1}
                        haptic={haptic}
                        onRename={(name) => renameCategoryMutation({ listId, categoryId: aisle.id, name })}
                        onSetEmoji={(emoji) => setCategoryEmojiMutation({ listId, categoryId: aisle.id, emoji })}
                        onMove={(direction) => moveCategoryMutation({ listId, categoryId: aisle.id, direction })}
                        onDelete={() => deleteCategoryMutation({ listId, categoryId: aisle.id })}
                      />
                    ) : (
                      <span className="ml-auto text-xs text-[var(--boop-muted)] tabular-nums">
                        {aisleItems.length} {aisleItems.length === 1 ? "item" : "items"}
                      </span>
                    )}
                  </div>
                  <div className="bg-[var(--boop-card)] rounded-b-xl shadow-[0_0_0_1px_var(--boop-line)] divide-y divide-[var(--boop-line)]">
                    {aisleItems.map((item) => {
                      const globalIndex = sortedItems.findIndex(si => si._id === item._id);
                      const hasAisleOverride = !!(item as OptimisticItem & { groceryAisle?: string }).groceryAisle;
                      return (
                        <div
                          key={item._localKey ?? item._id}
                          data-item-id={item._id}
                          className="animate-slide-up relative"
                        >
                          {hasAisleOverride && (
                            <span className="absolute top-1.5 right-1.5 z-10 text-[var(--boop-dim)]" title="Manually placed in this aisle"><Icon name="pin" className="w-3 h-3" /></span>
                          )}
                          <NestedListItem
                            item={item}
                            userDid={did}
                            legacyDid={legacyDid ?? undefined}
                            canEdit={canUserEdit}
                            isDragging={groceryTouchDrag.state.draggedId === item._id}
                            isDragOver={groceryTouchDrag.state.dragOverId === item._id}
                            isFocused={focusedIndex === globalIndex}
                            onTouchStart={canUserEdit ? groceryTouchDrag.handleTouchStart : undefined}
                            onCheck={checkItemWithStreak}
                            onUncheck={uncheckItem}
                            onRemove={removeItem}
                            isSelectMode={canUserEdit && isSelectMode}
                            isSelected={selectedIds.has(item._id)}
                            onToggleSelect={() => toggleSelection(item._id)}
                          />
                        </div>
                      );
                    })}
                  </div>
                </div>
              ))}

              {/* Add custom aisle */}
              {canUserEdit && (
                showAddAisle ? (
                  <div className="mb-3 bg-[var(--boop-card)] rounded-xl shadow-[0_0_0_1px_var(--boop-line)] p-3">
                    <div className="flex items-center gap-2 mb-2">
                      <span className="text-sm font-medium text-[var(--boop-ink)]">New Aisle</span>
                    </div>
                    <div className="flex items-center gap-2">
                      <input
                        type="text"
                        value={newAisleEmoji}
                        onChange={e => setNewAisleEmoji(e.target.value)}
                        className="w-10 text-center text-lg bg-[var(--boop-panel)] rounded-lg p-1"
                        maxLength={2}
                      />
                      <input
                        type="text"
                        value={newAisleName}
                        onChange={e => setNewAisleName(e.target.value)}
                        placeholder="Aisle name..."
                        className="flex-1 text-sm bg-[var(--boop-panel)] rounded-lg px-3 py-2 text-[var(--boop-ink)] placeholder:text-[var(--boop-dim)]"
                        autoFocus
                        onKeyDown={e => {
                          if (e.key === "Enter" && newAisleName.trim()) {
                            addCategoryMutation({ listId, name: newAisleName.trim(), emoji: newAisleEmoji || "🏷️" });
                            setNewAisleName("");
                            setNewAisleEmoji("🏷️");
                            setShowAddAisle(false);
                          } else if (e.key === "Escape") {
                            setShowAddAisle(false);
                            setNewAisleName("");
                          }
                        }}
                      />
                      <button
                        onClick={() => {
                          if (newAisleName.trim()) {
                            addCategoryMutation({ listId, name: newAisleName.trim(), emoji: newAisleEmoji || "🏷️" });
                            setNewAisleName("");
                            setNewAisleEmoji("🏷️");
                            setShowAddAisle(false);
                          }
                        }}
                        className="text-sm font-semibold text-[var(--boop-accent)] px-2 py-1 hover:text-[var(--boop-accent-deep)]"
                      >
                        Add
                      </button>
                      <button
                        onClick={() => { setShowAddAisle(false); setNewAisleName(""); }}
                        className="text-[var(--boop-dim)] hover:text-[var(--boop-ink)] px-1"
                        aria-label="Cancel new aisle"
                      >
                        <Icon name="x" className="w-4 h-4" />
                      </button>
                    </div>
                  </div>
                ) : (
                  <button
                    onClick={() => setShowAddAisle(true)}
                    className="w-full mb-3 py-2 text-sm text-[var(--boop-muted)] hover:text-[var(--boop-ink)] flex items-center justify-center gap-1.5 rounded-xl border border-dashed border-[var(--boop-line)] hover:border-[var(--boop-dim)] transition-colors"
                  >
                    <Icon name="plus" className="w-4 h-4" />
                    <span>New Aisle</span>
                  </button>
                )
              )}

              {/* Completed section */}
              {aisleGroups.checked.length > 0 && (
                <div className="mb-3">
                  <div className="flex items-center gap-2 px-3 py-1.5 rounded-t-xl bg-[var(--boop-panel)] border-b border-[var(--boop-line)]">
                    <Icon name="check" className="w-3.5 h-3.5 text-[var(--boop-accent)]" />
                    <span className="font-medium text-xs text-[var(--boop-muted)]">Completed</span>
                    <span className="ml-auto text-xs text-[var(--boop-muted)] tabular-nums">
                      {aisleGroups.checked.length}
                    </span>
                  </div>
                  <div className="bg-[color-mix(in_oklch,var(--boop-card)_55%,transparent)] rounded-b-xl shadow-[0_0_0_1px_var(--boop-line)] divide-y divide-[var(--boop-line)]">
                    {aisleGroups.checked.map((item) => {
                      const globalIndex = sortedItems.findIndex(si => si._id === item._id);
                      return (
                        <div
                          key={item._localKey ?? item._id}
                          data-item-id={item._id}
                        >
                          <NestedListItem
                            item={item}
                            userDid={did}
                            legacyDid={legacyDid ?? undefined}
                            canEdit={canUserEdit}
                            isDragging={false}
                            isDragOver={false}
                            isFocused={focusedIndex === globalIndex}
                            onCheck={checkItemWithStreak}
                            onUncheck={uncheckItem}
                            onRemove={removeItem}
                            isSelectMode={canUserEdit && isSelectMode}
                            isSelected={selectedIds.has(item._id)}
                            onToggleSelect={() => toggleSelection(item._id)}
                          />
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          ) : (
            /* Standard flat list view — rounded cards with collapsed Done section */
            <div
              ref={itemsContainerRef}
              onTouchMove={canUserEdit ? touchDrag.handleTouchMove : undefined}
              onTouchEnd={canUserEdit ? touchDrag.handleTouchEnd : undefined}
            >
              {/* Active (unchecked) items as rounded cards - only top-level items (no parentId) */}
              {activeItems.length > 0 && <div className="boop-sheet divide-y divide-[var(--boop-line)]">
                {activeItems.map((item, globalIndex) => {
                  return (
                    <div 
                      key={item._localKey ?? item._id}
                      data-item-id={item._id}
                      className="animate-slide-up"
                    >
                      <NestedListItem
                        item={item}
                        userDid={did}
                        legacyDid={legacyDid ?? undefined}
                        canEdit={canUserEdit}
                        isDragging={draggedItemId === item._id || touchDrag.state.draggedId === item._id}
                        isDragOver={dragOverItemId === item._id || touchDrag.state.dragOverId === item._id}
                        isFocused={focusedIndex === globalIndex}
                        onDragStart={canReorder ? () => handleDragStart(item._id) : undefined}
                        onDragOver={(e) => handleDragOver(e, item._id)}
                        onDragEnd={handleDragEnd}
                        onTouchStart={canReorder ? touchDrag.handleTouchStart : undefined}
                        onCheck={checkItemWithStreak}
                        onUncheck={uncheckItem}
                        onRemove={removeItem}
                        isSelectMode={canUserEdit && isSelectMode}
                        isSelected={selectedIds.has(item._id)}
                        onToggleSelect={() => toggleSelection(item._id)}
                        onLongPress={() => enterSelectMode(item._id)}
                      />
                    </div>
                  );
                })}
              </div>}

              {/* Collapsed Done section */}
              {doneItems.length > 0 && (
                <div className="mt-4">
                  <button
                    onClick={() => {
                      haptic('light');
                      setDoneCollapsed(!doneCollapsed);
                    }}
                    className="w-full flex items-center gap-2 px-4 py-2.5 text-[15px] font-semibold text-[var(--boop-ink)] hover:bg-[var(--boop-panel)] rounded-xl transition-colors"
                  >
                    <svg
                      className={`w-4 h-4 transition-transform duration-200 ${doneCollapsed ? "" : "rotate-90"}`}
                      fill="none"
                      stroke="currentColor"
                      viewBox="0 0 24 24"
                    >
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" />
                    </svg>
                    <span>Done</span>
                    <span className="ml-1 px-2 py-0.5 text-[var(--boop-muted)] rounded-full text-[13px] tabular-nums border border-[var(--boop-line)]">
                      {doneItems.length}
                    </span>
                  </button>

                  {!doneCollapsed && (
                    <div className="mt-1 boop-sheet boop-sheet-quiet divide-y divide-[var(--boop-line)]">
                      {doneItems.map((item, index) => {
                        const globalIndex = activeItems.length + index;
                        return (
                          <div
                            key={item._localKey ?? item._id}
                            data-item-id={item._id}
                          >
                            <NestedListItem
                              item={item}
                              userDid={did}
                              legacyDid={legacyDid ?? undefined}
                              canEdit={canUserEdit}
                              isDragging={draggedItemId === item._id || touchDrag.state.draggedId === item._id}
                              isDragOver={dragOverItemId === item._id || touchDrag.state.dragOverId === item._id}
                              isFocused={focusedIndex === globalIndex}
                              onDragStart={canReorder ? () => handleDragStart(item._id) : undefined}
                              onDragOver={(e) => handleDragOver(e, item._id)}
                              onDragEnd={handleDragEnd}
                              onTouchStart={canReorder ? touchDrag.handleTouchStart : undefined}
                              onCheck={checkItemWithStreak}
                              onUncheck={uncheckItem}
                              onRemove={removeItem}
                              isSelectMode={canUserEdit && isSelectMode}
                              isSelected={selectedIds.has(item._id)}
                              onToggleSelect={() => toggleSelection(item._id)}
                              onLongPress={() => enterSelectMode(item._id)}
                            />
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* Add Item Input - sticky at bottom of viewport */}
      {canUserEdit && viewMode === "list" && (
        <div className="sticky bottom-0 z-10 pt-2 pb-3 mt-4 bg-gradient-to-t from-[var(--boop-bg)] via-[var(--boop-bg)] to-transparent animate-slide-up">
          <AddItemInput ref={addItemInputRef} onAddItem={addItem} />
        </div>
      )}

      {/* Items - Board */}
      {viewMode === "board" && did && (
        <div className="mt-4">
          <BoardView
            key={listId}
            listId={listId}
            itemCategories={listItemCategories}
            needsLabel={needsLabel}
            items={items}
            did={did}
            legacyDid={legacyDid ?? undefined}
            canEdit={canUserEdit}
            addItem={addItem}
            updateItem={updateItem}
            checkItem={checkItemWithStreak}
            uncheckItem={uncheckItem}
            onOpenDetails={openIssue}
            onShowAllDone={() => {
              setViewMode("list");
              setDoneCollapsed(false);
            }}
            itemsReady={itemsServerReady}
            onBoardReady={() => {
              if (userIsOwner && itemViewMode !== "board") {
                setLocalItemViewMode("board");
                updateItemViewModeMutation({ listId, itemViewMode: "board" });
              }
            }}
            haptic={haptic}
          />
        </div>
      )}

      {/* Items - Calendar View */}
      {viewMode === "calendar" && (
        <CalendarView
          listId={listId}
          userDid={did}
          onItemClick={(item) => {
            haptic('light');
            setSelectedCalendarItemId(item._id);
          }}
        />
      )}

      {/* Viewer notice */}
      {!canUserEdit && (
        <div className="mt-4 p-4 bg-[var(--boop-panel)] rounded-xl text-center text-[var(--boop-muted)] text-sm flex items-center justify-center gap-2">
          <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" />
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M2.458 12C3.732 7.943 7.523 5 12 5c4.478 0 8.268 2.943 9.542 7-1.274 4.057-5.064 7-9.542 7-4.477 0-8.268-2.943-9.542-7z" />
          </svg>
          You have view-only access to this list.
        </div>
      )}

      {/* Modals - lazy-loaded with Suspense */}
      <Suspense fallback={null}>
        {userIsOwner && isDeleteDialogOpen && (
          <DeleteListDialog
            list={list}
            onClose={() => setIsDeleteDialogOpen(false)}
            onDeleted={() => navigate("/d")}
          />
        )}

        {userIsOwner && isShareModalOpen && (
          <ShareModal list={list} onClose={() => setIsShareModalOpen(false)} />
        )}

        {userIsOwner && isLegacyList && (
          <RemintListModal kind="list" state={original.state} error={original.error} onRemint={() => void original.remint()} />
        )}

        {userIsOwner && isPublishModalOpen && (
          <PublishModal list={list} onClose={() => setIsPublishModalOpen(false)} />
        )}

        {userIsOwner && isRenameDialogOpen && (
          <RenameListDialog
            list={list}
            onClose={() => setIsRenameDialogOpen(false)}
          />
        )}

        {userIsOwner && isCategoryDialogOpen && (
          <ChangeCategoryDialog
            listId={listId}
            currentCategoryId={list.categoryId}
            onClose={() => setIsCategoryDialogOpen(false)}
          />
        )}

        {canUserEdit && isSaveTemplateModalOpen && (
          <SaveAsTemplateModal
            listId={listId}
            listName={list.name}
            onClose={() => setIsSaveTemplateModalOpen(false)}
          />
        )}

        {issue && !editingItem && did && (
          <BoardIssuePanel
            key={issue._localKey ?? issue._id}
            item={issue}
            boardName={list.name}
            bots={list.boardBots}
            manageBots={userIsOwner && hasOwnCategories(list.itemCategories) && (list.boardSetUpAt !== undefined || list.itemViewMode === "board")}
            items={items}
            categories={listItemCategories}
            needsLabel={needsLabel}
            did={did}
            ownerDid={list.ownerDid}
            canEdit={canUserEdit}
            onClose={closeIssue}
            onMore={() => setEditingItemId(issue._id)}
          />
        )}

        {selectedCalendarItem && (
          <ItemDetailsModal
            item={selectedCalendarItem}
            userDid={did}
            legacyDid={legacyDid ?? undefined}
            canEdit={canUserEdit}
            onClose={() => setSelectedCalendarItemId(null)}
          />
        )}
        
        {editingItem && (
          <ItemDetailsModal
            item={editingItem}
            userDid={did}
            legacyDid={legacyDid ?? undefined}
            canEdit={canUserEdit}
            onClose={() => setEditingItemId(null)}
          />
        )}
      </Suspense>
      
      {/* Keyboard shortcuts help modal */}
      {showHelp && (
        <KeyboardShortcutsHelp
          shortcuts={shortcuts.filter(s => 
            // Only show distinct shortcuts in help (filter duplicates)
            !["ArrowUp", "ArrowDown", " ", "Enter", "Delete", "Backspace"].includes(s.key)
          )}
          onClose={() => setShowHelp(false)}
        />
      )}

      {/* Batch operations bar */}
      {canUserEdit && (
        <BatchOperations
          selectedIds={selectedIds}
          queueBatch={queueBatch}
          onClearSelection={clearSelection}
          userDid={did}
          legacyDid={legacyDid ?? undefined}
        />
      )}

      {/* Streak milestone celebration */}
      {celebrationMilestone !== null && (
        <StreakCelebration
          milestone={celebrationMilestone}
          onDismiss={() => setCelebrationMilestone(null)}
        />
      )}
    </div>
  );
}
