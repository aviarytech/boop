/**
 * Home page showing user's lists.
 *
 * Direction "Seals" (docs/design/DIRECTION.md): lists first, quiet controls.
 * Displays lists grouped by category with collapsible sections.
 * Includes search, sorting, pull-to-refresh, and improved empty states.
 */

import { useState, useMemo, useEffect, useRef } from "react";
import { useQuery, useMutation } from "../lib/authenticatedConvex";
import { useSearchParams, Link } from "react-router-dom";
import { api } from "../../convex/_generated/api";
import type { Doc, Id } from "../../convex/_generated/dataModel";
import { useCurrentUser } from "../hooks/useCurrentUser";
import { useCategories } from "../hooks/useCategories";
import { useOffline } from "../hooks/useOffline";
import { useSettings } from "../hooks/useSettings";
import { ListCard } from "../components/ListCard";
import { NoteCard } from "../components/NoteCard";
import { CreateChooser, type CreateKind } from "../components/CreateChooser";
import { CreateNoteModal } from "../components/CreateNoteModal";
import { isNote, type NoteCardSummary } from "../../convex/lib/noteBody";
import { CreateListModal } from "../components/CreateListModal";
import { TemplatePickerModal } from "../components/TemplatePickerModal";
import { CategoryHeader } from "../components/lists/CategoryHeader";
import { CategoryManager } from "../components/lists/CategoryManager";
import { SearchInput } from "../components/ui/SearchInput";
import { SortDropdown } from "../components/ui/SortDropdown";
import { HomePageSkeleton } from "../components/ui/Skeleton";
import { NoListsEmptyState, NoSearchResultsEmptyState } from "../components/ui/EmptyState";
import { cacheAllLists, getAllCachedLists, type OfflineList } from "../lib/offline";
import { useStreaks } from "../hooks/useStreaks";
import { StreakBadge } from "../components/StreakBadge";
import { OnboardingFlow, isOnboardingDone, InviteNudge, isInviteNudgeDone, markInviteNudgeDone } from "../components/OnboardingFlow";
import { trackFirstListCreated } from "../lib/analytics";
import { useBilling } from "../hooks/useBilling";
import { ReferralInviteCurrentUser } from "../components/ReferralInvite";
import { Icon } from "../components/ui/Icon";

function IndexCard({ list, summaries, currentUserDid, showOwner, isLegacy }: {
  list: Doc<"lists">;
  summaries: Map<Id<"lists">, NoteCardSummary>;
  currentUserDid: string;
  showOwner?: boolean;
  isLegacy?: boolean;
}) {
  return isNote(list)
    ? <NoteCard list={list} summary={summaries.get(list._id)} currentUserDid={currentUserDid} showOwner={showOwner} />
    : <ListCard list={list} currentUserDid={currentUserDid} showOwner={showOwner} isLegacy={isLegacy} />;
}

export function Home() {
  const { did, legacyDid, isLoading: userLoading } = useCurrentUser();
  const { isPro } = useBilling();
  const { streak } = useStreaks(did ?? undefined);
  const { categories, isLoading: categoriesLoading } = useCategories();
  const { isOnline, accountId, compaction } = useOffline();
  const { listSort, haptic } = useSettings();
  const [searchParams] = useSearchParams();
  
  const createList = useMutation(api.lists.createList);
  const addItem = useMutation(api.items.addItem);

  const [isChooserOpen, setIsChooserOpen] = useState(false);
  const [isCreateNoteOpen, setIsCreateNoteOpen] = useState(false);
  const [isCreateModalOpen, setIsCreateModalOpen] = useState(false);
  const [isTemplatePickerOpen, setIsTemplatePickerOpen] = useState(false);
  const [isCategoryManagerOpen, setIsCategoryManagerOpen] = useState(false);
  const [onboardingDismissed, setOnboardingDismissed] = useState(isOnboardingDone);
  const [cache, setCache] = useState<{ accountId: string; lists: OfflineList[] | null }>();
  const cachedLists = cache?.accountId === accountId
    ? cache.lists?.filter(list => !compaction.revokedListIds?.includes(list._id))
    : undefined;
  const [searchQuery, setSearchQuery] = useState("");

  // 2-step onboarding state
  const demoCreatingRef = useRef(false);
  const [demoStarted, setDemoStarted] = useState(
    () => !!localStorage.getItem("boop:onboarding_demo_created")
  );
  const [inviteNudge, setInviteNudge] = useState<{ listId: Id<"lists">; listName: string } | null>(null);
  const [inviteNudgeDone, setInviteNudgeDone] = useState(isInviteNudgeDone);

  // Check for action param (e.g., from PWA shortcut)
  useEffect(() => {
    if (searchParams.get('action') === 'new') {
      setIsChooserOpen(true);
    }
  }, [searchParams]);

  // Query lists for current DID, including legacyDid for backwards compat
  const serverLists = useQuery(
    api.lists.getUserLists,
    did ? {} : "skip"
  );

  useEffect(() => {
    if (serverLists && isOnline && accountId) void cacheAllLists(accountId, serverLists);
  }, [serverLists, isOnline, accountId]);
  useEffect(() => {
    let active = true;
    if (!isOnline && !serverLists) {
      void getAllCachedLists(accountId).then(
        lists => { if (active) setCache({ accountId, lists }); },
        () => { if (active) setCache({ accountId, lists: null }); },
      );
    }
    return () => { active = false; };
  }, [isOnline, serverLists, accountId]);

  // Step 1: auto-create "Getting Started" demo list for new users
  useEffect(() => {
    if (demoStarted || demoCreatingRef.current) return;
    if (!did || serverLists === undefined) return;

    if (serverLists.length > 0) {
      // Existing user — mark done without creating demo
      localStorage.setItem("boop:onboarding_demo_created", "done");
      setDemoStarted(true);
      return;
    }

    // New user with no lists — create demo immediately
    demoCreatingRef.current = true;
    localStorage.setItem("boop:onboarding_demo_created", "pending");
    setDemoStarted(true); // suppress old 4-step OnboardingFlow

    const createDemo = async () => {
      try {
        const listId = await createList({
          name: "Getting Started",
          createdAt: Date.now(),
        });
        const demoItems = [
          "Add your first item",
          "Share this list with someone",
          "Check off a task",
        ];
        for (const name of demoItems) {
          await addItem({
            listId,
            name,
            createdAt: Date.now(),
          });
        }
        trackFirstListCreated();
        localStorage.setItem("boop:onboarding_demo_created", "done");
      } catch {
        // If creation fails, clear so it can retry next session
        localStorage.removeItem("boop:onboarding_demo_created");
        setDemoStarted(false);
        demoCreatingRef.current = false;
      }
    };

    createDemo();
  }, [did, legacyDid, serverLists, demoStarted, createList, addItem]);

  // Use server data when available, cache when offline
  const lists = (serverLists ?? (!isOnline ? cachedLists : undefined)) as
    | Doc<"lists">[]
    | undefined;

  const cacheFailed = !isOnline && !serverLists && cache?.accountId === accountId && cache.lists === null;
  const usingCache = !isOnline && !serverLists && !!cachedLists?.length;

  // One query for every card on the page rather than one per card. Skipped
  // until the lists arrive, and while offline, where the ids may be stale.
  const originalStatus = useQuery(
    api.originalsHost.getOriginalStatus,
    lists && !usingCache ? { listIds: lists.map((l) => l._id) } : "skip"
  );
  const legacySet = useMemo(() => new Set(originalStatus?.legacy ?? []), [originalStatus]);

  const noteIds = useMemo(() => (lists ?? []).filter(isNote).map((l) => l._id), [lists]);
  const noteSummaries = useMemo(
    () => new Map((lists ?? []).flatMap(list => list.noteSummary
      ? [[list._id, { listId: list._id, ...list.noteSummary }] as const] : [])),
    [lists]
  );

  // Filter and sort lists
  const processedLists = useMemo(() => {
    if (!lists) return undefined;

    let filtered = lists;
    if (searchQuery.trim()) {
      const query = searchQuery.toLowerCase();
      filtered = lists.filter(list => 
        list.name.toLowerCase().includes(query)
      );
    }

    return [...filtered].sort((a, b) => {
      switch (listSort) {
        case 'name-asc':
          return a.name.localeCompare(b.name);
        case 'name-desc':
          return b.name.localeCompare(a.name);
        case 'oldest':
          return a.createdAt - b.createdAt;
        case 'newest':
        default:
          return b.createdAt - a.createdAt;
      }
    });
  }, [lists, searchQuery, listSort]);

  type GroupedLists = {
    categorized: Map<Id<"categories">, Doc<"lists">[]>;
    uncategorized: Doc<"lists">[];
  };

  // Get bookmarked list IDs for favourites section
  const bookmarkedIds = useQuery(
    api.publication.getUserBookmarkIds,
    did ? {} : "skip"
  );
  const bookmarkedIdSet = useMemo(() => new Set(bookmarkedIds ?? []), [bookmarkedIds]);

  const { ownedLists, sharedLists, favouriteLists } = useMemo<{ ownedLists: GroupedLists; sharedLists: GroupedLists; favouriteLists: Doc<"lists">[] }>(() => {
    const isOwnedByUser = (list: Doc<"lists">) => {
      const ownerDid = list.ownerDid;
      return ownerDid === did || ownerDid === legacyDid;
    };

    const emptyGroup: GroupedLists = { categorized: new Map(), uncategorized: [] };
    if (!processedLists) {
      return { ownedLists: emptyGroup, sharedLists: { categorized: new Map(), uncategorized: [] }, favouriteLists: [] };
    }

    const owned: Doc<"lists">[] = [];
    const shared: Doc<"lists">[] = [];
    const favourites: Doc<"lists">[] = [];

    for (const list of processedLists) {
      // Favourites: bookmarked lists (owned or shared)
      if (bookmarkedIdSet.has(list._id)) {
        favourites.push(list);
      }
      if (isOwnedByUser(list)) {
        owned.push(list);
      } else {
        shared.push(list);
      }
    }

    const groupByCategory = (listsToGroup: Doc<"lists">[]): GroupedLists => {
      const categorized = new Map<Id<"categories">, Doc<"lists">[]>();
      const uncategorized: Doc<"lists">[] = [];

      for (const list of listsToGroup) {
        if (list.categoryId) {
          const existing = categorized.get(list.categoryId) ?? [];
          existing.push(list);
          categorized.set(list.categoryId, existing);
        } else {
          uncategorized.push(list);
        }
      }

      return { categorized, uncategorized };
    };

    return {
      ownedLists: groupByCategory(owned),
      sharedLists: groupByCategory(shared),
      favouriteLists: favourites,
    };
  }, [processedLists, did, legacyDid, bookmarkedIdSet]);

  // Flatten all shared lists (don't group by sharer's categories)
  const allSharedLists = useMemo(() => {
    const fromCategorized = Array.from(sharedLists.categorized.values()).flat();
    return [...fromCategorized, ...sharedLists.uncategorized];
  }, [sharedLists]);

  const handleOpenCreate = () => {
    haptic('light');
    setIsChooserOpen(true);
  };

  const handlePickKind = (kind: CreateKind) => {
    setIsChooserOpen(false);
    if (kind === "note") setIsCreateNoteOpen(true);
    else setIsTemplatePickerOpen(true);
  };

  const handleCreateBlank = () => {
    setIsTemplatePickerOpen(false);
    setIsCreateModalOpen(true);
  };

  const handleListCreated = (listId: Id<"lists">, listName: string) => {
    if (!inviteNudgeDone) {
      setInviteNudge({ listId, listName });
    }
  };

  const handleDismissInviteNudge = () => {
    markInviteNudgeDone();
    setInviteNudgeDone(true);
    setInviteNudge(null);
  };

  if (!did && !userLoading) {
    return null;
  }

  const isLoading = lists === undefined || categoriesLoading;
  const hasLists = lists && lists.length > 0;
  const showWelcome = !isLoading && !hasLists;
  const hasFilteredResults = processedLists && processedLists.length > 0;
  const totalNoteCount = noteIds.length;
  const totalListCount = (lists?.length ?? 0) - totalNoteCount;

  return (
    <div className="min-h-full pb-28">
      {/* Greeting hero with streak + profile avatar inline on the right */}
      <div className="flex items-start justify-between gap-3 pt-2 pb-5">
        <div className="flex-1 min-w-0">
          <h1
            className="text-[var(--boop-ink)]"
            style={{
              fontFamily: 'var(--font-sans)',
              fontWeight: 780,
              fontVariationSettings: '"wdth" 86',
              fontSize: 'clamp(34px, 5.5vw, 52px)',
              letterSpacing: '-0.04em',
              lineHeight: 0.98,
              margin: 0,
            }}
          >
            {showWelcome ? <>Welcome in.<br /><span className="text-[var(--boop-muted)]" style={{ fontWeight: 650 }}>Make your first list.</span></> : 'Your lists'}
          </h1>
          {hasLists && (
            <div
              className="flex items-center gap-3.5 flex-wrap mt-3 text-[14px] text-[var(--boop-muted)] tabular-nums"
            >
              <span>
                <b className="text-[var(--boop-ink)]">{totalListCount}</b> {totalListCount === 1 ? 'list' : 'lists'}
              </span>
              {totalNoteCount > 0 && (
                <>
                  <span aria-hidden="true">·</span>
                  <span>
                    <b className="text-[var(--boop-ink)]">{totalNoteCount}</b> {totalNoteCount === 1 ? 'note' : 'notes'}
                  </span>
                </>
              )}
              {allSharedLists.length > 0 && (
                <>
                  <span aria-hidden="true">·</span>
                  <span>
                    <b className="text-[var(--boop-ink)]">{allSharedLists.length}</b> shared
                  </span>
                </>
              )}
              {favouriteLists.length > 0 && (
                <>
                  <span aria-hidden="true">·</span>
                  <span>
                    <b className="text-[var(--boop-ink)]">{favouriteLists.length}</b> pinned
                  </span>
                </>
              )}
            </div>
          )}
          <nav aria-label="Sharing" className="flex items-center gap-4 mt-3 text-[14px]">
            <Link to="/shared" className="inline-flex items-center gap-1.5 py-1 font-semibold text-[var(--boop-ink)] underline decoration-[var(--boop-line)] decoration-2 underline-offset-4 hover:decoration-[var(--boop-accent)]">
              <Icon name="users" className="w-4 h-4 text-[var(--boop-muted)]" />
              Shared with me
            </Link>
            <Link to="/invitations" className="inline-flex items-center gap-1.5 py-1 font-semibold text-[var(--boop-ink)] underline decoration-[var(--boop-line)] decoration-2 underline-offset-4 hover:decoration-[var(--boop-accent)]">
              <Icon name="message" className="w-4 h-4 text-[var(--boop-muted)]" />
              Invitations
            </Link>
          </nav>
        </div>
        <div className="flex items-center gap-2.5 flex-shrink-0">
          {streak > 0 && <StreakBadge streak={streak} />}
          <Link
            to="/profile"
            onClick={() => haptic('light')}
            aria-label="Profile"
            className="sm:hidden flex items-center justify-center w-[40px] h-[40px] rounded-full text-[var(--boop-accent)] font-extrabold text-[16px] border-[2.5px] border-current active:scale-95 transition-transform"
          >
            {(did ?? 'r').slice(-1).toUpperCase() || 'R'}
          </Link>
        </div>
      </div>

      {/* Search + New button — inline pill row */}
      {hasLists && (
        <div className="flex gap-2.5 mb-3 items-center">
          <div className="flex-1 min-w-0">
            <SearchInput
              value={searchQuery}
              onChange={setSearchQuery}
              placeholder="Search lists and notes…"
              className="w-full"
            />
          </div>
          <button
            onClick={handleOpenCreate}
            className="inline-flex items-center gap-1.5 flex-shrink-0 px-4 py-2.5 rounded-xl text-[15px] font-semibold text-white dark:text-[var(--boop-bg)] bg-[var(--boop-accent)] hover:bg-[var(--boop-accent-deep)] active:scale-95 transition-transform whitespace-nowrap"
          >
            <svg width="12" height="12" viewBox="0 0 14 14" fill="none" aria-hidden="true">
              <path d="M7 2v10M2 7h10" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
            </svg>
            <span>New</span>
          </button>
        </div>
      )}

      {/* Secondary row — Focus, Categories, Sort */}
      {hasLists && (
        <div className="flex items-center gap-2 mb-5 flex-wrap">
          <Link
            to="/priority"
            onClick={() => haptic('light')}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[14px] font-medium text-[var(--boop-ink)] border border-[var(--boop-line)] hover:bg-[var(--boop-panel)] transition-colors"
          >
            <span>Focus</span>
          </Link>
          <button
            onClick={() => {
              haptic('light');
              setIsCategoryManagerOpen(true);
            }}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[14px] font-medium text-[var(--boop-ink)] border border-[var(--boop-line)] hover:bg-[var(--boop-panel)] transition-colors"
          >
            <span>Categories</span>
          </button>
          <div className="ml-auto">
            <SortDropdown />
          </div>
        </div>
      )}

      {/* Offline indicator */}
      {usingCache && (
        <div className="mb-5 px-4 py-3 bg-amber-50/80 dark:bg-amber-950/20 border border-amber-200/50 dark:border-amber-800/30 rounded-2xl text-amber-700 dark:text-amber-400 text-sm flex items-center gap-2.5 animate-slide-up">
          <span>Offline. Showing the lists saved on this device.</span>
        </div>
      )}

      {/* Loading */}
      {cacheFailed ? (
        <p role="alert">Couldn’t load saved lists. Reconnect to see your lists.</p>
      ) : isLoading && <HomePageSkeleton />}

      {/* Empty state - no lists */}
      {showWelcome && (
        <div className="animate-slide-up">
          <NoListsEmptyState onCreateList={handleOpenCreate} />
        </div>
      )}

      {/* Empty state - no search results */}
      {!isLoading && hasLists && !hasFilteredResults && searchQuery && (
        <div className="animate-slide-up">
          <NoSearchResultsEmptyState query={searchQuery} />
        </div>
      )}

      {/* Lists */}
      {!isLoading && hasFilteredResults && did && (
        <div className="space-y-8 animate-slide-up">
          {/* Favourites */}
          {favouriteLists.length > 0 && (
            <section>
              <div className="flex items-center gap-2 mb-4">
                <h2 className="text-[20px] font-bold tracking-tight text-[var(--boop-ink)]">
                  Favourites
                </h2>
                <span className="text-sm font-normal text-[var(--boop-muted)]">({favouriteLists.length})</span>
              </div>
              <div className="grid gap-3 lg:grid-cols-2">
                {favouriteLists.map((list, index) => (
                  <div key={`fav-${list._id}`} className="animate-slide-up" style={{ animationDelay: `${index * 40}ms` }}>
                    <IndexCard list={list} summaries={noteSummaries} currentUserDid={did} showOwner={list.ownerDid !== did && list.ownerDid !== legacyDid} isLegacy={legacySet.has(list._id)} />
                  </div>
                ))}
              </div>
            </section>
          )}

          {/* Owned lists */}
          {(ownedLists.uncategorized.length > 0 || Array.from(ownedLists.categorized.values()).some(l => l.length > 0)) && (
            <section>
              {categories.map((category) => {
                const categoryLists = ownedLists.categorized.get(category._id);
                if (!categoryLists || categoryLists.length === 0) return null;

                return (
                  <CategoryHeader
                    key={category._id}
                    name={category.name}
                    listCount={categoryLists.length}
                  >
                    <div className="grid gap-3 lg:grid-cols-2">
                      {categoryLists.map((list, index) => (
                        <div key={list._id} className="animate-slide-up" style={{ animationDelay: `${index * 40}ms` }}>
                          <IndexCard list={list} summaries={noteSummaries} currentUserDid={did} isLegacy={legacySet.has(list._id)} />
                        </div>
                      ))}
                    </div>
                  </CategoryHeader>
                );
              })}

              {ownedLists.uncategorized.length > 0 && !categories.some((c) => (ownedLists.categorized.get(c._id)?.length ?? 0) > 0) && (
                <div className="grid gap-3 lg:grid-cols-2">
                  {ownedLists.uncategorized.map((list, index) => (
                    <div key={list._id} className="animate-slide-up" style={{ animationDelay: `${index * 40}ms` }}>
                      <IndexCard list={list} summaries={noteSummaries} currentUserDid={did} isLegacy={legacySet.has(list._id)} />
                    </div>
                  ))}
                </div>
              )}

              {ownedLists.uncategorized.length > 0 && categories.some((c) => (ownedLists.categorized.get(c._id)?.length ?? 0) > 0) && (
                <CategoryHeader
                  name="Uncategorized"
                  listCount={ownedLists.uncategorized.length}
                >
                  <div className="grid gap-3 lg:grid-cols-2">
                    {ownedLists.uncategorized.map((list, index) => (
                      <div key={list._id} className="animate-slide-up" style={{ animationDelay: `${index * 40}ms` }}>
                        <IndexCard list={list} summaries={noteSummaries} currentUserDid={did} isLegacy={legacySet.has(list._id)} />
                      </div>
                    ))}
                  </div>
                </CategoryHeader>
              )}
            </section>
          )}

          {/* Shared lists - shown flat (categories belong to the sharer, not the viewer) */}
          {allSharedLists.length > 0 && (
            <section>
              <div className="flex items-center gap-2 mb-4">
                <h2 className="text-[20px] font-bold tracking-tight text-[var(--boop-ink)]">
                  <Link to="/shared" className="inline-flex items-center gap-2 hover:text-[var(--boop-accent)] transition-colors">
                    <Icon name="users" className="w-5 h-5 text-[var(--boop-muted)]" />
                    Shared with me
                  </Link>
                </h2>
                <span className="text-sm font-normal text-[var(--boop-muted)]">({allSharedLists.length})</span>
              </div>

              <div className="grid gap-3 lg:grid-cols-2">
                {allSharedLists.map((list, index) => (
                  <div key={list._id} className="animate-slide-up" style={{ animationDelay: `${index * 40}ms` }}>
                    <IndexCard list={list} summaries={noteSummaries} currentUserDid={did} showOwner />
                  </div>
                ))}
              </div>
            </section>
          )}
        </div>
      )}

      {/* Referral CTA — shown to free users who have lists */}
      {!isLoading && hasLists && !isPro && (
        <div className="mt-10 p-4 border border-[var(--boop-line)] rounded-2xl">
          <ReferralInviteCurrentUser compact />
        </div>
      )}

      {/* FAB */}
      <button
        onClick={handleOpenCreate}
        className="fixed bottom-6 right-6 z-30 w-14 h-14 bg-[var(--boop-accent)] hover:bg-[var(--boop-accent-deep)] text-white dark:text-[var(--boop-bg)] rounded-2xl shadow-[0_14px_28px_-12px_oklch(20%_0.05_180/0.55)] focus:outline-none focus-visible:ring-4 focus-visible:ring-[color-mix(in_oklch,var(--boop-accent)_30%,transparent)] transition-all active:scale-90 flex items-center justify-center group"
        aria-label="Create new list or note"
      >
        <svg 
          className="w-6 h-6 transition-transform duration-200 group-hover:rotate-90" 
          fill="none" 
          stroke="currentColor" 
          viewBox="0 0 24 24"
        >
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M12 4v16m8-8H4" />
        </svg>
      </button>

      {/* Modals */}
      {isChooserOpen && (
        <CreateChooser onPick={handlePickKind} onClose={() => setIsChooserOpen(false)} />
      )}

      {isCreateNoteOpen && (
        <CreateNoteModal onClose={() => setIsCreateNoteOpen(false)} />
      )}

      {isTemplatePickerOpen && (
        <TemplatePickerModal 
          onClose={() => setIsTemplatePickerOpen(false)}
          onCreateBlank={handleCreateBlank}
        />
      )}

      {isCreateModalOpen && (
        <CreateListModal
          onClose={() => setIsCreateModalOpen(false)}
          onListCreated={handleListCreated}
        />
      )}

      {isCategoryManagerOpen && (
        <CategoryManager onClose={() => setIsCategoryManagerOpen(false)} />
      )}

      {/* Legacy 4-step onboarding — suppressed when new 2-step onboarding is active */}
      {!onboardingDismissed && showWelcome && !demoStarted && (
        <OnboardingFlow onComplete={() => setOnboardingDismissed(true)} />
      )}

      {/* Step 2: invite nudge — shown after user creates their first real list */}
      {inviteNudge && (
        <InviteNudge
          listId={inviteNudge.listId}
          listName={inviteNudge.listName}
          onDismiss={handleDismissInviteNudge}
        />
      )}
    </div>
  );
}
