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

export function enterColumn(now: number) {
  return { columnEnteredAt: now, columnEnteredAtEstimated: undefined, needsBrianTo: undefined };
}

export function isWaitingColumn(id?: string) {
  return id === "waiting-on-me" || id === "waiting-on-brian";
}
