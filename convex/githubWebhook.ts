import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc } from "./_generated/dataModel";
import { httpAction, internalMutation } from "./_generated/server";
import { githubEvent, mapGitHubEvent, type GitHubEvent } from "./lib/githubEvent";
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

function matchingCards(cards: Doc<"items">[], tags: Doc<"tags">[], change: GitHubEvent) {
  // The URL is constructed from a fixed host, allowlisted repo and integer.
  // Allow normal Markdown punctuation, but never match #92 to #920.
  const link = new RegExp(`(?:^|[\\s(<\\["'])${change.url.replaceAll(".", "\\.")}(?=$|[\\s/)#?.,;:>\\]"'])`, "i");
  const direct = cards.filter(c => c.url && link.test(c.url));
  if (direct.length) return direct;
  const described = cards.filter(c => c.description && link.test(c.description));
  if (described.length) return described;

  const number = new RegExp(`#${change.number}\\b`);
  const repoTags = new Set(tags.filter(t => tagNameKey(t.name) === change.repo ||
    (change.repo === "originals-print" && tagNameKey(t.name) === "print")).map(t => t._id));
  return cards.filter(c => number.test(c.name) && c.tags?.some(id => repoTags.has(id))
    && !/^https:\/\/github\.com\/[^/]+\/[^/]+\/(pull|issues)\/\d+/i.test(c.url ?? ""));
}

// Keep the receipt, lookup and all effects in a single Convex transaction.
// A concurrent redelivery retries against the receipt. A failed write leaves none.
export const applyDelivery = internalMutation({
  args: { listId: v.string(), delivery: v.string(), digest: v.string(), change: githubEvent },
  handler: async (ctx, { listId, delivery, digest, change }) => {
    const id = ctx.db.normalizeId("lists", listId);
    const list = id && await ctx.db.get(id);
    if (!list || list.kind === "note" || !hasOwnCategories(list.itemCategories) ||
      (list.boardSetUpAt === undefined && list.itemViewMode !== "board")) {
      throw new Error("GitHub webhook target must be a board");
    }
    if (await ctx.db.query("githubDeliveries").withIndex("by_delivery", q => q.eq("delivery", delivery)).first() ||
        await ctx.db.query("githubDeliveries").withIndex("by_digest", q => q.eq("digest", digest)).first()) return;
    await ctx.db.insert("githubDeliveries", { delivery, digest });
    const columns = resolveCategories(list.itemCategories);
    const items = await ctx.db.query("items").withIndex("by_list", q => q.eq("listId", list._id)).collect();
    const cards = items.filter(item => !item.parentId);
    const tags = await ctx.db.query("tags").withIndex("by_list", q => q.eq("listId", list._id)).collect();
    const matches = matchingCards(cards, tags, change);
    const now = Date.now();
    if (change.create && matches.length === 0) {
      const tag = change.repo === "originals-print" && tags.some(t => tagNameKey(t.name) === "print")
        ? "Print" : change.repo;
      await ctx.db.insert("items", {
        listId: list._id, name: change.create.name, url: change.url, checked: false,
        groceryAisle: requireColumn(change.create.column, columns), columnEnteredAt: now,
        createdByDid: github, createdAt: now, updatedAt: now, assignmentsVersion: 1,
        order: cards.reduce((min, c) => Math.min(min, c.order ?? 0), 0) - 1,
        tags: await resolveTagNames(ctx, list._id, [tag], github),
      });
      return;
    }
    if (matches.length !== 1 || change.create) return;
    const [card] = matches;
    const before = boardColumnOf(card.groceryAisle, columns);
    const target = change.approve && before === "in-review" ? "other" : change.column;
    const moved = target !== undefined && before !== target;
    const toggled = change.checked !== undefined && card.checked !== change.checked;
    if (moved || toggled) {
      await ctx.db.patch(card._id, {
        updatedAt: now, needsBrianTo: undefined,
        ...(moved || (toggled && !change.checked) ? enterColumn(now) : {}),
        ...(moved ? { groceryAisle: requireColumn(target, columns) } : {}),
        ...(toggled ? { checked: change.checked, checkedAt: change.checked ? now : undefined,
          checkedByDid: change.checked ? github : undefined } : {}),
      });
    }
    if (change.comment) {
      // A system row has no session/API key. It cannot emit a reply webhook
      // or displace the last assigned agent for a subsequent owner reply.
      await ctx.db.insert("comments", {
        itemId: card._id, userDid: github, agentName: "GitHub",
        text: change.comment, createdAt: now, needsBrian: false,
      });
    }
  },
});
