// Sign in with 1Keep (docs/1keep-signin.md): the HTTP handlers in
// convex/oneKeepHttp.ts, run for real over an in-memory database and a small
// in-process 1Keep. These cover what the handlers decide on their own:
//   - a link asks 1Keep for a fresh sign-in and refuses an old one (auth_time),
//     so a 1Keep session left on a shared computer can't be linked;
//   - sign-in is unchanged and may use an existing 1Keep session;
//   - the apps can't start a flow until ONEKEEP_NATIVE is on.
// The callback cases use app flows: under bun the DOM test setup's Response hides
// Set-Cookie, so a web flow's binding cookie can't be carried here. The callback
// code is the same for both; scripts/onekeep-live-check.ts runs web end to end.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { pathToFileURL } from 'node:url';
import { createHash, randomBytes } from 'node:crypto';
import { SignJWT, exportJWK, generateKeyPair } from 'jose';
import { getFunctionName } from 'convex/server';
import { createAuthFixture } from './helpers/auth-fixture.mjs';

const ISSUER = 'https://1keep.test';
const SITE = 'https://site.test';
const WEB = 'https://boop.test';
Object.assign(process.env, {
  ONEKEEP_SIGNIN: 'true', ONEKEEP_ISSUER: ISSUER, ONEKEEP_CLIENT_ID: 'boop', ONEKEEP_CLIENT_SECRET: 'x'.repeat(43),
  CONVEX_SITE_URL: SITE, ONEKEEP_WEB_ORIGINS: WEB,
});
delete process.env.ONEKEEP_NATIVE;

const outdir = 'tmp/onekeep-http-test';
await build({
  entryPoints: ['convex/oneKeep.ts', 'convex/oneKeepHttp.ts'], outdir, bundle: true, platform: 'node', format: 'esm',
  outExtension: { '.js': '.mjs' }, packages: 'external', logLevel: 'error',
});
const oneKeep = await import(pathToFileURL(`${process.cwd()}/${outdir}/oneKeep.mjs`));
const http = await import(pathToFileURL(`${process.cwd()}/${outdir}/oneKeepHttp.mjs`));

const token = () => Buffer.from(randomBytes(32)).toString('base64url');
const s256 = value => createHash('sha256').update(value).digest('base64url');
const nowS = () => Math.floor(Date.now() / 1000);

const alice = await createAuthFixture('did:webvh:alice', { email: 'alice@example.test', displayName: 'Alice' });

// ---------------------------------------------------------------------------
// A small 1Keep: discovery, JWKS and a token endpoint whose ID token claims each
// test sets (the nonce comes from the authorize URL the handler built).
// ---------------------------------------------------------------------------
const { privateKey, publicKey } = await generateKeyPair('RS256');
const jwk = { ...(await exportJWK(publicKey)), kid: 'k1', alg: 'RS256', use: 'sig' };
let nextToken = null; // { nonce, claims }

async function provider(req) {
  const url = new URL(req.url);
  if (url.pathname === '/.well-known/openid-configuration') {
    return Response.json({
      issuer: ISSUER, authorization_endpoint: `${ISSUER}/authorize`, token_endpoint: `${ISSUER}/token`, jwks_uri: `${ISSUER}/jwks`,
      code_challenge_methods_supported: ['S256'], id_token_signing_alg_values_supported: ['RS256'],
      authorization_response_iss_parameter_supported: true,
    });
  }
  if (url.pathname === '/jwks') return Response.json({ keys: [jwk] });
  if (url.pathname === '/token' && req.method === 'POST') {
    const idToken = await new SignJWT({ nonce: nextToken.nonce, ...nextToken.claims })
      .setProtectedHeader({ alg: 'RS256', kid: 'k1' }).setIssuer(ISSUER).setAudience('boop').setSubject('stranger-sub')
      .setIssuedAt().setExpirationTime('5m').sign(privateKey);
    return Response.json({ id_token: idToken, token_type: 'Bearer' });
  }
  return new Response('not found', { status: 404 });
}

/**
 * Run `fn` with this 1Keep as the network and the given ONEKEEP_NATIVE, then put
 * both back (bun runs every test file in one process).
 */
async function withOneKeep(fn, { native = false } = {}) {
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const req = new Request(input, init);
    if (new URL(req.url).origin !== ISSUER) throw new Error(`unexpected fetch ${req.url}`);
    return provider(req);
  };
  if (native) process.env.ONEKEEP_NATIVE = 'true'; else delete process.env.ONEKEEP_NATIVE;
  try { return await fn(); } finally {
    globalThis.fetch = realFetch;
    delete process.env.ONEKEEP_NATIVE;
  }
}

// ---------------------------------------------------------------------------
// Convex: an in-memory database, and runMutation dispatching to convex/oneKeep.ts.
// ---------------------------------------------------------------------------
function backend() {
  const tables = {
    users: [{ ...alice.user }], accessSessions: [{ ...alice.accessSession }], oneKeepFlows: [], oneKeepLinks: [],
  };
  let next = 0;
  const locate = id => { for (const rows of Object.values(tables)) { const row = rows.find(r => r._id === id); if (row) return [rows, row]; } return []; };
  const query = table => {
    const tests = [];
    const q = {
      withIndex: (_name, fn) => {
        const b = { eq: (k, v) => { tests.push(r => r[k] === v); return b; }, lt: (k, v) => { tests.push(r => r[k] < v); return b; } };
        fn?.(b); return q;
      },
      collect: async () => tables[table].filter(r => tests.every(t => t(r))),
      take: async n => (await q.collect()).slice(0, n),
      first: async () => (await q.collect())[0] ?? null,
    };
    return q;
  };
  const dbCtx = {
    db: {
      query,
      get: async id => locate(id)[1] ?? null,
      insert: async (table, value) => { const _id = `${table}:${++next}`; tables[table].push({ _id, ...value }); return _id; },
      patch: async (id, value) => { Object.assign(locate(id)[1], value); },
      delete: async id => { const [rows, row] = locate(id); rows.splice(rows.indexOf(row), 1); },
    },
  };
  const ctx = {
    runMutation: async (ref, args) => {
      const [file, name] = getFunctionName(ref).split(':');
      assert.equal(file, 'oneKeep', `unexpected mutation ${file}:${name}`);
      return oneKeep[name]._handler(dbCtx, args);
    },
  };
  return { ctx, tables };
}

const run = (action, ctx, request) => action._handler(ctx, request);

async function begin(ctx, { intent, platform, authToken }) {
  const verifier = token();
  const headers = { 'content-type': 'application/json' };
  if (platform === 'web') headers.origin = WEB;
  if (authToken) headers.authorization = `Bearer ${authToken}`;
  const res = await run(http.oneKeepBegin, ctx, new Request(`${SITE}/auth/1keep/begin`, {
    method: 'POST', headers,
    body: JSON.stringify({ intent, platform, handoffChallenge: s256(verifier), webOrigin: platform === 'web' ? WEB : undefined }),
  }));
  return { res, body: await res.json(), verifier };
}

/** begin → (/go for web) → the authorize URL, plus the browser's binding cookie. */
async function toAuthorize(ctx, opts) {
  const { res, body } = await begin(ctx, opts);
  assert.equal(res.status, 200, JSON.stringify(body));
  if (opts.platform !== 'web') return { authorize: new URL(body.url), cookie: undefined };
  const go = await run(http.oneKeepGo, ctx, new Request(body.url));
  assert.equal(go.status, 302);
  return { authorize: new URL(go.headers.get('location')) };
}

/**
 * 1Keep sends the browser back; the ID token carries `claims` (auth_time and so on).
 * App flows (no binding cookie, which the DOM test setup's Response would hide):
 * the answer is the "Open boop" page, whose link carries the result.
 */
async function callback(ctx, { authorize }, claims) {
  nextToken = { nonce: authorize.searchParams.get('nonce'), claims };
  const url = `${SITE}/auth/1keep/callback?code=c0de&iss=${encodeURIComponent(ISSUER)}&state=${authorize.searchParams.get('state')}`;
  const res = await run(http.oneKeepCallback, ctx, new Request(url));
  assert.equal(res.status, 200);
  const target = (await res.text()).match(/href="([^"]+)"/)[1].replace(/&#38;/g, '&');
  assert.ok(target.startsWith('https://boop.ad/auth/1keep/app#'), target);
  return new URLSearchParams(new URL(target).hash.slice(1));
}

test('a link asks 1Keep for a fresh sign-in; sign-in does not', () => withOneKeep(async () => {
  const { ctx } = backend();
  const link = await toAuthorize(ctx, { intent: 'link', platform: 'web', authToken: alice.authToken });
  assert.equal(link.authorize.searchParams.get('prompt'), 'login');
  assert.equal(link.authorize.searchParams.get('max_age'), '0');
  const signin = await toAuthorize(ctx, { intent: 'signin', platform: 'web' });
  assert.equal(signin.authorize.searchParams.has('prompt'), false);
  assert.equal(signin.authorize.searchParams.has('max_age'), false);
}));

test('the apps cannot start a flow until ONEKEEP_NATIVE is on, even with ONEKEEP_SIGNIN on', () => withOneKeep(async () => {
  const { ctx, tables } = backend();
  for (const platform of ['ios', 'android']) {
    for (const intent of ['signin', 'link']) {
      const { res, body } = await begin(ctx, { intent, platform, authToken: alice.authToken });
      assert.equal(res.status, 403, `${platform} ${intent}`);
      assert.match(body.error, /isn't available in the app/);
    }
  }
  assert.equal(tables.oneKeepFlows.length, 0);
  // Web is unaffected.
  assert.equal((await begin(ctx, { intent: 'signin', platform: 'web' })).res.status, 200);
}));

test('with ONEKEEP_NATIVE on, the apps can start a flow, and a link still asks for a fresh sign-in', () => withOneKeep(async () => {
  const { ctx } = backend();
  assert.equal((await toAuthorize(ctx, { intent: 'signin', platform: 'ios' })).authorize.origin, ISSUER);
  const link = await toAuthorize(ctx, { intent: 'link', platform: 'android', authToken: alice.authToken });
  assert.equal(link.authorize.searchParams.get('prompt'), 'login');
  assert.equal(link.authorize.searchParams.get('max_age'), '0');
}, { native: true }));

test('shared computer: a link with a 1Keep sign-in from before the flow is refused', () => withOneKeep(async () => {
  const { ctx, tables } = backend();
  const flow = await toAuthorize(ctx, { intent: 'link', platform: 'ios', authToken: alice.authToken });
  const back = await callback(ctx, flow, { auth_time: nowS() - 600 }); // the stranger signed in 10 minutes ago
  assert.equal(back.get('error'), 'failed');
  assert.equal(back.has('code'), false);
  assert.equal(tables.oneKeepFlows[0].status, 'done');
  assert.equal(tables.oneKeepLinks.length, 0);
}, { native: true }));

test('a link whose ID token has no auth_time is refused', () => withOneKeep(async () => {
  const { ctx } = backend();
  const flow = await toAuthorize(ctx, { intent: 'link', platform: 'android', authToken: alice.authToken });
  assert.equal((await callback(ctx, flow, {})).get('error'), 'failed');
}, { native: true }));

test('a link with a sign-in made during the flow (or within 10 s of its start) goes through', () => withOneKeep(async () => {
  for (const authTime of [() => nowS(), flowStart => Math.floor(flowStart / 1000) - 10]) {
    const { ctx, tables } = backend();
    const flow = await toAuthorize(ctx, { intent: 'link', platform: 'ios', authToken: alice.authToken });
    const back = await callback(ctx, flow, { auth_time: authTime(tables.oneKeepFlows[0].createdAt) });
    assert.match(back.get('code') ?? '', /^[A-Za-z0-9_-]{43}$/, back.toString());
  }
}, { native: true }));

test('sign-in is unchanged: an existing 1Keep session, or no auth_time, still returns a code', () => withOneKeep(async () => {
  for (const claims of [{ auth_time: nowS() - 86_400 }, {}]) {
    const { ctx } = backend();
    const flow = await toAuthorize(ctx, { intent: 'signin', platform: 'ios' });
    assert.match((await callback(ctx, flow, claims)).get('code') ?? '', /^[A-Za-z0-9_-]{43}$/);
  }
}, { native: true }));

// ---------------------------------------------------------------------------
// Redeem, after a good code: recording the session can fail two ways. Only an
// unlink is "no longer linked"; a server error is a 503 the app can retry.
// ---------------------------------------------------------------------------
function redeemCtx(establish) {
  const calls = [];
  return {
    calls,
    ctx: {
      runMutation: async (ref, args) => {
        const name = getFunctionName(ref);
        calls.push(name);
        if (name === 'oneKeep:redeemInternal') {
          return { kind: 'signin', userId: alice.user._id, linkId: 'oneKeepLinks:1', turnkeySubOrgId: alice.user.turnkeySubOrgId, email: 'alice@example.test', did: alice.user.did, displayName: 'Alice', platform: 'ios' };
        }
        if (name === 'oneKeep:establishSessionInternal') return establish();
        if (name === 'clientCapabilities:recordInternal') return null;
        if (name === 'rateLimits:checkAndIncrementInternal') return { allowed: true };
        throw new Error(`unexpected mutation ${name}`);
      },
      runAction: async () => ({ token: 'issued.jwt.token', cookieValue: 'c=1' }),
    },
  };
}
const redeemRequest = () => new Request(`${SITE}/auth/1keep/redeem`, {
  method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ code: token(), verifier: token() }),
});

test('redeem: a 1Keep unlinked mid-sign-in gets 401 "no longer linked" and no token', async () => {
  const { ctx } = redeemCtx(async () => ({ ok: false, reason: 'unlinked' }));
  const res = await run(http.oneKeepRedeem, ctx, redeemRequest());
  assert.equal(res.status, 401);
  const body = await res.json();
  assert.match(body.error, /no longer linked/);
  assert.equal(body.token, undefined);
});

test('redeem: a token for another account is a 401 that does not claim the 1Keep was unlinked', async () => {
  const { ctx } = redeemCtx(async () => ({ ok: false, reason: 'mismatch' }));
  const res = await run(http.oneKeepRedeem, ctx, redeemRequest());
  assert.equal(res.status, 401);
  const body = await res.json();
  assert.doesNotMatch(body.error, /no longer linked/);
  assert.equal(body.token, undefined);
});

test('redeem: a server error while recording the session is a 503, not "no longer linked"', async () => {
  const errors = [];
  const realError = console.error;
  console.error = (...a) => errors.push(a.join(' '));
  try {
    const { ctx } = redeemCtx(async () => { throw new Error('Transient database error'); });
    const res = await run(http.oneKeepRedeem, ctx, redeemRequest());
    assert.equal(res.status, 503);
    const body = await res.json();
    assert.doesNotMatch(body.error, /no longer linked|email code/);
    assert.equal(body.token, undefined);
    assert.ok(errors.some(e => e.includes('Transient database error')));
  } finally {
    console.error = realError;
  }
});

test('redeem: a recorded session signs in', async () => {
  const { ctx, calls } = redeemCtx(async () => ({ ok: true }));
  const res = await run(http.oneKeepRedeem, ctx, redeemRequest());
  assert.equal(res.status, 200);
  assert.equal((await res.json()).token, 'issued.jwt.token');
  assert.ok(calls.includes('oneKeep:establishSessionInternal'));
});
