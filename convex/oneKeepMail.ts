/**
 * Sign in with 1Keep: tell the account by email when a 1Keep is linked to it.
 *
 * A linked 1Keep can sign in to the account, so a link someone else made (a
 * borrowed or stolen session) must not go unnoticed. The notice goes to the
 * account's own email address, the one its email code goes to. It is a notice
 * only: it holds no link that acts on the account, and the person unlinks from
 * Settings after signing in with their email code.
 *
 * This reads the account's email to send to it, never to find or match an
 * account (1Keep PLAN.md R7.15): the account comes from the link itself.
 */
import { v } from "convex/values";
import { internalAction, internalQuery } from "./_generated/server";
import { internal } from "./_generated/api";

export function linkNoticeEmail(args: { displayName: string; linkedAt: number }): { subject: string; text: string } {
  const when = new Date(args.linkedAt).toUTCString();
  const name = args.displayName.trim() || "your boop account";
  return {
    subject: "A 1Keep was linked to your boop account",
    text:
      `A 1Keep was linked to the boop account “${name}” on ${when}. That 1Keep can now sign in to this account.\n\n` +
      `If you did this, there's nothing to do.\n\n` +
      `If you didn't, sign in to boop with your email code, open Settings → 1Keep and choose Unlink. ` +
      `Then sign out of boop on any device you don't recognise.\n\n` +
      `You get this email whenever a 1Keep is linked to your account.`,
  };
}

/** The account's address and name at send time; null if there is nowhere to send. */
export const linkNoticePayload = internalQuery({
  args: { userId: v.id("users") },
  handler: async (ctx, { userId }) => {
    const user = await ctx.db.get(userId);
    if (!user || !user.email) return null;
    return { email: user.email, displayName: user.displayName };
  },
});

export const sendLinkNotice = internalAction({
  args: { userId: v.id("users"), linkedAt: v.number() },
  handler: async (ctx, args): Promise<"sent" | "skipped" | "failed"> => {
    const payload = await ctx.runQuery(internal.oneKeepMail.linkNoticePayload, { userId: args.userId });
    if (!payload) return "skipped";
    const key = process.env.RESEND_API_KEY;
    if (!key) {
      console.warn("1Keep link notice not sent: RESEND_API_KEY is not set");
      return "skipped";
    }
    const { subject, text } = linkNoticeEmail({ displayName: payload.displayName, linkedAt: args.linkedAt });
    try {
      const response = await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${key}`,
          "Content-Type": "application/json",
          // One email per link, even if this action is retried.
          "Idempotency-Key": `onekeep-link/${args.userId}/${args.linkedAt}`,
        },
        body: JSON.stringify({ from: "brian@boop.ad", to: payload.email, subject, text }),
      });
      if (response.ok) return "sent";
      console.warn(`1Keep link notice not sent: Resend answered ${response.status}`);
    } catch {
      // Don't log the provider's error: it can carry the address.
      console.warn("1Keep link notice not sent: Resend could not be reached");
    }
    return "failed";
  },
});
