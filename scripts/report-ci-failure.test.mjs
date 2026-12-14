import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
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
  assert.equal(card.description, `GitHub Actions: aviarytech/boop on fix/a\nFailing job: Unit tests (Linux)\n${card.url}`);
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

test("skip non-failures and reject missing or invalid inputs before sending credentials", async () => {
  const { calls, run } = setup();
  for (const CI_CONCLUSION of ["cancelled", "success", "skipped"]) {
    assert.equal(await run({ CI_CONCLUSION, BOOP_API_KEY: "" }), "skipped");
  }
  for (const bad of [{ CI_JOB: "" }, { CI_BRANCH: "a\nb" }, { CI_RUN_ID: "../" },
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
  const { run, calls } = setup();
  await assert.rejects(run({ BOOP_API_KEY: "key-viewer" }), /write failed \(HTTP 403\)/);
  assert.equal(calls.length, 2);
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
