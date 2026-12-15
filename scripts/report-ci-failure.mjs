// Run with Node. Pass the *failed* run's metadata via env, never shell interpolation.
// BOOP_API_KEY needs items:read and items:write. The workflow must serialize reports
// per repository and branch: /api/items/add has no atomic create-if-absent option.
import { existsSync, realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";

class ReportError extends Error {}

function required(env, key) {
  const value = env[key]?.trim();
  if (!value) throw new ReportError(`Missing ${key}`);
  return value;
}

// Boop counts UTF-16 units. Never leave half an emoji at the cutoff.
function shorten(text, limit) {
  if (text.length <= limit) return text;
  return text.slice(0, limit - 1).replace(/[\uD800-\uDBFF]$/, "") + "…";
}

export async function reportFailure(env, request = fetch) {
  const conclusion = required(env, "CI_CONCLUSION");
  if (!["failure", "timed_out", "startup_failure"].includes(conclusion)) return "skipped";

  const base = new URL(required(env, "BOOP_API_BASE"));
  if (base.protocol !== "https:" || base.username || base.password ||
      base.pathname !== "/" || base.search || base.hash) {
    throw new ReportError("BOOP_API_BASE must be an HTTPS origin");
  }
  const key = required(env, "BOOP_API_KEY");
  const listId = required(env, "BOOP_LIST_ID");
  const repo = required(env, "GITHUB_REPOSITORY");
  const runId = required(env, "CI_RUN_ID");
  const branch = required(env, "CI_BRANCH");
  // A workflow can fail before GitHub creates any jobs.
  const job = env.CI_JOB?.replace(/[\s\p{Cc}]+/gu, " ").trim() ||
    (conclusion === "startup_failure" ? "Workflow startup" : conclusion === "timed_out" ? "Workflow timeout" : "");
  if (!job) throw new ReportError("Missing CI_JOB");
  if (!/^[\w-]+\/[\w.-]+$/.test(repo) || !/^[1-9]\d*$/.test(runId) || /[\s\p{Cc}\p{Cf}]/u.test(branch)) {
    throw new ReportError("Invalid repository, run ID or branch");
  }

  const url = `https://github.com/${repo.toLowerCase()}/actions/runs/${runId}`;
  // Indented Markdown keeps untrusted branch and job text literal.
  const heading = `GitHub Actions: ${repo.toLowerCase()}\n\n    Branch: ${branch}\n`;
  const prefix = `${heading}    Failing job: `;
  const room = 2000 - prefix.length - url.length - 2;
  if (room < 1) throw new ReportError("Branch exceeds Boop's description limit");
  const description = `${prefix}${shorten(job, room)}\n\n${url}`;
  const titleBranch = shorten(branch, 400);
  const titleJob = shorten(job, 500 - "CI failed:  ()".length - titleBranch.length);

  async function api(path, body) {
    const response = await request(new URL(path, base), {
      method: body ? "POST" : "GET",
      headers: { "X-API-Key": key, "Content-Type": "application/json" },
      body: JSON.stringify(body),
      redirect: "error",
      signal: AbortSignal.timeout(15000),
    });
    // A tag rejection (e.g. a full list) guarantees nothing was written.
    // Never retry an ambiguous failure or a second rejection.
    if (body?.tags && response.status === 400 && (await response.json().catch(() => null))?.code === "tag") {
      const { tags, ...untagged } = body;
      return { ...await api(path, untagged), untagged: true };
    }
    if (!response.ok) throw new ReportError(`Boop ${body ? "write" : "read"} failed (HTTP ${response.status})`);
    return response.json();
  }

  const { items } = await api(`/api/v1/lists/items?listId=${encodeURIComponent(listId)}`);
  if (!Array.isArray(items)) throw new ReportError("Invalid Boop list response");
  // A replay stays suppressed even after checkoff. A different run can file
  // a new regression once the previous card is done. Leave agent edits intact.
  const duplicate = items.some(item =>
    item.url?.toLowerCase() === url ||
    (!item.checked && item.description?.startsWith(heading))
  );
  if (duplicate) return "duplicate";

  const { itemId, untagged } = await api("/api/items/add", {
    listId,
    name: `CI failed: ${titleJob} (${titleBranch})`,
    description,
    url,
    priority: "high",
    tags: [repo.split("/")[1].slice(0, 40)],
  });
  if (!itemId) throw new ReportError("Missing Boop item ID");
  return untagged ? "created without project tag" : "created";
}

if (process.argv[1] && existsSync(process.argv[1]) &&
    realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  try {
    console.log(`Boop CI report: ${await reportFailure(process.env)}`);
  } catch (error) {
    // Network errors, invalid URLs and response bodies may contain secrets.
    console.error(error instanceof ReportError ? error.message : "Boop CI report failed");
    process.exitCode = 1;
  }
}
