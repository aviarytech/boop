export interface ColumnTiming {
  createdAt: number;
  updatedAt?: number;
  columnEnteredAt?: number;
  columnEnteredAtEstimated?: boolean;
}

export function columnTiming(item: ColumnTiming) {
  return {
    columnEnteredAt: item.columnEnteredAt ?? item.updatedAt ?? item.createdAt,
    columnEnteredAtEstimated: item.columnEnteredAt === undefined || !!item.columnEnteredAtEstimated,
  };
}

// Preserve the lower bound on first edit, before updatedAt gets overwritten.
export function preserveColumnTime(item: ColumnTiming & { parentId?: string }) {
  return !item.parentId && item.columnEnteredAt === undefined ? columnTiming(item) : {};
}

// Direct tag writes can arrive before a queued details edit on reconnect.
// Compare everything except tags and updatedAt, including the column time
// that the first write materializes on older cards.
export function withoutTagChanges(item: ColumnTiming & { parentId?: string }) {
  return { ...item, ...preserveColumnTime(item), tags: undefined, updatedAt: undefined };
}

export interface WorkProgress {
  workStartedAt?: number;
  step?: number;
  totalSteps?: number;
  etaAt?: number;
  note?: string;
  progressUpdatedAt?: number;
}

// Patch with undefined to remove fields in Convex and in the offline projection.
export const clearProgress = {
  workStartedAt: undefined, step: undefined, totalSteps: undefined,
  etaAt: undefined, note: undefined, progressUpdatedAt: undefined,
} satisfies Record<keyof WorkProgress, undefined>;

export function enterColumn(now: number) {
  return { ...clearProgress, columnEnteredAt: now, columnEnteredAtEstimated: undefined, needsBrianTo: undefined };
}

export function isWaitingColumn(id?: string) {
  return id === "waiting-on-me" || id === "waiting-on-brian";
}
