import { useEffect, useState } from "react";
import { columnTiming } from "../../../shared/boardCard";
import { cardStatus, type BoardItem } from "./boardModel";

export function useCardStatus(item: BoardItem, columnName: string, now: number) {
  // Only recent cards need a faster clock than the board's minute refresh.
  const [tick, setTick] = useState(() => Date.now());
  const entered = columnTiming(item).columnEnteredAt;
  useEffect(() => {
    if (item.checked) return;
    const current = Date.now();
    const elapsed = Math.max(0, current - entered);
    if (elapsed >= 3_600_000) return;
    const unit = elapsed < 60_000 ? 1000 : 60_000;
    const timer = window.setTimeout(() => setTick(Date.now()), unit - elapsed % unit);
    return () => window.clearTimeout(timer);
  }, [entered, item.checked, tick]);
  return cardStatus(item, columnName, Math.max(now, tick));
}
