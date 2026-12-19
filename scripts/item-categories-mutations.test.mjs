import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, rm } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";
import { createAuthFixture } from "./helpers/auth-fixture.mjs";

const outdir = "tmp/item-categories-mutations-test";

async function loadModule() {
  await rm(outdir, { recursive: true, force: true });
  await mkdir(outdir, { recursive: true });
  await build({
    entryPoints: ["./convex/itemCategories.ts"],
    outfile: `${outdir}/itemCategories.mjs`,
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node20",
    external: ["convex/*"],
  });
  return import(
    `${pathToFileURL(`${process.cwd()}/${outdir}/itemCategories.mjs`).href}?t=${Date.now()}`
  );
}

const mod = await loadModule();
const unwrap = (fn) => fn._handler ?? fn.handler;

const OWNER = "did:webvh:QmS:boop.ad:user-owner";
const STRANGER = "did:webvh:QmS:boop.ad:user-stranger";
const ownerSession = await createAuthFixture(OWNER);
const strangerSession = await createAuthFixture(STRANGER);

function makeCtx({ list, items = [] } = {}) {
  const lists = [{ _id: "L1", ownerDid: OWNER, name: "Rachel's 40th", ...list }];
  const rows = {
    lists,
    items: items.map((i) => ({ listId: "L1", ...i })),
    users: [ownerSession.user, strangerSession.user],
    accessSessions: [ownerSession.accessSession, strangerSession.accessSession],
  };
  const byId = new Map();
  rows.lists.forEach((l) => byId.set(l._id, l));
  rows.items.forEach((i) => byId.set(i._id, i));

  return {
    rows,
    db: {
      get: async (id) => byId.get(id) ?? null,
      patch: async (id, fields) => Object.assign(byId.get(id), fields),
      query: (table) => {
        let working = rows[table] ?? [];
        const result = {
          withIndex: (_name, fn) => {
            const builder = {
              eq: (field, value) => {
                working = working.filter((row) => row[field] === value);
                return builder;
              },
            };
            fn?.(builder);
            return result;
          },
          collect: async () => working,
          first: async () => working[0] ?? null,
          unique: async () => working[0] ?? null,
        };
        return result;
      },
    },
  };
}

const call = (fn, ctx, args) => unwrap(mod[fn])(ctx, { listId: "L1", authToken: ownerSession.authToken, ...args });

test("the first edit materialises the grocery set onto the list", async () => {
  const ctx = makeCtx();
  assert.equal(ctx.rows.lists[0].itemCategories, undefined);

  await call("addListCategory", ctx, { name: "Luggage", emoji: "🧳" });

  const set = ctx.rows.lists[0].itemCategories;
  assert.ok(set.some((c) => c.id === "produce"), "grocery aisles are folded in, not lost");
  assert.ok(set.some((c) => c.name === "Luggage"));
  assert.equal(set[set.length - 1].id, "other");
});

test("existing customAisles survive materialisation", async () => {
  const ctx = makeCtx({
    list: { customAisles: [{ id: "pet", name: "Pet Supplies", emoji: "🐕", order: 99 }] },
  });
  await call("addListCategory", ctx, { name: "Luggage", emoji: "🧳" });

  const set = ctx.rows.lists[0].itemCategories;
  assert.ok(set.some((c) => c.id === "pet"), "a list's existing aisles must not disappear");
});

test("rename, emoji and move persist to the list", async () => {
  const ctx = makeCtx({
    list: {
      itemCategories: [
        { id: "luggage", name: "Luggage", emoji: "🧳", order: 0 },
        { id: "clothes", name: "Clothes", emoji: "👕", order: 1 },
        { id: "other", name: "Other", emoji: "🛒", order: 2 },
      ],
    },
  });

  await call("renameListCategory", ctx, { categoryId: "clothes", name: "Outfits" });
  assert.equal(ctx.rows.lists[0].itemCategories.find((c) => c.id === "clothes").name, "Outfits");

  await call("setListCategoryEmoji", ctx, { categoryId: "clothes", emoji: "🧥" });
  assert.equal(ctx.rows.lists[0].itemCategories.find((c) => c.id === "clothes").emoji, "🧥");

  await call("moveListCategory", ctx, { categoryId: "clothes", direction: "up" });
  assert.deepEqual(
    ctx.rows.lists[0].itemCategories.map((c) => c.id),
    ["clothes", "luggage", "other"]
  );
});

test("deleting a category reassigns only its own items to Other", async () => {
  const ctx = makeCtx({
    list: {
      itemCategories: [
        { id: "luggage", name: "Luggage", emoji: "🧳", order: 0 },
        { id: "clothes", name: "Clothes", emoji: "👕", order: 1 },
        { id: "other", name: "Other", emoji: "🛒", order: 2 },
      ],
    },
    items: [
      { _id: "i1", name: "T-shirt", groceryAisle: "clothes" },
      { _id: "i2", name: "Socks", groceryAisle: "clothes" },
      { _id: "i3", name: "Passport", groceryAisle: "luggage" },
      { _id: "i4", name: "Unfiled" },
    ],
  });

  const result = await call("deleteListCategory", ctx, { categoryId: "clothes" });

  assert.equal(result.reassigned, 2);
  assert.equal(ctx.rows.items.find((i) => i._id === "i1").groceryAisle, "other");
  assert.equal(ctx.rows.items.find((i) => i._id === "i2").groceryAisle, "other");
  assert.equal(
    ctx.rows.items.find((i) => i._id === "i3").groceryAisle,
    "luggage",
    "another category's items must be untouched"
  );
  assert.equal(ctx.rows.items.find((i) => i._id === "i4").groceryAisle, undefined);
  assert.equal(ctx.rows.lists[0].itemCategories.some((c) => c.id === "clothes"), false);
});

test("the Other bucket is protected at the mutation layer too", async () => {
  const ctx = makeCtx();
  await assert.rejects(() => call("deleteListCategory", ctx, { categoryId: "other" }), /cannot be deleted/);
  await assert.rejects(
    () => call("renameListCategory", ctx, { categoryId: "other", name: "Misc" }),
    /cannot be renamed/
  );
});

test("a non-editor cannot change categories", async () => {
  const ctx = makeCtx();
  await assert.rejects(
    () => unwrap(mod.addListCategory)(ctx, { listId: "L1", authToken: strangerSession.authToken, name: "X", emoji: "🏷️" }),
    {data:{kind:'auth',code:'FORBIDDEN',message:'Resource unavailable'}}
  );
  assert.equal(ctx.rows.lists[0].itemCategories, undefined, "nothing persisted on refusal");
});

test("a rejected edit leaves the stored set untouched", async () => {
  const ctx = makeCtx({
    list: {
      itemCategories: [
        { id: "luggage", name: "Luggage", emoji: "🧳", order: 0 },
        { id: "other", name: "Other", emoji: "🛒", order: 1 },
      ],
    },
  });
  await assert.rejects(() => call("addListCategory", ctx, { name: "  ", emoji: "🏷️" }), /empty/);
  assert.deepEqual(
    ctx.rows.lists[0].itemCategories.map((c) => c.id),
    ["luggage", "other"],
    "a failed validation must not partially write"
  );
});

test("a missing list is an error, not a silent no-op", async () => {
  const ctx = makeCtx();
  await assert.rejects(
    () => call("addListCategory", ctx, { listId: "nope", name: "X", emoji: "🏷️" }),
    {data:{kind:'auth',code:'FORBIDDEN',message:'Resource unavailable'}}
  );
});

const STARTER = [
  { name: "Waiting on me", emoji: "👋" },
  { name: "In review", emoji: "👀" },
];

test("setUpBoard files open top-level items into the first column and makes Board the owner's default", async () => {
  const ctx = makeCtx({
    items: [
      { _id: "i1", name: "Ship it" },
      { _id: "i2", name: "Done already", checked: true, groceryAisle: "produce" },
      { _id: "i3", name: "A sub-item", parentId: "i1" },
    ],
  });

  const result = await call("setUpBoard", ctx, { columns: STARTER });

  const list = ctx.rows.lists[0];
  assert.deepEqual(list.itemCategories.map((c) => c.name), ["Waiting on me", "In review", "Other"]);
  assert.equal(list.itemViewMode, "board");
  assert.equal(result.filed, 1);
  const first = list.itemCategories[0].id;
  assert.equal(ctx.rows.items.find((i) => i._id === "i1").groceryAisle, first);
  assert.equal(ctx.rows.items.find((i) => i._id === "i2").groceryAisle, "produce", "done items keep their place");
  assert.equal(ctx.rows.items.find((i) => i._id === "i3").groceryAisle, undefined, "sub-items follow their parent");
});

test("setUpBoard keeps items already filed in an aisle, and legacy aisles, as columns", async () => {
  const ctx = makeCtx({
    list: { customAisles: [
      { id: "pet", name: "Pet Supplies", emoji: "🐕", order: 98 },
      { id: "party", name: "Party", emoji: "🎉", order: 99 },
    ] },
    items: [
      { _id: "milk", name: "Milk", groceryAisle: "dairy" },
      { _id: "dog", name: "Dog food", groceryAisle: "pet" },
      { _id: "bread", name: "Bread" },
      { _id: "misc", name: "Misc", groceryAisle: "other" },
      { _id: "gone", name: "Old aisle", groceryAisle: "deleted-long-ago" },
    ],
  });

  const result = await call("setUpBoard", ctx, { columns: STARTER });

  const list = ctx.rows.lists[0];
  const ids = list.itemCategories.map((c) => c.id);
  const first = ids[0];
  assert.deepEqual(list.itemCategories.slice(0, 2).map((c) => c.name), ["Waiting on me", "In review"]);
  assert.ok(ids.includes("dairy") && ids.includes("pet"), "aisles in use stay as columns");
  assert.ok(ids.includes("party"), "legacy per-list aisles are not dropped");
  assert.ok(!ids.includes("produce"), "unused default aisles are not added");
  assert.equal(ids[ids.length - 1], "other");
  const aisle = (id) => ctx.rows.items.find((i) => i._id === id).groceryAisle;
  assert.equal(aisle("milk"), "dairy");
  assert.equal(aisle("dog"), "pet");
  assert.equal(aisle("bread"), first);
  assert.equal(aisle("misc"), first);
  assert.equal(aisle("gone"), first);
  assert.equal(result.filed, 3);
  assert.equal(result.kept, 2);
});

test("setUpBoard merges an old aisle into the new column with the same name, items included", async () => {
  const ctx = makeCtx({
    list: { customAisles: [{ id: "rev1", name: "In review", emoji: "🔍", order: 99 }] },
    items: [{ _id: "pr", name: "PR 12", groceryAisle: "rev1" }],
  });

  await call("setUpBoard", ctx, { columns: STARTER });

  const list = ctx.rows.lists[0];
  const review = list.itemCategories.find((c) => c.name === "In review");
  assert.equal(list.itemCategories.filter((c) => c.name === "In review").length, 1);
  assert.equal(ctx.rows.items[0].groceryAisle, review.id);
});

test("setUpBoard keeps a board within the column limit", async () => {
  const many = (n, prefix) => Array.from({ length: n }, (_, i) => ({ name: `${prefix} ${i + 1}`, emoji: "" }));
  const legacy = Array.from({ length: 10 }, (_, i) => ({ id: `old${i}`, name: `Old ${i}`, emoji: "", order: 90 + i }));

  // Unused old aisles fill only the room that is left.
  const roomy = makeCtx({ list: { customAisles: legacy } });
  await call("setUpBoard", roomy, { columns: many(15, "Step") });
  assert.equal(roomy.rows.lists[0].itemCategories.filter((c) => c.id !== "other").length, 20);

  // Aisles items sit in are never dropped: setup refuses instead.
  const full = makeCtx({
    list: { customAisles: legacy },
    items: legacy.map((a) => ({ _id: `in-${a.id}`, name: a.name, groceryAisle: a.id })),
  });
  await assert.rejects(() => call("setUpBoard", full, { columns: many(15, "Step") }), (e) => {
    // A ConvexError, so production keeps the text for the person to read.
    assert.equal(e.data?.code, "CATEGORY");
    assert.match(e.data.message, /more than 20 columns\. Start with 10 columns or fewer\./);
    return true;
  });
  assert.equal(full.rows.lists[0].itemCategories, undefined);
  assert.equal(full.rows.items[0].groceryAisle, "old0");
});

test("setUpBoard says when the aisles in use can't fit on any board", async () => {
  const legacy = Array.from({ length: 20 }, (_, i) => ({ id: `old${i}`, name: `Old ${i}`, emoji: "", order: 90 + i }));
  const ctx = makeCtx({
    list: { customAisles: legacy },
    items: legacy.map((a) => ({ _id: `in-${a.id}`, name: a.name, groceryAisle: a.id })),
  });
  await assert.rejects(() => call("setUpBoard", ctx, { columns: [{ name: "Only", emoji: "" }] }), /at most 20 columns\. Put items in fewer aisles first\./);
});

test("setUpBoard treats old aisle names that differ only in case or spaces as one column", async () => {
  const ctx = makeCtx({
    list: { customAisles: [
      { id: "rev2", name: "in review ", emoji: "", order: 97 },
      { id: "bulk1", name: "Bulk", emoji: "", order: 98 },
      { id: "bulk2", name: "bulk", emoji: "", order: 99 },
    ] },
    items: [
      { _id: "pr", name: "PR 13", groceryAisle: "rev2" },
      { _id: "rice", name: "Rice", groceryAisle: "bulk2" },
    ],
  });

  await call("setUpBoard", ctx, { columns: STARTER });

  const cats = ctx.rows.lists[0].itemCategories;
  const named = (n) => cats.filter((c) => c.name.trim().toLowerCase() === n);
  assert.equal(named("in review").length, 1);
  assert.equal(named("bulk").length, 1);
  const aisle = (id) => ctx.rows.items.find((i) => i._id === id).groceryAisle;
  assert.equal(aisle("pr"), named("in review")[0].id);
  assert.equal(aisle("rice"), named("bulk")[0].id);
});

test("setUpBoard counts one column or aisle in the singular", async () => {
  const many = (n) => Array.from({ length: n }, (_, i) => ({ name: `Step ${i + 1}`, emoji: "" }));
  const legacy = Array.from({ length: 19 }, (_, i) => ({ id: `old${i}`, name: `Old ${i}`, emoji: "", order: 90 + i }));
  const ctx = makeCtx({
    list: { customAisles: legacy },
    items: legacy.map((a) => ({ _id: `in-${a.id}`, name: a.name, groceryAisle: a.id })),
  });
  await assert.rejects(() => call("setUpBoard", ctx, { columns: many(2) }), (e) => {
    assert.equal(e.data.message, "This list already uses 19 other aisles, so the board would have more than 20 columns. Start with 1 column or fewer.");
    return true;
  });

  const one = makeCtx({
    list: { customAisles: [{ id: "old0", name: "Old 0", emoji: "", order: 90 }] },
    items: [{ _id: "in-old0", name: "Old", groceryAisle: "old0" }],
  });
  await assert.rejects(() => call("setUpBoard", one, { columns: many(20) }), (e) => {
    assert.match(e.data.message, /^This list already uses 1 other aisle, /);
    return true;
  });
});

test("setUpBoard names a blank old aisle Untitled, never its id", async () => {
  const ctx = makeCtx({
    list: { customAisles: [
      { id: "blank1", name: "", emoji: "", order: 98 },
      { id: "blank2", name: "   ", emoji: "", order: 99 },
    ] },
    items: [
      { _id: "a", name: "A", groceryAisle: "blank1" },
      { _id: "b", name: "B", groceryAisle: "blank2" },
    ],
  });

  await call("setUpBoard", ctx, { columns: STARTER });

  const cats = ctx.rows.lists[0].itemCategories;
  assert.ok(!cats.some((c) => c.name === "blank1" || c.name === "blank2"));
  const untitled = cats.filter((c) => c.name === "Untitled");
  assert.equal(untitled.length, 1);
  const aisle = (id) => ctx.rows.items.find((i) => i._id === id).groceryAisle;
  assert.equal(aisle("a"), untitled[0].id);
  assert.equal(aisle("b"), untitled[0].id);
});

test("setUpBoard never overwrites columns a list already has", async () => {
  const own = [
    { id: "luggage", name: "Luggage", emoji: "🧳", order: 0 },
    { id: "other", name: "Other", emoji: "🛒", order: 1 },
  ];
  const ctx = makeCtx({ list: { itemCategories: own } });
  await assert.rejects(() => call("setUpBoard", ctx, { columns: STARTER }), /already has its own columns/);
  assert.deepEqual(ctx.rows.lists[0].itemCategories, own);
});

test("setUpBoard validates its columns before writing anything", async () => {
  const ctx = makeCtx({ items: [{ _id: "i1", name: "Ship it" }] });
  await assert.rejects(() => call("setUpBoard", ctx, { columns: [] }));
  await assert.rejects(() => call("setUpBoard", ctx, { columns: [{ name: "Other", emoji: "" }] }));
  await assert.rejects(() => call("setUpBoard", ctx, { columns: [{ name: "A", emoji: "" }, { name: "a", emoji: "" }] }));
  assert.equal(ctx.rows.lists[0].itemCategories, undefined);
  assert.equal(ctx.rows.items[0].groceryAisle, undefined);
});

test("a non-editor cannot set up a board", async () => {
  const ctx = makeCtx();
  await assert.rejects(
    () => unwrap(mod.setUpBoard)(ctx, { listId: "L1", authToken: strangerSession.authToken, columns: STARTER }),
    {data:{kind:'auth',code:'FORBIDDEN',message:'Resource unavailable'}}
  );
  assert.equal(ctx.rows.lists[0].itemCategories, undefined);
});
