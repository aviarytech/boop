// #286: the shipped Turnkey policy must allow exactly what boop's backend
// submits, deny every parent-chosen-key path, and never let the backend sign.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';

const { policies } = JSON.parse(readFileSync('docs/turnkey/boop-api-user-policies.json', 'utf8'));
// Types a policy lists in an `activity.type in [...]` term (not the `!=` exceptions).
const listed = policy => [...policy.condition.matchAll(/activity\.type in \[([^\]]*)\]/g)]
  .flatMap(m => [...m[1].matchAll(/'(ACTIVITY_TYPE_[A-Z0-9_]+)'/g)].map(t => t[1]));
const server = readFileSync('convex/authInternal.ts', 'utf8');
const submitted = [...new Set([...server.matchAll(/type: "(ACTIVITY_TYPE_[A-Z0-9_]+)"/g)].map(m => m[1]))].sort();

test('the allow policy lists exactly the activities convex/authInternal.ts submits', () => {
  const allow = policies.filter(p => p.effect === 'EFFECT_ALLOW');
  assert.equal(allow.length, 1);
  assert.deepEqual(listed(allow[0]).sort(), submitted);
  assert.deepEqual(submitted, ['ACTIVITY_TYPE_CREATE_SUB_ORGANIZATION_V8', 'ACTIVITY_TYPE_INIT_OTP_V3', 'ACTIVITY_TYPE_VERIFY_OTP_V2']);
});

test('deny policies name parent-chosen-key auth, plaintext OTP and signing outright', () => {
  const denied = policies.filter(p => p.effect === 'EFFECT_DENY').flatMap(listed);
  for (const type of ['ACTIVITY_TYPE_EMAIL_AUTH_V3', 'ACTIVITY_TYPE_INIT_USER_EMAIL_RECOVERY_V2', 'ACTIVITY_TYPE_INIT_OTP',
    'ACTIVITY_TYPE_VERIFY_OTP', 'ACTIVITY_TYPE_OTP_AUTH', 'ACTIVITY_TYPE_OTP_LOGIN_V2', 'ACTIVITY_TYPE_SIGN_RAW_PAYLOAD_V2',
    // #286 PR b: neither Turnkey key may be signed with, exported or added to by boop's API user.
    'ACTIVITY_TYPE_SIGN_RAW_PAYLOADS', 'ACTIVITY_TYPE_EXPORT_WALLET', 'ACTIVITY_TYPE_EXPORT_WALLET_ACCOUNT', 'ACTIVITY_TYPE_EXPORT_PRIVATE_KEY', 'ACTIVITY_TYPE_CREATE_WALLET_ACCOUNTS']) {
    assert.ok(denied.includes(type), `${type} is denied`);
  }
  for (const type of submitted) assert.ok(!denied.includes(type), `${type} is not denied`);
});

// R-018: evaluate every condition the way Turnkey's policy engine does, against Turnkey's documented activity
// table (scripts/fixtures/turnkey-activities.json, copied from the policy language page on 18 Dec 2026), instead
// of reading names out of the text. Supports the subset the policies use: activity.type/kind/resource/action,
// ==, !=, in [...], &&, ||, parentheses, true/false. && and || share one precedence, left to right (as Turnkey's).
const table = JSON.parse(readFileSync('scripts/fixtures/turnkey-activities.json', 'utf8'));
const FIELDS = ['type', 'kind', 'resource', 'action'];
const MISSING = Symbol('missing data');

function parse(src) {
  const toks = src.match(/\s*(&&|\|\||==|!=|\(|\)|\[|\]|,|'[^']*'|[A-Za-z_][A-Za-z0-9_.]*)/gy)?.map(t => t.trim()) ?? [];
  if (toks.join('').length !== src.replace(/\s+/g, '').length) throw new Error(`cannot tokenise: ${src}`);
  let i = 0;
  const peek = () => toks[i];
  const take = want => { const t = toks[i++]; if (want && t !== want) throw new Error(`expected ${want}, got ${t} in ${src}`); return t; };
  const str = () => { const t = take(); if (!/^'.*'$/.test(t)) throw new Error(`expected a string, got ${t}`); return t.slice(1, -1); };
  const operand = () => {
    if (peek() === '(') { take('('); const e = expr(); take(')'); return e; }
    const t = take();
    if (t === 'true' || t === 'false') return { op: 'lit', value: t === 'true' };
    const m = /^activity\.(\w+)$/.exec(t);
    if (!m || !FIELDS.includes(m[1])) throw new Error(`unsupported field ${t}`);
    const op = take();
    if (op === 'in') { take('['); const list = [str()]; while (peek() === ',') { take(','); list.push(str()); } take(']'); return { op, field: m[1], list }; }
    if (op === '==' || op === '!=') return { op, field: m[1], value: str() };
    throw new Error(`unsupported operator ${op}`);
  };
  const expr = () => { let left = operand(); while (peek() === '&&' || peek() === '||') left = { op: take(), left, right: operand() }; return left; };
  const ast = expr();
  if (i !== toks.length) throw new Error(`trailing tokens in ${src}`);
  return ast;
}

// true, false or MISSING (Turnkey: missing data on one side of &&/|| can be decided by the other side).
function evaluate(node, activity) {
  switch (node.op) {
    case 'lit': return node.value;
    case 'in': case '==': case '!=': {
      const v = activity[node.field];
      if (v == null) return MISSING;
      return node.op === 'in' ? node.list.includes(v) : node.op === '==' ? v === node.value : v !== node.value;
    }
    case '&&': case '||': {
      const a = evaluate(node.left, activity), b = evaluate(node.right, activity);
      const decider = node.op === '||';
      if (a === decider || b === decider) return decider;
      return a === MISSING || b === MISSING ? MISSING : !decider;
    }
  }
}

const compiled = policies.map(p => ({ ...p, ast: parse(p.condition) }));
// Turnkey's outcome for an activity submitted by boop's API user. A DENY that errors does not deny.
function outcome(activity, set = compiled) {
  const results = set.map(p => ({ p, r: evaluate(p.ast, activity) }));
  const deny = results.filter(x => x.p.effect === 'EFFECT_DENY' && x.r === true);
  if (deny.length) return { decision: 'DENY_EXPLICIT', by: deny.map(x => x.p.policyName) };
  if (results.some(x => x.p.effect === 'EFFECT_ALLOW' && x.r === true)) return { decision: 'ALLOW' };
  return { decision: 'DENY_IMPLICIT' };
}
const activityOf = type => ({ type, ...table.activities[type] });
const documented = Object.keys(table.activities);

test('the documented activity table includes what boop submits, filed where the policies expect', () => {
  assert.deepEqual(activityOf('ACTIVITY_TYPE_INIT_OTP_V3'), { type: 'ACTIVITY_TYPE_INIT_OTP_V3', kind: 'INIT_OTP', resource: 'OTP', action: 'CREATE' });
  assert.deepEqual(activityOf('ACTIVITY_TYPE_VERIFY_OTP_V2'), { type: 'ACTIVITY_TYPE_VERIFY_OTP_V2', kind: 'VERIFY_OTP', resource: 'OTP', action: 'VERIFY' });
  assert.deepEqual(activityOf('ACTIVITY_TYPE_CREATE_SUB_ORGANIZATION_V8'), { type: 'ACTIVITY_TYPE_CREATE_SUB_ORGANIZATION_V8', kind: 'CREATE_SUB_ORGANIZATION', resource: 'ORGANIZATION', action: 'CREATE' });
  assert.equal(table.resources.length, 25);
});

test('what boop submits is allowed, and no deny policy matches or errors on it', () => {
  for (const type of submitted) {
    assert.deepEqual(outcome(activityOf(type)), { decision: 'ALLOW' }, type);
    for (const p of compiled.filter(p => p.effect === 'EFFECT_DENY')) assert.equal(evaluate(p.ast, activityOf(type)), false, `${p.policyName} on ${type}`);
  }
});

test('every other documented activity is denied by an explicit deny, not just by default', () => {
  for (const type of documented.filter(t => !submitted.includes(t))) {
    assert.equal(outcome(activityOf(type)).decision, 'DENY_EXPLICIT', type);
  }
});

test('a later version of any activity, including the three allowed ones, is explicitly denied', () => {
  for (const type of [...documented, 'ACTIVITY_TYPE_INIT_OTP_V3', 'ACTIVITY_TYPE_VERIFY_OTP_V2']) {
    const later = { ...activityOf(type), type: `${type.replace(/_V\d+$/, '')}_V99` };
    assert.equal(outcome(later).decision, 'DENY_EXPLICIT', later.type);
  }
  // Without the catch-all, the kind and resource terms alone still deny later auth, recovery and OTP versions.
  const named = compiled.filter(p => p.policyName !== 'boop-api-user: deny everything else');
  for (const [kind, resource, action] of [['EMAIL_AUTH', 'AUTH', 'CREATE'], ['INIT_USER_EMAIL_RECOVERY', 'RECOVERY', 'CREATE'],
    ['INIT_OTP', 'OTP', 'CREATE'], ['VERIFY_OTP', 'OTP', 'VERIFY'], ['EXPORT_WALLET', 'WALLET', 'EXPORT'], ['SIGN_RAW_PAYLOAD', 'PRIVATE_KEY', 'SIGN'],
    ['UPDATE_WALLET', 'WALLET', 'UPDATE'], ['UPDATE_USER_TAG', 'USER', 'UPDATE'], ['CREATE_API_KEYS', 'CREDENTIAL', 'CREATE'],
    ['UPDATE_POLICY', 'POLICY', 'UPDATE'], ['UPDATE_MFA_POLICY', 'MFA_POLICY', 'UPDATE']]) {
    assert.equal(outcome({ type: `ACTIVITY_TYPE_${kind}_V99`, kind, resource, action }, named).decision, 'DENY_EXPLICIT', kind);
  }
});

test('every resource, action and kind a policy names is a documented one', () => {
  const kinds = new Set(Object.values(table.activities).map(a => a.kind));
  const walk = n => n.left ? [...walk(n.left), ...walk(n.right)] : n.field ? (n.list ?? [n.value]).map(v => [n.field, v]) : [];
  for (const p of compiled) {
    for (const [field, v] of walk(p.ast)) {
      if (field === 'resource') assert.ok(table.resources.includes(v), `${v} is a documented resource`);
      if (field === 'action') assert.ok(table.actions.includes(v), `${v} is a documented action`);
      if (field === 'kind') assert.ok(kinds.has(v), `${v} is a documented kind`);
      if (field === 'type') assert.match(v, /^ACTIVITY_TYPE_[A-Z0-9_]+$/);
    }
  }
});

test('the checker catches a deny that would block the OTP relay, and a missing catch-all', () => {
  const withDeny = condition => [...compiled, { effect: 'EFFECT_DENY', policyName: 'mutant', ast: parse(condition) }];
  for (const bad of ["activity.resource=='OTP'", "activity.kind in ['INIT_OTP','VERIFY_OTP']", "activity.action in ['CREATE']"]) {
    assert.ok(submitted.some(type => outcome(activityOf(type), withDeny(bad)).decision !== 'ALLOW'), bad);
  }
  const named = compiled.filter(p => p.policyName !== 'boop-api-user: deny everything else');
  assert.equal(outcome(activityOf('ACTIVITY_TYPE_CREATE_SMART_CONTRACT_INTERFACE'), named).decision, 'DENY_IMPLICIT');
  assert.throws(() => parse("activity.params.user_id == 'x'"), /unsupported field/);
});

// Loupe on #372 (round 2): with the catch-all in place every other test passes even if a named term is dropped.
// This spec is written out here, not read from the policy file, and checks each term without the catch-all.
test('each named resource, action and kind term denies on its own, from the policy that should own it', () => {
  const AUTH = 'boop-api-user: deny parent-chosen-key and plaintext-code auth';
  const KEYS = 'boop-api-user: deny credential, key and export changes';
  const named = compiled.filter(p => p.policyName !== 'boop-api-user: deny everything else');
  const expect = (activity, policy, label) => {
    const got = outcome({ type: 'ACTIVITY_TYPE_SPEC_CHECK_V99', kind: 'SPEC_CHECK', action: 'UPDATE', resource: 'ORGANIZATION', ...activity }, named);
    assert.equal(got.decision, 'DENY_EXPLICIT', label);
    assert.ok(got.by.includes(policy), `${label} is denied by ${policy}, got ${got.by}`);
  };
  for (const resource of ['AUTH', 'RECOVERY']) expect({ resource }, AUTH, `resource ${resource}`);
  for (const kind of ['INIT_OTP', 'VERIFY_OTP']) expect({ kind, resource: 'OTP', action: 'CREATE' }, AUTH, `kind ${kind}`);
  for (const resource of ['CREDENTIAL', 'PRIVATE_KEY', 'POLICY', 'WALLET', 'USER', 'MFA_POLICY', 'SESSION_PROFILE', 'INVITATION', 'AUTH_PROXY', 'CONFIG']) {
    expect({ resource }, KEYS, `resource ${resource}`);
  }
  for (const action of ['SIGN', 'EXPORT', 'IMPORT']) expect({ action }, KEYS, `action ${action}`);
  // And the control: an activity no named term covers falls through to the default deny.
  assert.equal(outcome({ type: 'ACTIVITY_TYPE_SPEC_CHECK_V99', kind: 'SPEC_CHECK', action: 'UPDATE', resource: 'ORGANIZATION' }, named).decision, 'DENY_IMPLICIT');
});

// The evaluator's own rules, from the policy language page (18 Dec 2026): && and || share one precedence and
// group left to right; missing data is decided only by true || … or false && …; a deny that errors does not deny.
test('the evaluator follows the documented operator and missing-data rules', () => {
  const ev = (cond, activity = {}) => evaluate(parse(cond), activity);
  const T = "activity.type == 'X'", F = "activity.type == 'Y'", M = "activity.resource == 'Z'"; // M: resource missing
  const a = { type: 'X' };
  assert.equal(ev(`${T} || ${M}`, a), true);
  assert.equal(ev(`${M} || ${T}`, a), true);
  assert.equal(ev(`${F} && ${M}`, a), false);
  assert.equal(ev(`${M} && ${F}`, a), false);
  assert.equal(ev(`${T} && ${M}`, a), MISSING);
  assert.equal(ev(`${F} || ${M}`, a), MISSING);
  assert.equal(ev(`${M} || ${F}`, a), MISSING);
  // The docs' example: A || B && C groups as (A || B) && C, so a match on A alone does not match.
  assert.equal(ev(`${T} || ${F} && ${F}`, a), false);
  assert.equal(ev(`${T} || (${F} && ${F})`, a), true);
  // A deny whose condition errors on missing data neither denies nor stops an allow.
  const set = [{ effect: 'EFFECT_DENY', policyName: 'erroring deny', ast: parse(M) }, { effect: 'EFFECT_ALLOW', policyName: 'allow', ast: parse(T) }];
  assert.deepEqual(outcome(a, set), { decision: 'ALLOW' });
});

test('every policy is scoped to the boop API user placeholder', () => {
  for (const policy of policies) assert.equal(policy.consensus, "approvers.any(user, user.id == '<BOOP_API_USER_ID>')");
});

test('the backend holds no Turnkey signing path', () => {
  assert.doesNotMatch(server, /sign_raw_payload|SIGN_RAW_PAYLOAD|"code":|otpCode/);
  // Only the client's session signs with the author or assertion key.
  for (const file of readdirSync('convex', { recursive: true }).filter(f => /\.ts$/.test(f) && !f.startsWith('_generated'))) {
    assert.doesNotMatch(readFileSync(`convex/${file}`, 'utf8'), /signRawPayload|sign_raw_payload|createWalletAccounts/, file);
  }
  assert.match(server, /disableEmailAuth: true/);
  assert.match(server, /disableEmailRecovery: true/);
});

// The real server response is covered by src/lib/siteServer.test.ts.
test('the static-server CSP (public/serve.json) lets the client reach Turnkey directly', () => {
  const csp = JSON.parse(readFileSync('public/serve.json', 'utf8')).headers
    .flatMap(h => h.headers).find(h => h.key === 'Content-Security-Policy').value;
  assert.match(csp, /connect-src [^;]*https:\/\/api\.turnkey\.com/);
});
