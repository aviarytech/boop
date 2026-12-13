// The boop Agent Skill (skills/boop) must stay in step with the server it
// documents: valid frontmatter, links that resolve, and every endpoint it
// names registered in convex/http.ts with the method it says.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const skillDir = join(root, "skills/boop");
const files = ["SKILL.md", ...readdirSync(join(skillDir, "references")).map(f => `references/${f}`)];
const read = rel => readFileSync(join(skillDir, rel), "utf8");
const http = readFileSync(join(root, "convex/http.ts"), "utf8");

test("SKILL.md has name and description frontmatter", () => {
  const match = /^---\n([\s\S]*?)\n---\n/.exec(read("SKILL.md"));
  assert.ok(match, "frontmatter block");
  assert.match(match[1], /^name: boop$/m);
  const description = /^description: (.+)$/m.exec(match[1])?.[1] ?? "";
  assert.ok(description.length > 40 && description.length <= 1024, "description length");
});

test("relative links in the skill resolve", () => {
  for (const file of files) {
    for (const [, target] of read(file).matchAll(/\]\(([^)#\s]+)(?:#[^)]*)?\)/g)) {
      if (/^https?:/.test(target)) continue;
      assert.ok(existsSync(join(skillDir, dirname(file), target)), `${file} → ${target}`);
    }
  }
});

test("every endpoint the skill names is routed with that method", () => {
  const routes = new Set([...http.matchAll(/path:\s*"([^"]+)",\s*method:\s*"([A-Z]+)"/g)].map(m => `${m[2]} ${m[1]}`));
  const named = new Set();
  for (const file of files) {
    for (const [, method, path] of read(file).matchAll(/\b(GET|POST|DELETE) (\/api\/[a-z0-9/-]+)/g)) named.add(`${method} ${path}`);
    for (const line of read(file).split("\n")) {
      const path = /\$BOOP_API_BASE(\/api\/[a-z0-9/-]+)/.exec(line)?.[1];
      if (path) named.add(`${/-X (POST|DELETE)/.exec(line)?.[1] ?? "GET"} ${path}`);
    }
  }
  assert.ok(named.size >= 10, `found ${named.size} endpoints`);
  for (const route of named) assert.ok(routes.has(route), `${route} is not in convex/http.ts`);
});

test("the skill never uses the session-token header for list work", () => {
  for (const file of ["SKILL.md", "references/conventions.md"]) {
    assert.doesNotMatch(read(file), /Authorization: Bearer/);
  }
});

test("README and the docs page give the same install command", () => {
  const page = readFileSync(join(root, "src/pages/AgentSkill.tsx"), "utf8");
  const command = /SKILL_INSTALL_COMMAND =\s*'([^']+)'/.exec(page)?.[1];
  assert.ok(command?.includes("boop-main/skills/boop"));
  assert.ok(readFileSync(join(root, "README.md"), "utf8").includes(command));
});
