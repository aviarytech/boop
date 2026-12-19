import { expect, test } from "bun:test";
import type { Id } from "../../convex/_generated/dataModel";
import { listRows } from "./listOrder";

const items = [
  { name: "Later", checked: false, createdAt: 1, order: 4, priority: "high" },
  { name: "No priority", checked: false, createdAt: 2, order: -1 },
  { name: "Low", checked: false, createdAt: 3, order: 0, priority: "low" },
  { name: "Earlier", checked: false, createdAt: 2, priority: "high" },
  { name: "Medium", checked: false, createdAt: 8, priority: "medium" },
] as const;

test("priority breaks into high, medium, low and unset, using manual order within a tier", () => {
  expect(listRows(items, true).map(row => row.name)).toEqual([
    "Earlier", "Later", "Medium", "Low", "No priority",
  ]);
});

test("turning priority off restores manual order including zero and creation-time fallbacks", () => {
  const original = structuredClone(items);
  listRows(items, true);
  expect(listRows(items, false).map(row => row.name)).toEqual([
    "No priority", "Low", "Earlier", "Later", "Medium",
  ]);
  expect(items).toEqual(original);
});

test("ties are stable and subtasks stay with their parent", () => {
  const other = { ...items[0], name: "Same rank and order" };
  const child = { ...items[0], parentId: "parent" as Id<"items"> };
  for (const enabled of [true, false]) {
    expect(listRows([child, other, items[0]], enabled)).toEqual([other, items[0]]);
  }
});

test("completed items stay last in manual order even when high priority", () => {
  const a = { ...items[0], checked: true, order: -5 };
  const b = { ...items[2], checked: true, order: -6 };
  expect(listRows([a, b, items[1]], true)).toEqual([items[1], b, a]);
  expect(listRows([], true)).toEqual([]);
});
