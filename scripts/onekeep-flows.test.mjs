// Sign in with 1Keep (docs/1keep-signin.md): the flow and link rules in
// convex/oneKeep.ts, against the real handlers over an in-memory database.
// Accounts are found only by (iss, sub); a link is made only by the same
// signed-in session that started it; every step and code works once.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { pathToFileURL } from 'node:url';
import { createHash, randomBytes } from 'node:crypto';
import { SignJWT } from 'jose';
import { getFunctionName } from 'convex/server';
import { createAuthFixture } from './helpers/auth-fixture.mjs';

const ISSUER = 'https://1keep.test';
Object.assign(process.env, {
  ONEKEEP_SIGNIN: 'true', ONEKEEP_ISSUER: ISSUER, ONEKEEP_CLIENT_ID: 'boop', ONEKEEP_CLIENT_SECRET: 'x'.repeat(43),
  CONVEX_SITE_URL: 'https://site.test', ONEKEEP_WEB_ORIGINS: 'https://boop.test',
});

const outdir = 'tmp/onekeep-flows-test';
await build({
  entryPoints: ['convex/oneKeep.ts', 'convex/apiKeys.ts'], outdir, bundle: true, platform: 'node', format: 'esm',
  outExtension: { '.js': '.mjs' }, packages: 'external', logLevel: 'error',
});
const oneKeep = await import(pathToFileURL(`${process.cwd()}/${outdir}/oneKeep.mjs`));
const apiKeys = await import(pathToFileURL(`${process.cwd()}/${outdir}/apiKeys.mjs`));

const b64u = buf => Buffer.from(buf).toString('base64url');
const token = () => b64u(randomBytes(32));
const s256 = value => createHash('sha256').update(value).digest('base64url');
const hex = value => createHash('sha256').update(value).digest('hex');

const alice = await createAuthFixture('did:webvh:alice', { email: 'alice@example.test', displayName: 'Alice' });
const bob = await createAuthFixture('did:webvh:bob', { email: 'alice@example.test', displayName: 'Bob' });

/** A second, separate session for the same account. */
async function secondSession(fixture) {
  const expiresAt = (Math.floor(Date.now() / 1000) + 3600) * 1000;
  const authToken = await new SignJWT({ email: 'fixture@example.test', n: token() }).setProtectedHeader({ alg: 'HS256' })
    .setSubject(fixture.user.turnkeySubOrgId).setIssuer('originals-auth').setAudience('originals-api')
    .setIssuedAt().setExpirationTime(expiresAt / 1000).sign(new TextEncoder().encode(process.env.JWT_SECRET));
  return { authToken, accessSession: { _id: `session-2-${fixture.user.did}`, tokenHash: hex(authToken), subject: fixture.user.turnkeySubOrgId, expiresAt } };
}
const alice2 = await secondSession(alice);

function fixture() {
  const tables = {
    users: [alice.user, bob.user].map(u => ({ ...u })),
    accessSessions: [alice.accessSession, bob.accessSession, alice2.accessSession].map(s => ({ ...s })),
    oneKeepFlows: [], oneKeepLinks: [], agentApiKeys: [],
  };
  let next = 0;
  const locate = id => { for (const rows of Object.values(tables)) { const row = rows.find(r => r._id === id); if (row) return [rows, row]; } return []; };
  const query = table => {
    const tests = [];
    const q = {
      withIndex: (_name, fn) => {
        const b = {
          eq: (k, v) => { tests.push(r => r[k] === v); return b; },
          lt: (k, v) => { tests.push(r => r[k] < v); return b; },
        };
        fn?.(b); return q;
      },
      collect: async () => tables[table].filter(r => tests.every(t => t(r))),
      take: async n => (await q.collect()).slice(0, n),
      first: async () => (await q.collect())[0] ?? null,
    };
    return q;
  };
  const scheduled = [];
  const ctx = {
    scheduler: { runAfter: async (ms, ref, args) => { scheduled.push([ms, getFunctionName(ref), args]); }, runAt: async () => {} },
    db: {
      query,
      get: async id => locate(id)[1] ?? null,
      insert: async (table, value) => { const _id = `${table}:${++next}`; tables[table].push({ _id, ...value }); return _id; },
      patch: async (id, value) => { Object.assign(locate(id)[1], value); },
      delete: async id => { const [rows, row] = locate(id); rows.splice(rows.indexOf(row), 1); },
    },
  };
  return { ctx, tables, scheduled };
}

const call = (fn, ctx, args) => fn._handler(ctx, args);

/**
 * Run a flow up to the point where the app holds a one-time code. Returns the
 * code's hash (what redeem looks up) and the app's verifier.
 */
async function returnedFlow(ctx, { intent = 'signin', platform = 'ios', authToken, sub = 'pairwise-1', iss = ISSUER } = {}) {
  const verifier = token();
  const flow = { flowId: token(), state: token(), nonce: token(), codeVerifier: token() };
  const created = await call(oneKeep.createFlowInternal, ctx, {
    ...flow, handoffChallenge: s256(verifier), intent, platform,
    returnTo: platform === 'web' ? 'https://boop.test/auth/1keep/done' : 'https://boop.ad/auth/1keep/app',
    authToken, started: platform !== 'web',
  });
  if (!created.ok) return { created };
  let bindingHash;
  if (platform === 'web') {
    bindingHash = s256(`${flow.flowId}.${token()}`);
    assert.ok(await call(oneKeep.startFlowInternal, ctx, { flowId: flow.flowId, bindingHash }));
  }
  const claim = await call(oneKeep.claimCallbackInternal, ctx, { state: flow.state, bindingHash });
  assert.equal(claim.ok, true, JSON.stringify(claim));
  const handoffHash = s256(token());
  await call(oneKeep.finishCallbackInternal, ctx, { flowId: flow.flowId, iss, sub, handoffHash });
  return { created, flow, verifier, handoffHash };
}

const redeem = (ctx, f, authToken, verifier = f.verifier) => call(oneKeep.redeemInternal, ctx, { handoffHash: f.handoffHash, verifier, authToken });

test('a 1Keep that is not linked signs in to nothing, even when an account has a matching email', async () => {
  const { ctx, tables } = fixture();
  const f = await returnedFlow(ctx);
  assert.deepEqual(await redeem(ctx, f), { kind: 'unlinked' });
  assert.equal(tables.oneKeepLinks.length, 0);
});

test('link from the signed-in session, then sign in with that 1Keep', async () => {
  const { ctx, tables } = fixture();
  const link = await returnedFlow(ctx, { intent: 'link', platform: 'web', authToken: alice.authToken });
  assert.deepEqual(await redeem(ctx, link, alice.authToken), { kind: 'linked' });
  assert.deepEqual(tables.oneKeepLinks.map(l => [l.iss, l.sub, l.userId]), [[ISSUER, 'pairwise-1', alice.user._id]]);

  const signin = await returnedFlow(ctx, { platform: 'android' });
  const result = await redeem(ctx, signin);
  assert.equal(result.kind, 'signin');
  assert.equal(result.turnkeySubOrgId, alice.user.turnkeySubOrgId);
  assert.equal(result.platform, 'android');
});

test('a link cannot start without a session', async () => {
  const { ctx } = fixture();
  const { created } = await returnedFlow(ctx, { intent: 'link' });
  assert.equal(created.ok, false);
  assert.equal(created.status, 401);
});

test('a link redeemed by another account, or another session of the same account, is refused', async () => {
  for (const other of [bob.authToken, alice2.authToken, undefined]) {
    const { ctx, tables } = fixture();
    const f = await returnedFlow(ctx, { intent: 'link', authToken: alice.authToken });
    const result = await redeem(ctx, f, other);
    assert.equal(result.kind, 'error');
    assert.ok([401, 403].includes(result.status), JSON.stringify(result));
    assert.equal(tables.oneKeepLinks.length, 0);
  }
});

test('the app must hold the verifier, and a code works once', async () => {
  const { ctx } = fixture();
  const f = await returnedFlow(ctx);
  const wrong = await redeem(ctx, f, undefined, token());
  assert.equal(wrong.kind, 'error');
  assert.match(wrong.error, /started somewhere else/);
  // Used up by the failed try: the right verifier no longer helps.
  assert.equal((await redeem(ctx, f)).kind, 'error');
});

test('a web callback must come back to the browser that started it, and only once', async () => {
  const { ctx } = fixture();
  const verifier = token();
  const flow = { flowId: token(), state: token(), nonce: token(), codeVerifier: token() };
  await call(oneKeep.createFlowInternal, ctx, { ...flow, handoffChallenge: s256(verifier), intent: 'signin', platform: 'web', returnTo: 'https://boop.test/auth/1keep/done', started: false });
  // Not started (no /go): no callback.
  assert.deepEqual(await call(oneKeep.claimCallbackInternal, ctx, { state: flow.state }), { ok: false, reason: 'used' });
  const bindingHash = s256('cookie');
  assert.ok(await call(oneKeep.startFlowInternal, ctx, { flowId: flow.flowId, bindingHash }));
  assert.equal(await call(oneKeep.startFlowInternal, ctx, { flowId: flow.flowId, bindingHash: s256('again') }), null, '/go works once');
  assert.deepEqual(await call(oneKeep.claimCallbackInternal, ctx, { state: flow.state }), { ok: false, reason: 'browser' });
  assert.deepEqual(await call(oneKeep.claimCallbackInternal, ctx, { state: flow.state, bindingHash: s256('other') }), { ok: false, reason: 'browser' });
  assert.equal((await call(oneKeep.claimCallbackInternal, ctx, { state: flow.state, bindingHash })).ok, true, 'a mismatch did not burn the flow');
  assert.deepEqual(await call(oneKeep.claimCallbackInternal, ctx, { state: flow.state, bindingHash }), { ok: false, reason: 'used' });
});

test('a native flow cannot be sent through /go', async () => {
  const { ctx } = fixture();
  const flow = { flowId: token(), state: token(), nonce: token(), codeVerifier: token() };
  await call(oneKeep.createFlowInternal, ctx, { ...flow, handoffChallenge: s256(token()), intent: 'signin', platform: 'ios', returnTo: 'https://boop.ad/auth/1keep/app', started: true });
  assert.equal(await call(oneKeep.startFlowInternal, ctx, { flowId: flow.flowId, bindingHash: s256('x') }), null);
});

test('one 1Keep per account, and one account per 1Keep', async () => {
  const { ctx, tables } = fixture();
  assert.equal((await redeem(ctx, await returnedFlow(ctx, { intent: 'link', authToken: alice.authToken }), alice.authToken)).kind, 'linked');
  // Same 1Keep, same account: idempotent.
  assert.equal((await redeem(ctx, await returnedFlow(ctx, { intent: 'link', authToken: bob.authToken, sub: 'bob-1' }), bob.authToken)).kind, 'linked');
  // Alice already has one: refused at the start.
  const again = await returnedFlow(ctx, { intent: 'link', authToken: alice.authToken, sub: 'another' });
  assert.equal(again.created.status, 409);
  // Bob unlinks, then tries Alice's 1Keep: refused.
  await call(oneKeep.unlink, ctx, { authToken: bob.authToken });
  const stolen = await returnedFlow(ctx, { intent: 'link', authToken: bob.authToken, sub: 'pairwise-1' });
  const result = await redeem(ctx, stolen, bob.authToken);
  assert.equal(result.status, 409);
  assert.deepEqual(tables.oneKeepLinks.map(l => l.userId), [alice.user._id]);
});

test('a code from another issuer, or after the handoff expired, is refused', async () => {
  const { ctx, tables } = fixture();
  await redeem(ctx, await returnedFlow(ctx, { intent: 'link', authToken: alice.authToken }), alice.authToken);
  const other = await returnedFlow(ctx, { iss: 'https://other-1keep.test' });
  assert.equal((await redeem(ctx, other)).kind, 'error');
  const late = await returnedFlow(ctx);
  tables.oneKeepFlows.find(f => f.handoffHash === late.handoffHash).expiresAt = Date.now() - 1;
  assert.equal((await redeem(ctx, late)).kind, 'error');
});

test('an account being deleted cannot be signed in to', async () => {
  const { ctx, tables } = fixture();
  await redeem(ctx, await returnedFlow(ctx, { intent: 'link', authToken: alice.authToken }), alice.authToken);
  tables.users.find(u => u._id === alice.user._id).deletionRequestedAt = Date.now();
  assert.equal((await redeem(ctx, await returnedFlow(ctx))).kind, 'error');
});

test('Settings: status and unlink need the session', async () => {
  const { ctx, tables } = fixture();
  await assert.rejects(call(oneKeep.linkStatus, ctx, {}), /Authentication required/);
  await assert.rejects(call(oneKeep.unlink, ctx, {}), /Authentication required/);
  assert.equal((await call(oneKeep.linkStatus, ctx, { authToken: alice.authToken })).linked, false);
  await redeem(ctx, await returnedFlow(ctx, { intent: 'link', authToken: alice.authToken }), alice.authToken);
  assert.deepEqual(Object.keys(await call(oneKeep.linkStatus, ctx, { authToken: alice.authToken })).sort(), ['enabled', 'linked', 'linkedAt', 'unlinkEffects']);
  assert.equal((await call(oneKeep.linkStatus, ctx, { authToken: alice.authToken })).linked, true);
  // Bob's unlink leaves Alice's link alone.
  await call(oneKeep.unlink, ctx, { authToken: bob.authToken });
  assert.equal(tables.oneKeepLinks.length, 1);
  await call(oneKeep.unlink, ctx, { authToken: alice.authToken });
  assert.equal(tables.oneKeepLinks.length, 0);
});

test('expired flows are cleaned up', async () => {
  const { ctx, tables } = fixture();
  await returnedFlow(ctx);
  tables.oneKeepFlows[0].expiresAt = Date.now() - 1;
  assert.equal(await call(oneKeep.cleanupExpiredFlows, ctx, {}), 1);
  assert.equal(tables.oneKeepFlows.length, 0);
});

test('a full cleanup batch schedules another run straight away', async () => {
  const { ctx, tables } = fixture();
  const scheduled = [];
  ctx.scheduler = { runAfter: async (ms, ref, args) => { scheduled.push([ms, getFunctionName(ref), args]); } };
  const old = Date.now() - 1;
  for (let i = 0; i < oneKeep.CLEANUP_BATCH + 5; i++) tables.oneKeepFlows.push({ _id: `oneKeepFlows:old-${i}`, expiresAt: old });
  assert.equal(await call(oneKeep.cleanupExpiredFlows, ctx, {}), oneKeep.CLEANUP_BATCH);
  assert.deepEqual(scheduled, [[0, 'oneKeep:cleanupExpiredFlows', {}]]);
  assert.equal(await call(oneKeep.cleanupExpiredFlows, ctx, {}), 5);
  assert.equal(scheduled.length, 1, 'a partial batch is the last');
  assert.equal(tables.oneKeepFlows.length, 0);
});

test('an account without a DID gets no session from 1Keep', async () => {
  const { ctx, tables } = fixture();
  await redeem(ctx, await returnedFlow(ctx, { intent: 'link', authToken: alice.authToken }), alice.authToken);
  delete tables.users.find(u => u._id === alice.user._id).did;
  const result = await redeem(ctx, await returnedFlow(ctx));
  assert.equal(result.kind, 'error');
  assert.match(result.error, /Finish setting up/);
});

test('a link made under an earlier issuer is not shown as linked, and linking again replaces it', async () => {
  const { ctx, tables } = fixture();
  tables.oneKeepLinks.push({ _id: 'oneKeepLinks:old', iss: 'https://old-1keep.test', sub: 'old-sub', userId: alice.user._id, linkedAt: 1 });
  const status = await call(oneKeep.linkStatus, ctx, { authToken: alice.authToken });
  assert.equal(status.linked, false);
  assert.equal(status.linkedAt, null);
  // Not blocked as "already has a 1Keep".
  const link = await returnedFlow(ctx, { intent: 'link', authToken: alice.authToken });
  assert.equal(link.created.ok, true);
  assert.deepEqual(await redeem(ctx, link, alice.authToken), { kind: 'linked' });
  assert.deepEqual(tables.oneKeepLinks.map(l => [l.iss, l.sub]), [[ISSUER, 'pairwise-1']]);
  assert.equal((await call(oneKeep.linkStatus, ctx, { authToken: alice.authToken })).linked, true);
});

test('a flow claimed at the callback reports its intent and start, for the link auth_time check', async () => {
  const { ctx, tables } = fixture();
  const flow = { flowId: token(), state: token(), nonce: token(), codeVerifier: token() };
  await call(oneKeep.createFlowInternal, ctx, { ...flow, handoffChallenge: s256(token()), intent: 'link', platform: 'ios', returnTo: 'https://boop.ad/auth/1keep/app', authToken: alice.authToken, started: true });
  const claim = await call(oneKeep.claimCallbackInternal, ctx, { state: flow.state });
  assert.equal(claim.intent, 'link');
  assert.equal(claim.startedAt, tables.oneKeepFlows[0].createdAt);
});

test('a new link emails the account once; sign-in, a repeat link and refused links send nothing', async () => {
  const { ctx, tables, scheduled } = fixture();
  // Two link flows for the same 1Keep started before either finished (two tabs).
  const link = await returnedFlow(ctx, { intent: 'link', platform: 'web', authToken: alice.authToken });
  const again = await returnedFlow(ctx, { intent: 'link', authToken: alice.authToken });
  assert.deepEqual(await redeem(ctx, link, alice.authToken), { kind: 'linked' });
  const linkedAt = tables.oneKeepLinks[0].linkedAt;
  assert.deepEqual(scheduled, [[0, 'oneKeepMail:sendLinkNotice', { userId: alice.user._id, linkedAt }]]);

  // The second one finds it already linked to this account: no second email.
  assert.deepEqual(await redeem(ctx, again, alice.authToken), { kind: 'linked' });
  // A new link flow can't start while it is linked.
  assert.equal((await returnedFlow(ctx, { intent: 'link', authToken: alice.authToken })).created.status, 409);
  // Signing in with it sends nothing either.
  assert.equal((await redeem(ctx, await returnedFlow(ctx))).kind, 'signin');
  // The same 1Keep tried on another account: refused, nothing sent.
  const other = await returnedFlow(ctx, { intent: 'link', authToken: bob.authToken });
  assert.equal((await redeem(ctx, other, bob.authToken)).status, 409);
  assert.equal(scheduled.length, 1);
});

test('a link redeemed by the wrong session sends no email', async () => {
  const { ctx, scheduled } = fixture();
  const f = await returnedFlow(ctx, { intent: 'link', authToken: alice.authToken });
  assert.equal((await redeem(ctx, f, alice2.authToken)).kind, 'error');
  assert.deepEqual(scheduled, []);
});

/** A fresh token for an account, as createAuthToken would issue on a 1Keep sign-in. */
async function issuedToken(fixture) {
  return new SignJWT({ email: 'fixture@example.test', n: token(), sessionType: 'mobile_persistent' }).setProtectedHeader({ alg: 'HS256' })
    .setSubject(fixture.user.turnkeySubOrgId).setIssuer('originals-auth').setAudience('originals-api')
    .setIssuedAt().setJti(token()).sign(new TextEncoder().encode(process.env.JWT_SECRET));
}

async function linkAndSignIn(ctx) {
  await redeem(ctx, await returnedFlow(ctx, { intent: 'link', authToken: alice.authToken }), alice.authToken);
  const signin = await redeem(ctx, await returnedFlow(ctx, { platform: 'android' }));
  assert.equal(signin.kind, 'signin');
  const authToken = await issuedToken(alice);
  await call(oneKeep.establishSessionInternal, ctx, { authToken, linkId: signin.linkId });
  return { signin, authToken };
}

test('a 1Keep sign-in session is tagged with its link, and unlinking revokes it but not email sessions', async () => {
  const { ctx, tables } = fixture();
  const { signin, authToken } = await linkAndSignIn(ctx);
  const tagged = tables.accessSessions.filter(s => s.oneKeepLinkId === signin.linkId);
  assert.equal(tagged.length, 1);
  assert.equal(tagged[0].tokenHash, hex(authToken));
  assert.equal(tagged[0].revokedAt, undefined);

  await call(oneKeep.unlink, ctx, { authToken: alice.authToken });
  assert.equal(tables.oneKeepLinks.length, 0);
  assert.equal(typeof tagged[0].revokedAt, 'number', 'the 1Keep session is revoked');
  const others = tables.accessSessions.filter(s => s.oneKeepLinkId === undefined);
  assert.ok(others.length >= 3);
  for (const s of others) assert.equal(s.revokedAt, undefined, 'email sessions stay signed in');
  // The revoked token no longer works.
  await assert.rejects(call(oneKeep.linkStatus, ctx, { authToken }), /restore your session/);
});

test('a sign-in racing an unlink gets no session', async () => {
  const { ctx, tables } = fixture();
  await redeem(ctx, await returnedFlow(ctx, { intent: 'link', authToken: alice.authToken }), alice.authToken);
  const signin = await redeem(ctx, await returnedFlow(ctx));
  await call(oneKeep.unlink, ctx, { authToken: alice.authToken });
  const before = tables.accessSessions.length;
  // Not a throw: the HTTP layer answers 401 for this and 503 for a real error.
  assert.deepEqual(await call(oneKeep.establishSessionInternal, ctx, { authToken: await issuedToken(alice), linkId: signin.linkId }), { ok: false, reason: 'unlinked' });
  assert.equal(tables.accessSessions.length, before);
});

test("a 1Keep session for another account's token is refused", async () => {
  const { ctx, tables } = fixture();
  await redeem(ctx, await returnedFlow(ctx, { intent: 'link', authToken: alice.authToken }), alice.authToken);
  const signin = await redeem(ctx, await returnedFlow(ctx));
  const before = tables.accessSessions.length;
  // 401 at the HTTP layer, not 503: retrying can't fix it. Nothing is recorded.
  assert.deepEqual(await call(oneKeep.establishSessionInternal, ctx, { authToken: await issuedToken(bob), linkId: signin.linkId }), { ok: false, reason: 'mismatch' });
  assert.equal(tables.accessSessions.length, before);
});

test("replacing a link made under an earlier issuer revokes that link's sessions", async () => {
  const { ctx, tables } = fixture();
  tables.oneKeepLinks.push({ _id: 'oneKeepLinks:old', iss: 'https://old-1keep.test', sub: 'old-sub', userId: alice.user._id, linkedAt: 1, linkedBySessionId: alice2.accessSession._id });
  tables.accessSessions.push({ _id: 'accessSessions:old', tokenHash: 'h', subject: alice.user.turnkeySubOrgId, oneKeepLinkId: 'oneKeepLinks:old' });
  tables.agentApiKeys.push({ _id: 'agentApiKeys:old-linker', ownerDid: alice.user.did, keyHash: 'o', prefix: 'o', label: 'old-linker', scopes: [], createdAt: 2, accessSessionId: alice2.accessSession._id });
  assert.deepEqual(await redeem(ctx, await returnedFlow(ctx, { intent: 'link', authToken: alice.authToken }), alice.authToken), { kind: 'linked' });
  assert.equal(typeof tables.accessSessions.find(s => s._id === 'accessSessions:old').revokedAt, 'number');
  // Nobody pressed Unlink: the device that made the old link, and its keys, stay.
  assert.equal(tables.accessSessions.find(s => s._id === alice2.accessSession._id).revokedAt, undefined);
  assert.equal(tables.agentApiKeys.find(k => k.label === 'old-linker').revokedAt, undefined);
});

const makeKey = (ctx, authToken, label) => call(apiKeys.createKey, ctx, {
  authToken, ownerDid: alice.user.did, keyHash: hex(label), prefix: label.slice(0, 12), label, scopes: ['lists:read'],
});

test('API keys record the session and 1Keep link they were made from', async () => {
  const { ctx, tables } = fixture();
  const { signin, authToken } = await linkAndSignIn(ctx);
  await makeKey(ctx, authToken, 'from-1keep');
  await makeKey(ctx, alice2.authToken, 'from-email');
  const [fromOneKeep, fromEmail] = tables.agentApiKeys;
  assert.equal(fromOneKeep.oneKeepLinkId, signin.linkId);
  assert.equal(fromOneKeep.accessSessionId, tables.accessSessions.find(s => s.tokenHash === hex(authToken))._id);
  assert.equal(fromEmail.oneKeepLinkId, undefined);
  assert.equal(fromEmail.accessSessionId, alice2.accessSession._id);
  // Another account's DID can't be claimed with this session.
  await assert.rejects(call(apiKeys.createKey, ctx, {
    authToken, ownerDid: bob.user.did, keyHash: 'x', prefix: 'x', label: 'x', scopes: ['lists:read'],
  }), /Authentication required/);
});

test("unlinking from another session signs out the session that linked, and revokes the keys the link's sessions made", async () => {
  const { ctx, tables } = fixture();
  // alice (session 1) links and signs in with 1Keep; alice2 is the owner's other sign-in.
  const { authToken } = await linkAndSignIn(ctx);
  await makeKey(ctx, authToken, 'from-1keep');
  await makeKey(ctx, alice.authToken, 'from-linker');
  await makeKey(ctx, alice2.authToken, 'from-owner');
  tables.agentApiKeys.push({ _id: 'agentApiKeys:legacy', ownerDid: alice.user.did, keyHash: 'l', prefix: 'l', label: 'legacy', scopes: [], createdAt: 1 });
  // A key the linking session made before it linked: predates the link, so it stays.
  tables.agentApiKeys.push({ _id: 'agentApiKeys:pre', ownerDid: alice.user.did, keyHash: 'p', prefix: 'p', label: 'linker-before-link', scopes: [], createdAt: 1, accessSessionId: alice.accessSession._id });

  // Settings previews exactly this before the confirmation.
  assert.deepEqual((await call(oneKeep.linkStatus, ctx, { authToken: alice2.authToken })).unlinkEffects, { oneKeepSessions: 1, signsOutLinker: true, signsOutHere: false, apiKeys: 2 });
  assert.deepEqual((await call(oneKeep.linkStatus, ctx, { authToken: alice.authToken })).unlinkEffects, { oneKeepSessions: 1, signsOutLinker: false, signsOutHere: false, apiKeys: 1 });

  await call(oneKeep.unlink, ctx, { authToken: alice2.authToken });
  const session = id => tables.accessSessions.find(s => s._id === id);
  const key = label => tables.agentApiKeys.find(k => k.label === label);
  assert.equal(typeof session(alice.accessSession._id).revokedAt, 'number', 'the session that linked is signed out');
  assert.equal(session(alice2.accessSession._id).revokedAt, undefined, 'the session unlinking stays');
  assert.equal(session(bob.accessSession._id).revokedAt, undefined);
  assert.equal(typeof key('from-1keep').revokedAt, 'number');
  assert.equal(typeof key('from-linker').revokedAt, 'number');
  assert.equal(key('from-owner').revokedAt, undefined);
  assert.equal(key('legacy').revokedAt, undefined);
  assert.equal(key('linker-before-link').revokedAt, undefined);
  // A revoked session can't make a new key afterwards.
  await assert.rejects(makeKey(ctx, authToken, 'late'), /restore your session/);
  await assert.rejects(makeKey(ctx, alice.authToken, 'late2'), /restore your session/);
});

test('unlinking from the session that made the link keeps that session and its keys', async () => {
  const { ctx, tables } = fixture();
  const { authToken } = await linkAndSignIn(ctx);
  await makeKey(ctx, authToken, 'from-1keep');
  await makeKey(ctx, alice.authToken, 'from-linker');
  await call(oneKeep.unlink, ctx, { authToken: alice.authToken });
  assert.equal(tables.accessSessions.find(s => s._id === alice.accessSession._id).revokedAt, undefined);
  assert.equal(tables.agentApiKeys.find(k => k.label === 'from-linker').revokedAt, undefined);
  assert.equal(typeof tables.agentApiKeys.find(k => k.label === 'from-1keep').revokedAt, 'number');
});

test('unlinking from a device that signed in with 1Keep says it signs you out here, and does', async () => {
  const { ctx, tables } = fixture();
  const { authToken } = await linkAndSignIn(ctx);
  assert.deepEqual((await call(oneKeep.linkStatus, ctx, { authToken })).unlinkEffects,
    { oneKeepSessions: 0, signsOutLinker: true, signsOutHere: true, apiKeys: 0 });
  await call(oneKeep.unlink, ctx, { authToken });
  assert.equal(typeof tables.accessSessions.find(s => s.tokenHash === hex(authToken)).revokedAt, 'number');
  await assert.rejects(call(oneKeep.linkStatus, ctx, { authToken }), /restore your session/);
});
