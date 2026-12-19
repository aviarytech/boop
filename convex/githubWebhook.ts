import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc } from "./_generated/dataModel";
import { httpAction, internalMutation, type MutationCtx } from "./_generated/server";
import { githubEvent, mapGitHubEvent, repoTags, type GitHubEvent } from "./lib/githubEvent";
import { itemCompleted, itemCreated, itemReopened, itemUpdated, recordActions, type RecordedAction } from "./lib/actionRecords";
import type { ActorCtx } from "./lib/authenticated";
import type { ResolvedActor } from "./lib/actor";
import type { ActionCredential } from "../shared/actionRecord";
import { boardColumnOf, hasOwnCategories, requireColumn, resolveCategories } from "./lib/itemCategories";
import { resolveTagNames, tagNameKey } from "./lib/itemTags";
import { enterColumn } from "../shared/boardCard";

const github = "boop:system:github";

async function validSignature(secret: string, signature: string, body: ArrayBuffer) {
  if (!/^sha256=[a-f0-9]{64}$/i.test(signature)) return false;
  const bytes = Uint8Array.from(signature.slice(7).match(/../g)!, pair => parseInt(pair, 16));
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);
  return crypto.subtle.verify("HMAC", key, bytes, body);
}

export const githubWebhook = httpAction(async (ctx, request) => {
  const secret = process.env.GITHUB_WEBHOOK_SECRET;
  const listId = process.env.GITHUB_WEBHOOK_LIST_ID;
  const signature = request.headers.get("X-Hub-Signature-256");
  if (!signature) return new Response(null, { status: 401 });
  if (!secret?.trim() || !listId?.trim()) return new Response(null, { status: 503 });
  const body = await request.arrayBuffer();
  if (!await validSignature(secret, signature, body)) return new Response(null, { status: 401 });

  const delivery = request.headers.get("X-GitHub-Delivery");
  const event = request.headers.get("X-GitHub-Event");
  if (!delivery || delivery.length > 128 || !event) return new Response(null, { status: 400 });
  let payload: unknown;
  try {
    payload = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(body));
  } catch {
    return new Response(null, { status: 400 });
  }
  const change = mapGitHubEvent(event, payload);
  if (change) {
    // The delivery header isn't signed. Also reject a replay under a different ID.
    const hash = await crypto.subtle.digest("SHA-256", body);
    const digest = Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, "0")).join("");
    await ctx.runMutation(internal.githubWebhook.applyDelivery, { listId, delivery, digest, change });
  }
  return new Response(null, { status: 204 });
});

// A new PR or issue waits this long for someone to link it to their own card
// before GitHub files one. Agents link their card right after opening a PR, and
// most agent PR bodies carry no marker, so filing at once duplicated their cards.
export const CREATE_DELAY_MS = 10 * 60 * 1000;

const linkPattern = (url: string) =>
  // The URL is constructed from a fixed host, allowlisted repo and integer.
  // Allow normal Markdown punctuation, but never match #92 to #920.
  new RegExp(`(?:^|[\\s(<\\["'])${url.replaceAll(".", "\\.")}(?=$|[\\s/)#?.,;:>\\]"'])`, "i");

/** Prefer cards people or agents made over GitHub's own, then open cards over done ones. */
function narrow(cards: Doc<"items">[]) {
  const own = cards.filter(c => c.createdByDid !== github);
  const pool = own.length ? own : cards;
  const open = pool.filter(c => !c.checked);
  return open.length ? open : pool;
}

function matchingCards(cards: Doc<"items">[], tags: Doc<"tags">[], change: GitHubEvent) {
  // Only a card's own URL links it. A description may mention follow-ups or the
  // PR a card replaces, so it never decides which card an event belongs to.
  const link = linkPattern(change.url);
  const direct = cards.filter(c => c.url && link.test(c.url));
  if (direct.length) return narrow(direct);

  // A shared tag (Originals covers two repos) can't tell them apart by number.
  const tagName = repoTags[change.repo];
  const unique = Object.values(repoTags).filter(t => t === tagName).length === 1;
  const keys = new Set([change.repo, ...(unique ? [tagNameKey(tagName)] : [])]);
  const repoTagIds = new Set(tags.filter(t => keys.has(tagNameKey(t.name))).map(t => t._id));
  const number = new RegExp(`#${change.number}\\b`);
  const named = cards.filter(c => number.test(c.name) && c.tags?.some(id => repoTagIds.has(id))
    && !/^https:\/\/github\.com\/[^/]+\/[^/]+\/(pull|issues)\/\d+/i.test(c.url ?? ""));
  // A number alone is weak evidence: two candidates mean none.
  return named.length === 1 ? named : [];
}

async function loadBoard(ctx: MutationCtx, listId: string) {
  const id = ctx.db.normalizeId("lists", listId);
  const list = id && await ctx.db.get(id);
  if (!list || list.kind === "note" || !hasOwnCategories(list.itemCategories) ||
    (list.boardSetUpAt === undefined && list.itemViewMode !== "board")) {
    throw new Error("GitHub webhook target must be a board");
  }
  const columns = resolveCategories(list.itemCategories);
  const items = await ctx.db.query("items").withIndex("by_list", q => q.eq("listId", list._id)).collect();
  const tags = await ctx.db.query("tags").withIndex("by_list", q => q.eq("listId", list._id)).collect();
  return { list, columns, cards: items.filter(item => !item.parentId), tags };
}

/** Board changes from GitHub are recorded like anyone else's, under GitHub's own
 * system identifier and a webhook credential, on behalf of the board owner who connected it. */
async function asGitHub(ctx: MutationCtx, list: Doc<"lists">): Promise<ActorCtx<MutationCtx> | null> {
  const owner = await ctx.db.query("users").withIndex("by_did", q => q.eq("did", list.ownerDid)).first();
  if (!owner) return null;
  // Only recordActions sees this actor. Session and API-key paths never receive
  // the webhook kind, so ResolvedActor keeps its narrower credential type.
  const credential = { kind: "webhook", id: "github" } satisfies ActionCredential;
  const actor = { did: github, userId: owner._id, scopes: [], viaApiKey: false,
    credential: credential as unknown as ResolvedActor["credential"] } satisfies ResolvedActor;
  return Object.assign({}, ctx, { actor, credentials: {} });
}

async function record(ctx: MutationCtx, list: Doc<"lists">, actions: RecordedAction[]) {
  const system = actions.length ? await asGitHub(ctx, list) : null;
  if (system) await recordActions(system, actions);
}

// Keep the receipt, lookup and all effects in a single Convex transaction.
// A concurrent redelivery retries against the receipt. A failed write leaves none.
export const applyDelivery = internalMutation({
  args: { listId: v.string(), delivery: v.string(), digest: v.string(), change: githubEvent },
  handler: async (ctx, { listId, delivery, digest, change }) => {
    const board = await loadBoard(ctx, listId);
    if (await ctx.db.query("githubDeliveries").withIndex("by_delivery", q => q.eq("delivery", delivery)).first() ||
        await ctx.db.query("githubDeliveries").withIndex("by_digest", q => q.eq("digest", digest)).first()) return;
    await ctx.db.insert("githubDeliveries", { delivery, digest });
    const matches = matchingCards(board.cards, board.tags, change);
    const pending = await pendingFor(ctx, board.list._id, change.url).first();
    if (change.create) {
      if (!matches.length && !pending) {
        const pendingId = await ctx.db.insert("githubPendingEvents", { listId: board.list._id, change });
        await ctx.scheduler.runAfter(CREATE_DELAY_MS, internal.githubWebhook.createCard, { pendingId });
      }
      return;
    }
    if (pending) {
      // A card linked since opening must see earlier changes before this one.
      await ctx.db.insert("githubPendingEvents", { listId: board.list._id, change });
      if (matches.length) await flushPending(ctx, board, matches, change.url);
    } else if (matches.length) {
      await applyChange(ctx, board, matches, change);
    }
  },
});

type Board = Awaited<ReturnType<typeof loadBoard>>;

function pendingFor(ctx: MutationCtx, listId: Doc<"lists">["_id"], url: string) {
  return ctx.db.query("githubPendingEvents")
    .withIndex("by_list_url", q => q.eq("listId", listId).eq("change.url", url));
}

async function applyChange(ctx: MutationCtx, { list, columns }: Board, matches: Doc<"items">[], change: GitHubEvent) {
  const now = Date.now();
  if (matches.length > 1) {
    // Several cards link this URL and none is clearly the one. Change none of them, but say so on each.
    for (const card of matches) await comment(ctx, card, now, (change.comment ?? `GitHub updated #${change.number}`) +
      `\nNot applied to the board: ${matches.length} cards link ${change.url}. Keep the link on one card.`);
    return;
  }
  const [card] = matches;
  if (!card) return; // The card was removed between batches.
  const before = boardColumnOf(card.groceryAisle, columns);
  // A done card keeps its column unless the event reopens it, so a late review
  // on a merged PR can't drag a checked card back into progress.
  const settled = card.checked && change.checked !== false;
  const target = settled ? undefined : change.approve ? (before === "in-review" ? "other" : undefined) : change.column;
  const moved = target !== undefined && before !== target;
  const toggled = change.checked !== undefined && card.checked !== change.checked;
  if (moved || toggled) {
    // Build the records from the card as it was, before the patch below.
    const cleared = card.needsBrianTo !== undefined;
    const actions: RecordedAction[] = [
      ...(moved || cleared ? [itemUpdated(list, card, {
        ...(moved ? { column: target } : {}), ...(cleared ? { needsBrianTo: null } : {}),
      }, { column: before })] : []),
      ...(toggled ? [change.checked ? itemCompleted(list, card, now) : itemReopened(list, card)] : []),
    ];
    await ctx.db.patch(card._id, {
      updatedAt: now, needsBrianTo: undefined,
      ...(moved || (toggled && !change.checked) ? enterColumn(now) : {}),
      ...(moved ? { groceryAisle: requireColumn(target, columns) } : {}),
      ...(toggled ? { checked: change.checked, checkedAt: change.checked ? now : undefined,
        checkedByDid: change.checked ? github : undefined } : {}),
    });
    await record(ctx, list, actions);
  }
  if (change.comment) await comment(ctx, card, now, change.comment);
}

async function comment(ctx: MutationCtx, card: Doc<"items">, now: number, text: string) {
  // A system row has no session/API key. It cannot emit a reply webhook
  // or displace the last assigned agent for a subsequent owner reply.
  await ctx.db.insert("comments", {
    itemId: card._id, userDid: github, agentName: "GitHub", text, createdAt: now, needsBrian: false,
  });
}

// Bound each transaction, including action records, for busy conversations.
// The scheduled job identifies its first row so a stale timer cannot consume
// a later opening after a manual link has already drained this queue.
const BATCH_SIZE = 50;

async function flushPending(ctx: MutationCtx, board: Board, matches: Doc<"items">[], url: string) {
  const rows = await pendingFor(ctx, board.list._id, url).take(BATCH_SIZE + 1);
  for (const row of rows.slice(0, BATCH_SIZE)) {
    if (!row.change.create) {
      await applyChange(ctx, board, matches, row.change);
      // Reopens, approvals and late reviews depend on the preceding writes.
      if (matches.length === 1) matches = [(await ctx.db.get(matches[0]._id))!];
    }
    await ctx.db.delete(row._id);
  }
  if (rows.length > BATCH_SIZE) {
    await ctx.scheduler.runAfter(0, internal.githubWebhook.createCard, { pendingId: rows[BATCH_SIZE]._id });
  }
}

/** Resolve the destination at filing time, including cards linked during the wait. */
export const createCard = internalMutation({
  args: { pendingId: v.id("githubPendingEvents") },
  handler: async (ctx, { pendingId }) => {
    const pending = await ctx.db.get(pendingId);
    if (!pending) return;
    const { listId, change } = pending;
    const board = await loadBoard(ctx, listId);
    const { list, columns, cards, tags } = board;
    const matches = matchingCards(cards, tags, change);
    if (!matches.length && change.create) {
      const now = Date.now();
      const itemId = await ctx.db.insert("items", {
        listId, name: change.create.name, url: change.url, checked: false,
        groceryAisle: requireColumn(change.create.column, columns), columnEnteredAt: now,
        createdByDid: github, createdAt: now, updatedAt: now, assignmentsVersion: 1,
        order: cards.reduce((min, c) => Math.min(min, c.order ?? 0), 0) - 1,
        tags: await resolveTagNames(ctx, listId, [repoTags[change.repo] ?? change.repo], github),
      });
      await record(ctx, list, [itemCreated(list, itemId, change.create.name)]);
      matches.push((await ctx.db.get(itemId))!);
    }
    await flushPending(ctx, board, matches, change.url);
  },
});
