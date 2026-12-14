import { useEffect } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import type { Id } from "../../../convex/_generated/dataModel";
import type { OptimisticItem } from "../../hooks/useOptimisticItems";
import { matchesItemId } from "../../lib/optimisticItems";

// Keep notification links (?itemId) and list/calendar editors independent.
export function useBoardIssue(items: OptimisticItem[]) {
  const location = useLocation();
  const navigate = useNavigate();
  const params = new URLSearchParams(location.search);
  const card = params.get("card");
  const issue = card ? items.find(item => !item.parentId && matchesItemId(item, card)) : undefined;

  // Replace a queued create's local id once it has a shareable URL.
  useEffect(() => {
    if (!issue || issue._id === card) return;
    const next = new URLSearchParams(location.search);
    next.set("card", issue._id);
    navigate({ search: next.toString(), hash: location.hash }, { replace: true, state: location.state });
  }, [card, issue, location, navigate]);

  function openIssue(id: Id<"items">) {
    if (params.get("card") === id) return;
    params.delete("itemId");
    params.set("card", id);
    navigate({ search: params.toString(), hash: location.hash }, { state: { fromBoard: true } });
  }

  function closeIssue() {
    if (location.state?.fromBoard) {
      navigate(-1);
    } else {
      // A pasted link may have another site behind it.
      params.delete("card");
      navigate({ search: params.toString(), hash: location.hash }, { replace: true });
    }
  }

  return { issue, openIssue, closeIssue };
}
