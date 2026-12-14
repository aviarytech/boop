/**
 * Sign in with 1Keep: tell the account by email when a 1Keep is linked to it.
 *
 * A linked 1Keep can sign in to the account, so a link someone else made (a
 * borrowed or stolen session) must not go unnoticed. The notice goes to the
 * account's own email address, the one its email code goes to. It is a notice
 * only: it holds no link that acts on the account, and no text the account's
 * owner (or whoever holds the session) chose, such as the display name.
 * Unlinking revokes every session that signed in through that 1Keep
 * (convex/oneKeep.ts removeLink), which is what the email tells people to do.
 *
 * This reads the account's email to send to it, never to find or match an
 * account (1Keep PLAN.md R7.15): the account comes from the link itself.
 */
import { v } from "convex/values";
import { internalAction, internalQuery } from "./_generated/server";
import { internal } from "./_generated/api";

/** Delays before the 2nd, 3rd and 4th try. All within Resend's 24-hour idempotency window. */
export const RETRY_DELAYS_MS = [60_000, 10 * 60_000, 60 * 60_000];

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
function utcTime(ms: number): string {
  const d = new Date(ms);
  const hh = String(d.getUTCHours()).padStart(2, "0");
  const mm = String(d.getUTCMinutes()).padStart(2, "0");
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()} at ${hh}:${mm} UTC`;
}

export function linkNoticeEmail(args: { linkedAt: number }): { subject: string; text: string } {
  return {
    subject: "A 1Keep was linked to your boop account",
    text:
      `A 1Keep was linked to your boop account on ${utcTime(args.linkedAt)}. A linked 1Keep could sign in to your account.\n\n` +
      `If you did this, there's nothing to do.\n\n` +
      `If you didn't, sign in to boop with your email code, open Settings → 1Keep and choose Unlink. ` +
      `Unlinking also signs out every device that signed in with that 1Keep, and the sign-in that linked it ` +
      `if you unlink from a different one. API keys they made since the link stop working.\n\n` +
      `You get this email whenever a 1Keep is linked to your account.`,
  };
}

/** The account's address at send time; null if there is nowhere to send. */
export const linkNoticePayload = internalQuery({
  args: { userId: v.id("users") },
  handler: async (ctx, { userId }) => {
    const user = await ctx.db.get(userId);
    if (!user || !user.email) return null;
    return { email: user.email };
  },
});

/** Worth another try: rate limits, server errors and network failures. Other 4xx won't change. */
function retryable(status: number | null): boolean {
  return status === null || status === 429 || status >= 500;
}

export const sendLinkNotice = internalAction({
  args: { userId: v.id("users"), linkedAt: v.number(), attempt: v.optional(v.number()) },
  handler: async (ctx, args): Promise<"sent" | "skipped" | "failed" | "retrying"> => {
    const attempt = args.attempt ?? 0;
    const payload = await ctx.runQuery(internal.oneKeepMail.linkNoticePayload, { userId: args.userId });
    if (!payload) return "skipped";
    const key = process.env.RESEND_API_KEY;
    if (!key) {
      console.warn("1Keep link notice not sent: RESEND_API_KEY is not set");
      return "skipped";
    }
    const { subject, text } = linkNoticeEmail({ linkedAt: args.linkedAt });
    let status: number | null = null;
    try {
      const response = await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${key}`,
          "Content-Type": "application/json",
          // One email per link, across retries.
          "Idempotency-Key": `onekeep-link/${args.userId}/${args.linkedAt}`,
        },
        body: JSON.stringify({ from: "brian@boop.ad", to: payload.email, subject, text }),
      });
      if (response.ok) return "sent";
      status = response.status;
    } catch {
      // Don't log the provider's error: it can carry the address.
    }
    const reason = status === null ? "Resend could not be reached" : `Resend answered ${status}`;
    if (retryable(status) && attempt < RETRY_DELAYS_MS.length) {
      console.warn(`1Keep link notice not sent (${reason}); trying again`);
      await ctx.scheduler.runAfter(RETRY_DELAYS_MS[attempt], internal.oneKeepMail.sendLinkNotice, {
        userId: args.userId, linkedAt: args.linkedAt, attempt: attempt + 1,
      });
      return "retrying";
    }
    console.error(`1Keep link notice not sent (${reason}); giving up`);
    return "failed";
  },
});
