import { test } from "node:test";
import assert from "node:assert/strict";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";
import { fixture, credentials, PRIVATE_SHARING_JWT_SECRET } from "./helpers/private-sharing-fixture.mjs";

const secret = randomBytes(32).toString("hex");
const names = ["http", "githubWebhook", "comments"];
const outdir = "tmp/github-webhook";
await build({
  entryPoints: names.map(n => "convex/" + n + ".ts"), outdir, bundle: true,
  platform: "node", format: "esm", outExtension: { ".js": ".mjs" }, packages: "external",
  define: {
    "process.env.GITHUB_WEBHOOK_SECRET": JSON.stringify(secret),
    "process.env.GITHUB_WEBHOOK_LIST_ID": '"L"',
    "process.env.JWT_SECRET": JSON.stringify(PRIVATE_SHARING_JWT_SECRET),
  },
});
const modules = Object.fromEntries(await Promise.all(names.map(async n => [n,
  await import(pathToFileURL(process.cwd() + "/" + outdir + "/" + n + ".mjs"))])));
const path = "/api/github/webhook";
const [handler] = modules.http.default.lookup(path, "POST");
const repo = "https://github.com/aviarytech/boop";
const pr = { number: 92, title: "Fix search", html_url: repo + "/pull/92" };
const issue = { ...pr, html_url: repo + "/issues/92" };
const base = { repository: { full_name: "aviarytech/Boop" }, sender: { login: "octo" } };
const merge = { action: "closed", pull_request: { ...pr, merged: true } };
function board(url = pr.html_url) {
  const ctx = fixture(modules);
  Object.assign(ctx.rows.lists[0], {
    boardSetUpAt: 1, itemCategories: ["in-progress", "in-review", "planning", "held", "other"]
      .map((id, order) => ({ id, name: id, emoji: "", order })),
  });
  ctx.rows.tags[0].name = "Boop";
  ctx.card = ctx.rows.items[0];
  Object.assign(ctx.card, { url, groceryAisle: "in-review", columnEnteredAt: 1 });
  ctx.rows.comments = [];
  return ctx;
}
const sign = raw => "sha256=" + createHmac("sha256", secret).update(raw).digest("hex");
function send(ctx, event, data, headers = {}) {
  const body = typeof data === "string" ? data : JSON.stringify({ ...base, ...data });
  return handler._handler(ctx.action, new Request("https://fixture.invalid" + path, {
    method: "POST", body, headers: {
      "Content-Type": "application/json", "X-GitHub-Event": event, "X-GitHub-Delivery": randomUUID(),
      "X-Hub-Signature-256": sign(body), ...headers,
    },
  }));
}
async function deliver(...args) {
  assert.equal((await send(...args)).status, 204);
}

test("verify the exact UTF-8 bytes before parsing or touching storage", async () => {
  const ctx = board();
  const raw = JSON.stringify({ ...base, ...merge, title: "🥝" }, null, 2);
  const mac = sign(raw);
  for (const signature of ["", "sha1=" + mac.slice(7), mac.slice(0, -1), mac + "0",
    "sha256=" + "zz".repeat(32), sign(raw.trim() + " "), sign(JSON.stringify(JSON.parse(raw)))]) {
    assert.equal((await send(ctx, "pull_request", raw, { "X-Hub-Signature-256": signature })).status, 401);
  }
  assert.equal((await send(ctx, "pull_request", "{", { "X-Hub-Signature-256": "bad" })).status, 401);
  assert.equal((await send(ctx, "pull_request", "{")).status, 400);
  assert.equal((await send(ctx, "pull_request", raw, { "X-GitHub-Delivery": "" })).status, 400);
  assert.equal((await send(ctx, "", raw)).status, 400);
  assert.deepEqual(ctx.reads, []);
  assert.equal(ctx.card.checked, false);
  await deliver(ctx, "pull_request", raw);
  assert.equal(ctx.card.checked, true);
});

test("ping, synchronize, edited comments, unrelated repos and inconsistent URLs are inert", async () => {
  const ctx = board();
  await deliver(ctx, "ping", { zen: "hello" });
  await deliver(ctx, "pull_request", { ...merge, action: "synchronize" });
  await deliver(ctx, "issue_comment", { action: "edited", issue, comment: { body: "edit", html_url: issue.html_url + "#edit" } });
  for (const full_name of ["somebody/boop", "aviarytech/other", "aviarytech/boop/other"]) {
    await deliver(ctx, "pull_request", { ...merge, repository: { full_name },
      pull_request: { ...merge.pull_request, html_url: "https://github.com/" + full_name + "/pull/92" } });
  }
  await deliver(ctx, "pull_request", { ...merge, pull_request: { ...merge.pull_request, number: 9 } });
  assert.deepEqual(ctx.reads, []);
  assert.equal(ctx.card.checked, false);
});

test("merge checks off and attributes once, even with a reused ID or a replay under another ID", async () => {
  const ctx = board();
  const headers = { "X-GitHub-Delivery": "delivery-1" };
  await deliver(ctx, "pull_request", merge, headers);
  await deliver(ctx, "pull_request", { ...merge, action: "reopened" }, headers);
  await deliver(ctx, "pull_request", merge);
  assert.equal(ctx.rows.githubDeliveries.length, 1);
  assert.equal(ctx.rows.comments.length, 1);
  assert.equal(ctx.card.checked, true);
  assert.ok(ctx.card.checkedAt);
  const [comment] = ctx.rows.comments;
  assert.equal(comment.agentName, "GitHub");
  assert.equal(comment.text, "octo merged #92 on GitHub");
  assert.equal(comment.userDid, ctx.card.checkedByDid);
  assert.notEqual(comment.userDid, ctx.rows.lists[0].ownerDid);
  assert.equal(comment.credential, undefined);
});

test("close without merge goes to held, reopen restores review and clears completion fields", async () => {
  const ctx = board();
  ctx.card.needsBrianTo = "Choose";
  await deliver(ctx, "pull_request", { action: "closed", pull_request: { ...pr, merged: false } });
  assert.equal(ctx.card.checked, false);
  assert.equal(ctx.card.groceryAisle, "held");
  assert.equal(ctx.card.needsBrianTo, undefined);
  assert.ok(ctx.card.columnEnteredAt > 1);
  assert.match(ctx.rows.comments[0].text, /octo closed without merging #92/);
  Object.assign(ctx.card, { checked: true, checkedByDid: "did:owner", checkedAt: 1 });
  await deliver(ctx, "pull_request", { action: "reopened", pull_request: pr });
  assert.equal(ctx.card.checked, false);
  assert.equal(ctx.card.checkedAt, undefined);
  assert.equal(ctx.card.checkedByDid, undefined);
  assert.equal(ctx.card.groceryAisle, "in-review");
});

test("only an in-review approval moves to other, changes requested move to in-progress", async () => {
  const ctx = board();
  const review = (state, body) => deliver(ctx, "pull_request_review", {
    action: "submitted", pull_request: pr, review: { state, body },
  });
  await review("approved");
  assert.match(ctx.rows.comments[0].text, /octo approved #92/);
  assert.equal(ctx.card.groceryAisle, "other");
  const excerpt = "🦜".repeat(600);
  await review("changes_requested", excerpt + "overflow");
  assert.equal(ctx.card.groceryAisle, "in-progress");
  assert.equal(ctx.rows.comments[1].text, "octo requested changes on #92 on GitHub\n" + excerpt);
  await review("APPROVED");
  assert.equal(ctx.rows.comments.length, 3);
  assert.equal(ctx.card.groceryAisle, "in-progress");
});

for (const [label, event, data, url, anchor] of [
  ["issue", "issue_comment", { issue }, issue.html_url, "#issuecomment-1"],
  ["PR conversation", "issue_comment", { issue: { ...pr, pull_request: { html_url: pr.html_url } } }, pr.html_url, "#issuecomment-2"],
  ["inline review", "pull_request_review_comment", { pull_request: pr }, pr.html_url, "#discussion_r3"],
  ["review summary", "pull_request_review", { pull_request: pr }, pr.html_url, "#pullrequestreview-4"],
]) {
  test(label + " comments keep 600 characters, sender and permalink", async () => {
    const ctx = board(url);
    const comment = { body: "x".repeat(601), html_url: url + anchor };
    await deliver(ctx, event, { ...data, sender: { login: "someone-else[bot]" },
      ...(event === "pull_request_review" ? { action: "submitted", review: { ...comment, state: "commented" } }
        : { action: "created", comment }) });
    assert.equal(ctx.rows.comments[0].text, "someone-else[bot] commented on #92 on GitHub\n" + "x".repeat(600) + "\n" + url + anchor);
    assert.equal(ctx.card.columnEnteredAt, 1);
    assert.equal(ctx.card.checked, false);
  });
}

test("GitHub never triggers or hijacks the list owner's reply automation", async () => {
  const ctx = board();
  ctx.rows.commentWebhooks = [{ _id: "hook", listId: "L" }];
  ctx.rows.comments.push({ itemId: "I", agentName: "Agent A", credential: { kind: "apiKey", id: "K" } });
  await deliver(ctx, "pull_request", merge);
  assert.deepEqual(ctx.scheduled, []);
  await modules.comments.addComment._handler(ctx, { ...credentials("owner"), itemId: "I", text: "Thanks!" });
  assert.equal(ctx.scheduled.length, 1);
  assert.equal(JSON.parse(ctx.scheduled[0].args.body).agentName, "Agent A");
});

test("new issues get a repo tag in planning, close and reopen preserve that column", async () => {
  const ctx = board(null);
  ctx.rows.tags = [];
  for (const action of ["opened", "opened", "closed", "reopened"]) {
    await deliver(ctx, "issues", { action, issue, nonce: randomUUID() });
    assert.equal(ctx.rows.items.length, 4);
    const card = ctx.rows.items.at(-1);
    assert.equal(card.checked, action === "closed");
    assert.equal(card.url, issue.html_url);
    assert.equal(card.groceryAisle, "planning");
    assert.equal(card.listId, "L");
    assert.deepEqual(card.tags, [ctx.rows.tags[0]._id]);
    assert.equal(ctx.rows.tags[0].name, "boop");
  }
});

test("PR opens once in review, skipping both Claude markers and existing cards", async () => {
  const ctx = board(null);
  const open = body => deliver(ctx, "pull_request", { action: "opened", pull_request: { ...pr, body } });
  await open("Generated with [Claude Code](https://example.test)");
  await open("Footer\nCo-Authored-By: Claude");
  assert.equal(ctx.rows.items.length, 3);
  await open(null);
  await open("different body");
  assert.equal(ctx.rows.items.length, 4);
  const card = ctx.rows.items.at(-1);
  assert.equal(card.name, "#92 Fix search");
  assert.equal(card.url, pr.html_url);
  assert.equal(card.groceryAisle, "in-review");
  assert.deepEqual(card.tags, ["T"]);
});

test("matching stays on top-level cards on the configured board and respects link boundaries", async () => {
  const ctx = board(pr.html_url + "0");
  ctx.rows.items[1].url = ctx.rows.items[2].url = pr.html_url;
  ctx.card.description = "See " + pr.html_url + "0";
  await deliver(ctx, "pull_request", merge);
  assert.ok(ctx.rows.items.every(c => !c.checked));
  ctx.card.description = "Review [here](" + pr.html_url + "#discussion_r4)";
  await deliver(ctx, "pull_request", { ...merge, nonce: 1 });
  assert.deepEqual(ctx.rows.items.map(c => c.checked), [true, false, false]);
});

test("a number needs an unambiguous repo tag, and a direct link wins", async () => {
  const ctx = board(null);
  ctx.card.name = "Work on #92";
  ctx.card.tags = [];
  await deliver(ctx, "pull_request", merge);
  assert.equal(ctx.card.checked, false);
  ctx.card.tags = ["T"];
  const other = { ...ctx.card, _id: "other" };
  ctx.rows.items.push(other);
  await deliver(ctx, "pull_request", { ...merge, nonce: 1 });
  assert.equal(ctx.rows.comments.length, 0);
  other.name = "#920";
  await deliver(ctx, "pull_request", { ...merge, nonce: 2 });
  assert.equal(ctx.rows.comments[0].itemId, "I");
  other.url = pr.html_url;
  await deliver(ctx, "pull_request", { ...merge, nonce: 3 });
  assert.equal(ctx.rows.comments[1].itemId, "other");
});

test("a misconfigured destination fails closed even if the payload names another list", async () => {
  const ctx = board();
  ctx.rows.lists[0].boardSetUpAt = undefined;
  await assert.rejects(send(ctx, "pull_request", { ...merge, listId: "X" }), /must be a board/);
  assert.equal(ctx.rows.githubDeliveries, undefined);
  assert.deepEqual(ctx.rows.comments, []);
  assert.ok(ctx.rows.items.every(c => !c.checked));
});

test("a duplicate link is ambiguous even if a name matches, and cannot create a third card", async () => {
  const ctx = board();
  ctx.rows.items.push({ ...ctx.card, _id: "other", name: "#92" });
  await deliver(ctx, "pull_request", merge);
  await deliver(ctx, "pull_request", { action: "opened", pull_request: pr });
  assert.equal(ctx.rows.items.length, 4);
  assert.ok(ctx.rows.items.every(c => !c.checked));
  assert.deepEqual(ctx.rows.comments, []);
});

test("originals-print reuses the Print tag for matching and creating cards", async () => {
  const ctx = board(null);
  ctx.rows.tags[0].name = "Print";
  ctx.card.name = "Print #92";
  const full_name = "aviarytech/originals-print";
  const repository = { full_name };
  const pull_request = { ...merge.pull_request, html_url: "https://github.com/" + full_name + "/pull/92" };
  await deliver(ctx, "pull_request", { action: "closed", pull_request, repository });
  assert.equal(ctx.card.checked, true);
  await deliver(ctx, "issues", { action: "opened", repository,
    issue: { ...issue, number: 93, html_url: "https://github.com/" + full_name + "/issues/93" } });
  assert.equal(ctx.rows.tags.length, 1);
  assert.deepEqual(ctx.rows.items.at(-1).tags, ["T"]);
});
