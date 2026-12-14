#!/usr/bin/env node
// Guard for .github/workflows/deploy-convex-dev.yml.
//
// That workflow pushes Convex functions and schema to the dev deployment
// (basic-bloodhound-21), which Railway PR previews run against. It must never
// reach production (effervescent-jay-955), so the key is checked against an
// allowlist before `npx convex deploy` sees it:
//
//   - no key at all            -> "skip" (exit 0, the deploy step does not run)
//   - dev:basic-bloodhound-21|… -> "deploy"
//   - anything else            -> "refuse" (exit 1, the job fails)
//
// "Anything else" includes prod: keys, keys with no type prefix (the Convex CLI
// treats those as prod), preview: and project: keys, and any key or target that
// mentions the production deployment name. The key itself is never printed.

import { appendFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

export const DEV_DEPLOYMENT = "basic-bloodhound-21";
export const PROD_DEPLOYMENT = "effervescent-jay-955";

const DEPLOYMENT_NAME = /^[a-z]+-[a-z]+-\d+$/;

/**
 * @param {{ key?: string, target?: string }} input
 * @returns {{ action: "skip" | "deploy" | "refuse", message: string }}
 */
export function checkDevDeploy({ key, target }) {
  const t = (target ?? "").trim();
  if (t !== DEV_DEPLOYMENT) {
    return {
      action: "refuse",
      message: `Refusing: the target deployment must be ${DEV_DEPLOYMENT}, got "${t || "(empty)"}".`,
    };
  }

  const k = (key ?? "").trim();
  if (k === "") {
    return {
      action: "skip",
      message:
        "CONVEX_DEV_DEPLOY_KEY is not set, so dev Convex was not deployed. " +
        `Add a dev deploy key for ${DEV_DEPLOYMENT} as the repository secret CONVEX_DEV_DEPLOY_KEY.`,
    };
  }

  if (k.includes(PROD_DEPLOYMENT)) {
    return {
      action: "refuse",
      message: `Refusing: CONVEX_DEV_DEPLOY_KEY names the production deployment ${PROD_DEPLOYMENT}.`,
    };
  }

  const bar = k.indexOf("|");
  const prefix = bar === -1 ? "" : k.slice(0, bar);
  const secret = bar === -1 ? "" : k.slice(bar + 1);
  const [type, name, ...rest] = prefix.split(":");

  if (bar === -1 || prefix === "" || !prefix.includes(":")) {
    return {
      action: "refuse",
      message:
        "Refusing: CONVEX_DEV_DEPLOY_KEY has no deployment prefix. The Convex CLI treats such keys as production keys. " +
        `Use a dev deploy key that starts with dev:${DEV_DEPLOYMENT}|.`,
    };
  }
  if (type === "prod") {
    return { action: "refuse", message: "Refusing: CONVEX_DEV_DEPLOY_KEY is a prod: key." };
  }
  if (type !== "dev" || rest.length > 0) {
    return {
      action: "refuse",
      message: `Refusing: CONVEX_DEV_DEPLOY_KEY is a "${type}:" key; only a dev:${DEV_DEPLOYMENT}| key is accepted.`,
    };
  }
  if (name !== DEV_DEPLOYMENT) {
    const shown = DEPLOYMENT_NAME.test(name ?? "") ? name : "(unrecognised name)";
    return {
      action: "refuse",
      message: `Refusing: CONVEX_DEV_DEPLOY_KEY is for ${shown}, not ${DEV_DEPLOYMENT}.`,
    };
  }
  if (secret === "") {
    return { action: "refuse", message: "Refusing: CONVEX_DEV_DEPLOY_KEY has no secret after the '|'." };
  }
  return { action: "deploy", message: `Deploying Convex functions and schema to ${DEV_DEPLOYMENT}.` };
}

function main() {
  const result = checkDevDeploy({
    key: process.env.CONVEX_DEV_DEPLOY_KEY,
    target: process.env.CONVEX_DEV_TARGET,
  });
  const out = process.env.GITHUB_OUTPUT;
  if (out) appendFileSync(out, `action=${result.action}\n`);
  if (result.action === "refuse") {
    console.log(`::error title=Dev Convex deploy refused::${result.message}`);
    process.exit(1);
  }
  if (result.action === "skip") {
    console.log(`::notice title=Dev Convex deploy skipped::${result.message}`);
  } else {
    console.log(result.message);
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) main();
