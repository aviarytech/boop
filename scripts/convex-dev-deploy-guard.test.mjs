import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, mkdtempSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import {
  checkDevDeploy,
  DEV_DEPLOYMENT,
  PROD_DEPLOYMENT,
} from "./convex-dev-deploy-guard.mjs";

// Fake keys: the shape of real Convex deploy keys, no real secret.
const FAKE = "fakesecretAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
const devKey = `dev:${DEV_DEPLOYMENT}|${FAKE}`;
const target = DEV_DEPLOYMENT;

describe("dev Convex deploy guard", () => {
  test("deploys with a dev key for basic-bloodhound-21", () => {
    assert.equal(checkDevDeploy({ key: devKey, target }).action, "deploy");
  });

  test("skips cleanly when the secret is missing or empty", () => {
    for (const key of [undefined, ""]) {
      const r = checkDevDeploy({ key, target });
      assert.equal(r.action, "skip");
      assert.match(r.message, /CONVEX_DEV_DEPLOY_KEY is not set/);
    }
  });

  test("refuses keys with whitespace or control characters instead of trimming them", () => {
    for (const key of [
      "   \n",
      ` ${devKey}`,
      `${devKey}\n`,
      `${devKey}\r`,
      `dev:${DEV_DEPLOYMENT}|fake secret`,
      `dev:${DEV_DEPLOYMENT}|fake\u0000secret`,
      `dev:${DEV_DEPLOYMENT}|fake\u00a0secret`,
      `dev:${DEV_DEPLOYMENT}|fake\u200bsecret`,
      `\ufeff${devKey}`,
      `dev:basic\u200d-bloodhound-21|${FAKE}`,
      // Loupe's leftovers: bidi isolates, CGJ, Mongolian vowel separator, Hangul filler, tag characters.
      `dev:${DEV_DEPLOYMENT}|fake\u2066secret`,
      `dev:${DEV_DEPLOYMENT}|fake\u2069secret`,
      `dev:${DEV_DEPLOYMENT}|fake\u034fsecret`,
      `dev:${DEV_DEPLOYMENT}|fake\u180esecret`,
      `dev:${DEV_DEPLOYMENT}|fake\u3164secret`,
      `dev:${DEV_DEPLOYMENT}|fake\u{E0041}secret`,
      // Look-alikes: Cyrillic "е" in the name, fullwidth colon.
      `dev:basic-bloodhound-21|${FAKE}`.replace("e", "\u0435"),
      `dev\uff1a${DEV_DEPLOYMENT}|${FAKE}`,
      `dev:${DEV_DEPLOYMENT}|fakeé`,
    ]) {
      const r = checkDevDeploy({ key, target });
      assert.equal(r.action, "refuse", JSON.stringify(key));
      assert.match(r.message, /control characters/);
    }
  });

  test("never echoes an odd key type, such as one carrying a workflow command", () => {
    const key = `dev\n::warning::x:${DEV_DEPLOYMENT}|${FAKE}`.replace("\n", "");
    for (const k of [key, `Dev:${DEV_DEPLOYMENT}|${FAKE}`, `de%0Av:${DEV_DEPLOYMENT}|${FAKE}`]) {
      const r = checkDevDeploy({ key: k, target });
      assert.equal(r.action, "refuse");
      assert.ok(!r.message.includes("::") && !r.message.includes("%0A") && !r.message.includes("Dev:"), r.message);
    }
    assert.match(checkDevDeploy({ key: `preview:${DEV_DEPLOYMENT}|${FAKE}`, target }).message, /a preview: key/);
  });

  test("refuses a prod: key", () => {
    const r = checkDevDeploy({ key: `prod:${PROD_DEPLOYMENT}|${FAKE}`, target });
    assert.equal(r.action, "refuse");
  });

  test("refuses a prod: key for any deployment name", () => {
    const r = checkDevDeploy({ key: `prod:${DEV_DEPLOYMENT}|${FAKE}`, target });
    assert.equal(r.action, "refuse");
    assert.match(r.message, /prod: key/);
  });

  test("refuses any key that names effervescent-jay-955", () => {
    for (const key of [
      `dev:${PROD_DEPLOYMENT}|${FAKE}`,
      `${PROD_DEPLOYMENT}|${FAKE}`,
      `dev:${DEV_DEPLOYMENT}|${PROD_DEPLOYMENT}${FAKE}`,
    ]) {
      const r = checkDevDeploy({ key, target });
      assert.equal(r.action, "refuse", key.slice(0, 30));
      assert.match(r.message, /production deployment/);
    }
  });

  test("refuses a target of effervescent-jay-955, even with a dev key", () => {
    const r = checkDevDeploy({ key: devKey, target: PROD_DEPLOYMENT });
    assert.equal(r.action, "refuse");
  });

  test("refuses any target other than basic-bloodhound-21, or none", () => {
    for (const t of [undefined, "", "other-name-123", `prod:${DEV_DEPLOYMENT}`, ` ${DEV_DEPLOYMENT}`, `${DEV_DEPLOYMENT}\n`]) {
      assert.equal(checkDevDeploy({ key: devKey, target: t }).action, "refuse");
    }
    assert.ok(!checkDevDeploy({ key: devKey, target: "x::error::y" }).message.includes("::"));
  });

  test("refuses keys without a type prefix (the Convex CLI treats them as prod)", () => {
    for (const key of [FAKE, `${DEV_DEPLOYMENT}|${FAKE}`, `|${FAKE}`]) {
      assert.equal(checkDevDeploy({ key, target }).action, "refuse");
    }
  });

  test("refuses preview: and project: keys", () => {
    for (const key of [`preview:aviary:boop|${FAKE}`, `project:aviary:boop|${FAKE}`]) {
      assert.equal(checkDevDeploy({ key, target }).action, "refuse");
    }
  });

  test("refuses a dev key for another deployment", () => {
    const r = checkDevDeploy({ key: `dev:other-name-123|${FAKE}`, target });
    assert.equal(r.action, "refuse");
    assert.match(r.message, /other-name-123/);
  });

  test("refuses a dev key with nothing after the bar", () => {
    assert.equal(checkDevDeploy({ key: `dev:${DEV_DEPLOYMENT}|`, target }).action, "refuse");
  });

  test("never puts the key's secret in a message", () => {
    const keys = [
      devKey,
      `prod:${PROD_DEPLOYMENT}|${FAKE}`,
      `dev:${FAKE}|${FAKE}`,
      FAKE,
      `preview:a:b|${FAKE}`,
    ];
    for (const key of keys) {
      assert.ok(!checkDevDeploy({ key, target }).message.includes("fakesecret"));
    }
  });
});

describe("dev Convex deploy guard, run as the workflow runs it", () => {
  function run(env, script = "scripts/convex-dev-deploy-guard.mjs") {
    const dir = mkdtempSync(join(tmpdir(), "convex-dev-guard-"));
    const out = join(dir, "out");
    const r = spawnSync(process.execPath, [script], {
      env: { PATH: process.env.PATH, GITHUB_OUTPUT: out, ...env },
      encoding: "utf8",
    });
    let output = "";
    try {
      output = readFileSync(out, "utf8");
    } catch {}
    return { status: r.status, stdout: r.stdout + r.stderr, output };
  }

  test("missing secret: exits 0 and tells the deploy step to skip", () => {
    const r = run({ CONVEX_DEV_TARGET: target });
    assert.equal(r.status, 0);
    assert.equal(r.output, "action=skip\n");
    assert.match(r.stdout, /::notice title=Dev Convex deploy skipped::/);
  });

  test("prod key: exits 1, never says deploy, never prints the key", () => {
    const r = run({ CONVEX_DEV_TARGET: target, CONVEX_DEV_DEPLOY_KEY: `prod:${PROD_DEPLOYMENT}|${FAKE}` });
    assert.equal(r.status, 1);
    assert.equal(r.output, "action=refuse\n");
    assert.ok(!r.stdout.includes("fakesecret"));
  });

  test("still runs when started through a symlink", () => {
    const link = join(mkdtempSync(join(tmpdir(), "convex-dev-guard-link-")), "guard.mjs");
    symlinkSync(join(process.cwd(), "scripts/convex-dev-deploy-guard.mjs"), link);
    const r = run({ CONVEX_DEV_TARGET: target, CONVEX_DEV_DEPLOY_KEY: `prod:${PROD_DEPLOYMENT}|${FAKE}` }, link);
    assert.equal(r.status, 1);
    assert.equal(r.output, "action=refuse\n");
  });

  test("dev key: exits 0 with action=deploy", () => {
    const r = run({ CONVEX_DEV_TARGET: target, CONVEX_DEV_DEPLOY_KEY: devKey });
    assert.equal(r.status, 0);
    assert.equal(r.output, "action=deploy\n");
    assert.ok(!r.stdout.includes("fakesecret"));
  });
});

describe("dev and production Convex workflows stay apart", () => {
  const dev = readFileSync(".github/workflows/deploy-convex-dev.yml", "utf8");
  const prod = readFileSync(".github/workflows/deploy-convex.yaml", "utf8");

  test("the dev workflow reads only CONVEX_DEV_DEPLOY_KEY", () => {
    const secrets = [...dev.matchAll(/secrets\.([A-Z0-9_]+)/g)].map((m) => m[1]);
    assert.ok(secrets.length > 0);
    assert.deepEqual([...new Set(secrets)], ["CONVEX_DEV_DEPLOY_KEY"]);
  });

  test("the production workflow never reads the dev key", () => {
    assert.ok(!prod.includes("CONVEX_DEV_DEPLOY_KEY"));
  });

  test("the dev workflow targets basic-bloodhound-21 and never names production", () => {
    assert.match(dev, /CONVEX_DEV_TARGET: basic-bloodhound-21\n/);
    assert.ok(!dev.includes(PROD_DEPLOYMENT));
    assert.ok(!/--prod\b/.test(dev));
  });

  test("the dev deploy runs only after the guard says deploy", () => {
    const deployStep = dev.slice(dev.indexOf("- name: Deploy to dev Convex"));
    assert.match(deployStep, /if: steps\.guard\.outputs\.action == 'deploy'/);
    assert.ok(dev.indexOf("id: guard") < dev.indexOf("npx convex deploy"));
  });

  test("the dev job reads its key from the convex-dev environment", () => {
    assert.match(dev, /\n    environment: convex-dev\n/);
  });

  test("a re-run of an older push skips the guard and the deploy", () => {
    assert.match(dev, /git ls-remote origin refs\/heads\/main \| awk '\$2=="refs\/heads\/main"\{print \$1\}'/);
    const guardStep = dev.slice(dev.indexOf("- name: Check the deploy key"), dev.indexOf("- name: Install dependencies"));
    assert.match(guardStep, /if: steps\.fresh\.outputs\.current == 'true'/);
    assert.ok(dev.indexOf("id: fresh") < dev.indexOf("id: guard"));
    const freshStep = dev.slice(dev.indexOf("id: fresh"), dev.indexOf("- name: Check the deploy key"));
    assert.match(freshStep, /if \[ -z "\$head" \]; then[\s\S]*?exit 1/);
  });

  test("the dev workflow does not share a concurrency group with production", () => {
    assert.match(dev, /group: convex-dev-deploy\n/);
    assert.ok(!prod.includes("convex-dev-deploy"));
  });

  test("production deploys run one at a time, in their own group", () => {
    assert.match(prod, /\nconcurrency:\n  group: convex-prod-deploy\n  cancel-in-progress: false\n/);
  });

  test("only the production deploy reads the production key, and never on a pull request", () => {
    // Any way a workflow can reach the key: by name (expressions ignore case),
    // by index (secrets[...]), every secret at once (toJSON(secrets)), or all of
    // them handed to a reusable workflow (secrets: inherit). The dev workflow's
    // `CONVEX_DEPLOY_KEY: ${{ secrets.CONVEX_DEV_DEPLOY_KEY }}` doesn't match.
    const reaches = /secrets\s*\.\s*CONVEX_DEPLOY_KEY\b|secrets\s*\[|toJSON\s*\(\s*secrets\s*\)|secrets\s*:\s*inherit/i;
    const readers = readdirSync(".github/workflows")
      .filter((f) => reaches.test(readFileSync(`.github/workflows/${f}`, "utf8")));
    assert.deepEqual(readers, ["deploy-convex.yaml"]);
    const on = prod.slice(prod.indexOf("\non:\n"), prod.indexOf("\njobs:\n"));
    assert.ok(!/pull_request/.test(on), "deploy-convex.yaml must not run on pull requests");
    assert.match(prod, /\n    environment: convex-production\n/);
  });
});
