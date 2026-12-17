import { test } from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { pathToFileURL } from "node:url";
import { fixture, sessions, digest, PRIVATE_SHARING_JWT_SECRET } from "./helpers/private-sharing-fixture.mjs";
import { parseActionRecordPayload } from "../shared/actionRecord.ts";

// Board columns through the API-key HTTP API: set a list up as a board
// (POST /api/lists/board/setup), file and move cards with `column` on
// /api/items/add and /api/items/update, and read columns back from
// GET /api/v1/lists/items. The skill (skills/boop) documents these shapes.
const names = ["items", "itemsHttp", "listsHttp", "itemCategories", "agentReadHttp", "actionRecords", "actorSession", "lists", "notificationActions", "lib/httpResponses"];
await build({
  entryPoints: names.map(name => `convex/${name}.ts`), outdir: "tmp/board-columns-api-test",
  bundle: true, platform: "node", format: "esm", outExtension: { ".js": ".mjs" },
  define: { "process.env.JWT_SECRET": JSON.stringify(PRIVATE_SHARING_JWT_SECRET) },
  external: ["convex/*", "@originals/*", "@turnkey/*", "web-push"],
});
const modules = Object.fromEntries(await Promise.all(names.map(async name => [name, await import(pathToFileURL(`${process.cwd()}/tmp/board-columns-api-test/${name}.mjs`))])));
const make = () => fixture(modules);
const http = (ctx, handler, path, { key, token, body, method = "POST" } = {}) => modules[handler.split(".")[0]][handler.split(".")[1]]._handler(ctx.action, new Request(`https://fixture.invalid${path}`, {
  method,
  headers: { "Content-Type": "application/json", ...(key ? { "X-API-Key": key } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) },
  ...(body === undefined ? {} : { body: typeof body === "string" ? body : JSON.stringify(body) }),
}));
const setup = (ctx, body, auth = { key: "key-owner" }) => http(ctx, "listsHttp.setUpBoard", "/api/lists/board/setup", { ...auth, body });
const add = (ctx, body, auth = { key: "key-owner" }) => http(ctx, "itemsHttp.addItem", "/api/items/add", { ...auth, body });
const update = (ctx, body, auth = { key: "key-owner" }) => http(ctx, "itemsHttp.updateItem", "/api/items/update", { ...auth, body });
const read = (ctx, auth = { key: "key-owner" }) => http(ctx, "agentReadHttp.getListWithItems", "/api/v1/lists/items?listId=L", { ...auth, method: "GET" });
const records = (ctx, action) => (ctx.rows.actionRecords ?? []).filter(r => JSON.parse(r.payload).action === action);
const list = ctx => ctx.rows.lists.find(row => row._id === "L");
const item = (ctx, id = "I") => ctx.rows.items.find(row => row._id === id);
const setScopes = (ctx, name, scopes) => { ctx.rows.agentApiKeys.find(k => k.keyHash === digest(`key-${name}`)).scopes = scopes; };

const TEAM = [
  { name: "Waiting on Brian", emoji: "⏳" },
  { name: "In review", emoji: "🔍" },
  { name: "In progress", emoji: "🛠️" },
  { name: "Planned", emoji: "🗓️" },
  { name: "Held", emoji: "⏸️" },
];
const boarded = async () => {
  const ctx = make();
  assert.equal((await setup(ctx, { listId: "L", columns: TEAM })).status, 200);
  return ctx;
};

test("HTTP list and item writes are independent, including for existing task keys", async () => {
  const ctx = make();
  const create = () => http(ctx, "listsHttp.createList", "/api/lists/create", { key: "key-owner", body: { name: "Inbox" } });
  const remove = listId => http(ctx, "listsHttp.deleteList", "/api/lists/delete", { key: "key-owner", body: { listId } });
  const board = () => setup(ctx, { listId: "L", columns: TEAM });
  const addCard = () => add(ctx, { listId: "L", name: "New card" });
  const denied = async (request, scope) => {
    const response = await request;
    assert.equal(response.status, 403);
    assert.deepEqual(await response.json(), { error: "Not authorized", code: "missing_scope", requiredScope: scope });
  };

  for (const scopes of [["lists:read", "items:read"], ["lists:read", "items:read", "items:write"]]) {
    setScopes(ctx, "owner", scopes);
    const before = structuredClone(ctx.rows);
    await denied(create(), "lists:write");
    await denied(remove("L"), "lists:write");
    await denied(board(), "lists:write");
    assert.deepEqual(ctx.rows, before);
    if (scopes.includes("items:write")) assert.equal((await addCard()).status, 200);
    else await denied(addCard(), "items:write");
  }

  setScopes(ctx, "owner", ["lists:write"]);
  await denied(read(ctx), "items:read");
  await denied(http(ctx, "agentReadHttp.getLists", "/api/v1/lists", { key: "key-owner", method: "GET" }), "lists:read");
  await denied(addCard(), "items:write");
  const created = await create();
  assert.equal(created.status, 200);
  const { listId } = await created.json();
  assert.equal((await remove(listId)).status, 200);
  const result = await board();
  assert.equal(result.status, 200);
  assert.deepEqual(await result.json(), { isBoard: true }, "no columns in use or item counts without items:read");
  setScopes(ctx, "owner", ["items:write"]);
  assert.equal((await update(ctx, { itemId: "I", column: "planned" })).status, 200);
});

test("setup turns a list into a board and returns its whole column set", async () => {
  const ctx = make();
  const response = await setup(ctx, { listId: "L", columns: TEAM });
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.deepEqual(body.columns, [
    { id: "waiting-on-brian", name: "Waiting on Brian", emoji: "⏳", order: 0 },
    { id: "in-review", name: "In review", emoji: "🔍", order: 1 },
    { id: "in-progress", name: "In progress", emoji: "🛠️", order: 2 },
    { id: "planned", name: "Planned", emoji: "🗓️", order: 3 },
    { id: "held", name: "Held", emoji: "⏸️", order: 4 },
    { id: "other", name: "Other", emoji: "🛒", order: 5 },
  ]);
  assert.equal(body.filed, 1, "the open top-level item with no column goes to the first column");
  assert.equal(item(ctx).groceryAisle, "waiting-on-brian");
  assert.equal(item(ctx, "CHILD").groceryAisle, undefined, "sub-items are not filed");
  assert.equal(list(ctx).itemViewMode, "board", "the owner's list opens as a board");
  assert.equal(body.isBoard, true);
});

test("setup refuses a list that already has its own columns, and changes nothing", async () => {
  const ctx = await boarded();
  const before = structuredClone(list(ctx).itemCategories);
  const again = await setup(ctx, { listId: "L", columns: [{ name: "Something else", emoji: "" }] });
  assert.equal(again.status, 400);
  assert.deepEqual(await again.json(), { error: "This list already has its own columns", code: "column" });
  assert.deepEqual(list(ctx).itemCategories, before);
});

test("setup validates its body with 400s before touching storage", async () => {
  for (const body of [
    {}, { listId: "L" }, { listId: "L", columns: [] }, { listId: "L", columns: "Planned" },
    { listId: "L", columns: Array.from({ length: 21 }, (_, i) => ({ name: `C${i}` })) },
    { listId: "L", columns: [{ name: "" }] }, { listId: "L", columns: [{ name: 7 }] }, { listId: "L", columns: ["Planned"] },
    { listId: "L", columns: [{ name: "x".repeat(41) }] }, { listId: "L", columns: [{ name: "Ok", emoji: 1 }] },
    "not json", [],
  ]) {
    const ctx = make();
    const response = await setup(ctx, body);
    assert.equal(response.status, 400, JSON.stringify(body));
    assert.equal(list(ctx).itemCategories, undefined);
  }
});

test("setup applies the app's column rules as 400s with their message", async () => {
  for (const [columns, message] of [
    [[{ name: "Other" }], /reserved/],
    [[{ name: "Planned" }, { name: "planned" }], /already exists/],
  ]) {
    const ctx = make();
    const response = await setup(ctx, { listId: "L", columns });
    assert.equal(response.status, 400);
    assert.match((await response.json()).error, message);
    assert.equal(list(ctx).itemCategories, undefined);
  }
});

test("setup is authorised like the other API-key routes", async () => {
  assert.equal((await setup(make(), { listId: "L", columns: TEAM }, {})).status, 401);
  for (const key of ["key-viewer", "key-outsider"]) {
    const ctx = make();
    const response = await setup(ctx, { listId: "L", columns: TEAM }, { key });
    assert.equal(response.status, 403, key);
    assert.equal(list(ctx).itemCategories, undefined);
  }
  const missing = await setup(make(), { listId: "NOPE", columns: TEAM });
  assert.equal(missing.status, 403, "a missing list looks like a private one");

  const ctx = make();
  setScopes(ctx, "owner", ["lists:read", "items:read"]);
  const scoped = await setup(ctx, { listId: "L", columns: TEAM });
  assert.equal(scoped.status, 403);
  assert.deepEqual(await scoped.json(), { error: "Not authorized", code: "missing_scope", requiredScope: "lists:write" });

  const editor = make();
  const byEditor = await setup(editor, { listId: "L", columns: TEAM }, { key: "key-editor" });
  assert.equal(byEditor.status, 200, "an editor may set up columns");
  assert.equal((await byEditor.json()).isBoard, true);
  assert.equal(list(editor).itemViewMode, undefined, "only the owner's view mode changes");
  assert.equal((await (await read(editor)).json()).isBoard, true, "a board an editor's key set up is a board straight away");
});

test("setup checks credentials and scope before it looks at the body", async () => {
  assert.equal((await setup(make(), { listId: "L" }, {})).status, 401, "anonymous with a bad body is 401, not 400");
  const ctx = make();
  setScopes(ctx, "owner", ["items:read"]);
  const scoped = await setup(ctx, "not json");
  assert.equal(scoped.status, 403);
  assert.equal((await scoped.json()).requiredScope, "lists:write");
});

test("add files a card in a column by id; an unknown column is 400 and adds nothing", async () => {
  const ctx = await boarded();
  const response = await add(ctx, { listId: "L", name: "Review #331", column: "in-review" });
  assert.equal(response.status, 200);
  assert.equal(item(ctx, (await response.json()).itemId).groceryAisle, "in-review");

  for (const column of ["In review", "nope", "", null, 7, "x".repeat(65)]) {
    const before = ctx.rows.items.length;
    const bad = await add(ctx, { listId: "L", name: "x", column });
    assert.equal(bad.status, 400, JSON.stringify(column));
    assert.match((await bad.json()).error, /column/);
    assert.equal(ctx.rows.items.length, before);
  }
});

test("update moves a card between columns and records only the column change", async () => {
  const ctx = await boarded();
  const response = await update(ctx, { itemId: "I", column: "in-progress", name: "Secret item" });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { success: true, changed: ["column"] });
  assert.equal(item(ctx).groceryAisle, "in-progress");
  assert.equal(item(ctx).name, "Secret item");

  const [record, extra] = records(ctx, "item.updated");
  assert.equal(extra, undefined, "exactly one record");
  const payload = parseActionRecordPayload(record.payload);
  assert.ok(payload, "the payload parses as a version-2 action record");
  assert.deepEqual(payload.after, { column: "in-progress" });
  assert.deepEqual(JSON.parse(record.attested).before, { column: "waiting-on-brian" });
});

test("moving to the column a card is already in changes and records nothing", async () => {
  const ctx = await boarded();
  const response = await update(ctx, { itemId: "I", column: "waiting-on-brian" });
  assert.deepEqual(await response.json(), { success: true, changed: [] });
  assert.equal(records(ctx, "item.updated").length, 0);
});

test("null moves a card to No column; an unfiled or stale card already counts as there", async () => {
  const ctx = await boarded();
  const cleared = await update(ctx, { itemId: "I", column: null });
  assert.deepEqual(await cleared.json(), { success: true, changed: ["column"] });
  assert.equal(item(ctx).groceryAisle, "other");
  assert.deepEqual(parseActionRecordPayload(records(ctx, "item.updated")[0].payload).after, { column: "other" });

  item(ctx).groceryAisle = "a-deleted-column";
  assert.deepEqual(await (await update(ctx, { itemId: "I", column: "other" })).json(), { success: true, changed: [] });
  assert.equal(item(ctx).groceryAisle, "a-deleted-column", "nothing written when nothing changes");
});

test("update rejects an unknown or malformed column with 400 and writes nothing", async () => {
  const ctx = await boarded();
  for (const column of ["In progress", "nope", "", 7, ["planned"]]) {
    const response = await update(ctx, { itemId: "I", column });
    assert.equal(response.status, 400, JSON.stringify(column));
    assert.match((await response.json()).error, /column/);
  }
  assert.equal(item(ctx).groceryAisle, "waiting-on-brian");
  assert.equal(records(ctx, "item.updated").length, 0);
});

test("the unknown-column error names no other column", async () => {
  const ctx = await boarded();
  setScopes(ctx, "owner", ["items:write"]);
  const { error } = await (await update(ctx, { itemId: "I", column: "nope" })).json();
  for (const column of TEAM) assert.ok(!error.includes(column.name) && !error.includes(column.name.toLowerCase().replace(/ /g, "-")), error);
});

test("expectedColumn makes a column claim exclusive: the second claim gets 409", async () => {
  const ctx = await boarded();
  const claim = () => update(ctx, { itemId: "I", expectedColumn: "waiting-on-brian", column: "in-progress" });
  assert.equal((await claim()).status, 200);
  const second = await claim();
  assert.equal(second.status, 409);
  assert.deepEqual(await second.json(), { error: "Item has changed", code: "conflict" });
  assert.equal(records(ctx, "item.updated").length, 1);

  setScopes(ctx, "owner", ["items:write"]);
  const blind = await update(ctx, { itemId: "I", expectedColumn: "in-progress", column: "held" });
  assert.equal(blind.status, 403, "a precondition is a read");
  assert.equal((await blind.json()).requiredScope, "items:read");
  assert.equal(item(ctx).groceryAisle, "in-progress");
});

test("a column on a list that was never set up must be one of the columns it shows", async () => {
  const ctx = make();
  assert.equal((await update(ctx, { itemId: "I", column: "produce" })).status, 200, "the built-in set is what the list shows");
  assert.equal(item(ctx).groceryAisle, "produce");
  assert.equal((await update(ctx, { itemId: "I", column: "planned" })).status, 400);
});

test("the list read returns its columns and each item's column", async () => {
  const fresh = await (await read(make())).json();
  assert.equal(fresh.hasOwnColumns, false, "not set up yet");
  assert.equal(fresh.isBoard, false);
  assert.ok(fresh.columns.some(c => c.id === "produce"), "the built-in set until setup");

  const ctx = await boarded();
  await add(ctx, { listId: "L", name: "Card", column: "held" });
  item(ctx, "CHILD").groceryAisle = "gone";
  const response = await read(ctx);
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.hasOwnColumns, true);
  assert.equal(body.isBoard, true);
  assert.deepEqual(body.columns.map(c => Object.keys(c).sort()), body.columns.map(() => ["emoji", "id", "name", "order"]));
  assert.deepEqual(body.columns.map(c => c.id), ["waiting-on-brian", "in-review", "in-progress", "planned", "held", "other"]);
  const byName = Object.fromEntries(body.items.map(i => [i.name, i.column]));
  assert.deepEqual(byName, { "Secret item": "waiting-on-brian", Child: null, Card: "held" }, "a sub-item is not a card, so it has no column");
  assert.equal(body.list._id, "L", "the list itself is still returned");
});

test("the list read is still 404 for a list the caller cannot view", async () => {
  const ctx = await boarded();
  assert.equal((await read(ctx, { key: "key-outsider" })).status, 404);
});

test("setup refuses a note with a 400 and writes nothing to it", async () => {
  const ctx = make();
  const note = () => ctx.rows.lists.find(row => row._id === "N");
  const before = structuredClone(note());
  const response = await setup(ctx, { listId: "N", columns: TEAM });
  assert.equal(response.status, 400);
  assert.deepEqual(await response.json(), { error: "A note can't be set up as a board", code: "column" });
  assert.deepEqual(note(), before, "no columns and no board view on the note");
});

test("isBoard: a grocery list with edited aisles is not a board; one set up before the board mark is, by the owner's view", async () => {
  const ctx = make();
  // What renaming an aisle in the app leaves behind: the list's own set, no board view.
  list(ctx).itemCategories = [
    { id: "produce", name: "Fruit & veg", emoji: "🥬", order: 0 },
    { id: "other", name: "Other", emoji: "🛒", order: 1 },
  ];
  const body = await (await read(ctx)).json();
  assert.equal(body.hasOwnColumns, true, "it owns its set");
  assert.equal(body.isBoard, false, "but it is not a board");
  // A board set up before boardSetUpAt existed: its own columns and the owner's Board view.
  list(ctx).itemViewMode = "board";
  assert.equal((await (await read(ctx)).json()).isBoard, true, "the pre-mark fallback");
  list(ctx).itemCategories = undefined;
  assert.equal((await (await read(ctx)).json()).isBoard, false, "no own columns, no board, whatever the view");
});

test("a sub-item takes no column: update and add refuse it with a 400 and write nothing", async () => {
  const ctx = await boarded();
  const before = structuredClone(item(ctx, "CHILD"));
  const updatesBefore = records(ctx, "item.updated").length;
  for (const column of ["held", null]) {
    const response = await update(ctx, { itemId: "CHILD", column });
    assert.equal(response.status, 400, `column ${column}`);
    const body = await response.json();
    assert.equal(body.code, "column");
    assert.match(body.error, /Sub-items have no column/);
  }
  assert.deepEqual(item(ctx, "CHILD"), before);
  assert.equal(records(ctx, "item.updated").length, updatesBefore);
  assert.equal((await update(ctx, { itemId: "CHILD", name: "Child renamed" })).status, 200, "other edits still work");

  const itemsBefore = ctx.rows.items.length;
  await assert.rejects(
    modules.items.addItemInternal._handler(ctx, { apiKey: "key-owner", listId: "L", name: "Nested", parentId: "I", column: "held", createdAt: 5 }),
    error => error?.data?.code === "CATEGORY" && /Sub-items have no column/.test(error.data.message),
  );
  assert.equal(ctx.rows.items.length, itemsBefore);
  await modules.items.addItemInternal._handler(ctx, { apiKey: "key-owner", listId: "L", name: "Nested", parentId: "I", createdAt: 5 });
  assert.equal(ctx.rows.items.length, itemsBefore + 1, "a sub-item without a column is still fine");
});

test("switching the list's view does not change isBoard, whoever set the board up", async () => {
  for (const key of ["key-owner", "key-editor"]) {
    const ctx = make();
    assert.equal((await setup(ctx, { listId: "L", columns: TEAM }, { key })).status, 200);
    assert.equal(typeof list(ctx).boardSetUpAt, "number", `${key}: the list is marked as a board`);
    for (const itemViewMode of ["alphabetical", "categorized", "board", "alphabetical"]) {
      // The owner's List / Categorized / Board buttons in the app.
      await modules.lists.updateItemViewModeInternal._handler(ctx, { apiKey: "key-owner", listId: "L", itemViewMode });
      assert.equal(list(ctx).itemViewMode, itemViewMode);
      const body = await (await read(ctx)).json();
      assert.equal(body.isBoard, true, `${key} setup, ${itemViewMode} view`);
      assert.equal(body.items.find(i => i._id === "I").column, "waiting-on-brian", "cards stay in their columns");
    }
  }
});

test("a sub-item takes no expectedColumn either: the read gives it column null", async () => {
  const ctx = await boarded();
  const before = structuredClone(item(ctx, "CHILD"));
  for (const body of [{ expectedColumn: "other", name: "Taken" }, { expectedColumn: "other", column: "held" }]) {
    const response = await update(ctx, { itemId: "CHILD", ...body });
    assert.equal(response.status, 400, JSON.stringify(body));
    const error = await response.json();
    assert.equal(error.code, "column");
    assert.match(error.error, /Sub-items have no column/);
  }
  const nulled = await update(ctx, { itemId: "CHILD", expectedColumn: null, name: "Taken" });
  assert.equal(nulled.status, 400);
  assert.match((await nulled.json()).error, /sub-items have no column/);
  assert.deepEqual(item(ctx, "CHILD"), before, "nothing written");
});

const single = (ctx, id = "I", key = "key-owner") => http(ctx, "agentReadHttp.getItem", "/api/v1/items?itemId=" + id, { key, method: "GET" });

test("column time and request round-trip on both reads and track real moves only", async () => {
  const ctx = await boarded();
  assert.ok(item(ctx).columnEnteredAt > 0);
  const created = await add(ctx, { listId: "L", name: "Decide", column: "waiting-on-brian", needsBrianTo: "  Pick a date. " });
  const { itemId } = await created.json();
  const card = item(ctx, itemId);
  assert.equal(card.needsBrianTo, "Pick a date.");
  assert.equal(card.columnEnteredAt, card.updatedAt);
  card.columnEnteredAt = 100;
  await update(ctx, { itemId, column: "waiting-on-brian", needsBrianTo: "Approve it." });
  assert.equal(card.columnEnteredAt, 100);
  const one = (await (await single(ctx, itemId)).json()).item;
  assert.deepEqual(one, (await (await read(ctx)).json()).items.find(i => i._id === itemId));
  assert.equal(one.needsBrianTo, "Approve it.");
  assert.equal(one.columnEnteredAtEstimated, false);
  assert.equal(one.columnEnteredAt, 100);
  await update(ctx, { itemId, column: "planned" });
  assert.ok(card.columnEnteredAt > 100);
  assert.equal(card.needsBrianTo, undefined);
  card.columnEnteredAt = 200;
  await update(ctx, { itemId, column: "waiting-on-brian", needsBrianTo: "Sign off." });
  assert.ok(card.columnEnteredAt > 200);
  assert.equal(card.needsBrianTo, "Sign off.");
  assert.deepEqual(parseActionRecordPayload(records(ctx, "item.updated").at(-1).payload).after,
    { column: "waiting-on-brian", needsBrianTo: "Sign off." });
  await update(ctx, { itemId, needsBrianTo: null });
  assert.equal((await (await single(ctx, itemId)).json()).item.needsBrianTo, null);
  assert.equal((await single(ctx, itemId, "key-outsider")).status, 404);
  assert.equal((await single(ctx, "missing")).status, 404);
  setScopes(ctx, "owner", ["items:write"]);
  assert.equal((await single(ctx, itemId)).status, 403);
});

test("UI edits preserve the legacy lower bound, moves, clears and column deletion stamp entry", async () => {
  const ctx = await boarded();
  const card = item(ctx);
  delete card.columnEnteredAt;
  card.updatedAt = 42;
  const edit = args => modules.items.updateItemInternal._handler(ctx, { apiKey: "key-owner", itemId: "I", ...args });
  await edit({ groceryAisle: "waiting-on-brian", order: 7 });
  const legacy = (await (await single(ctx)).json()).item;
  assert.equal(legacy.columnEnteredAt, 42);
  assert.equal(legacy.columnEnteredAtEstimated, true);
  await update(ctx, { itemId: "I", needsBrianTo: "Decide." });
  await edit({ groceryAisle: "planned", order: 1 });
  assert.ok(card.columnEnteredAt > 42);
  assert.equal(card.columnEnteredAtEstimated, undefined);
  assert.equal(card.needsBrianTo, undefined);
  card.columnEnteredAt = 43;
  await edit({ clearGroceryAisle: true });
  assert.ok(card.columnEnteredAt > 43);
  await edit({ groceryAisle: "planned" });
  card.columnEnteredAt = 44;
  await modules.itemCategories.deleteListCategoryInternal._handler(ctx, { apiKey: "key-owner", listId: "L", categoryId: "planned" });
  assert.ok(card.columnEnteredAt > 44);
  assert.equal((await (await single(ctx, "CHILD")).json()).item.columnEnteredAt, null);
});

test("invalid requests never move a card", async () => {
  const ctx = await boarded();
  for (const needsBrianTo of ["A\nB", "  ", "x".repeat(241), 3, "A\u2028B"]) {
    assert.equal((await update(ctx, { itemId: "I", needsBrianTo })).status, 400);
  }
  assert.equal((await update(ctx, { itemId: "I", column: "planned", needsBrianTo: "Decide." })).status, 400);
  assert.equal(item(ctx).groceryAisle, "waiting-on-brian");
});

test("write-only request edits without a column give the same error in every column", async () => {
  const ctx = await boarded();
  setScopes(ctx, "owner", ["items:write"]);
  for (const column of ["waiting-on-brian", "planned"]) {
    item(ctx).groceryAisle = column;
    for (const needsBrianTo of ["", null, "Decide."]) {
      const response = await update(ctx, { itemId: "I", needsBrianTo });
      assert.equal(response.status, 403);
      assert.deepEqual(await response.json(), { error: "Not authorized", code: "missing_scope", requiredScope: "items:read" });
    }
  }
});
