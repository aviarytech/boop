// The email sent when a 1Keep is linked (convex/oneKeepMail.ts), and the Android
// App Link file the 1Keep return link depends on (docs/1keep-signin.md).
import { test } from 'node:test';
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

function harness({ user = { _id: userId, email: 'alice@example.test', displayName: 'Alice' }, status = 200, throws = false } = {}) {
  const sent = [];
  const queries = [];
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
  };
  return { ctx, sent, queries };
}
const send = ctx => mail.sendLinkNotice._handler(ctx, { userId, linkedAt });

test('sends one notice to the account\'s own address, with an idempotency key per link', async () => {
  process.env.RESEND_API_KEY = 're_test';
  const { ctx, sent, queries } = harness();
  assert.equal(await send(ctx), 'sent');
  assert.deepEqual(queries, [['oneKeepMail:linkNoticePayload', { userId }]]);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].url, 'https://api.resend.com/emails');
  assert.equal(sent[0].body.to, 'alice@example.test');
  assert.equal(sent[0].body.from, 'brian@boop.ad');
  assert.equal(sent[0].body.subject, 'A 1Keep was linked to your boop account');
  assert.equal(sent[0].init.headers['Idempotency-Key'], `onekeep-link/${userId}/${linkedAt}`);
  assert.match(sent[0].body.text, /“Alice”/);
  assert.match(sent[0].body.text, /Sun, 13 Dec 2026 18:30:00 GMT/);
  assert.match(sent[0].body.text, /Settings → 1Keep/);
});

test('the notice holds no link that acts on the account', () => {
  const { text } = mail.linkNoticeEmail({ displayName: 'Alice', linkedAt });
  assert.doesNotMatch(text, /https?:\/\//);
});

test('an empty display name still reads as a sentence', () => {
  assert.match(mail.linkNoticeEmail({ displayName: '  ', linkedAt }).text, /“your boop account”/);
});

test('skips without a Resend key, or when the account is gone or has no email', async () => {
  delete process.env.RESEND_API_KEY;
  let h = harness();
  assert.equal(await send(h.ctx), 'skipped');
  assert.equal(h.sent.length, 0);

  process.env.RESEND_API_KEY = 're_test';
  for (const user of [null, { _id: userId, displayName: 'Alice' }]) {
    h = harness({ user });
    assert.equal(await send(h.ctx), 'skipped');
    assert.equal(h.sent.length, 0);
  }
});

test('a Resend error or network failure is reported as failed, without logging the address', async () => {
  process.env.RESEND_API_KEY = 're_test';
  const logged = [];
  const warn = console.warn;
  console.warn = (...a) => logged.push(a.join(' '));
  try {
    assert.equal(await send(harness({ status: 422 }).ctx), 'failed');
    assert.equal(await send(harness({ throws: true }).ctx), 'failed');
  } finally {
    console.warn = warn;
  }
  assert.equal(logged.length, 2);
  for (const line of logged) assert.doesNotMatch(line, /alice@example\.test|re_test/);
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
