import { ConvexError, v } from "convex/values";
import { mutation } from "./_generated/server";
import { consumeRateLimit } from "./rateLimits";

/** RFC 5321's limit on a forward path; nothing longer is a deliverable address. */
const MAX_EMAIL_LENGTH = 254;
const MAX_SOURCE_LENGTH = 64;

/**
 * Anonymous landing-page signup. It can't be tied to an account or an IP, so
 * it spends a shared budget (RATE_LIMITS.waitlistJoin) before anything else,
 * the dedupe lookup included, and bounds what it stores (risk register R-019).
 */
export const joinWaitlist = mutation({
  args: {
    email: v.string(),
    source: v.optional(v.string()),
  },
  handler: async (ctx, { email, source }) => {
    const normalized = email.trim().toLowerCase();

    // Basic format check
    if (normalized.length < 5 || normalized.length > MAX_EMAIL_LENGTH || !/^[^\s@]+@[^\s@]+$/.test(normalized)) {
      throw new Error("Invalid email address");
    }
    if (source !== undefined && source.length > MAX_SOURCE_LENGTH) {
      throw new Error("Invalid source");
    }

    const budget = await consumeRateLimit(ctx, "global", "waitlistJoin");
    if (!budget.allowed) {
      throw new ConvexError({ code: "RATE_LIMITED", message: "Too many signups right now. Try again in a minute.", retryAfterMs: budget.retryAfterMs ?? 0 });
    }

    // Deduplicate
    const existing = await ctx.db
      .query("waitlist")
      .withIndex("by_email", (q) => q.eq("email", normalized))
      .first();

    if (existing) {
      return { alreadyJoined: true };
    }

    await ctx.db.insert("waitlist", {
      email: normalized,
      source: source ?? "landing_page",
      createdAt: Date.now(),
    });

    return { alreadyJoined: false };
  },
});
