import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";
import { fixture, PRIVATE_SHARING_JWT_SECRET } from "./helpers/private-sharing-fixture.mjs";
import { reportFailure } from "./report-ci-failure.mjs";

// Route requests through the real key-authenticated HTTP handlers in memory.
const names = ["items", "itemsHttp", "agentReadHttp", "actionRecords", "actorSession", "lists", "notificationActions", "tags", "lib/httpResponses"];
const outdir = "tmp/report-ci-failure-test";
await build({
  entryPoints: names.map(name => `convex/${name}.ts`), outdir,
  bundle: true, platform: "node", format: "esm", outExtension: { ".js": ".mjs" },
  define: { "process.env.JWT_SECRET": JSON.stringify(PRIVATE_SHARING_JWT_SECRET) },
  external: ["convex/*", "@originals/*", "@turnkey/*", "web-push"],
});
const modules = Object.fromEntries(await Promise.all(names.map(async name =>
  [name, await import(pathToFileURL(`${process.cwd()}/${outdir}/${name}.mjs`))])));

const env = {
  BOOP_API_BASE: "https://fixture.invalid", BOOP_API_KEY: "key-owner", BOOP_LIST_ID: "L",
  GITHUB_REPOSITORY: "aviarytech/boop", CI_BRANCH: "fix/a", CI_RUN_ID: "123",
  CI_JOB: "Unit tests (Linux)", CI_CONCLUSION: "failure",
};

function setup() {
  const ctx = fixture(modules);
  const calls = [];
  async function request(url, init) {
    assert.equal(url.origin, env.BOOP_API_BASE);
    assert.equal(init.redirect, "error");
    assert.equal(JSON.stringify([url, init.body]).includes(env.BOOP_API_KEY), false);
    calls.push(`${init.method} ${url.pathname}${url.search}`);
    const action = init.method === "GET" ? modules.agentReadHttp.getListWithItems : modules.itemsHttp.addItem;
    return action._handler(ctx.action, new Request(url, init));
  }
  return { calls, rows: ctx.rows, run: overrides => reportFailure({ ...env, ...overrides }, request) };
}

test("files a failure with the run link, job and project tag through Boop", async () => {
  const { calls, rows, run } = setup();
  assert.equal(await run(), "created");
  assert.deepEqual(calls, ["GET /api/v1/lists/items?listId=L", "POST /api/items/add"]);
  const card = rows.items.at(-1);
  assert.equal(card.listId, "L");
  assert.equal(card.name, "CI failed: Unit tests (Linux) (fix/a)");
  assert.equal(card.url, "https://github.com/aviarytech/boop/actions/runs/123");
  assert.equal(card.description, `GitHub Actions: aviarytech/boop\n\n    Branch: fix/a\n    Failing job: Unit tests (Linux)\n\n${card.url}`);
  assert.equal(card.priority, "high");
  assert.deepEqual(card.tags.map(id => rows.tags.find(t => t._id === id).name), ["boop"]);
});

test("retries and later failures share one open card without overwriting edits", async () => {
  const { calls, rows, run } = setup();
  await run();
  const card = rows.items.at(-1);
  card.name = "Claimed";
  card.description += "\nInvestigating";
  assert.equal(await run({ CI_JOB: "Lint" }), "duplicate");
  assert.equal(await run({ CI_RUN_ID: "124", CI_JOB: "Lint", GITHUB_REPOSITORY: "AviaryTech/Boop" }), "duplicate");
  assert.equal(calls.filter(c => c.startsWith("POST")).length, 1);
  assert.equal(await run({ CI_RUN_ID: "125", CI_BRANCH: "fix/ab" }), "created");
  assert.equal(await run({ GITHUB_REPOSITORY: "other/boop" }), "created");
  card.checked = true;
  assert.equal(await run(), "duplicate");
  assert.equal(await run({ CI_RUN_ID: "126" }), "created");
});

test("long repo names share no identity even when their 40-character tags match", async () => {
  const { rows, run } = setup();
  const prefix = "r".repeat(40);
  for (const suffix of ["a", "b"]) {
    assert.equal(await run({ GITHUB_REPOSITORY: `org/${prefix}${suffix}` }), "created");
  }
  assert.equal(rows.tags.at(-1).name, prefix);
});

test("a full tag list still receives one card, without a project tag", async () => {
  const { rows, run, calls } = setup();
  for (let i = rows.tags.length; i < 50; i++) {
    rows.tags.push({ ...rows.tags[0], _id: `tag-${i}`, name: `tag-${i}` });
  }
  const before = rows.items.length;
  assert.equal(await run(), "created without project tag");
  assert.equal(await run(), "duplicate");
  assert.equal(calls.filter(c => c.startsWith("POST")).length, 2);
  assert.equal(rows.items.length, before + 1);
  assert.equal(rows.items.at(-1).tags?.length ?? 0, 0);
  assert.equal(rows.tags.length, 50);
});

test("timeouts and startup failures can be reported without a job", async () => {
  for (const [CI_CONCLUSION, label] of [["timed_out", "Workflow timeout"], ["startup_failure", "Workflow startup"]]) {
    const { run, rows } = setup();
    assert.equal(await run({ CI_CONCLUSION, CI_JOB: "" }), "created");
    assert.ok(rows.items.at(-1).description.includes(label));
  }
});

test("keep untrusted text literal and fit long Unicode jobs without losing the link", async () => {
  const { run, rows } = setup();
  const CI_JOB = "test\0\n[link](https://example.org) " + "🐦".repeat(1200);
  assert.equal(await run({ CI_JOB, CI_BRANCH: "www.example.org" }), "created");
  const { name, description, url } = rows.items.at(-1);
  assert.ok(name.length <= 500 && description.length <= 2000);
  assert.ok(name.endsWith("… (www.example.org)"));
  assert.doesNotMatch(name + description, /[\uD800-\uDFFF]|\0/u);
  assert.ok(description.includes("\n\n    Branch: www.example.org\n    Failing job: test [link]"));
  assert.ok(description.endsWith(url));
});

test("skip non-failures and reject missing or invalid inputs before sending credentials", async () => {
  const { calls, run } = setup();
  for (const CI_CONCLUSION of ["cancelled", "success", "skipped"]) {
    assert.equal(await run({ CI_CONCLUSION, BOOP_API_KEY: "" }), "skipped");
  }
  for (const bad of [{ CI_JOB: "" }, { CI_BRANCH: "a\nb" }, { CI_RUN_ID: "../" },
    { CI_BRANCH: "fix/\u202Eevil" }, { CI_BRANCH: "fix/\u200Bhidden" },
    { BOOP_API_BASE: "http://fixture.invalid" }, { BOOP_API_KEY: "" }]) {
    await assert.rejects(run(bad));
  }
  assert.deepEqual(calls, []);
});

test("fail closed on read errors and report write errors without retrying", async () => {
  for (const response of [Response.json({}, { status: 403 }), Response.json({})]) {
    await assert.rejects(reportFailure(env, async (_, init) => {
      assert.equal(init.method, "GET");
      return response;
    }), /Boop (read|list)/);
  }
  for (const [status, code] of [[400, "column"], [403, "missing_scope"], [502, "tag"]]) {
    let writes = 0;
    await assert.rejects(reportFailure(env, async (_, init) => {
      if (init.method === "GET") return Response.json({ items: [] });
      writes++;
      return Response.json({ code }, { status });
    }), /write failed/);
    assert.equal(writes, 1);
  }
  let attempts = 0;
  await assert.rejects(reportFailure(env, async (_, init) => {
    if (init.method === "GET") return Response.json({ items: [] });
    attempts++;
    return new Response("not JSON", { status: 400 });
  }), /Boop write failed \(HTTP 400\)/);
  assert.equal(attempts, 1);
});

test("Node runs the CLI through a symlinked directory", () => {
  const dir = mkdtempSync(`${outdir}/cli-`);
  try {
    symlinkSync(`${process.cwd()}/scripts`, `${dir}/scripts`, "dir");
    const result = spawnSync("node", [`${dir}/scripts/report-ci-failure.mjs`], {
      env: { PATH: process.env.PATH, CI_CONCLUSION: "success" }, encoding: "utf8",
    });
    assert.equal(result.status, 0);
    assert.equal(result.stdout.trim(), "Boop CI report: skipped");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("CLI does not log a network error containing the key", () => {
  const result = spawnSync("node", ["--input-type=module", "-e", `
    globalThis.fetch = async () => { throw new Error(process.env.BOOP_API_KEY) };
    process.argv[1] = "scripts/report-ci-failure.mjs";
    await import("./scripts/report-ci-failure.mjs");
  `], { env: { PATH: process.env.PATH, ...env }, encoding: "utf8" });
  assert.equal(result.status, 1);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr.trim(), "Boop CI report failed");
});
