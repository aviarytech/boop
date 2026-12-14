import { test } from "node:test";
import assert from "node:assert/strict";
import { createHmac, randomBytes } from "node:crypto";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";
import { getFunctionName } from "convex/server";
import { fixture, credentials, PRIVATE_SHARING_JWT_SECRET } from "./helpers/private-sharing-fixture.mjs";

const names = ["comments", "commentsHttp", "commentDelivery", "actorSession", "notifications", "lists"];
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
      : 'export async function lookup(){return [{address:"1.1.1.1"}]}' }));
  } }],
});
const modules = Object.fromEntries(await Promise.all(names.map(async n => [n,
  await import(pathToFileURL(process.cwd() + "/" + outdir + "/" + n + ".mjs"))])));
function board() {
  const ctx = fixture(modules);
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
  await assert.rejects(modules.comments.setWebhookInternal._handler(ctx, { ...hook, apiKey: "key-owner" }));
  await assert.rejects(configure(ctx, "editor"));
  assert.equal(ctx.rows.commentWebhooks, undefined);
  const response = await post(ctx, "webhook", hook, "owner");
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { enabled: true });
  assert.equal(ctx.rows.commentWebhooks.length, 1);
  for (const url of ["http://example.test", "https://127.0.0.1", "https://user@example.test", "https://[::1]"]) {
    assert.equal((await post(ctx, "webhook", { ...hook, url }, "owner")).status, 400);
  }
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
  let statusCode = 503;
  const sends = [], retries = [];
  globalThis.mockCommentRequest = (url, options, respond) => ({
    on() {}, end(body) {
      sends.push({ url: url.href, signature: options.headers["X-Boop-Signature"], body });
      respond({ statusCode, destroy() {} });
    },
  });
  const deliver = args => modules.commentDelivery.deliver._handler({
    ...ctx.action, scheduler: { runAfter: (delay, _ref, args) => retries.push({ delay, args }) },
  }, args);
  try {
    await deliver(job.args);
    assert.equal(sends.length, 1);
    assert.equal(sends[0].url, hook.url);
    assert.equal(sends[0].signature, "sha256=" + createHmac("sha256", hook.secret).update(sends[0].body).digest("hex"));
    assert.equal(retries[0].delay, 10000);
    await deliver(retries[0].args);
    assert.equal(retries[1].delay, 60000);
    statusCode = 204;
    await deliver(retries[1].args);
    assert.equal(retries.length, 2);
    assert.equal(sends[2].body, job.args.body);
    await configure(ctx);
    await deliver(job.args);
    assert.equal(sends.length, 3);
  } finally { delete globalThis.mockCommentRequest; }
  await reply(ctx, "editor");
  assert.equal(JSON.parse(ctx.scheduled.at(-1).args.body).author.isListOwner, false);
});

test("delivery rejects nonpublic addresses", () => {
  for (const address of ["127.0.0.1", "10.1.2.3", "100.64.0.1", "169.254.169.254", "172.17.1.1", "192.168.1.1", "::1"]) {
    assert.equal(modules.commentDelivery.publicAddress(address), false);
  }
});
