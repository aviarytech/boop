import type { Doc } from "../../convex/_generated/dataModel";

type ListRow = Pick<Doc<"items">, "checked" | "priority" | "createdAt" | "order" | "parentId">;
const priorityRank = { high: 0, medium: 1, low: 2, none: 3 };

// Subtasks render under their parent. Keep Done and equal priorities in manual order.
export function listRows<T extends ListRow>(items: readonly T[], byPriority: boolean): T[] {
  return items.filter(item => !item.parentId).sort((a, b) => {
    if (a.checked !== b.checked) return a.checked ? 1 : -1;
    if (byPriority && !a.checked) {
      const difference = priorityRank[a.priority ?? "none"] - priorityRank[b.priority ?? "none"];
      if (difference) return difference;
    }
    return (a.order ?? a.createdAt) - (b.order ?? b.createdAt);
  });
}
