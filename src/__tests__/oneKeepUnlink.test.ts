/**
 * Settings → 1Keep → Unlink: a failed sign-out after a successful unlink must
 * not be reported as "Couldn't unlink" (src/components/OneKeepLink.tsx).
 */
import { expect, test } from "bun:test";
import { unlinkThenSignOut } from "../lib/oneKeep";

const ok = async () => {};
const fail = async () => { throw new Error("Authentication is already in progress"); };

test("a failed unlink is the only unlink-failed, and nothing signs out", async () => {
  let loggedOut = false;
  const outcome = await unlinkThenSignOut({ unlink: fail, signsOutHere: true, logout: async () => { loggedOut = true; } });
  expect(outcome).toBe("unlink-failed");
  expect(loggedOut).toBe(false);
});

test("unlinking from another device doesn't sign out here", async () => {
  let loggedOut = false;
  expect(await unlinkThenSignOut({ unlink: ok, signsOutHere: false, logout: async () => { loggedOut = true; } })).toBe("unlinked");
  expect(loggedOut).toBe(false);
});

test("unlinking from a 1Keep-signed-in device signs out here", async () => {
  expect(await unlinkThenSignOut({ unlink: ok, signsOutHere: true, logout: ok })).toBe("signed-out");
});

test("a sign-out that fails after the unlink is sign-out-failed, not unlink-failed", async () => {
  expect(await unlinkThenSignOut({ unlink: ok, signsOutHere: true, logout: fail })).toBe("sign-out-failed");
});
