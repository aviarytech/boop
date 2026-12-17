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
// New cards wait CREATE_DELAY_MS for someone to link the PR; run that step now.
async function elapse(ctx) {
  for (const { ref, args } of ctx.scheduled.splice(0)) await ctx.runMutation(ref, args);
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
    await elapse(ctx);
    assert.equal(ctx.rows.items.length, 4);
    const card = ctx.rows.items.at(-1);
    assert.equal(card.checked, action === "closed");
    assert.equal(card.url, issue.html_url);
    assert.equal(card.groceryAisle, "planning");
    assert.equal(card.listId, "L");
    assert.deepEqual(card.tags, [ctx.rows.tags[0]._id]);
    assert.equal(ctx.rows.tags[0].name, "Boop");
  }
});

test("PR opens once in review, skipping both Claude markers and existing cards", async () => {
  const ctx = board(null);
  const open = async body => {
    await deliver(ctx, "pull_request", { action: "opened", pull_request: { ...pr, body } });
    await elapse(ctx);
  };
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
  ctx.card.url = pr.html_url + "#discussion_r4";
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

test("two open cards with the same link change neither, note it on both, and create no third", async () => {
  const ctx = board();
  ctx.rows.items.push({ ...ctx.card, _id: "other", name: "#92" });
  await deliver(ctx, "pull_request", merge);
  await deliver(ctx, "pull_request", { action: "opened", pull_request: pr });
  await elapse(ctx);
  assert.equal(ctx.rows.items.length, 4);
  assert.ok(ctx.rows.items.every(c => !c.checked));
  assert.deepEqual(ctx.rows.comments.map(c => c.itemId), ["I", "other"]);
  for (const { text } of ctx.rows.comments) {
    assert.equal(text, "octo merged #92 on GitHub\nNot applied to the board: 2 cards link " + pr.html_url + ". Keep the link on one card.");
  }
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
  await elapse(ctx);
  assert.equal(ctx.rows.tags.length, 1);
  assert.deepEqual(ctx.rows.items.at(-1).tags, ["T"]);
});

const pull = (number, extra = {}) => ({ ...pr, number, html_url: repo + "/pull/" + number, ...extra });

test("an unmarked PR waits for its agent to link a card instead of duplicating it (Loupe B)", async () => {
  const ctx = board(null);
  Object.assign(ctx.card, { name: "Boop: mirror GitHub activity", description: "Build the webhook." });
  await deliver(ctx, "pull_request", { action: "opened", pull_request: pull(366, { body: "## What changed\n- stuff" }) });
  assert.equal(ctx.rows.items.length, 3);
  assert.equal(ctx.scheduled.length, 1);
  ctx.card.url = repo + "/pull/366"; // the agent links its own card a moment later
  await elapse(ctx);
  assert.equal(ctx.rows.items.length, 3);
  await deliver(ctx, "pull_request", { action: "closed", pull_request: pull(366, { merged: true }) });
  assert.equal(ctx.card.checked, true);
  assert.equal(ctx.rows.comments.length, 1);
});

test("a card GitHub filed yields to a person's or agent's card linked later", async () => {
  const ctx = board(null);
  await deliver(ctx, "pull_request", { action: "opened", pull_request: pull(366) });
  await elapse(ctx);
  const filed = ctx.rows.items.at(-1);
  assert.equal(filed.url, repo + "/pull/366");
  ctx.card.url = repo + "/pull/366";
  await deliver(ctx, "pull_request_review", { action: "submitted", pull_request: pull(366), review: { state: "changes_requested", body: "fix" } });
  assert.equal(ctx.card.groceryAisle, "in-progress");
  assert.equal(filed.groceryAisle, "in-review");
  assert.deepEqual(ctx.rows.comments.map(c => c.itemId), ["I"]);
});

test("a PR mentioned only in another card's description never moves that card (Loupe A, A2)", async () => {
  const ctx = board(repo + "/pull/356");
  ctx.card.description = "Bug sweep. Follow-up PR: " + repo + "/pull/357";
  await deliver(ctx, "pull_request", { action: "closed", pull_request: pull(357, { merged: true }) });
  assert.equal(ctx.card.checked, false);
  ctx.card.url = repo + "/pull/94";
  ctx.card.description = "Replaces [#92](" + pr.html_url + "), which froze the page.";
  await deliver(ctx, "pull_request", { action: "closed", pull_request: { ...pr, merged: false } });
  assert.equal(ctx.card.groceryAisle, "in-review");
  assert.deepEqual(ctx.rows.comments, []);
});

test("when a link sits on a done card and an open one, the open card gets the event", async () => {
  const ctx = board();
  const done = { ...ctx.card, _id: "done", checked: true, groceryAisle: "other" };
  ctx.rows.items.push(done);
  await deliver(ctx, "pull_request_review", { action: "submitted", pull_request: pr, review: { state: "approved" } });
  assert.equal(ctx.card.groceryAisle, "other");
  assert.deepEqual(ctx.rows.comments.map(c => c.itemId), ["I"]);
  ctx.card.checked = true;
  await deliver(ctx, "pull_request", { ...merge, nonce: 1 });
  assert.deepEqual(ctx.rows.comments.map(c => c.itemId), ["I", "I", "done"]);
  assert.ok(ctx.rows.comments[1].text.includes("Not applied to the board: 2 cards"));
});

test("a late review on a merged card comments but leaves it done and in place (Loupe C)", async () => {
  const ctx = board();
  await deliver(ctx, "pull_request", merge);
  await deliver(ctx, "pull_request_review", { action: "submitted", pull_request: pr, review: { state: "changes_requested", body: "late nit" } });
  await deliver(ctx, "pull_request", { action: "closed", pull_request: { ...pr, merged: false } });
  assert.equal(ctx.card.checked, true);
  assert.equal(ctx.card.groceryAisle, "in-review");
  assert.equal(ctx.rows.comments.length, 3);
  await deliver(ctx, "pull_request", { action: "reopened", pull_request: pr });
  assert.equal(ctx.card.checked, false);
  assert.match(ctx.rows.comments.at(-1).text, /octo reopened #92 on GitHub/);
});

test("GitHub's board changes leave action records under GitHub's DID and a webhook credential", async () => {
  const ctx = board();
  ctx.rows.actionRecords = [];
  ctx.card.needsBrianTo = "Decide";
  await deliver(ctx, "pull_request", { action: "closed", pull_request: { ...pr, merged: false } });
  await deliver(ctx, "pull_request", { action: "reopened", pull_request: pr });
  await deliver(ctx, "pull_request", merge);
  await deliver(ctx, "pull_request", { action: "reopened", pull_request: pr, nonce: 1 });
  await deliver(ctx, "issues", { action: "opened", issue: { ...issue, number: 93, html_url: repo + "/issues/93" } });
  await elapse(ctx);
  const records = ctx.rows.actionRecords.map(r => ({ ...JSON.parse(r.payload), attested: JSON.parse(r.attested), r }));
  assert.deepEqual(records.map(r => r.action),
    ["item.updated", "item.updated", "item.completed", "item.reopened", "item.created"]);
  assert.deepEqual(records[0].after, { column: "held", needsBrianTo: null });
  assert.deepEqual(records[0].attested.before, { column: "in-review", needsBrianTo: "Decide" });
  for (const { author, attested, r } of records) {
    assert.equal(author.did, "boop:system:github");
    assert.deepEqual(attested.credential, { kind: "webhook", id: "github" });
    assert.equal(r.ownerUserId, ctx.rows.users.find(u => u.did === "did:owner")._id);
    assert.equal(r.status, "unsigned");
  }
});

test("repositories file under the board's own project tags", async () => {
  const ctx = board(null);
  ctx.rows.tags = [{ _id: "O", listId: "L", name: "Originals" }, { _id: "K", listId: "L", name: "1keep" }];
  const open = async (full_name, number) => {
    await deliver(ctx, "issues", { action: "opened", repository: { full_name },
      issue: { ...issue, number, html_url: "https://github.com/" + full_name + "/issues/" + number } });
    await elapse(ctx);
    return ctx.rows.items.at(-1).tags.map(id => ctx.rows.tags.find(t => t._id === id).name);
  };
  assert.deepEqual(await open("aviarytech/originals.build", 1), ["Originals"]);
  assert.deepEqual(await open("aviarytech/originals-spec", 2), ["Originals"]);
  assert.deepEqual(await open("aviarytech/1keep", 3), ["1keep"]);
  assert.deepEqual(await open("aviarytech/hub", 4), ["Hub"]);
  assert.deepEqual(await open("aviarytech/cipps", 5), ["CIPPS"]);
});

test("a tag two repositories share never matches a card by number alone", async () => {
  const ctx = board(null);
  ctx.rows.tags[0].name = "Originals";
  ctx.card.name = "Originals · #92 gallery";
  const full_name = "aviarytech/originals-spec";
  await deliver(ctx, "pull_request", { repository: { full_name }, action: "closed",
    pull_request: { ...pr, merged: true, html_url: "https://github.com/" + full_name + "/pull/92" } });
  assert.equal(ctx.card.checked, false);
  assert.deepEqual(ctx.rows.comments, []);
});

const openPR = { action: "opened", pull_request: pr };
const earlyComment = {
  action: "created", pull_request: pr, comment: { body: "Before the merge", html_url: pr.html_url + "#discussion_r1" },
};

test("a fast merge files one completed card with its earlier comments (Loupe D)", async () => {
  const ctx = board(null);
  ctx.rows.actionRecords = [];
  await deliver(ctx, "pull_request", openPR);
  await deliver(ctx, "pull_request", { ...openPR, nonce: 1 });
  await deliver(ctx, "pull_request_review_comment", earlyComment);
  await deliver(ctx, "pull_request_review_comment", earlyComment);
  await deliver(ctx, "pull_request", merge);
  assert.equal(ctx.rows.items.length, 3);
  assert.equal(ctx.scheduled.length, 1);
  await elapse(ctx);
  const card = ctx.rows.items.at(-1);
  assert.equal(ctx.rows.items.length, 4);
  assert.equal(card.checked, true);
  assert.equal(card.checkedByDid, "boop:system:github");
  assert.deepEqual(ctx.rows.comments.map(c => c.itemId), [card._id, card._id]);
  assert.match(ctx.rows.comments[0].text, /Before the merge/);
  assert.match(ctx.rows.comments[1].text, /merged #92/);
  assert.deepEqual(ctx.rows.actionRecords.map(r => JSON.parse(r.payload).action), ["item.created", "item.completed"]);
  assert.deepEqual(ctx.rows.githubPendingEvents, []);
});

test("a fast issue closure is reflected on filing, and a later reopen wins (Loupe E)", async () => {
  for (const reopen of [false, true]) {
    const ctx = board(null);
    await deliver(ctx, "issues", { action: "opened", issue });
    await deliver(ctx, "issues", { action: "closed", issue });
    if (reopen) await deliver(ctx, "issues", { action: "reopened", issue });
    await elapse(ctx);
    const card = ctx.rows.items.at(-1);
    assert.equal(card.checked, !reopen);
    assert.equal(card.groceryAisle, "planning");
    assert.equal(ctx.rows.comments.length, reopen ? 2 : 1);
    assert.equal(ctx.rows.actionRecords.length, reopen ? 3 : 2);
  }
});

test("events before a mid-wait link precede live events and the timer does not replay them", async () => {
  const ctx = board(null);
  await deliver(ctx, "pull_request", openPR);
  await deliver(ctx, "pull_request", { action: "closed", pull_request: { ...pr, merged: false } });
  ctx.card.url = pr.html_url;
  await deliver(ctx, "pull_request", { action: "reopened", pull_request: pr });
  assert.equal(ctx.card.groceryAisle, "in-review");
  assert.equal(ctx.rows.comments.length, 2);
  await elapse(ctx);
  assert.equal(ctx.rows.items.length, 3);
  assert.deepEqual(ctx.rows.comments.map(c => c.itemId), ["I", "I"]);
  assert.match(ctx.rows.comments[0].text, /closed without merging/);
  assert.match(ctx.rows.comments[1].text, /reopened/);
});

test("the timer applies reviews to a newly linked card and keeps unrelated URLs separate", async () => {
  const ctx = board(null);
  await deliver(ctx, "pull_request", openPR);
  await deliver(ctx, "issues", { action: "opened", issue });
  await deliver(ctx, "pull_request_review", { action: "submitted", pull_request: pr,
    review: { state: "changes_requested", body: "Please revise" } });
  await deliver(ctx, "issues", { action: "closed", issue });
  ctx.card.url = pr.html_url;
  await elapse(ctx);
  assert.equal(ctx.rows.items.length, 4);
  assert.equal(ctx.card.groceryAisle, "in-progress");
  assert.equal(ctx.card.checked, false);
  assert.equal(ctx.rows.items.at(-1).checked, true);
  assert.deepEqual(ctx.rows.comments.map(c => c.itemId), ["I", ctx.rows.items.at(-1)._id]);
  assert.match(ctx.rows.comments[0].text, /Please revise/);
});

test("long conversations drain in order, including a merge arriving between batches", async () => {
  const ctx = board(null);
  await deliver(ctx, "pull_request", openPR);
  for (let i = 0; i < 55; i++) {
    await deliver(ctx, "pull_request_review_comment", { ...earlyComment,
      comment: { body: "Message " + i, html_url: pr.html_url + "#discussion_r" + i } });
  }
  await elapse(ctx);
  assert.equal(ctx.scheduled.length, 1);
  await deliver(ctx, "pull_request", merge);
  await elapse(ctx);
  assert.equal(ctx.rows.items.length, 4);
  assert.equal(ctx.rows.items.at(-1).checked, true);
  assert.deepEqual(ctx.rows.comments.slice(0, 55).map(c => c.text.split("\n")[1]),
    Array.from({ length: 55 }, (_, i) => "Message " + i));
  assert.equal(ctx.rows.comments.length, 56);
  assert.match(ctx.rows.comments.at(-1).text, /merged #92/);
  assert.deepEqual(ctx.rows.githubPendingEvents, []);
});
