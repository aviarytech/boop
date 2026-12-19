import { test } from "node:test";
import assert from "node:assert/strict";
import { createHmac, randomBytes } from "node:crypto";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";
import { getFunctionName } from "convex/server";
import { fixture, credentials, PRIVATE_SHARING_JWT_SECRET } from "./helpers/private-sharing-fixture.mjs";

const names = ["assignees", "items", "didResources", "comments", "commentsHttp", "commentDelivery", "actorSession", "notifications", "lists"];
const outdir = "tmp/comment-api";
await build({
  entryPoints: names.map(n => "convex/" + n + ".ts"), outdir, bundle: true,
  platform: "node", format: "esm", outExtension: { ".js": ".mjs" },
  define: { "process.env.JWT_SECRET": JSON.stringify(PRIVATE_SHARING_JWT_SECRET) },
  external: ["convex/*", "@originals/*", "@turnkey/*", "web-push"],
  // Never send data outside the fixture. Capture the bytes after signing.
  plugins: [{ name: "mock-network", setup(b) {
    b.onResolve({ filter: /^node:(https|dns\/promises)$/ }, args => ({ path: args.path, namespace: "fake" }));
    b.onLoad({ filter: /.*/, namespace: "fake" }, ({ path }) => ({ contents: path === "node:https"
      ? 'export function request(...args){return globalThis.mockCommentRequest(...args)}'
      : 'export async function lookup(){return globalThis.mockCommentDNS ?? [{address:"1.1.1.1"}]}' }));
  } }],
});
const modules = Object.fromEntries(await Promise.all(names.map(async n => [n,
  await import(pathToFileURL(process.cwd() + "/" + outdir + "/" + n + ".mjs"))])));
function board() {
  const ctx = fixture(modules);
  ctx.action.runAction = (ref, args) => {
    assert.equal(getFunctionName(ref), "commentDelivery:isPublicHost");
    return modules.commentDelivery.isPublicHost._handler(ctx.action, args);
  };
  ctx.rows.lists[0].itemCategories = ["waiting-on-me", "planned", "other"].map((id, order) => ({ id, name: id, emoji: "", order }));
  ctx.rows.items[0].groceryAisle = "planned";
  return ctx;
}
const post = (ctx, path, body, key = "key-owner") =>
  modules.commentsHttp[({ add: "addCommentHttp", list: "listCommentsHttp", webhook: "setCommentWebhookHttp" })[path]]
    ._handler(ctx.action, new Request("https://fixture.invalid/api/comments/" + path, {
      method: "POST", headers: key.startsWith("key-") ? { "X-API-Key": key } : { Authorization: "Bearer " + credentials(key).authToken },
      body: JSON.stringify(body),
    }));
const bot = { itemId: "I", agentName: "Cadenas", text: "Pick a day.\nMonday or Thursday?" };
const hook = { listId: "L", url: "https://example.test/replies", secret: randomBytes(32).toString("hex") };
const reply = (ctx, role = "owner") => modules.comments.addComment._handler(ctx,
  { ...credentials(role), itemId: "I", text: "Thursday ✓" });
const configure = (ctx, role = "owner", settings = hook) =>
  modules.comments.setWebhookInternal._handler(ctx, { ...credentials(role), ...settings });

test("only the signed-in owner can set, rotate or disable a webhook, even with a legacy wildcard key", async () => {
  const ctx = board();
  assert.equal((await post(ctx, "webhook", hook)).status, 403);
  ctx.rows.agentApiKeys[0].scopes = ["*"];
  assert.equal((await post(ctx, "webhook", hook)).status, 403);
  assert.equal((await post(ctx, "webhook", hook, "editor")).status, 403);
  const mixed = await modules.commentsHttp.setCommentWebhookHttp._handler(ctx.action, new Request(
    "https://fixture.invalid/api/comments/webhook", {
      method: "POST", headers: { "X-API-Key": "key-owner", Authorization: "Bearer " + credentials("owner").authToken },
      body: JSON.stringify(hook),
    }));
  assert.equal(mixed.status, 403);
  assert.ok(!(await mixed.text()).includes(hook.secret));
  await assert.rejects(modules.comments.setWebhookInternal._handler(ctx, { ...hook, apiKey: "key-owner" }));
  await assert.rejects(configure(ctx, "editor"));
  assert.equal(ctx.rows.commentWebhooks, undefined);
  const response = await post(ctx, "webhook", hook, "owner");
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { enabled: true });
  assert.equal(ctx.rows.commentWebhooks.length, 1);
  assert.equal((await post(ctx, "webhook", { listId: "L", url: null })).status, 403);
  for (const url of ["http://example.test", "https://127.0.0.1", "https://user@example.test", "https://[::1]",
    "https://localhost", "https://a.localhost", "https://10.0.0.1", "https://169.254.169.254",
    "https://metadata.google.internal", "https://[::ffff:127.0.0.1]", "https://example.test:8080"]) {
    assert.equal((await post(ctx, "webhook", { ...hook, url }, "owner")).status, 400);
  }
  const originalId = ctx.rows.commentWebhooks[0]._id;
  try {
    globalThis.mockCommentDNS = [{ address: "1.1.1.1" }, { address: "169.254.169.254" }];
    const blocked = await post(ctx, "webhook", hook, "owner");
    assert.equal(blocked.status, 400);
    assert.ok(!(await blocked.text()).includes(hook.secret));
    assert.equal(ctx.rows.commentWebhooks[0]._id, originalId);
  } finally { delete globalThis.mockCommentDNS; }
  const result = await modules.lists.getListWithItemsForViewer._handler(ctx, { listId: "L", apiKey: "key-editor" });
  assert.ok(!JSON.stringify(result).includes(hook.secret));
  await configure(ctx, "owner", { listId: "L", url: null });
  assert.equal(ctx.rows.commentWebhooks.length, 0);
});

test("agent comments never fire webhooks. Requests move the card and push only to owner devices", async () => {
  const ctx = board();
  await configure(ctx);
  const response = await post(ctx, "add", bot);
  assert.equal(response.status, 200);
  assert.equal(ctx.scheduled.length, 0);
  const needed = await post(ctx, "add", { ...bot, needsBrian: true }, "key-editor");
  assert.equal(needed.status, 200);
  const item = ctx.rows.items[0];
  assert.equal(item.groceryAisle, "waiting-on-me");
  assert.equal(item.needsBrianTo, "Pick a day.");
  assert.ok(item.columnEnteredAt);
  assert.equal(ctx.scheduled.length, 1);
  const [{ ref, args }] = ctx.scheduled;
  assert.equal(getFunctionName(ref), "notificationActions:sendPushNotificationInternal");
  assert.deepEqual(args, { userDid: "did:owner", listId: "L", ownerCard: "I",
    title: "Cadenas · Secret item", body: "Pick a day.", data: { listId: "L", itemId: "I" } });
  ctx.rows.pushTokens = [{ userDid: "did:owner", platform: "ios", token: "phone" },
    { userDid: "did:editor", platform: "ios", token: "editor" }];
  ctx.rows.pushSubscriptions = [{ userDid: "did:owner", endpoint: "web", keys: {} }];
  const targets = await modules.notifications.getTokensForUser._handler(ctx, args);
  assert.deepEqual(targets.map(t => t.token), ["phone", "web"]);
  item.columnEnteredAt = 24;
  await post(ctx, "add", { ...bot, needsBrian: true, needsBrianTo: "Choose." });
  assert.equal(item.columnEnteredAt, 24);
  assert.equal(item.needsBrianTo, "Choose.");
  const thread = await (await post(ctx, "list", { itemId: "I" }, "key-viewer")).json();
  assert.equal(thread.comments.at(-1).agentName, "Cadenas");
  assert.ok(thread.comments.every(c => !("credential" in c)));
  assert.equal(ctx.scheduled.filter(s => getFunctionName(s.ref) === "commentDelivery:deliver").length, 0);
});

test("comment permissions, bad requests and missing waiting columns fail before writes", async () => {
  const ctx = board();
  assert.equal((await post(ctx, "add", bot, "key-viewer")).status, 403);
  assert.equal((await post(ctx, "add", bot, "owner")).status, 403);
  assert.equal((await post(ctx, "list", { itemId: "I" }, "key-outsider")).status, 403);
  for (const extra of [{ agentName: "" }, { needsBrian: "yes" }, { needsBrian: true, needsBrianTo: "a\nb" },
    { needsBrian: true, itemId: "CHILD" }, { needsBrianTo: "x" }]) {
    assert.equal((await post(ctx, "add", { ...bot, ...extra })).status, 400);
  }
  ctx.rows.lists[0].itemCategories = undefined;
  assert.equal((await post(ctx, "add", { ...bot, needsBrian: true })).status, 400);
  assert.equal(ctx.rows.comments.length, 1);
  assert.equal(ctx.scheduled.length, 0);
});

test("human reply snapshots the latest agent and signs exact bytes, retries and stops on rotation", async () => {
  const ctx = board();
  await reply(ctx);
  assert.equal(ctx.scheduled.length, 0);
  await configure(ctx);
  await post(ctx, "add", bot);
  await post(ctx, "add", { ...bot, agentName: "Loupe" });
  const id = await reply(ctx);
  const job = ctx.scheduled[0];
  assert.equal(getFunctionName(job.ref), "commentDelivery:deliver");
  assert.ok(!JSON.stringify(job.args).includes(hook.secret));
  const event = JSON.parse(job.args.body);
  assert.deepEqual(event, {
    event: "comment.created", list: { id: "L", name: "Private list" },
    item: { id: "I", name: "Secret item", column: "planned", tags: ["Secret tag"] },
    comment: { id, text: "Thursday ✓", createdAt: ctx.rows.comments.at(-1).createdAt },
    author: { did: "did:owner", isListOwner: true }, agentName: "Loupe",
  });
  await post(ctx, "add", bot);
  const originalNow = Date.now;
  let now = 1797228050123;
  let statusCode = 503;
  const sends = [], retries = [];
  globalThis.mockCommentRequest = (url, options, respond) => ({
    on() {}, end(body) {
      sends.push({ url: url.href, headers: options.headers, body });
      respond({ statusCode, destroy() {} });
    },
  });
  const deliver = args => modules.commentDelivery.deliver._handler({
    ...ctx.action, scheduler: { runAfter: (delay, _ref, args) => retries.push({ delay, args }) },
  }, args);
  try {
    Date.now = () => now;
    await deliver(job.args);
    assert.equal(sends.length, 1);
    assert.equal(sends[0].url, hook.url);
    const checkAttempt = ({ headers, body }, timestamp) => {
      assert.equal(headers["X-Boop-Timestamp"], timestamp);
      assert.equal(headers["X-Boop-Delivery"], id);
      assert.ok(Buffer.isBuffer(body) && body.equals(Buffer.from(job.args.body, "utf8")));
      const expected = createHmac("sha256", hook.secret).update(timestamp + "." + job.args.body, "utf8").digest("hex");
      assert.equal(headers["X-Boop-Signature"], "sha256=" + expected);
    };
    checkAttempt(sends[0], "1797228050");
    assert.equal(retries[0].delay, 10000);
    now += 10_000;
    await deliver(retries[0].args);
    checkAttempt(sends[1], "1797228060");
    assert.equal(retries[1].delay, 60000);
    now += 600_000;
    statusCode = 204;
    await deliver(retries[1].args);
    assert.equal(retries.length, 2);
    checkAttempt(sends[2], "1797228660");
    await configure(ctx);
    await deliver(job.args);
    assert.equal(sends.length, 3);
  } finally {
    Date.now = originalNow;
    delete globalThis.mockCommentRequest;
  }
  const editor = await post(ctx, "add", { itemId: "I", text: "Another reply",
    author: { did: "did:owner", isListOwner: true }, userDid: "did:owner", isListOwner: true }, "editor");
  assert.equal(editor.status, 200);
  const second = ctx.scheduled.at(-1).args;
  assert.notEqual(second.commentId, job.args.commentId);
  assert.deepEqual(JSON.parse(second.body).author, { did: "did:editor", isListOwner: false });
});

test("delivery rejects nonpublic addresses", () => {
  for (const address of ["127.0.0.1", "10.1.2.3", "100.64.0.1", "169.254.169.254", "172.17.1.1", "192.168.1.1", "::1"]) {
    assert.equal(modules.commentDelivery.publicAddress(address), false);
  }
});


test("delivery pins the checked address, ignores redirects and rechecks DNS on retries", async () => {
  const ctx = board();
  await configure(ctx);
  await reply(ctx);
  const requests = [], retries = [];
  const deliver = args => modules.commentDelivery.deliver._handler({
    ...ctx.action, scheduler: { runAfter: (_delay, _ref, next) => retries.push(next) },
  }, args);
  globalThis.mockCommentRequest = (url, options, respond) => ({
    on() {}, end() {
      options.lookup(url.hostname, {}, (_error, address) => requests.push([url.href, address]));
      respond({ statusCode: 307, headers: { location: "https://different.test/" }, destroy() {} });
    },
  });
  try {
    await deliver(ctx.scheduled[0].args);
    assert.deepEqual(requests, [[hook.url, "1.1.1.1"]]);
    assert.equal(retries.length, 1);
    for (const address of ["127.0.0.1", "10.0.0.1", "169.254.169.254", "168.63.129.16"]) {
      globalThis.mockCommentDNS = [{ address }];
      await deliver(retries.at(-1));
      assert.equal(requests.length, 1);
    }
  } finally {
    delete globalThis.mockCommentDNS;
    delete globalThis.mockCommentRequest;
  }
});

const loupe = { name: "Loupe", assigneeDid: "boop:bot:L:Loupe" };
const dev = { name: "Développeur", assigneeDid: "boop:bot:L:Développeur" };
const assign = (ctx, bot, auth = credentials("editor")) =>
  modules.assignees.assignItem._handler(ctx, { itemId: "I", assigneeDid: bot.assigneeDid, ...auth });
const unassign = (ctx, bot) => modules.assignees.unassignItem._handler(ctx,
  { ...credentials("editor"), itemId: "I", assigneeDid: bot.assigneeDid });

test("only explicit new board bot assignments queue events, one per bot through picker and API", async () => {
  const ctx = board();
  ctx.rows.lists[0].boardBots = [loupe, dev];
  await assign(ctx, loupe);
  assert.equal(ctx.scheduled.length, 0);
  await configure(ctx);
  await assign(ctx, loupe); // No backfill on hook setup.
  await unassign(ctx, loupe);
  await assign(ctx, { assigneeDid: "did:editor" });
  await assert.rejects(assign(ctx, { assigneeDid: "boop:bot:X:Loupe" }));
  await assert.rejects(assign(ctx, dev, credentials("viewer")));
  assert.equal(ctx.scheduled.length, 0);

  const edit = () => modules.items.updateItem._handler(ctx, {
    ...credentials("editor"), itemId: "I", assigneeDids: ["did:owner", loupe.assigneeDid, dev.assigneeDid],
  });
  await edit();
  await edit();
  await assign(ctx, loupe);
  const deliveries = () => ctx.scheduled.filter(job => getFunctionName(job.ref) === "commentDelivery:deliver");
  assert.equal(deliveries().length, 2);
  for (const [index, { args }] of deliveries().entries()) {
    const member = [loupe, dev][index];
    const row = ctx.rows.itemAssignees.find(a => a.assigneeDid === member.assigneeDid);
    assert.ok(!JSON.stringify(args).includes(hook.secret));
    assert.equal(args.assignmentId, row._id);
    assert.deepEqual(JSON.parse(args.body), {
      event: "item.assigned", list: { id: "L" }, item: { id: "I" }, agentName: member.name,
      assignment: { id: row._id, createdAt: row.assignedAt },
      author: { did: "did:editor", kind: "session" },
    });
  }
  await unassign(ctx, loupe);
  await assign(ctx, loupe, { apiKey: "key-owner" });
  assert.equal(deliveries().length, 3);
  assert.deepEqual(JSON.parse(deliveries()[2].args.body).author, { did: "did:owner", kind: "apiKey" });
  assert.notEqual(deliveries()[2].args.assignmentId, deliveries()[0].args.assignmentId);
});

test("assignment deliveries sign the row ID and stop on unassignment, rotation or deletion", async () => {
  const ctx = board();
  ctx.rows.lists[0].boardBots = [dev];
  await configure(ctx);
  await assign(ctx, dev);
  const job = ctx.scheduled[0].args;
  const sends = [], retries = [];
  globalThis.mockCommentRequest = (url, options, respond) => ({
    on() {}, end(body) {
      sends.push({ url: url.href, headers: options.headers, body });
      respond({ statusCode: 503, destroy() {} });
    },
  });
  const deliver = args => modules.commentDelivery.deliver._handler({
    ...ctx.action, scheduler: { runAfter: (delay, _ref, next) => retries.push({ delay, next }) },
  }, args);
  try {
    await deliver(job);
    assert.equal(sends.length, 1);
    const { headers, body, url } = sends[0];
    assert.equal(url, hook.url);
    assert.equal(headers["X-Boop-Delivery"], JSON.parse(body).assignment.id);
    const mac = createHmac("sha256", hook.secret).update(headers["X-Boop-Timestamp"] + ".").update(body).digest("hex");
    assert.equal(headers["X-Boop-Signature"], "sha256=" + mac);
    assert.equal(retries[0].delay, 10_000);
    await unassign(ctx, dev);
    await assign(ctx, dev);
    await deliver(retries[0].next);
    await configure(ctx);
    await deliver(ctx.scheduled.at(-1).args);
    await unassign(ctx, dev);
    await assign(ctx, dev);
    await ctx.db.delete("I");
    await deliver(ctx.scheduled.at(-1).args);
    assert.equal(sends.length, 1);
    assert.equal(retries.length, 1);
  } finally { delete globalThis.mockCommentRequest; }
});

const report = (ctx, update, key = "key-editor") =>
  modules.commentsHttp.progressHttp._handler(ctx.action, new Request("https://fixture.invalid/api/items/progress", {
    method: "POST", headers: key.startsWith("key-") ? { "X-API-Key": key } : { Authorization: "Bearer " + credentials(key).authToken },
    body: JSON.stringify({ itemId: "I", ...update }),
  }));
const progress = { step: 2, totalSteps: 4, minutesLeft: 20, note: "Tests passed" };
const cleared = card => {
  for (const key of ["workStartedAt", "step", "totalSteps", "etaAt", "note", "progressUpdatedAt"]) {
    assert.equal(card[key], undefined, key);
  }
};

test("agent progress is a single attributed update, preserves column time, and records each call without webhooks", async () => {
  const ctx = board();
  await configure(ctx);
  const card = ctx.rows.items[0];
  card.updatedAt = 42;
  const response = await report(ctx, { agentName: "Loupe", ...progress });
  assert.equal(response.status, 200);
  const { commentId } = await response.json();
  const comment = ctx.rows.comments.at(-1);
  assert.equal(comment._id, commentId);
  assert.equal(comment.text, "Step 2/4 done · ~20 min left · Tests passed");
  assert.equal(comment.agentName, "Loupe");
  assert.equal(comment.credential.id, "KEY-editor");
  assert.equal(card.workStartedAt, comment.createdAt);
  assert.equal(card.progressUpdatedAt, comment.createdAt);
  assert.equal(card.etaAt, comment.createdAt + 20 * 60000);
  assert.equal(card.columnEnteredAt, 42);
  const event = ctx.rows.activities.at(-1);
  assert.equal(event.itemId, "I");
  assert.equal(JSON.parse(event.metadata.note).commentId, commentId);
  assert.ok(!event.metadata.note.includes(progress.note));
  const read = await modules.lists.getItemForViewer._handler(ctx, { itemId: "I", apiKey: "key-owner" });
  assert.equal(read.note, progress.note);
  assert.equal(read.step, 2);
  assert.equal(read.totalSteps, 4);
  card.workStartedAt = 100;
  assert.equal((await report(ctx, { step: 3 })).status, 200);
  assert.equal(card.workStartedAt, 100);
  assert.equal(card.etaAt, comment.createdAt + 20 * 60000);
  assert.equal(card.note, progress.note);
  assert.equal(ctx.rows.comments.at(-1).text, "Step 3/4 done");
  assert.equal((await report(ctx, { start: true, minutesLeft: 0 })).status, 200);
  assert.ok(card.workStartedAt > 100);
  assert.equal(card.etaAt, card.progressUpdatedAt);
  assert.equal((await report(ctx, { clear: true })).status, 200);
  cleared(card);
  assert.equal(ctx.rows.comments.at(-1).text, "Progress cleared");
  assert.equal(ctx.rows.comments.length, 5);
  assert.equal(ctx.rows.activities.length, 5);
  assert.equal(ctx.scheduled.length, 0);
});

test("progress rejects sessions, missing scope, non-editors, invalid steps and contradictory reports before writes", async () => {
  const ctx = board();
  for (const key of ["owner", "key-viewer", "key-outsider"]) assert.equal((await report(ctx, progress, key)).status, 403);
  ctx.rows.agentApiKeys[0].scopes = ["items:read"];
  assert.equal((await report(ctx, progress, "key-owner")).status, 403);
  for (const update of [{}, { itemId: "CHILD", ...progress }, { start: 1 }, { clear: true, step: 1 },
    { step: -1 }, { step: 2.5 }, { totalSteps: 0 }, { step: 5, totalSteps: 4 }, { note: "a\nb" },
    { note: " " }, { note: "x".repeat(241) }, { minutesLeft: -1 }, { minutesLeft: "2" }, { agentName: "", step: 0 }]) {
    assert.equal((await report(ctx, update)).status, 400, JSON.stringify(update));
  }
  const card = ctx.rows.items[0];
  cleared(card);
  card.checked = true;
  assert.equal((await report(ctx, progress)).status, 400);
  assert.equal(ctx.rows.comments.length, 1);
  assert.equal(ctx.rows.activities.length, 1);
  card.checked = false;
  ctx.rows.agentApiKeys[1].scopes = ["items:write"];
  assert.equal((await report(ctx, progress)).status, 200);
  for (const update of [{ step: 5 }, { totalSteps: 1 }]) assert.equal((await report(ctx, update)).status, 400);
  assert.equal(card.step, 2);
  assert.equal(ctx.rows.comments.length, 2);
});

test("only real column changes and completion clear work, leaving comments and activity intact", async () => {
  const auth = { apiKey: "key-editor", itemId: "I" };
  for (const finish of [
    ctx => modules.items.editItemInternal._handler(ctx, { ...auth, column: "other" }),
    ctx => modules.items.updateItemInternal._handler(ctx, { ...auth, groceryAisle: "other" }),
    ctx => post(ctx, "add", { ...bot, needsBrian: true }),
    ctx => modules.items.checkItemInternal._handler(ctx, { ...auth, checkedAt: Date.now() }),
    ctx => modules.items.batchCheckItemsInternal._handler(ctx, { apiKey: auth.apiKey, itemIds: ["I"] }),
    ctx => modules.didResources.checkSharedItemInternal._handler(ctx, { ...auth, listId: "L" }),
  ]) {
    const ctx = board();
    assert.equal((await report(ctx, progress)).status, 200);
    const card = ctx.rows.items[0];
    await modules.items.updateItemInternal._handler(ctx, { ...auth, groceryAisle: "planned", order: 9 });
    assert.equal(card.step, 2);
    await finish(ctx);
    cleared(card);
    assert.ok(ctx.rows.comments[1].text.includes("Tests passed"));
    assert.equal(JSON.parse(ctx.rows.activities[1].metadata.note).step, 2);
  }
});
