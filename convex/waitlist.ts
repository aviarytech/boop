import { ConvexError, v } from "convex/values";
import { internalMutation } from "./_generated/server";
import { consumeRateLimit } from "./rateLimits";

/** RFC 5321's limit on a forward path; nothing longer is a deliverable address. */
const MAX_EMAIL_LENGTH = 254;
const MAX_SOURCE_LENGTH = 64;

/** Control and zero-width characters: never part of a deliverable address. */
function hasHiddenCharacters(text: string): boolean {
  for (const ch of text) {
    const code = ch.codePointAt(0)!;
    if (code < 0x20 || (code >= 0x7f && code <= 0x9f) || (code >= 0x200b && code <= 0x200d) || code === 0x2060 || code === 0xfeff) return true;
  }
  return false;
}

/**
 * Waitlist signup. Internal since R-019: it was public and anonymous, and the
 * app stopped calling it in March 2026 (ec3b5ac). A caller that needs it back
 * should go through an HTTP action that can limit per IP. It still spends a
 * shared budget (RATE_LIMITS.waitlistJoin) before anything else, the dedupe
 * lookup included, and bounds what it stores.
 */
export const joinWaitlist = internalMutation({
  args: {
    email: v.string(),
    source: v.optional(v.string()),
  },
  handler: async (ctx, { email, source }) => {
    const normalized = email.trim().toLowerCase();

    // Basic format check
    if (normalized.length < 5 || normalized.length > MAX_EMAIL_LENGTH || hasHiddenCharacters(normalized) || !/^[^\s@]+@[^\s@]+$/.test(normalized)) {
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
