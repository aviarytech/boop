/**
 * Live check (docs/1keep-signin.md): Boop's 1Keep sign-in on a LOCAL Convex backend against
 * a real 1Keep service (aviarytech/1keep, service/test/harness.ts) on a random 127.0.0.1 port.
 * Every secret is made up here. It sets this checkout's Convex env, so run it only against
 * `CONVEX_AGENT_MODE=anonymous npx convex dev` (ports 3210/3211), never a shared deployment.
 *
 *   ONEKEEP_REPO=/path/to/1keep bun scripts/onekeep-live-check.ts
 */
import { createHash, createHmac, randomBytes } from "node:crypto";
import { join } from "node:path";

// Loose JSON shape for reading responses in this check.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Loose = any;

const repo = process.env.ONEKEEP_REPO;
if (!repo) { console.error("Set ONEKEEP_REPO to a checkout of aviarytech/1keep (bun install in service/ first)."); process.exit(2); }
const { approve, createAccount, newKey, startService, txnFor } = await import(join(repo, "service/test/harness.ts"));

const BOOP = process.cwd();
const SITE = "http://127.0.0.1:3211";
const CLOUD = "http://127.0.0.1:3210";
const WEB = "http://localhost:5173";
const results: [string, boolean, string?][] = [];
const check = (name: string, ok: boolean, detail?: string) => { results.push([name, ok, detail]); console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail && !ok ? `  — ${detail}` : ""}`); };

const b64u = (b: Buffer | Uint8Array) => Buffer.from(b).toString("base64url");
const tok = () => b64u(randomBytes(32));
const s256 = (v: string) => createHash("sha256").update(v).digest("base64url");

function convex(...args: string[]) {
  const r = Bun.spawnSync(["npx", "convex", ...args], { cwd: BOOP, stdout: "pipe", stderr: "pipe" });
  if (r.exitCode !== 0) throw new Error(`convex ${args[0]} ${args[1] ?? ""} failed: ${r.stderr.toString().slice(0, 400)}`);
  return r.stdout.toString();
}
const setEnv = (k: string, v: string) => convex("env", "set", k, v);

const jwtSecret = tok();
function sessionJwt(sub: string, email: string) {
  const enc = (o: unknown) => b64u(Buffer.from(JSON.stringify(o)));
  const now = Math.floor(Date.now() / 1000);
  const head = enc({ alg: "HS256" });
  const body = enc({ sub, email, iat: now, exp: now + 3600, jti: crypto.randomUUID(), iss: "originals-auth", aud: "originals-api" });
  return `${head}.${body}.${b64u(createHmac("sha256", jwtSecret).update(`${head}.${body}`).digest())}`;
}
async function mutation(path: string, args: unknown) {
  const r = await fetch(`${CLOUD}/api/mutation`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ path, args, format: "json" }) });
  const j = await r.json() as { status: string; value?: unknown; errorMessage?: string };
  if (j.status !== "success") throw new Error(`${path}: ${j.errorMessage}`);
  return j.value;
}
async function query(path: string, args: unknown) {
  const r = await fetch(`${CLOUD}/api/query`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ path, args, format: "json" }) });
  return await r.json() as { status: string; value?: Loose; errorMessage?: string };
}

const hdrs = (extra: Record<string, string>, web: boolean) => { const h: Record<string, string> = { "content-type": "application/json", ...(web ? { origin: WEB } : {}), ...extra }; for (const k of Object.keys(h)) if (h[k] === "") delete h[k]; return h; };
async function begin(body: Record<string, unknown>, headers: Record<string, string> = {}) {
  return fetch(`${SITE}/auth/1keep/begin`, { method: "POST", headers: hdrs(headers, body.platform === "web"), body: JSON.stringify(body) });
}
async function redeem(body: Record<string, unknown>, headers: Record<string, string> = {}, web = true) {
  return fetch(`${SITE}/auth/1keep/redeem`, { method: "POST", headers: hdrs(headers, web), body: JSON.stringify(body) });
}
const fragment = (url: string) => new URLSearchParams(url.slice(url.indexOf("#") + 1));

// ---- switch off: every route is 404 --------------------------------------
setEnv("ONEKEEP_SIGNIN", "false");
setEnv("JWT_SECRET", jwtSecret);
for (const [m, p] of [["POST", "begin"], ["GET", "go"], ["GET", "callback"], ["POST", "redeem"]]) {
  const r = await fetch(`${SITE}/auth/1keep/${p}`, { method: m, ...(m === "POST" ? { body: "{}" } : {}) });
  check(`switch off: ${m} /auth/1keep/${p} is 404`, r.status === 404, String(r.status));
}

const s = await startService({ redirects: { boop: `${SITE}/auth/1keep/callback` } });
try {
  setEnv("ONEKEEP_ISSUER", s.issuer);
  setEnv("ONEKEEP_CLIENT_ID", "boop");
  setEnv("ONEKEEP_CLIENT_SECRET", s.boop.secret);
  setEnv("ONEKEEP_WEB_ORIGINS", WEB);
  setEnv("ONEKEEP_NATIVE", "false");
  setEnv("ONEKEEP_SIGNIN", "true");

  // Two boop accounts. Bob has the same email as Alice's would-be 1Keep: it must never matter.
  const runId = tok().slice(0, 8);
  const alice = { org: `it-alice-${runId}`, email: `alice-${runId}@example.test` };
  const bob = { org: `it-bob-${runId}`, email: `bob-${runId}@example.test` };
  convex("run", "auth:upsertUserInternal", JSON.stringify({ turnkeySubOrgId: alice.org, email: alice.email, did: `did:webvh:it:localhost:alice-${runId}` }));
  convex("run", "auth:upsertUserInternal", JSON.stringify({ turnkeySubOrgId: bob.org, email: bob.email, did: `did:webvh:it:localhost:bob-${runId}` }));
  const aliceToken = sessionJwt(alice.org, alice.email);
  const bobToken = sessionJwt(bob.org, bob.email);
  await mutation("actorSession:establish", { authToken: aliceToken });
  await mutation("actorSession:establish", { authToken: bobToken });

  const key = await newKey();
  await createAccount(s, key);

  // ---- foreign origins and return addresses are refused -------------------
  check("begin from a foreign Origin is 403", (await begin({ intent: "signin", platform: "web", webOrigin: WEB, handoffChallenge: s256(tok()) }, { origin: "https://evil.example" })).status === 403);
  check("begin with a return origin not on the list is 400", (await begin({ intent: "signin", platform: "web", webOrigin: "https://evil.example", handoffChallenge: s256(tok()) })).status === 400);
  for (const platform of ["ios", "android"]) {
    const r = await begin({ intent: "signin", platform, handoffChallenge: s256(tok()) });
    check(`ONEKEEP_NATIVE off: ${platform} begin is refused while web works`, r.status === 403, String(r.status));
  }
  check("link without a session is 401", (await begin({ intent: "link", platform: "web", webOrigin: WEB, handoffChallenge: s256(tok()) })).status === 401);

  // ---- web: link 1Keep from Alice's signed-in session ----------------------
  async function webFlow(intent: "signin" | "link", bearer?: string) {
    const verifier = tok();
    const b = await begin({ intent, platform: "web", webOrigin: WEB, handoffChallenge: s256(verifier) }, bearer ? { authorization: `Bearer ${bearer}` } : {});
    if (b.status !== 200) throw new Error(`begin ${b.status} ${await b.text()}`);
    const { url } = await b.json() as { url: string };
    const go = await fetch(url, { redirect: "manual" });
    const cookie = (go.headers.get("set-cookie") ?? "").split(";")[0];
    const authorize = new URL(go.headers.get("location")!);
    return { verifier, url, go, cookie, authorize };
  }

  const link = await webFlow("link", aliceToken);
  check("web: /go sets an HttpOnly, path-scoped, Lax binding cookie", /HttpOnly/.test(link.go.headers.get("set-cookie") ?? "") && /Path=\/auth\/1keep/.test(link.go.headers.get("set-cookie") ?? "") && /SameSite=Lax/.test(link.go.headers.get("set-cookie") ?? ""));
  check("web: /go sends to 1Keep with code + S256 + state + nonce", link.authorize.origin === s.issuer && link.authorize.searchParams.get("code_challenge_method") === "S256" && !!link.authorize.searchParams.get("state") && !!link.authorize.searchParams.get("nonce") && link.authorize.searchParams.get("response_type") === "code");
  check("web: a link asks 1Keep for a fresh sign-in (prompt=login, max_age=0)", link.authorize.searchParams.get("prompt") === "login" && link.authorize.searchParams.get("max_age") === "0");
  check("web: /go works once", (await fetch(link.url, { redirect: "manual" })).status === 400);
  const linkApproval = await approve(s, await txnFor(s, link.authorize), key);
  check("1Keep approved the link sign-in", linkApproval.status === 200, JSON.stringify(linkApproval.body));
  const callbackUrl: string = linkApproval.body.redirect;
  check("callback without the browser's cookie is refused (no redirect)", (await fetch(callbackUrl, { redirect: "manual" })).status === 400);
  const cb = await fetch(callbackUrl, { redirect: "manual", headers: { cookie: link.cookie } });
  const back = cb.headers.get("location") ?? "";
  check("callback with the cookie returns to boop's /auth/1keep/done with a code in the fragment", cb.status === 302 && back.startsWith(`${WEB}/auth/1keep/done#code=`), `${cb.status} ${back.slice(0, 60)}`);
  check("callback clears the binding cookie", /Max-Age=0/.test(cb.headers.get("set-cookie") ?? ""));
  check("the same callback URL replayed is refused", (await fetch(callbackUrl, { redirect: "manual", headers: { cookie: link.cookie } })).status === 400);
  const linkCode = fragment(back).get("code")!;
  const bobRedeem = await redeem({ code: linkCode, verifier: link.verifier }, { authorization: `Bearer ${bobToken}` });
  check("another account can't redeem Alice's link", bobRedeem.status === 403, String(bobRedeem.status));
  // That used the code up; do the link again properly.
  const link2 = await webFlow("link", aliceToken);
  const cb2 = await fetch((await approve(s, await txnFor(s, link2.authorize), key)).body.redirect, { redirect: "manual", headers: { cookie: link2.cookie } });
  const r2 = await redeem({ code: fragment(cb2.headers.get("location")!).get("code"), verifier: link2.verifier }, { authorization: `Bearer ${aliceToken}` });
  const r2body = await r2.json() as Loose;
  check("Alice links her 1Keep from her own session", r2.status === 200 && r2body.status === "linked", JSON.stringify(r2body));
  const status = await query("oneKeep:linkStatus", { authToken: aliceToken });
  check("Settings shows it linked", status.value?.linked === true && status.value?.enabled === true, JSON.stringify(status));
  check("Bob's account shows nothing linked", (await query("oneKeep:linkStatus", { authToken: bobToken })).value?.linked === false);

  // ---- native (iOS): sign in with that 1Keep -------------------------------
  setEnv("ONEKEEP_NATIVE", "true");
  const verifier = tok();
  const nb = await begin({ intent: "signin", platform: "ios", handoffChallenge: s256(verifier) }, { origin: "" });
  const { url: nativeUrl } = await nb.json() as { url: string };
  check("native: begin hands back the 1Keep authorize URL directly", new URL(nativeUrl).origin === s.issuer);
  check("sign-in doesn't force a fresh 1Keep sign-in", !new URL(nativeUrl).searchParams.has("prompt") && !new URL(nativeUrl).searchParams.has("max_age"));
  const nativeCb = await fetch((await approve(s, await txnFor(s, new URL(nativeUrl)), key)).body.redirect, { redirect: "manual" });
  const html = await nativeCb.text();
  const appUrl = /href="([^"]+)"/.exec(html)?.[1]?.replace(/&#38;/g, "&") ?? "";
  check("native: callback page links to https://boop.ad/auth/1keep/app#code=… (a tap, no auto-redirect)", nativeCb.status === 200 && appUrl.startsWith("https://boop.ad/auth/1keep/app#code=") && !/http-equiv="refresh"/i.test(html), appUrl.slice(0, 50));
  const nativeCode = fragment(appUrl).get("code")!;
  const wrong = await redeem({ code: nativeCode, verifier: tok() }, {}, false);
  check("redeem with someone else's verifier is refused", wrong.status === 400);
  check("…and used the code up", (await redeem({ code: nativeCode, verifier }, {}, false)).status === 400);

  async function nativeSignIn(k = key) {
    const v = tok();
    const { url } = await (await begin({ intent: "signin", platform: "android", handoffChallenge: s256(v) })).json() as { url: string };
    const page = await (await fetch((await approve(s, await txnFor(s, new URL(url)), k)).body.redirect, { redirect: "manual" })).text();
    const target = /href="([^"]+)"/.exec(page)![1]!.replace(/&#38;/g, "&");
    return redeem({ code: fragment(target).get("code"), verifier: v }, {}, false);
  }
  const signed = await nativeSignIn();
  const signedBody = await signed.json() as Loose;
  check("native: Alice signs in with 1Keep", signed.status === 200 && signedBody.status === "signed-in" && signedBody.user?.turnkeySubOrgId === alice.org, JSON.stringify(signedBody).slice(0, 200));
  check("the new session works", (await query("oneKeep:linkStatus", { authToken: signedBody.token })).value?.linked === true);
  const claims = JSON.parse(Buffer.from(signedBody.token.split(".")[1], "base64url").toString());
  check("a native session is the phone kind, with a one-year expiry", claims.sessionType === "mobile" && claims.exp - claims.iat === 365 * 24 * 60 * 60);

  // ---- an unlinked 1Keep finds no account, whatever its email --------------
  const stranger = await newKey();
  await createAccount(s, stranger);
  const unlinked = await (await nativeSignIn(stranger)).json() as Loose;
  check("an unlinked 1Keep is told to sign in with email and link (no account found or made)", unlinked.status === "unlinked", JSON.stringify(unlinked));

  // ---- an account that never finished setup (no DID) gets no session --------
  const carol = { org: `it-carol-${runId}`, email: `carol-${runId}@example.test` };
  convex("run", "auth:upsertUserInternal", JSON.stringify({ turnkeySubOrgId: carol.org, email: carol.email }));
  const carolToken = sessionJwt(carol.org, carol.email);
  await mutation("actorSession:establish", { authToken: carolToken });
  const carolKey = await newKey();
  await createAccount(s, carolKey);
  const cv = tok();
  const cl = await (await begin({ intent: "link", platform: "android", handoffChallenge: s256(cv) }, { authorization: `Bearer ${carolToken}` })).json() as { url: string };
  check("native: a link asks 1Keep for a fresh sign-in too", new URL(cl.url).searchParams.get("prompt") === "login");
  const clPage = await (await fetch((await approve(s, await txnFor(s, new URL(cl.url)), carolKey)).body.redirect, { redirect: "manual" })).text();
  const clTarget = /href="([^"]+)"/.exec(clPage)![1]!.replace(/&#38;/g, "&");
  const clBody = await (await redeem({ code: fragment(clTarget).get("code"), verifier: cv }, { authorization: `Bearer ${carolToken}` }, false)).json() as Loose;
  check("a fresh 1Keep sign-in during the link passes the auth_time check (real 1Keep)", clBody.status === "linked", JSON.stringify(clBody));
  const carolSignIn = await nativeSignIn(carolKey);
  const carolBody = await carolSignIn.json() as Loose;
  check("an account with no DID gets no session from 1Keep", carolSignIn.status === 400 && !carolBody.token && /Finish setting up/.test(carolBody.error ?? ""), JSON.stringify(carolBody));

  // ---- web sign-in, cancel, tampered iss ------------------------------------
  const ws = await webFlow("signin");
  const wsCb = await fetch((await approve(s, await txnFor(s, ws.authorize), key)).body.redirect, { redirect: "manual", headers: { cookie: ws.cookie } });
  const wsRes = await redeem({ code: fragment(wsCb.headers.get("location")!).get("code"), verifier: ws.verifier });
  const wsBody = await wsRes.json() as Loose;
  check("web: Alice signs in with 1Keep and gets boop's session cookie", wsBody.status === "signed-in" && /auth_token=/.test(wsRes.headers.get("set-cookie") ?? ""));
  check("web: CORS allows only boop's origin, with credentials", wsRes.headers.get("access-control-allow-origin") === WEB && wsRes.headers.get("access-control-allow-credentials") === "true");

  const capBegin = await begin({ intent: "signin", platform: "ios", handoffChallenge: s256(tok()) }, { origin: "capacitor://localhost" });
  check("native begin from the app's WebView origin works, with no CORS grant", capBegin.status === 200 && capBegin.headers.get("access-control-allow-origin") === null);
  const wx = await webFlow("signin");
  const wxCb = await fetch((await approve(s, await txnFor(s, wx.authorize), key)).body.redirect, { redirect: "manual", headers: { cookie: wx.cookie } });
  const wxRes = await redeem({ code: fragment(wxCb.headers.get("location")!).get("code"), verifier: wx.verifier }, { origin: "https://localhost" });
  check("a web flow redeemed from a localhost WebView origin is refused, no cookie", wxRes.status === 403 && !wxRes.headers.get("set-cookie"));
  const nativeNoCookie = await nativeSignIn();
  check("native sign-in sets no web cookie", nativeNoCookie.status === 200 && !nativeNoCookie.headers.get("set-cookie"));

  const cancel = await webFlow("signin");
  const state = cancel.authorize.searchParams.get("state")!;
  const cancelled = await fetch(`${SITE}/auth/1keep/callback?state=${state}&error=access_denied&iss=${encodeURIComponent(s.issuer)}`, { redirect: "manual", headers: { cookie: cancel.cookie } });
  check("cancel at 1Keep returns to boop with #error=cancelled", (cancelled.headers.get("location") ?? "").endsWith("#error=cancelled"));

  const forged = await webFlow("signin");
  const forgedApproval = new URL((await approve(s, await txnFor(s, forged.authorize), key)).body.redirect);
  forgedApproval.searchParams.set("iss", "https://evil.example");
  const forgedCb = await fetch(forgedApproval, { redirect: "manual", headers: { cookie: forged.cookie } });
  check("a callback with the wrong iss (RFC 9207) fails", (forgedCb.headers.get("location") ?? "").endsWith("#error=failed"));

  // ---- unlink --------------------------------------------------------------
  await mutation("oneKeep:unlink", { authToken: aliceToken });
  const after = await (await nativeSignIn()).json() as Loose;
  check("after unlinking, that 1Keep no longer signs in", after.status === "unlinked", JSON.stringify(after));
} catch (error) {
  check("run completed", false, error instanceof Error ? error.message : String(error));
} finally {
  s.stop();
  try { setEnv("ONEKEEP_SIGNIN", "false"); setEnv("ONEKEEP_NATIVE", "false"); } catch { /* backend going away */ }
}

const failed = results.filter(r => !r[1]);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
