import { test } from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { pathToFileURL } from "node:url";
import { fixture, sessions, digest, PRIVATE_SHARING_JWT_SECRET } from "./helpers/private-sharing-fixture.mjs";
import { parseActionRecordPayload } from "../shared/actionRecord.ts";

// The agent write path the Boop MCP server (mcp/) uses: add with details,
// edit through POST /api/items/update, and 401/403/scope errors an agent can act on.
const names = ["items", "itemsHttp", "agentReadHttp", "actionRecords", "actorSession", "lists", "notificationActions", "lib/httpResponses"];
await build({
  entryPoints: names.map(name => `convex/${name}.ts`), outdir: "tmp/agent-item-edit-test",
  bundle: true, platform: "node", format: "esm", outExtension: { ".js": ".mjs" },
  define: { "process.env.JWT_SECRET": JSON.stringify(PRIVATE_SHARING_JWT_SECRET) },
  external: ["convex/*", "@originals/*", "@turnkey/*", "web-push"],
});
const modules = Object.fromEntries(await Promise.all(names.map(async name => [name, await import(pathToFileURL(`${process.cwd()}/tmp/agent-item-edit-test/${name}.mjs`))])));
const make = () => fixture(modules);
const http = (ctx, handler, path, { key, token, body, method = "POST" } = {}) => modules[handler.split(".")[0]][handler.split(".")[1]]._handler(ctx.action, new Request(`https://fixture.invalid${path}`, {
  method,
  headers: { "Content-Type": "application/json", ...(key ? { "X-API-Key": key } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) },
  ...(body === undefined ? {} : { body: typeof body === "string" ? body : JSON.stringify(body) }),
}));
const update = (ctx, body, auth = { key: "key-owner" }) => http(ctx, "itemsHttp.updateItem", "/api/items/update", { ...auth, body });
const records = (ctx, action) => (ctx.rows.actionRecords ?? []).filter(r => JSON.parse(r.payload).action === action);
const item = (ctx, id = "I") => ctx.rows.items.find(row => row._id === id);
const setScopes = (ctx, name, scopes) => { ctx.rows.agentApiKeys.find(k => k.keyHash === digest(`key-${name}`)).scopes = scopes; };

test("add through an API key stores description, priority, url and due date", async () => {
  const ctx = make();
  const response = await http(ctx, "itemsHttp.addItem", "/api/items/add", { key: "key-owner", body: {
    listId: "L", name: "Review #330", description: "Loupe first", priority: "high", url: "https://github.com/aviarytech/boop/pull/330", dueDate: 1765500000000,
  } });
  assert.equal(response.status, 200);
  const { itemId } = await response.json();
  assert.deepEqual(
    (({ name, description, priority, url, dueDate, createdByDid }) => ({ name, description, priority, url, dueDate, createdByDid }))(item(ctx, itemId)),
    { name: "Review #330", description: "Loupe first", priority: "high", url: "https://github.com/aviarytech/boop/pull/330", dueDate: 1765500000000, createdByDid: "did:owner" },
  );
  assert.equal(records(ctx, "item.created").length, 1);
});

test("add rejects malformed details with 400 before touching storage", async () => {
  for (const body of [
    { listId: "L", name: "x", priority: "urgent" },
    { listId: "L", name: "x", dueDate: "tomorrow" },
    { listId: "L", name: "x", url: 7 },
    { listId: "L", name: "x", description: "d".repeat(2001) },
    { listId: "L", name: "   " },
    { listId: "L", name: "x", priority: null },
    "not json",
    [],
  ]) {
    const ctx = make();
    const before = ctx.rows.items.length;
    const response = await http(ctx, "itemsHttp.addItem", "/api/items/add", { key: "key-owner", body });
    assert.equal(response.status, 400, JSON.stringify(body));
    assert.match((await response.json()).error, /must|required|cannot|JSON/);
    assert.equal(ctx.rows.items.length, before);
  }
});

test("update edits only the given fields and records exactly what changed", async () => {
  const ctx = make();
  const response = await update(ctx, { itemId: "I", name: "Renamed", priority: "low", description: null, url: "https://example.test/pr" });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { success: true, changed: ["name", "description", "url", "priority"] });
  const row = item(ctx);
  assert.equal(row.name, "Renamed");
  assert.equal(row.priority, "low");
  assert.equal(row.description, undefined);
  assert.equal(row.url, "https://example.test/pr");
  assert.equal(row.dueDate, 100, "untouched fields stay");

  const [record] = records(ctx, "item.updated");
  assert.ok(record, "an item.updated record is written");
  assert.equal(record.status, "unsigned");
  assert.equal(record.itemId, "I");
  const payload = parseActionRecordPayload(record.payload);
  assert.ok(payload, "the payload parses as a version-2 action record");
  assert.deepEqual(payload.subject, { itemId: "I" });
  assert.deepEqual(payload.after, { name: "Renamed", description: null, url: "https://example.test/pr", priority: "low" });
  assert.equal(payload.author.did, "did:owner");
  const attested = JSON.parse(record.attested);
  assert.deepEqual(attested.before, { name: "Secret item", description: "Secret description", url: null, priority: "high" });
  assert.deepEqual(attested.credential, { kind: "apiKey", id: "KEY-owner" });
  assert.ok(!record.payload.includes("key-owner") && !record.attested.includes(digest("key-owner")), "no key material in the record");
});

test("an update that changes nothing writes nothing", async () => {
  const ctx = make();
  const response = await update(ctx, { itemId: "I", name: "Secret item", priority: "high", dueDate: 100, url: "" });
  assert.deepEqual(await response.json(), { success: true, changed: [] });
  assert.equal(records(ctx, "item.updated").length, 0);
});

test("update validates its body with 400s", async () => {
  for (const body of [{}, { itemId: "I" }, { itemId: "I", name: "" }, { itemId: "I", priority: "urgent" }, { itemId: "I", dueDate: "soon" }, { itemId: "I", url: "u".repeat(2001) }, "nope"]) {
    const response = await update(make(), body);
    assert.equal(response.status, 400, JSON.stringify(body));
  }
});

test("401 for missing or bad credentials, 403 for no access, and missing and private items look the same", async () => {
  const ctx = make();
  assert.equal((await update(ctx, { itemId: "I", name: "x" }, {})).status, 401);
  assert.equal((await update(ctx, { itemId: "I", name: "x" }, { key: "pa_live_not_a_real_key" })).status, 401);
  ctx.rows.agentApiKeys.find(k => k.keyHash === digest("key-owner")).revokedAt = 1;
  assert.equal((await update(ctx, { itemId: "I", name: "x" })).status, 401, "a revoked key is 401");

  const viewer = await update(make(), { itemId: "I", name: "x" }, { key: "key-viewer" });
  const outsider = await update(make(), { itemId: "I", name: "x" }, { key: "key-outsider" });
  const missing = await update(make(), { itemId: "NOPE", name: "x" }, { key: "key-outsider" });
  for (const response of [viewer, outsider, missing]) {
    assert.equal(response.status, 403);
    assert.deepEqual(await response.json(), { error: "Not authorized" });
  }
  const editor = await update(make(), { itemId: "I", name: "Editor edit" }, { token: sessions.editor.authToken });
  assert.equal(editor.status, 200, "a session editor may edit");
});

test("a key missing a scope gets 403 naming the scope it needs", async () => {
  const ctx = make();
  setScopes(ctx, "owner", ["lists:read", "items:read"]);
  const write = await update(ctx, { itemId: "I", name: "x" });
  assert.equal(write.status, 403);
  assert.deepEqual(await write.json(), { error: "Not authorized", code: "missing_scope", requiredScope: "items:write" });
  assert.equal(item(ctx).name, "Secret item");

  setScopes(ctx, "owner", ["items:write"]);
  const read = await http(ctx, "agentReadHttp.getActionRecords", "/api/v1/action-records?itemId=I", { key: "key-owner", method: "GET" });
  assert.equal(read.status, 403);
  assert.equal((await read.json()).requiredScope, "items:read");
});

test("the edit record is readable through the agent action-records endpoint", async () => {
  const ctx = make();
  await update(ctx, { itemId: "I", priority: null });
  const response = await http(ctx, "agentReadHttp.getActionRecords", "/api/v1/action-records?itemId=I", { key: "key-owner", method: "GET" });
  assert.equal(response.status, 200);
  const { records: read } = await response.json();
  const edit = read.find(r => JSON.parse(r.payload).action === "item.updated");
  assert.ok(edit);
  assert.deepEqual(JSON.parse(edit.payload).after, { priority: null });
});
