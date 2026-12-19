import { describe, expect, test } from "bun:test";
import { boardCategories } from "../../../convex/lib/itemCategories";
import { cardStatus, cardLabel, doneItems, dueChip, groupBoard, linkChip, orderAt, placeAt, subItemProgress, tagCounts, type BoardItem } from "./boardModel";

const cols = boardCategories([
  { name: "Waiting on me", emoji: "👋" },
  { name: "In review", emoji: "👀" },
]);
const item = (id: string, extra: Partial<BoardItem> = {}): BoardItem => ({ _id: id, name: id, checked: false, createdAt: 1, ...extra });

describe("groupBoard", () => {
  test("places cards by explicit category only, never by keyword guess", () => {
    const columns = groupBoard([
      item("a", { groceryAisle: "in-review", order: 2 }),
      item("b", { groceryAisle: "in-review", order: 1 }),
      // "Milk" would be guessed as Dairy in the list view; the board must not guess.
      item("Milk"),
      item("gone", { groceryAisle: "deleted-column" }),
    ], cols);
    expect(columns.map((c) => c.category.name)).toEqual(["Waiting on me", "In review", "No column"]);
    expect(columns[1].items.map((i) => i._id)).toEqual(["b", "a"]);
    expect(columns[2].items.map((i) => i._id)).toEqual(["Milk", "gone"]);
  });

  test("hides No column when empty, and leaves checked items and sub-items out", () => {
    const columns = groupBoard([
      item("done", { groceryAisle: "in-review", checked: true }),
      item("child", { groceryAisle: "in-review", parentId: "p" }),
    ], cols);
    expect(columns.map((c) => c.category.id)).toEqual(["waiting-on-me", "in-review"]);
    expect(columns.every((c) => c.items.length === 0)).toBe(true);
  });

  test("a filter narrows visible cards but keeps totals", () => {
    const columns = groupBoard([
      item("Mine", { groceryAisle: "in-review", assigneeDids: ["did:me"] }),
      item("Theirs", { groceryAisle: "in-review", assigneeDids: ["did:them"] }),
    ], cols, { assignedTo: ["did:me"] });
    expect(columns[1].items).toHaveLength(2);
    expect(columns[1].visible.map((i) => i._id)).toEqual(["Mine"]);
  });

  test("a tag filter shows only cards with that tag, and combines with mine and text", () => {
    const cards = [
      item("Print runbook", { groceryAisle: "in-review", order: 1, tags: ["print"], assigneeDids: ["did:me"] }),
      item("Print fees", { groceryAisle: "in-review", order: 2, tags: ["print", "boop"], assigneeDids: ["did:them"] }),
      item("Keep sync", { groceryAisle: "in-review", order: 3, tags: ["keep"], assigneeDids: ["did:me"] }),
      item("Untagged", { groceryAisle: "waiting-on-me" }),
    ];
    const byTag = groupBoard(cards, cols, { tagId: "print" });
    expect(byTag[1].items).toHaveLength(3);
    expect(byTag[1].visible.map((i) => i._id)).toEqual(["Print runbook", "Print fees"]);
    expect(byTag[0].visible).toHaveLength(0);
    expect(groupBoard(cards, cols, { tagId: "print", assignedTo: ["did:me"] })[1].visible.map((i) => i._id)).toEqual(["Print runbook"]);
    expect(groupBoard(cards, cols, { tagId: "print", text: "fees" })[1].visible.map((i) => i._id)).toEqual(["Print fees"]);
    expect(groupBoard(cards, cols, { tagId: "nope" }).every((c) => c.visible.length === 0)).toBe(true);
  });

  test("tag counts are open top-level cards per tag", () => {
    const counts = tagCounts([
      item("a", { tags: ["print", "print"] }),
      item("b", { tags: ["print", "keep"] }),
      item("done", { tags: ["print"], checked: true }),
      item("child", { tags: ["keep"], parentId: "a" }),
      item("none"),
    ]);
    expect(Object.fromEntries(counts)).toEqual({ print: 2, keep: 1 });
  });
});

describe("orderAt", () => {
  const siblings = [item("x", { order: 1 }), item("y", { order: 2 }), item("z", { order: 5 })];
  test("top, middle, bottom and empty column", () => {
    expect(orderAt(siblings, 0)).toBe(0);
    expect(orderAt(siblings, 1)).toBe(1.5);
    expect(orderAt(siblings, 3)).toBe(6);
    expect(orderAt([], 0)).toBe(0);
  });
  test("lands strictly between distinct neighbours", () => {
    const v = orderAt(siblings, 2);
    expect(v).toBeGreaterThan(2);
    expect(v).toBeLessThan(5);
  });
});

describe("placeAt", () => {
  const sorted = (cards: { id: string; order: number }[]) => [...cards].sort((a, b) => a.order - b.order).map((c) => c.id);
  const apply = (siblings: BoardItem[], index: number) => {
    const p = placeAt(siblings, index);
    const orders = new Map(siblings.map((s) => [s._id, s.order ?? s.createdAt]));
    for (const r of p.renumber) orders.set(r.id, r.order);
    return sorted([...[...orders].map(([id, order]) => ({ id, order })), { id: "new", order: p.order }]);
  };

  test("a gap needs no renumber", () => {
    expect(placeAt([item("a", { order: 1 }), item("b", { order: 3 })], 1)).toEqual({ order: 2, renumber: [] });
  });

  test("tied neighbours: the card lands between them, not after both", () => {
    const tied = [item("a", { order: 5 }), item("b", { order: 5 }), item("c", { order: 5 })];
    expect(apply(tied, 1)).toEqual(["a", "new", "b", "c"]);
    expect(apply(tied, 2)).toEqual(["a", "b", "new", "c"]);
  });

  test("exhausted precision still lands in the slot", () => {
    let cards = [item("a", { order: 1000 }), item("b", { order: 1001 })];
    for (let n = 0; n < 60; n++) {
      const p = placeAt(cards, 1);
      const orders = new Map(cards.map((c) => [c._id, c.order!]));
      for (const r of p.renumber) orders.set(r.id, r.order);
      cards = [...cards.map((c) => ({ ...c, order: orders.get(c._id)! })), item(`n${n}`, { order: p.order })]
        .sort((x, y) => x.order! - y.order!);
      expect(cards[1]._id).toBe(`n${n}`);
      expect(cards[0]._id).toBe("a");
    }
  });
});

describe("chips", () => {
  test("GitHub pull requests read repo #n; other links read the bare domain", () => {
    expect(linkChip("https://github.com/aviarytech/boop/pull/341")).toMatchObject({ kind: "pr", label: "boop #341" });
    expect(linkChip("https://www.1keep.com/x")).toMatchObject({ kind: "link", label: "1keep.com" });
    expect(linkChip("javascript:alert(1)")).toBeNull();
    expect(linkChip("not a url")).toBeNull();
    expect(linkChip("http://example.org/page")?.href).toBe("http://example.org/page");
    for (const href of ["data:text/html,hello", "mailto:a@example.org", "ftp://example.org", "//example.org", "/path"]) {
      expect(linkChip(href)).toBeNull();
    }
  });

  test("due reads Today, Overdue · date, or the date", () => {
    const now = new Date(2026, 11, 12, 15).getTime();
    expect(dueChip(new Date(2026, 11, 12, 9).getTime(), now)?.label).toBe("Today");
    expect(dueChip(new Date(2026, 11, 9).getTime(), now)).toMatchObject({ tone: "overdue", label: "Overdue · Dec 9" });
    expect(dueChip(new Date(2026, 11, 13).getTime(), now)).toMatchObject({ tone: "plain", label: "Dec 13" });
  });

  test("sub-item progress, done order and the card's accessible label", () => {
    const items = [item("p"), item("c1", { parentId: "p", checked: true }), item("c2", { parentId: "p" })];
    const progress = subItemProgress(items).get("p");
    expect(progress).toEqual({ done: 1, total: 2 });
    const now = new Date(2026, 11, 12).getTime();
    expect(cardLabel(item("Ship it", { dueDate: now }), "In review", ["Loupe"], progress, now))
      .toBe("Ship it. In review. Assigned to Loupe. Due today. 1 of 2 sub-items.");
    expect(cardLabel(item("Ship it"), "In review", ["Loupe"], undefined, now, ["1Keep", "Boop"]))
      .toBe("Ship it. In review. Tagged 1Keep, Boop. Assigned to Loupe.");
    expect(doneItems([item("old", { checked: true, checkedAt: 1 }), item("new", { checked: true, checkedAt: 2 })]).map((i) => i._id))
      .toEqual(["new", "old"]);
  });
});

describe("boardCategories", () => {
  test("keeps the given columns in order, then Other", () => {
    expect(cols.map((c) => [c.id, c.order])).toEqual([["waiting-on-me", 0], ["in-review", 1], ["other", 2]]);
  });
  test("rejects empty, duplicate and reserved names", () => {
    expect(() => boardCategories([])).toThrow();
    expect(() => boardCategories([{ name: "A", emoji: "" }, { name: "a", emoji: "" }])).toThrow();
    expect(() => boardCategories([{ name: "Other", emoji: "" }])).toThrow();
  });
});

test("column badges use elapsed days and flag estimates without changing their tone", () => {
  const day = 86400000;
  const card = item("A", { groceryAisle: "waiting-on-me", columnEnteredAt: 0, needsBrianTo: "Choose." });
  const status = (now: number) => cardStatus(card, "Waiting on me", now);
  expect(status(-1)?.label).toBe("0s in Waiting on me");
  expect(status(1_000)?.label).toBe("1s in Waiting on me");
  expect(status(59_999)?.label).toBe("59s in Waiting on me");
  expect(status(60_000)?.label).toBe("1m in Waiting on me");
  expect(status(3_599_999)?.label).toBe("59m in Waiting on me");
  expect(status(3_600_000)?.label).toBe("1h in Waiting on me");
  expect(status(2 * day - 1)?.tone).toBe("neutral");
  expect(status(2 * day)).toMatchObject({ tone: "amber", label: "2d in Waiting on me", needs: "Choose." });
  expect(status(7 * day - 1)?.tone).toBe("amber");
  expect(status(7 * day)?.tone).toBe("red");
  expect(cardStatus(item("A", { updatedAt: day }), "Planned", 4 * day)?.label).toBe("at least 3d in Planned");
  expect(cardStatus(item("A"), "Planned", day + 1)?.label).toBe("at least 1d in Planned");
  expect(cardStatus({ ...card, checked: true }, "Done", day)).toBeNull();
});

describe("work badge", () => {
  const minute = 60_000;
  const card = item("A", { workStartedAt: 0, progressUpdatedAt: 70 * minute,
    step: 2, totalSteps: 4, etaAt: 92 * minute, columnEnteredAt: 0 });
  const badge = (now: number, changes: Partial<BoardItem> = {}) =>
    cardStatus({ ...card, ...changes }, "In progress", now)?.work;

  test("shows elapsed work, completed steps and a live estimate separate from column age", () => {
    expect(badge(72 * minute)).toMatchObject({ tone: "active", label: "working 1h 12m · step 2 of 4 · ~20 min left" });
    expect(badge(91 * minute + 1)?.label).toContain("~1 min left");
    expect(badge(92 * minute)?.label).toContain("~0 min left");
    expect(badge(92 * minute + 1)?.tone).toBe("amber");
    expect(badge(107 * minute)).toMatchObject({ tone: "amber", label: "working 1h 47m · step 2 of 4 · over by 15 min" });
  });

  test("stale wins over overdue exactly two hours after the last report", () => {
    expect(badge(190 * minute - 1)?.tone).toBe("amber");
    expect(badge(190 * minute)).toMatchObject({ tone: "red", label: "working 3h 10m · step 2 of 4 · over by 98 min · no update 2h" });
    expect(badge(190 * minute, { etaAt: undefined })?.tone).toBe("red");
    expect(badge(190 * minute, { progressUpdatedAt: 190 * minute })?.tone).toBe("amber");
  });

  test("handles partial updates, a new report between ticks, and cards without work", () => {
    expect(badge(69 * minute)?.label).toContain("~22 min left");
    expect(badge(70 * minute, { step: undefined, totalSteps: undefined, etaAt: undefined })?.label).toBe("working 1h 10m");
    expect(badge(70 * minute, { step: 0 })?.label).toContain("step 0 of 4");
    expect(badge(70 * minute, { totalSteps: undefined })?.label).toContain("step 2 ·");
    expect(badge(70 * minute, { workStartedAt: undefined })).toBeNull();
    expect(badge(70 * minute, { checked: true })).toBeUndefined();
    expect(badge(70 * minute, { parentId: "P" })).toBeUndefined();
  });
});
