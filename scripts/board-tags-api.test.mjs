import { test } from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { pathToFileURL } from "node:url";
import { fixture, digest, PRIVATE_SHARING_JWT_SECRET } from "./helpers/private-sharing-fixture.mjs";
import { parseActionRecordPayload } from "../shared/actionRecord.ts";
import { findTagNamed } from "../convex/lib/itemTags.ts";

// Tags by name through the API-key HTTP API: label cards with `tags` on
// /api/items/add and /api/items/update, and read them back by name from
// GET /api/v1/lists/items. convex/lib/itemTags.ts holds the scope rule.
const names = ["items", "itemsHttp", "agentReadHttp", "actionRecords", "actorSession", "lists", "notificationActions", "tags", "lib/httpResponses"];
await build({
  entryPoints: names.map(name => `convex/${name}.ts`), outdir: "tmp/board-tags-api-test",
  bundle: true, platform: "node", format: "esm", outExtension: { ".js": ".mjs" },
  define: { "process.env.JWT_SECRET": JSON.stringify(PRIVATE_SHARING_JWT_SECRET) },
  external: ["convex/*", "@originals/*", "@turnkey/*", "web-push"],
});
const modules = Object.fromEntries(await Promise.all(names.map(async name => [name, await import(pathToFileURL(`${process.cwd()}/tmp/board-tags-api-test/${name}.mjs`))])));
const make = () => fixture(modules);
const http = (ctx, handler, path, { key, body, method = "POST" } = {}) => modules[handler.split(".")[0]][handler.split(".")[1]]._handler(ctx.action, new Request(`https://fixture.invalid${path}`, {
  method,
  headers: { "Content-Type": "application/json", ...(key ? { "X-API-Key": key } : {}) },
  ...(body === undefined ? {} : { body: JSON.stringify(body) }),
}));
const add = (ctx, body, key = "key-owner") => http(ctx, "itemsHttp.addItem", "/api/items/add", { key, body });
const update = (ctx, body, key = "key-owner") => http(ctx, "itemsHttp.updateItem", "/api/items/update", { key, body });
const read = (ctx, key = "key-owner") => http(ctx, "agentReadHttp.getListWithItems", "/api/v1/lists/items?listId=L", { key, method: "GET" });
const records = ctx => (ctx.rows.actionRecords ?? []).filter(r => JSON.parse(r.payload).action === "item.updated");
const item = (ctx, id = "I") => ctx.rows.items.find(row => row._id === id);
const listTags = (ctx, listId = "L") => ctx.rows.tags.filter(t => t.listId === listId);
const tagNames = (ctx, id = "I") => (item(ctx, id).tags ?? []).map(tid => ctx.rows.tags.find(t => t._id === tid)?.name);
const setScopes = (ctx, name, scopes) => { ctx.rows.agentApiKeys.find(k => k.keyHash === digest(`key-${name}`)).scopes = scopes; };

test("the list read returns each item's tags by name, and the list's tags with colours", async () => {
  const ctx = make();
  ctx.rows.tags.push({ _id: "T2", listId: "L", name: "1Keep", color: "#3b82f6", createdByDid: "did:owner", createdAt: 2 });
  item(ctx).tags = ["T", "gone-tag", "T2"];
  for (const key of ["key-owner", "key-viewer"]) {
    const response = await read(ctx, key);
    assert.equal(response.status, 200, key);
    const body = await response.json();
    assert.deepEqual(body.tags, [{ name: "1Keep", color: "#3b82f6" }, { name: "Secret tag", color: "red" }], "by name, as the Board's chips");
    const byName = Object.fromEntries(body.items.map(i => [i.name, i.tags]));
    assert.deepEqual(byName, { "Secret item": ["Secret tag", "1Keep"], Child: [] }, "names in the item's order; a deleted tag's id is dropped");
  }
});

test("add tags a card by name: existing names match ignoring case, new names become tags on that list", async () => {
  const ctx = make();
  const response = await add(ctx, { listId: "L", name: "Ship print", tags: ["secret TAG", " Originals Print ", "originals print"] });
  assert.equal(response.status, 200);
  const { itemId } = await response.json();
  assert.deepEqual(tagNames(ctx, itemId), ["Secret tag", "Originals Print"], "stored spelling wins; duplicates collapse; names are trimmed");
  const created = listTags(ctx).find(t => t.name === "Originals Print");
  assert.ok(created, "the new name is a tag on list L");
  assert.equal(created.createdByDid, "did:owner");
  assert.match(created.color, /^#[0-9a-f]{6}$/);
  assert.equal(listTags(ctx).length, 2);

  const read1 = await (await read(ctx)).json();
  assert.deepEqual(read1.items.find(i => i._id === itemId).tags, ["Secret tag", "Originals Print"]);
});

test("a tag of the same name on another list is never reused: tags belong to one list", async () => {
  const ctx = make();
  ctx.rows.tags.push({ _id: "FOREIGN", listId: "OTHER", name: "Boop", color: "#000000", createdByDid: "did:outsider", createdAt: 1 });
  const { itemId } = await (await add(ctx, { listId: "L", name: "Card", tags: ["Boop"] })).json();
  const [tagId] = item(ctx, itemId).tags;
  assert.notEqual(tagId, "FOREIGN");
  assert.equal(ctx.rows.tags.find(t => t._id === tagId).listId, "L");
});

test("add rejects malformed tags with a 400 and writes no item and no tag", async () => {
  const ctx = make();
  const itemsBefore = ctx.rows.items.length;
  const tagsBefore = ctx.rows.tags.length;
  for (const tags of ["1Keep", [7], [""], ["   "], ["x".repeat(201)], Array.from({ length: 11 }, (_, i) => `P${i}`), null, { name: "1Keep" }]) {
    const response = await add(ctx, { listId: "L", name: "Card", tags });
    assert.equal(response.status, 400, JSON.stringify(tags));
    const body = await response.json();
    assert.match(body.error, /tags must be an array/);
    assert.equal(body.code, "tag", "every tag refusal carries code tag");
  }
  // Names a new tag may not have: too long, or hiding characters that make look-alikes.
  const hidden = ["Secret\u200btag", "\u202eSecret tag", "Ding\u0007", "a\nb", "Secret\u200d tag"];
  for (const name of ["x".repeat(41), "🚀".repeat(41), ...hidden]) {
    const response = await add(ctx, { listId: "L", name: "Card", tags: [name] });
    assert.equal(response.status, 400, JSON.stringify(name));
    const body = await response.json();
    assert.match(body.error, /A new tag name must be/);
    assert.equal(body.code, "tag");
  }
  assert.equal(ctx.rows.items.length, itemsBefore);
  assert.equal(ctx.rows.tags.length, tagsBefore);
});

test("update replaces the tag set and records it by name", async () => {
  const ctx = make();
  const response = await update(ctx, { itemId: "I", tags: ["1Keep", "Secret Tag"] });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { success: true, changed: ["tags"] });
  assert.deepEqual(tagNames(ctx), ["1Keep", "Secret tag"]);

  const [record, extra] = records(ctx);
  assert.equal(extra, undefined, "exactly one record");
  const payload = parseActionRecordPayload(record.payload);
  assert.ok(payload, "the payload parses as a version-2 action record");
  assert.deepEqual(payload.after, { tags: ["1Keep", "Secret tag"] });
  assert.deepEqual(JSON.parse(record.attested).before, { tags: ["Secret tag"] });
});

test("the same set in another order or case changes nothing, records nothing and creates no tag", async () => {
  const ctx = make();
  await update(ctx, { itemId: "I", tags: ["Secret tag", "1Keep"] });
  const tagsBefore = ctx.rows.tags.length;
  const recordsBefore = records(ctx).length;
  const again = await update(ctx, { itemId: "I", tags: ["1KEEP", "secret tag"] });
  assert.deepEqual(await again.json(), { success: true, changed: [] });
  assert.equal(records(ctx).length, recordsBefore);
  assert.equal(ctx.rows.tags.length, tagsBefore);
});

test("null or [] clears the tags; the tags themselves stay on the list", async () => {
  for (const tags of [null, []]) {
    const ctx = make();
    const response = await update(ctx, { itemId: "I", tags });
    assert.deepEqual(await response.json(), { success: true, changed: ["tags"] }, JSON.stringify(tags));
    assert.deepEqual(item(ctx).tags, []);
    assert.deepEqual(parseActionRecordPayload(records(ctx)[0].payload).after, { tags: [] });
    assert.equal(listTags(ctx).length, 1, "clearing a card never deletes a tag");
  }
});

test("tags alone are enough for an update; malformed tags are a 400 that writes nothing", async () => {
  const ctx = make();
  for (const tags of ["1Keep", [""], [3], Array.from({ length: 11 }, (_, i) => `P${i}`)]) {
    const response = await update(ctx, { itemId: "I", tags });
    assert.equal(response.status, 400, JSON.stringify(tags));
  }
  const none = await update(ctx, { itemId: "I" });
  assert.equal(none.status, 400);
  assert.match((await none.json()).error, /tags/, "the empty-update error names tags as an option");
  assert.deepEqual(item(ctx).tags, ["T"]);
  assert.equal(records(ctx).length, 0);
});

test("a list holds at most 50 tags: a new name past that is a 400 with code tag; existing names still work", async () => {
  const ctx = make();
  for (let i = 1; i < 50; i++) ctx.rows.tags.push({ _id: `CAP${i}`, listId: "L", name: `Project ${i}`, color: "#6b7280", createdByDid: "did:owner", createdAt: 10 + i });
  const before = structuredClone(item(ctx));
  const full = await update(ctx, { itemId: "I", tags: ["Brand new"] });
  assert.equal(full.status, 400);
  const body = await full.json();
  assert.equal(body.code, "tag");
  assert.match(body.error, /at most 50/);
  assert.doesNotMatch(body.error, /49|50 tags|Project/, "the message doesn't reveal the list's count or names");
  assert.equal(listTags(ctx).length, 50);
  assert.deepEqual(item(ctx), before, "nothing written");

  const added = await add(ctx, { listId: "L", name: "Card", tags: ["Brand new"] });
  assert.equal(added.status, 400);
  assert.equal(ctx.rows.items.filter(i => i.name === "Card").length, 0);

  assert.equal((await update(ctx, { itemId: "I", tags: ["project 7"] })).status, 200, "reusing a name needs no new tag");
  assert.deepEqual(tagNames(ctx), ["Project 7"]);
});

test("a viewer's key cannot tag cards or create tags", async () => {
  const ctx = make();
  const tagsBefore = ctx.rows.tags.length;
  const up = await update(ctx, { itemId: "I", tags: ["Viewer tag"] }, "key-viewer");
  assert.equal(up.status, 403);
  const added = await add(ctx, { listId: "L", name: "Card", tags: ["Viewer tag"] }, "key-viewer");
  assert.equal(added.status, 403);
  assert.equal(ctx.rows.tags.length, tagsBefore);
  assert.deepEqual(item(ctx).tags, ["T"]);
});

test("an editor's key can tag cards; a write-only key gets no changed list back", async () => {
  const ctx = make();
  assert.equal((await update(ctx, { itemId: "I", tags: ["CIPPS"] }, "key-editor")).status, 200);
  assert.equal(listTags(ctx).find(t => t.name === "CIPPS").createdByDid, "did:editor");

  setScopes(ctx, "owner", ["items:write"]);
  const blind = await update(ctx, { itemId: "I", tags: ["portcullis"] });
  assert.equal(blind.status, 200);
  assert.deepEqual(await blind.json(), { success: true });
  assert.deepEqual(tagNames(ctx), ["portcullis"]);
});

// The app's Board adds a card under an active tag filter with that tag's id.
const addWithIds = (ctx, tagIds, extra = {}) => modules.items.addItemInternal._handler(ctx, { apiKey: "key-owner", listId: "L", name: "Board card", createdAt: 5, tagIds, ...extra });

test("addItem's tagIds: a tag of the list is applied; a deleted tag or another list's is dropped, and the card still adds", async () => {
  const ctx = make();
  const itemId = await addWithIds(ctx, ["T"]);
  assert.deepEqual(item(ctx, itemId).tags, ["T"]);

  ctx.rows.tags.push({ _id: "FOREIGN", listId: "OTHER", name: "Boop", color: "#000000", createdByDid: "did:outsider", createdAt: 1 });
  // A card added offline under a tag deleted meanwhile must still sync, not fail forever.
  const fromStale = await addWithIds(ctx, ["no-such-tag", "T"]);
  assert.deepEqual(item(ctx, fromStale).tags, ["T"]);
  const fromForeign = await addWithIds(ctx, ["FOREIGN"]);
  assert.equal(item(ctx, fromForeign).tags, undefined, "another list's tag is never applied");
  assert.equal(ctx.rows.tags.find(t => t._id === "FOREIGN").listId, "OTHER");
});

test("addItem's tagIds and tag names combine without duplicates, and more than 10 in all is refused", async () => {
  const ctx = make();
  const itemId = await addWithIds(ctx, ["T"], { tagNames: ["secret tag", "Boop"] });
  assert.deepEqual(tagNames(ctx, itemId), ["Secret tag", "Boop"]);

  await assert.rejects(() => addWithIds(ctx, ["T"], { tagNames: Array.from({ length: 10 }, (_, i) => `P${i}`) }), /at most 10 tags/);
});

test("tag sets are compared safely: a name holding a newline can't pass for two names", async () => {
  const ctx = make();
  // The API refuses such a name now; one may still exist from before or from the app.
  ctx.rows.tags.push({ _id: "NL", listId: "L", name: "a\nb", color: "#000000", createdByDid: "did:owner", createdAt: 3 });
  item(ctx).tags = ["NL"];
  const response = await update(ctx, { itemId: "I", tags: ["a", "b"] });
  assert.equal(response.status, 200);
  assert.deepEqual((await response.json()).changed, ["tags"]);
  assert.deepEqual(tagNames(ctx), ["a", "b"]);
});

test("a name is at most 40 characters, counting an emoji as one; emoji built with joiners and flag tags are allowed", async () => {
  const ctx = make();
  const england = "\u{1F3F4}\u{E0067}\u{E0062}\u{E0065}\u{E006E}\u{E0067}\u{E007F}";
  const names = ["🚀".repeat(40), "👩‍💻 Dev", "👍🏽\u200d🔥", `${england} Team`];
  const response = await add(ctx, { listId: "L", name: "Card", tags: names });
  assert.equal(response.status, 200);
  assert.deepEqual(tagNames(ctx, (await response.json()).itemId), names);
});

test("a name the list already has is accepted as stored, even one the new-name rule would refuse", async () => {
  const ctx = make();
  const legacy = "Old\u200btag ".repeat(5).trim();
  ctx.rows.tags.push({ _id: "OLD", listId: "L", name: legacy, color: "#000000", createdByDid: "did:owner", createdAt: 3 });
  item(ctx).tags = ["OLD"];
  const read1 = await (await read(ctx)).json();
  const current = read1.items.find(i => i.name === "Secret item").tags;
  const response = await update(ctx, { itemId: "I", tags: [...current, "Fresh"] });
  assert.equal(response.status, 200, "the read's tags plus one");
  assert.deepEqual(tagNames(ctx), [legacy, "Fresh"]);
});

test("the app's tag editor keeps the same caps: 50 tags per list, 10 per item", async () => {
  const ctx = make();
  for (let i = 1; i < 50; i++) ctx.rows.tags.push({ _id: `CAP${i}`, listId: "L", name: `Project ${i}`, color: "#6b7280", createdByDid: "did:owner", createdAt: 10 + i });
  await assert.rejects(() => modules.tags.createTagInternal._handler(ctx, { apiKey: "key-owner", listId: "L", name: "One more", color: "#000000" }), /at most 50/);
  assert.equal(listTags(ctx).length, 50);

  item(ctx).tags = Array.from({ length: 10 }, (_, i) => `CAP${i + 1}`);
  await assert.rejects(() => modules.tags.addTagToItemInternal._handler(ctx, { apiKey: "key-owner", itemId: "I", tagId: "CAP20" }), /at most 10 tags/);
  assert.equal(item(ctx).tags.length, 10);
  // Re-adding a tag the item has is still a no-op, not a refusal.
  await modules.tags.addTagToItemInternal._handler(ctx, { apiKey: "key-owner", itemId: "I", tagId: "CAP1" });
});

test("the app's tag editor keeps the same name rule when creating and renaming", async () => {
  const ctx = make();
  const create = name => modules.tags.createTagInternal._handler(ctx, { apiKey: "key-owner", listId: "L", name, color: "#000000" });
  const rename = name => modules.tags.updateTagInternal._handler(ctx, { apiKey: "key-owner", tagId: "T", name });
  for (const name of ["Ops\u200b", "x".repeat(60), "Secret\u202etag", "   "]) {
    await assert.rejects(() => create(name), /A new tag name must be/, JSON.stringify(name));
    await assert.rejects(() => rename(name), /A new tag name must be/, JSON.stringify(name));
  }
  assert.equal(ctx.rows.tags.find(t => t._id === "T").name, "Secret tag");
  const id = await create("  Ops  ");
  assert.equal(ctx.rows.tags.find(t => t._id === id).name, "Ops", "trimmed");
  await rename(" Renamed ");
  assert.equal(ctx.rows.tags.find(t => t._id === "T").name, "Renamed");
});

test("the app's tag editor refuses a name the list already has in another case, on create and rename", async () => {
  const ctx = make();
  const create = name => modules.tags.createTagInternal._handler(ctx, { apiKey: "key-owner", listId: "L", name, color: "#000000" });
  const rename = (tagId, name) => modules.tags.updateTagInternal._handler(ctx, { apiKey: "key-owner", tagId, name });
  // The fixture's list L holds "Secret tag" (T).
  for (const name of ["Secret tag", "secret tag", "SECRET TAG", "  sEcReT TaG  "]) {
    const error = await create(name).then(() => null, e => e);
    assert.ok(error, `${JSON.stringify(name)} is refused`);
    assert.equal(error.data?.code, "TAG", "a TagError, which the app shows as a toast");
    assert.match(error.message, /already has a tag with that name/);
    assert.doesNotMatch(error.message, /Secret tag/, "the stored spelling is not echoed");
  }
  assert.equal(listTags(ctx).length, 1, "nothing was created");

  const ops = await create("Ops");
  await assert.rejects(() => rename(ops, "SECRET tag"), /already has a tag with that name/, "rename onto another tag's name in another case");
  assert.equal(ctx.rows.tags.find(t => t._id === ops).name, "Ops");
  await rename(ops, " OPS ");
  assert.equal(ctx.rows.tags.find(t => t._id === ops).name, "OPS", "a tag may change its own capitals");
  await rename("T", "secret tag");
  assert.equal(ctx.rows.tags.find(t => t._id === "T").name, "secret tag");
  // A colour-only update never looks at names.
  await modules.tags.updateTagInternal._handler(ctx, { apiKey: "key-owner", tagId: ops, color: "#ffffff" });

  // The same name on another list is a different tag.
  ctx.rows.tags.push({ _id: "OTHER", listId: "L2", name: "Elsewhere", color: "#000000", createdByDid: "did:owner", createdAt: 1 });
  const again = await create("elsewhere");
  assert.equal(ctx.rows.tags.find(t => t._id === again).listId, "L");
});

test("findTagNamed matches ignoring case and surrounding spaces, and skips the tag being renamed", () => {
  const tags = [{ _id: "A", name: "Print" }, { _id: "B", name: "Ops" }];
  assert.equal(findTagNamed(tags, "print")?._id, "A");
  assert.equal(findTagNamed(tags, "  PRINT ")?._id, "A");
  assert.equal(findTagNamed(tags, "Print", "A"), undefined, "a tag doesn't clash with itself");
  assert.equal(findTagNamed(tags, "Prints"), undefined);
  assert.equal(findTagNamed(tags, "   "), undefined);
  // Names that look the same are one name: NFKC, and runs of (non-breaking) spaces.
  const look = [{ _id: "C", name: "Caf\u00e9" }, { _id: "J", name: "Print job" }, { _id: "S", name: "Stra\u00dfe" }];
  assert.equal(findTagNamed(look, "Cafe\u0301")?._id, "C", "an accent typed separately");
  assert.equal(findTagNamed(look, "\uff30\uff52\uff49\uff4e\uff54 JOB")?._id, "J", "full-width letters");
  assert.equal(findTagNamed(look, "print  job")?._id, "J", "two spaces");
  assert.equal(findTagNamed(look, "Print\u00a0job")?._id, "J", "a non-breaking space");
  assert.equal(findTagNamed(look, "STRASSE"), undefined, "no locale folding: \u00df stays apart from SS");
});

test("on an older list holding both \"Print\" and \"print\", either tag can still be saved as it is", async () => {
  const ctx = make();
  ctx.rows.tags.push(
    { _id: "P1", listId: "L", name: "Print", color: "#ef4444", createdByDid: "did:owner", createdAt: 1 },
    { _id: "P2", listId: "L", name: "print", color: "#3b82f6", createdByDid: "did:owner", createdAt: 2 },
  );
  const update = args => modules.tags.updateTagInternal._handler(ctx, { apiKey: "key-owner", ...args });
  await update({ tagId: "P2", name: "print", color: "#ffffff" });
  await update({ tagId: "P1", name: "Print" });
  const p2 = ctx.rows.tags.find(t => t._id === "P2");
  assert.equal(p2.color, "#ffffff", "the colour sent with the unchanged name is saved");
  await update({ tagId: "P2", name: "Print (old)" });
  assert.equal(p2.name, "Print (old)", "renaming one of the pair apart works");
  await assert.rejects(() => update({ tagId: "P2", name: "PRINT" }), /already has a tag with that name/, "and it can't be renamed back onto the other");
});

test("the app's tag editor refuses names that only look different, and the API files them under the existing tag", async () => {
  const ctx = make();
  const create = name => modules.tags.createTagInternal._handler(ctx, { apiKey: "key-owner", listId: "L", name, color: "#000000" });
  for (const name of ["Secret\u00a0tag", "Secret  tag", "\uff33\uff45\uff43\uff52\uff45\uff54 tag"]) {
    await assert.rejects(() => create(name), /already has a tag with that name/, JSON.stringify(name));
  }
  assert.equal(listTags(ctx).length, 1);
  const response = await add(ctx, { listId: "L", name: "Look-alike", tags: ["secret\u00a0TAG"] });
  assert.equal(response.status, 200);
  const { itemId } = await response.json();
  assert.deepEqual(tagNames(ctx, itemId), ["Secret tag"], "filed under the stored tag");
  assert.equal(listTags(ctx).length, 1);
});
