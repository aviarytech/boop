"use node";

import { createHmac } from "node:crypto";
import { lookup } from "node:dns/promises";
import { request } from "node:https";
import { isIPv4 } from "node:net";
import { v } from "convex/values";
import { internal } from "./_generated/api";
import { internalAction } from "./_generated/server";
import { validWebhookUrl } from "./lib/commentFields";

const backoff = [10_000, 60_000, 300_000, 1_800_000];

// Only use public IPv4 answers. Pin the checked address for this request,
// keep the original TLS hostname, and never follow a redirect with card data.
export function publicAddress(address: string) {
  if (!isIPv4(address) || address === "168.63.129.16") return false;
  const [a, b, c] = address.split(".").map(Number);
  return a > 0 && a < 224 && a !== 10 && a !== 127
    && !(a === 100 && b >= 64 && b <= 127)
    && !(a === 169 && b === 254) && !(a === 172 && b >= 16 && b <= 31)
    && !(a === 192 && (b === 0 || b === 168 || (b === 88 && c === 99)))
    && !(a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100)))
    && !(a === 203 && b === 0 && c === 113);
}

async function resolvePublicAddress(hostname: string) {
  const addresses = await lookup(hostname, { family: 4, all: true });
  if (!addresses.length || addresses.some(a => !publicAddress(a.address))) return null;
  return addresses[0].address;
}

// Check at setup for immediate feedback. Resolve and pin again on every send.
export const isPublicHost = internalAction({
  args: { hostname: v.string() },
  handler: async (_ctx, { hostname }): Promise<boolean> => {
    try {
      return !!await resolvePublicAddress(hostname);
    } catch {
      return false;
    }
  },
});

async function post(url: string, secret: string, body: string, deliveryId: string) {
  if (!validWebhookUrl(url)) return false;
  const target = new URL(url);
  const address = await resolvePublicAddress(target.hostname);
  if (!address) return false;

  // The delivery ID also appears in the signed body and is stable on retry.
  const timestamp = String(Math.floor(Date.now() / 1000));
  const bytes = Buffer.from(body, "utf8");
  const mac = createHmac("sha256", secret).update(timestamp + ".").update(bytes).digest("hex");
  return new Promise<boolean>((resolve, reject) => {
    const req = request(target, {
      method: "POST", agent: false, family: 4,
      lookup: (_host, _options, done) => done(null, address, 4),
      signal: AbortSignal.timeout(10_000),
      headers: {
        "Content-Type": "application/json",
        "X-Boop-Timestamp": timestamp,
        "X-Boop-Delivery": deliveryId,
        "X-Boop-Signature": "sha256=" + mac,
      },
    }, response => {
      const status = response.statusCode ?? 0;
      response.destroy();
      resolve(status >= 200 && status < 300);
    });
    req.on("error", reject);
    req.end(bytes);
  });
}

export const deliver = internalAction({
  args: {
    hookId: v.id("commentWebhooks"), body: v.string(), attempt: v.number(),
    commentId: v.optional(v.id("comments")), assignmentId: v.optional(v.id("itemAssignees")),
  },
  handler: async (ctx, args): Promise<void> => {
    const deliveryId = args.assignmentId ?? args.commentId;
    if (!deliveryId) return;
    try {
      const target = await ctx.runQuery(internal.comments.deliveryTarget, {
        hookId: args.hookId, commentId: args.commentId, assignmentId: args.assignmentId,
      });
      if (!target || await post(target.url, target.secret, args.body, deliveryId)) return;
    } catch {
      // Never log the request, URL, credentials, response or network exception.
    }
    const delay = backoff[args.attempt];
    if (delay !== undefined) {
      await ctx.scheduler.runAfter(delay, internal.commentDelivery.deliver, { ...args, attempt: args.attempt + 1 });
    } else {
      console.warn("Webhook delivery attempts exhausted", deliveryId);
    }
  },
});
