// The email sent when a 1Keep is linked (convex/oneKeepMail.ts), and the Android
// App Link file the 1Keep return link depends on (docs/1keep-signin.md).
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { getFunctionName } from 'convex/server';

const outdir = 'tmp/onekeep-link-mail-test';
await build({
  entryPoints: ['convex/oneKeepMail.ts'], outdir, bundle: true, platform: 'node', format: 'esm',
  outExtension: { '.js': '.mjs' }, packages: 'external', logLevel: 'error',
});
const mail = await import(pathToFileURL(`${process.cwd()}/${outdir}/oneKeepMail.mjs`));

const userId = 'users:alice';
const linkedAt = Date.UTC(2026, 11, 13, 18, 30);
const fetchBefore = globalThis.fetch;
const keyBefore = process.env.RESEND_API_KEY;
afterEach(() => {
  globalThis.fetch = fetchBefore;
  if (keyBefore === undefined) delete process.env.RESEND_API_KEY; else process.env.RESEND_API_KEY = keyBefore;
});

function harness({ user = { _id: userId, email: 'alice@example.test', displayName: 'Alice”. boop support made this link “x' }, status = 200, throws = false } = {}) {
  const sent = [];
  const queries = [];
  const scheduled = [];
  globalThis.fetch = async (url, init) => {
    if (throws) throw new Error('network down for alice@example.test');
    sent.push({ url, init, body: JSON.parse(init.body) });
    return { ok: status >= 200 && status < 300, status };
  };
  const ctx = {
    runQuery: async (ref, args) => {
      queries.push([getFunctionName(ref), args]);
      return mail.linkNoticePayload._handler({ db: { get: async id => (user && id === user._id ? user : null) } }, args);
    },
    scheduler: { runAfter: async (ms, ref, args) => { scheduled.push([ms, getFunctionName(ref), args]); } },
  };
  return { ctx, sent, queries, scheduled };
}
const send = (ctx, attempt) => mail.sendLinkNotice._handler(ctx, { userId, linkedAt, ...(attempt === undefined ? {} : { attempt }) });

function quiet() {
  const logged = [];
  const { warn, error } = console;
  console.warn = (...a) => logged.push(a.join(' '));
  console.error = (...a) => logged.push(a.join(' '));
  return { logged, restore: () => { console.warn = warn; console.error = error; } };
}

test("sends one notice to the account's own address, with an idempotency key per link", async () => {
  process.env.RESEND_API_KEY = 're_test';
  const { ctx, sent, queries, scheduled } = harness();
  assert.equal(await send(ctx), 'sent');
  assert.deepEqual(queries, [['oneKeepMail:linkNoticePayload', { userId }]]);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].url, 'https://api.resend.com/emails');
  assert.equal(sent[0].body.to, 'alice@example.test');
  assert.equal(sent[0].body.from, 'brian@boop.ad');
  assert.equal(sent[0].body.subject, 'A 1Keep was linked to your boop account');
  assert.equal(sent[0].init.headers['Idempotency-Key'], `onekeep-link/${userId}/${linkedAt}`);
  assert.match(sent[0].body.text, /13 Dec 2026 at 18:30 UTC/);
  assert.match(sent[0].body.text, /Settings → 1Keep/);
  assert.match(sent[0].body.text, /signs out every device that signed in with that 1Keep, and the sign-in that linked it if you unlink from a different one\. API keys they made since the link stop working/);
  assert.deepEqual(scheduled, []);
});

test('the notice holds no acting link and no account-chosen text such as the display name', async () => {
  process.env.RESEND_API_KEY = 're_test';
  const { ctx, sent } = harness();
  await send(ctx);
  const { text, subject } = sent[0].body;
  assert.doesNotMatch(text, /https?:\/\//);
  assert.doesNotMatch(text + subject, /Alice|support made this link/);
});

test('skips without a Resend key, or when the account is gone or has no email', async () => {
  delete process.env.RESEND_API_KEY;
  const q = quiet();
  try {
    let h = harness();
    assert.equal(await send(h.ctx), 'skipped');
    assert.equal(h.sent.length, 0);
    process.env.RESEND_API_KEY = 're_test';
    for (const user of [null, { _id: userId, displayName: 'Alice' }]) {
      h = harness({ user });
      assert.equal(await send(h.ctx), 'skipped');
      assert.equal(h.sent.length, 0);
    }
  } finally { q.restore(); }
});

test('a 429, a 5xx or a network failure is tried again with backoff, then given up', async () => {
  process.env.RESEND_API_KEY = 're_test';
  const q = quiet();
  try {
    for (const opts of [{ status: 429 }, { status: 503 }, { throws: true }]) {
      for (let attempt = 0; attempt < mail.RETRY_DELAYS_MS.length; attempt++) {
        const h = harness(opts);
        assert.equal(await send(h.ctx, attempt === 0 ? undefined : attempt), 'retrying');
        assert.deepEqual(h.scheduled, [[mail.RETRY_DELAYS_MS[attempt], 'oneKeepMail:sendLinkNotice', { userId, linkedAt, attempt: attempt + 1 }]]);
      }
      const last = harness(opts);
      assert.equal(await send(last.ctx, mail.RETRY_DELAYS_MS.length), 'failed');
      assert.deepEqual(last.scheduled, []);
    }
    assert.ok(mail.RETRY_DELAYS_MS.reduce((a, b) => a + b, 0) < 24 * 3600_000, "retries stay inside Resend's idempotency window");
  } finally { q.restore(); }
  for (const line of q.logged) assert.doesNotMatch(line, /alice@example\.test|re_test/);
});

test('a 4xx other than 429 is not retried', async () => {
  process.env.RESEND_API_KEY = 're_test';
  const q = quiet();
  try {
    const h = harness({ status: 422 });
    assert.equal(await send(h.ctx), 'failed');
    assert.deepEqual(h.scheduled, []);
  } finally { q.restore(); }
});

test('assetlinks.json names the boop app and the release certificate, not a placeholder', () => {
  const links = JSON.parse(readFileSync('public/.well-known/assetlinks.json', 'utf8'));
  const gradle = readFileSync('android/app/build.gradle', 'utf8');
  const appId = gradle.match(/applicationId\s+"([^"]+)"/)[1];
  assert.equal(links.length, 1);
  const [entry] = links;
  assert.deepEqual(entry.relation, ['delegate_permission/common.handle_all_urls']);
  assert.equal(entry.target.namespace, 'android_app');
  assert.equal(entry.target.package_name, appId);
  assert.deepEqual(entry.target.sha256_cert_fingerprints, [
    '0C:AE:F0:70:A0:1C:B5:40:15:FB:32:7E:3B:12:87:F2:33:25:1F:1C:A8:EE:11:D2:FC:89:EB:79:38:D8:03:D0',
  ]);
  for (const fp of entry.target.sha256_cert_fingerprints) assert.match(fp, /^([0-9A-F]{2}:){31}[0-9A-F]{2}$/);
});
